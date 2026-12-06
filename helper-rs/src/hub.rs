//! Shared state of the service and the command handler. Everything runs on one thread; the lock is only ever held for short, non-awaiting sections.
use crate::claude::{apply_event, Need};
use crate::command::{parse_command, Command};
use crate::downloads::{DownState, Download};
use crate::timers::{self, State as TimerState};
use crate::usage::UsageView;
use crate::util::now_ms;
use crate::view::{build_view_text, throttle_decision, Throttle};
use serde::Serialize;
use std::collections::HashMap;
use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};
use std::time::Instant;
use tokio::sync::Notify;

#[derive(Default)]
pub struct Shared {
    pub needs: HashMap<String, Need>,
    /// sessionId -> ts of a needs we dropped (owner clear, expiry): the same file must not bring it back
    pub dismissed: HashMap<String, i64>,
    pub running: u32,
    pub usage: UsageView,
    pub down_state: DownState,
    pub download: Option<Download>,
    pub timers: TimerState,
}

pub struct Paths {
    pub events: PathBuf,
    pub timers: PathBuf,
    pub usage: PathBuf,
    pub downloads: PathBuf,
    /// own uid (<proc>/self) and pid liveness
    pub proc: PathBuf,
    /// folder whose numeric entries are scanned for sessions (/proc; tests point it at links to their own fake processes)
    pub proc_scan: PathBuf,
}

pub struct Hub {
    pub paths: Paths,
    shared: Mutex<Shared>,
    /// a source changed something: recompute and maybe emit
    pub changed: Notify,
    pub timer_wake: Notify,
    last_emit: Mutex<(String, Option<Instant>)>,
    started: Instant,
}

#[derive(Serialize)]
struct Reply {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cleared: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

fn reply_text(r: &Reply) -> String {
    serde_json::to_string(r).unwrap_or_else(|_| r#"{"ok":false,"error":"internal"}"#.to_string())
}

impl Hub {
    pub fn new(paths: Paths) -> Hub {
        Hub { paths, shared: Mutex::new(Shared::default()), changed: Notify::new(), timer_wake: Notify::new(), last_emit: Mutex::new((String::new(), None)), started: Instant::now() }
    }

    pub fn lock(&self) -> MutexGuard<'_, Shared> {
        self.shared.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn notify_changed(&self) {
        self.changed.notify_one();
    }

    pub fn view_text(&self) -> String {
        let s = self.lock();
        build_view_text(s.running, &s.needs, &s.usage, &s.timers, s.download.as_ref())
    }

    /// Emit gate for ViewChanged. Returns the text to emit now, or how long to wait before asking again.
    pub fn emit_decision(&self) -> Result<Option<String>, std::time::Duration> {
        let text = self.view_text();
        let mut last = self.last_emit.lock().unwrap_or_else(|e| e.into_inner());
        let now = self.started.elapsed().as_secs_f64() * 1000.0;
        let last_ms = last.1.map_or(f64::NEG_INFINITY, |i| i.duration_since(self.started).as_secs_f64() * 1000.0);
        match throttle_decision(&last.0, &text, last_ms, now, 250.0) {
            Throttle::Skip => Ok(None),
            Throttle::Emit => {
                *last = (text.clone(), Some(Instant::now()));
                Ok(Some(text))
            }
            Throttle::Wait(ms) => Err(std::time::Duration::from_millis(ms.ceil() as u64)),
        }
    }

    // ---- timers

    /// A timer changed (command, wake-up or restore): tick, reschedule the wake-up, tell the emitter, persist.
    pub fn timers_changed(&self, save: bool) {
        let text = {
            let mut s = self.lock();
            timers::tick(&mut s.timers, now_ms());
            save.then(|| timers::serialize(&s.timers))
        };
        self.timer_wake.notify_one();
        self.notify_changed();
        if let Some(t) = text {
            if let Err(e) = write_atomic(&self.paths.timers, &t) {
                eprintln!("[island-helper] write failed {}: {e}", self.paths.timers.display());
            }
        }
    }

    // ---- D-Bus Command

    pub fn command(&self, json: &str) -> String {
        let cmd = match parse_command(json) {
            Ok(c) => c,
            Err(e) => return reply_text(&Reply { ok: false, id: None, cleared: None, error: Some(e.to_string()) }),
        };
        let now = now_ms();
        let reply = match cmd {
            Command::ClaudeClear(sid) => {
                let mut s = self.lock();
                let had = s.needs.remove(&sid);
                if let Some(h) = &had {
                    s.dismissed.insert(sid, h.ts);
                }
                drop(s);
                if had.is_some() {
                    self.notify_changed();
                }
                Reply { ok: true, id: None, cleared: Some(had.is_some()), error: None }
            }
            other => {
                let res = {
                    let mut s = self.lock();
                    match other {
                        Command::TimerStart { ms, label } => timers::start(&mut s.timers, ms, &label, now),
                        Command::TimerPause(id) => timers::pause(&mut s.timers, &id, now),
                        Command::TimerResume(id) => timers::resume(&mut s.timers, &id, now),
                        Command::TimerCancel(id) => timers::cancel(&mut s.timers, &id),
                        Command::ClaudeClear(_) => timers::Res { ok: false, id: None, error: Some("unknown command".into()) },
                    }
                };
                if res.ok {
                    self.timers_changed(true);
                }
                Reply { ok: res.ok, id: res.id, cleared: None, error: res.error }
            }
        };
        self.notify_changed();
        reply_text(&reply)
    }

    // ---- claude events

    pub fn apply_claude_event(&self, ev: Option<&crate::claude::Event>) {
        let Some(e) = ev else { return };
        let mut s = self.lock();
        if e.needs && s.dismissed.get(&e.session_id).copied().unwrap_or(0) >= e.ts {
            return;
        }
        let changed = apply_event(&mut s.needs, Some(e));
        drop(s);
        if changed {
            self.notify_changed();
        }
    }
}

/// Atomic write: temp file in the same folder, then rename. Mode 0600.
pub fn write_atomic(path: &std::path::Path, text: &str) -> std::io::Result<()> {
    let tmp = match path.file_name() {
        Some(n) => path.with_file_name(format!(".{}.tmp", n.to_string_lossy())),
        None => return Err(std::io::Error::other("no file name")),
    };
    let res = (|| {
        let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&tmp)?;
        f.write_all(text.as_bytes())?;
        std::fs::rename(&tmp, path)
    })();
    if res.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hub() -> Hub {
        let d = PathBuf::from("/nonexistent-island-test");
        Hub::new(Paths { events: d.join("e"), timers: d.join("t.json"), usage: d.join("u"), downloads: d.join("d"), proc: d.join("p"), proc_scan: d.join("p") })
    }

    #[test]
    fn bad_commands_get_error_replies() {
        let h = hub();
        for b in ["", "x", r#"{"cmd":"rm"}"#, r#"{"cmd":"timer.start","ms":1}"#, r#"{"cmd":"timer.cancel","id":"t999"}"#] {
            let r: serde_json::Value = serde_json::from_str(&h.command(b)).unwrap();
            assert_eq!(r["ok"], false, "{b}");
        }
        assert_eq!(h.command("x"), r#"{"ok":false,"error":"bad json"}"#);
        assert_eq!(h.command(r#"{"cmd":"timer.cancel","id":"t999"}"#), r#"{"ok":false,"error":"unknown timer"}"#);
    }

    #[test]
    fn clear_reply_and_dismissal() {
        let h = hub();
        h.lock().needs.insert("a".into(), Need { session_id: "a".into(), message: "".into(), cwd: "".into(), pid: 0, ts: 10 });
        assert_eq!(h.command(r#"{"cmd":"claude.clear","sessionId":"a"}"#), r#"{"ok":true,"cleared":true}"#);
        assert_eq!(h.command(r#"{"cmd":"claude.clear","sessionId":"a"}"#), r#"{"ok":true,"cleared":false}"#);
        // the same needs (same or older ts) must not come back from the old file
        let ev = crate::claude::Event { session_id: "a".into(), needs: true, message: "".into(), cwd: "".into(), pid: 0, ts: 10 };
        h.apply_claude_event(Some(&ev));
        assert!(h.lock().needs.is_empty());
        let newer = crate::claude::Event { ts: 11, ..ev };
        h.apply_claude_event(Some(&newer));
        assert_eq!(h.lock().needs.len(), 1);
    }

    #[test]
    fn timer_command_round_trip_without_disk() {
        let h = hub(); // the path does not exist: the save fails and is only logged
        assert_eq!(h.command(r#"{"cmd":"timer.start","ms":60000,"label":"tea"}"#), r#"{"ok":true,"id":"t1"}"#);
        assert_eq!(h.command(r#"{"cmd":"timer.pause","id":"t1"}"#), r#"{"ok":true,"id":"t1"}"#);
        let v: serde_json::Value = serde_json::from_str(&h.view_text()).unwrap();
        assert_eq!(v["timers"][0]["endsAtMs"], 0);
        assert!(v["timers"][0]["pausedRemainingMs"].as_i64().unwrap() > 59_000);
        assert_eq!(h.command(r#"{"cmd":"timer.cancel","id":"t1"}"#), r#"{"ok":true,"id":"t1"}"#);
    }

    #[test]
    fn emit_decision_throttles() {
        let h = hub();
        assert!(matches!(h.emit_decision(), Ok(Some(_))), "first view is emitted");
        assert!(matches!(h.emit_decision(), Ok(None)), "unchanged: nothing");
        h.command(r#"{"cmd":"timer.start","ms":60000,"label":"a"}"#);
        assert!(h.emit_decision().is_err(), "changed within 250 ms: wait");
    }

    #[test]
    fn atomic_write_replaces_the_file() {
        let dir = std::env::temp_dir().join(format!("island-hub-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("t.json");
        write_atomic(&p, "one").unwrap();
        write_atomic(&p, "two").unwrap();
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "two");
        assert!(!dir.join(".t.json.tmp").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
