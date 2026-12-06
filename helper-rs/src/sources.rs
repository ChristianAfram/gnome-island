//! The four sources as tasks on the single-threaded runtime: Claude sessions and needs-you files, usage, downloads, timers.
use crate::claude::{self, is_claude_proc, parse_event, stale_clear_files, FileEntry, MAX_EVENT_BYTES};
use crate::downloads::{is_partial, step_downloads, FileInfo};
use crate::hub::Hub;
use crate::timers;
use crate::usage::{parse_usage, usage_view};
use crate::util::now_ms;
use crate::watch::Watcher;
use inotify::WatchMask;
use std::io::Read;
use std::os::unix::fs::MetadataExt;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tokio::time::{interval, sleep_until, Instant, MissedTickBehavior};

const SCAN_MS: u64 = 3000;
const USAGE_POLL_MS: u64 = 5000;

/// Reads a small file; None when missing, unreadable or larger than max_bytes.
pub fn read_small(path: &Path, max_bytes: usize) -> Option<String> {
    let f = std::fs::File::open(path).ok()?;
    let mut buf = Vec::new();
    f.take(max_bytes as u64 + 1).read_to_end(&mut buf).ok()?;
    if buf.len() > max_bytes {
        return None;
    }
    Some(String::from_utf8_lossy(&buf).into_owned())
}

fn name_of(ev: &inotify::Event<std::ffi::OsString>) -> Option<String> {
    ev.name.as_ref().map(|n| n.to_string_lossy().into_owned())
}

fn is_event_file(name: &str) -> bool {
    name.ends_with(".json") && !name.starts_with('.')
}

/// Regular files of a folder (never following links): (name, size, mtime in whole seconds * 1000, like GIO's to_unix() * 1000).
fn list_files(dir: &Path, only: impl Fn(&str) -> bool) -> Vec<(String, u64, i64)> {
    let mut out = Vec::new();
    let Ok(rd) = std::fs::read_dir(dir) else { return out };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if !only(&name) {
            continue;
        }
        let Ok(md) = std::fs::symlink_metadata(e.path()) else { continue };
        if md.is_file() {
            out.push((name, md.len(), md.mtime() * 1000));
        }
    }
    out
}

// ---------------------------------------------------------------- Claude

fn read_event(hub: &Hub, name: &str) {
    let sid = &name[..name.len() - 5];
    let Some(text) = read_small(&hub.paths.events.join(name), MAX_EVENT_BYTES) else { return };
    let ev = parse_event(&text, Some(sid), now_ms());
    hub.apply_claude_event(ev.as_ref());
}

fn scan_dir(hub: &Hub) {
    for (name, _, _) in list_files(&hub.paths.events, is_event_file) {
        read_event(hub, &name);
    }
}

/// Number of running sessions, or None when /proc could not be listed.
fn count_sessions(proc: &Path, uid: Option<u32>) -> Option<u32> {
    let rd = std::fs::read_dir(proc).ok()?;
    let mut count = 0;
    for e in rd.flatten() {
        let name = e.file_name();
        let Some(n) = name.to_str() else { continue };
        if n.is_empty() || !n.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let dir = proc.join(n);
        let Ok(comm) = std::fs::read_to_string(dir.join("comm")) else { continue };
        if comm.trim() != "claude" {
            continue;
        }
        let Ok(cmd) = std::fs::read(dir.join("cmdline")) else { continue };
        if !is_claude_proc("claude", &cmd) {
            continue;
        }
        if let Some(u) = uid {
            match std::fs::metadata(&dir) {
                Ok(md) if md.uid() == u => {}
                _ => continue,
            }
        }
        count += 1;
    }
    Some(count)
}

fn claude_tick(hub: &Hub, uid: Option<u32>) {
    scan_dir(hub); // backup for a missed monitor event
    let now = now_ms();
    let proc = &hub.paths.proc;
    let (gone, in_needs) = {
        let mut s = hub.lock();
        let before: std::collections::HashMap<String, i64> = s.needs.iter().map(|(k, v)| (k.clone(), v.ts)).collect();
        let gone = claude::expire_needs(&mut s.needs, now, |pid| proc.join(pid.to_string()).exists());
        for id in &gone {
            if let Some(ts) = before.get(id) {
                s.dismissed.insert(id.clone(), *ts);
            }
        }
        if s.dismissed.len() > 1000 {
            // keep the newest 500; old entries only matter for files that were rewritten long ago
            let mut v: Vec<_> = s.dismissed.drain().collect();
            v.sort_by_key(|(_, ts)| std::cmp::Reverse(*ts));
            v.truncate(500);
            s.dismissed.extend(v);
        }
        (gone, s.needs.keys().cloned().collect::<std::collections::HashSet<_>>())
    };
    let mut changed = !gone.is_empty();
    // our own runtime folder: drop clear files and expired files after a minute so it does not fill up
    let entries: Vec<FileEntry> = list_files(&hub.paths.events, is_event_file)
        .into_iter()
        .map(|(name, _, mtime_ms)| {
            let id = name[..name.len() - 5].to_string();
            FileEntry { is_needs: in_needs.contains(&id), id, mtime_ms }
        })
        .collect();
    for id in stale_clear_files(&entries, now, 60_000).into_iter().chain(gone) {
        let _ = std::fs::remove_file(hub.paths.events.join(format!("{id}.json")));
    }
    if let Some(n) = count_sessions(&hub.paths.proc_scan, uid) {
        let mut s = hub.lock();
        if s.running != n {
            s.running = n;
            changed = true;
        }
    }
    if changed {
        hub.notify_changed();
    }
}

pub async fn claude_task(hub: Arc<Hub>) {
    let uid = std::fs::metadata(hub.paths.proc.join("self")).ok().map(|m| m.uid());
    let mut watcher = Watcher::new(&hub.paths.events, WatchMask::MOVED_TO | WatchMask::CLOSE_WRITE | WatchMask::CREATE);
    scan_dir(&hub);
    let mut tick = interval(Duration::from_millis(SCAN_MS));
    tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut pending: Vec<String> = Vec::new();
    let mut deadline: Option<Instant> = None;
    loop {
        tokio::select! {
            ev = watcher.next() => {
                if let Some(name) = name_of(&ev) {
                    if is_event_file(&name) && !pending.contains(&name) {
                        pending.push(name); // 15 ms debounce: a rename arrives as several events
                        deadline.get_or_insert_with(|| Instant::now() + Duration::from_millis(15));
                    }
                }
            }
            _ = async { match deadline { Some(d) => sleep_until(d).await, None => std::future::pending().await } } => {
                deadline = None;
                for name in std::mem::take(&mut pending) {
                    read_event(&hub, &name);
                }
            }
            _ = tick.tick() => claude_tick(&hub, uid),
        }
    }
}

// ---------------------------------------------------------------- usage

fn usage_poll(hub: &Hub) {
    let text = read_small(&hub.paths.usage, 16 * 1024).unwrap_or_default();
    let view = usage_view(&parse_usage(&text, now_ms() / 1000));
    let mut s = hub.lock();
    if s.usage != view {
        s.usage = view;
        drop(s);
        hub.notify_changed();
    }
}

pub async fn usage_task(hub: Arc<Hub>) {
    let file = hub.paths.usage.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let dir = hub.paths.usage.parent().map(Path::to_path_buf).unwrap_or_default();
    let mut watcher = Watcher::new(&dir, WatchMask::MOVED_TO | WatchMask::MOVED_FROM | WatchMask::CLOSE_WRITE | WatchMask::CREATE | WatchMask::DELETE);
    let mut tick = interval(Duration::from_millis(USAGE_POLL_MS));
    tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            ev = watcher.next() => {
                if name_of(&ev).as_deref() == Some(file.as_str()) {
                    usage_poll(&hub);
                }
            }
            _ = tick.tick() => usage_poll(&hub),
        }
    }
}

// ---------------------------------------------------------------- downloads

fn downloads_scan(hub: &Hub) {
    let files: Vec<FileInfo> = list_files(&hub.paths.downloads, is_partial)
        .into_iter()
        .map(|(name, size, mtime_ms)| FileInfo { name, bytes: size as i64, mtime_ms })
        .collect();
    let mut s = hub.lock();
    let download = step_downloads(&mut s.down_state, &files, now_ms());
    if download != s.download {
        s.download = download;
        drop(s);
        hub.notify_changed();
    }
}

pub async fn downloads_task(hub: Arc<Hub>) {
    let mask = WatchMask::CREATE | WatchMask::DELETE | WatchMask::MODIFY | WatchMask::CLOSE_WRITE | WatchMask::MOVED_FROM | WatchMask::MOVED_TO;
    let mut watcher = Watcher::new(&hub.paths.downloads, mask);
    downloads_scan(&hub);
    let mut last = Instant::now();
    let mut next: Option<Instant> = None;
    loop {
        // while something is active, sample once a second; when idle, only the folder watch wakes us
        let active = hub.lock().download.is_some();
        let wake = match (active, next) {
            (true, Some(n)) => Some(n.min(last + Duration::from_secs(1))),
            (true, None) => Some(last + Duration::from_secs(1)),
            (false, n) => n,
        };
        tokio::select! {
            ev = watcher.next() => {
                let partial = name_of(&ev).is_some_and(|n| is_partial(&n)) || ev.mask.contains(inotify::EventMask::Q_OVERFLOW);
                if partial {
                    // writes to a growing file come in floods: one scan per second for those, quicker for create / rename / delete
                    let gap = if ev.mask == inotify::EventMask::MODIFY { Duration::from_millis(1000) } else { Duration::from_millis(200) };
                    let due = last + gap;
                    if Instant::now() >= due {
                        downloads_scan(&hub);
                        last = Instant::now();
                        next = None;
                    } else {
                        next = Some(next.map_or(due, |n| n.min(due)));
                    }
                }
            }
            _ = async { match wake { Some(d) => sleep_until(d).await, None => std::future::pending().await } } => {
                downloads_scan(&hub);
                last = Instant::now();
                next = None;
            }
        }
    }
}

// ---------------------------------------------------------------- timers

pub async fn timers_task(hub: Arc<Hub>) {
    if let Some(text) = read_small(&hub.paths.timers, 64 * 1024) {
        if !text.is_empty() {
            let restored = timers::restore(&text, now_ms());
            hub.lock().timers = restored;
        }
    }
    hub.timers_changed(false);
    loop {
        let wait = timers::next_wake(&hub.lock().timers, now_ms());
        match wait {
            Some(w) => {
                let d = Duration::from_millis(w.clamp(20, 1 << 30) as u64);
                tokio::select! {
                    _ = tokio::time::sleep(d) => hub.timers_changed(true),
                    _ = hub.timer_wake.notified() => {}
                }
            }
            None => hub.timer_wake.notified().await,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hub::Paths;
    use std::path::PathBuf;

    fn scratch(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("island-src-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn hub_in(d: &Path) -> Hub {
        Hub::new(Paths { events: d.join("claude"), timers: d.join("timers.json"), usage: d.join("usage.json"), downloads: d.join("dl"), proc: d.join("proc"), proc_scan: d.join("proc") })
    }

    #[test]
    fn read_small_bounds_and_missing() {
        let d = scratch("rs");
        std::fs::write(d.join("a"), "hello").unwrap();
        assert_eq!(read_small(&d.join("a"), 5).as_deref(), Some("hello"));
        assert_eq!(read_small(&d.join("a"), 4), None, "larger than the bound");
        assert_eq!(read_small(&d.join("nope"), 5), None);
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn proc_scan_counts_only_real_sessions() {
        let d = scratch("proc");
        let mk = |pid: &str, comm: &str, cmd: &[u8]| {
            std::fs::create_dir_all(d.join(pid)).unwrap();
            std::fs::write(d.join(pid).join("comm"), format!("{comm}\n")).unwrap();
            std::fs::write(d.join(pid).join("cmdline"), cmd).unwrap();
        };
        mk("100", "claude", b"/home/u/.local/bin/claude\0--resume\0");
        mk("101", "claude", b"/home/u/.local/bin/claude\0--chrome-native-host\0");
        mk("102", "claude", b"ugrep\0-r\0x\0");
        mk("103", "bash", b"bash\0");
        mk("104", "claude", b"claude\0");
        mk("notapid", "claude", b"claude\0");
        assert_eq!(count_sessions(&d, None), Some(2));
        let me = std::fs::metadata(&d).unwrap().uid();
        assert_eq!(count_sessions(&d, Some(me)), Some(2));
        assert_eq!(count_sessions(&d, Some(me.wrapping_add(1))), Some(0), "other users' processes do not count");
        assert_eq!(count_sessions(&d.join("missing"), None), None);
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn event_files_scan_apply_and_expire() {
        let d = scratch("ev");
        let h = hub_in(&d);
        std::fs::create_dir_all(&h.paths.events).unwrap();
        let now = now_ms();
        let w = |name: &str, body: String| std::fs::write(h.paths.events.join(name), body).unwrap();
        w("good.json", format!(r#"{{"sessionId":"good","event":"needs","message":"m","cwd":"/a/demo","pid":0,"ts":{now}}}"#));
        w("liar.json", format!(r#"{{"sessionId":"someone","event":"needs","message":"m","pid":0,"ts":{now}}}"#));
        w("garbage.json", "{{{{".into());
        w("huge.json", format!(r#"{{"sessionId":"huge","event":"needs","message":"{}","pid":0,"ts":{now}}}"#, "x".repeat(100_000)));
        w(".hidden.json", format!(r#"{{"sessionId":".hidden","event":"needs","pid":0,"ts":{now}}}"#));
        w("old.json", format!(r#"{{"sessionId":"old","event":"needs","message":"m","pid":0,"ts":{}}}"#, now - 7 * 3600 * 1000));
        scan_dir(&h);
        let v: serde_json::Value = serde_json::from_str(&h.view_text()).unwrap();
        let ids: Vec<_> = v["claude"]["needs"].as_array().unwrap().iter().map(|n| n["sessionId"].as_str().unwrap().to_string()).collect();
        assert!(ids.contains(&"good".to_string()) && ids.contains(&"old".to_string()) && ids.len() == 2, "{ids:?}");
        assert_eq!(v["claude"]["needs"][0]["project"].as_str().map(str::len).unwrap_or(0) > 0, true);
        claude_tick(&h, None); // proc folder is missing: running stays, the 6 h old entry expires and its file goes
        let v: serde_json::Value = serde_json::from_str(&h.view_text()).unwrap();
        assert_eq!(v["claude"]["needs"].as_array().unwrap().len(), 1);
        assert!(!h.paths.events.join("old.json").exists(), "expired entry's file is removed");
        assert!(h.paths.events.join("good.json").exists());
        scan_dir(&h);
        assert_eq!(serde_json::from_str::<serde_json::Value>(&h.view_text()).unwrap()["claude"]["needs"].as_array().unwrap().len(), 1, "expired entry does not come back");
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn usage_poll_reads_file_and_drops_stale() {
        let d = scratch("usage");
        let h = hub_in(&d);
        let now = now_ms() / 1000;
        std::fs::write(&h.paths.usage, format!(r#"{{"at":{now},"five_hour_pct":12.5,"five_hour_resets_at":"1900000000","seven_day_pct":"47.0","seven_day_resets_at":"1900500000"}}"#)).unwrap();
        usage_poll(&h);
        assert!(h.view_text().contains(r#""usage5h":12.5,"usageWeek":47,"resetAt5h":1900000000000,"resetAtWeek":1900500000000"#), "{}", h.view_text());
        std::fs::write(&h.paths.usage, "not json").unwrap();
        usage_poll(&h);
        assert!(h.view_text().contains(r#""usage5h":null"#));
        std::fs::write(&h.paths.usage, format!(r#"{{"at":{},"five_hour_pct":50}}"#, now - 16 * 60)).unwrap();
        usage_poll(&h);
        assert!(h.view_text().contains(r#""usage5h":null"#), "stale");
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn downloads_scan_finds_partial_files_only() {
        let d = scratch("dl");
        let h = hub_in(&d);
        std::fs::create_dir_all(&h.paths.downloads).unwrap();
        std::fs::write(h.paths.downloads.join("movie.mkv.part"), vec![b'x'; 1000]).unwrap();
        std::fs::write(h.paths.downloads.join("other.txt"), "hi").unwrap();
        downloads_scan(&h);
        assert!(h.view_text().contains(r#""downloads":{"name":"movie.mkv","bytes":1000,"rate":0,"active":1}"#), "{}", h.view_text());
        std::fs::remove_file(h.paths.downloads.join("movie.mkv.part")).unwrap();
        downloads_scan(&h);
        assert!(h.view_text().ends_with(r#""downloads":null}"#));
        std::fs::remove_dir_all(&d).unwrap();
    }
}
