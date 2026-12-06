//! Pure logic for Claude sessions and needs-you events (port of lib-claude.js).
use crate::util::{clip, js_number};
use serde_json::Value;
use std::collections::HashMap;

pub const NEEDS_TTL_MS: i64 = 6 * 60 * 60 * 1000;
pub const MAX_EVENT_BYTES: usize = 16 * 1024;
pub const MAX_NEEDS: usize = 20;

/// `^[A-Za-z0-9_-]{1,64}$`
pub fn valid_session_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= 64 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub fn basename(p: &str) -> &str {
    let s = p.trim_end_matches('/');
    match s.rfind('/') {
        Some(i) => &s[i + 1..],
        None => s,
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Event {
    pub session_id: String,
    pub needs: bool, // true = "needs", false = "clear"
    pub message: String,
    pub cwd: String,
    pub pid: u32,
    pub ts: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Need {
    pub session_id: String,
    pub message: String,
    pub cwd: String,
    pub pid: u32,
    pub ts: i64,
}

/// Parses one event file. `file_id` is the file name without .json; the content must agree with it.
pub fn parse_event(text: &str, file_id: Option<&str>, now_ms: i64) -> Option<Event> {
    if text.len() > MAX_EVENT_BYTES {
        return None;
    }
    let raw: Value = serde_json::from_str(text).ok()?;
    let obj = raw.as_object()?;
    let sid = obj.get("sessionId")?.as_str()?;
    if !valid_session_id(sid) {
        return None;
    }
    if let Some(f) = file_id {
        if f != sid {
            return None;
        }
    }
    let needs = match obj.get("event").and_then(Value::as_str) {
        Some("needs") => true,
        Some("clear") => false,
        _ => return None,
    };
    let mut ts = js_number(obj.get("ts"));
    if !ts.is_finite() || ts <= 0.0 || ts > (now_ms as f64) + 3600e3 {
        ts = now_ms as f64;
    }
    let pid = js_number(obj.get("pid"));
    let pid = if pid.is_finite() && pid.fract() == 0.0 && pid > 0.0 && pid < 4194305.0 { pid as u32 } else { 0 };
    Some(Event {
        session_id: sid.to_string(),
        needs,
        message: clip(obj.get("message"), 200),
        cwd: clip(obj.get("cwd"), 500),
        pid,
        ts: ts.floor() as i64,
    })
}

/// Applies one event to the needs map. Returns true when the map changed.
pub fn apply_event(needs: &mut HashMap<String, Need>, ev: Option<&Event>) -> bool {
    let Some(ev) = ev else { return false };
    if !ev.needs {
        return match needs.get(&ev.session_id) {
            Some(had) if ev.ts >= had.ts => {
                needs.remove(&ev.session_id);
                true
            }
            _ => false,
        };
    }
    match needs.get(&ev.session_id) {
        Some(had) if had.ts == ev.ts && had.message == ev.message => return false,
        None if needs.len() >= MAX_NEEDS => return false,
        _ => {}
    }
    needs.insert(
        ev.session_id.clone(),
        Need { session_id: ev.session_id.clone(), message: ev.message.clone(), cwd: ev.cwd.clone(), pid: ev.pid, ts: ev.ts },
    );
    true
}

/// Drops entries older than 6 h or whose pid is gone (pid 0 = unknown, only age counts). Returns the removed ids.
pub fn expire_needs(needs: &mut HashMap<String, Need>, now_ms: i64, pid_alive: impl Fn(u32) -> bool) -> Vec<String> {
    let mut gone: Vec<String> = needs
        .iter()
        .filter(|(_, e)| now_ms - e.ts > NEEDS_TTL_MS || (e.pid > 0 && !pid_alive(e.pid)))
        .map(|(id, _)| id.clone())
        .collect();
    gone.sort();
    for id in &gone {
        needs.remove(id);
    }
    gone
}

/// Needs list, oldest first.
pub fn needs_list(needs: &HashMap<String, Need>) -> Vec<&Need> {
    let mut v: Vec<&Need> = needs.values().collect();
    v.sort_by(|a, b| a.ts.cmp(&b.ts).then_with(|| a.session_id.cmp(&b.session_id)));
    v
}

pub fn project_of(cwd: &str) -> String {
    let b = basename(cwd);
    if b.is_empty() {
        "?".to_string()
    } else {
        b.to_string()
    }
}

/// Is this /proc entry a Claude Code session? comm must be "claude" AND argv[0] must be claude; the browser bridge is no session.
pub fn is_claude_proc(comm: &str, cmdline: &[u8]) -> bool {
    if comm.trim() != "claude" {
        return false;
    }
    let text = String::from_utf8_lossy(cmdline);
    let mut args = text.split('\0');
    let first = args.next().unwrap_or("");
    if basename(first) != "claude" {
        return false;
    }
    !text.split('\0').any(|a| a == "--chrome-native-host")
}

/// Ids of event files that are `clear` and older than max_age_ms by mtime.
pub struct FileEntry {
    pub id: String,
    pub mtime_ms: i64,
    pub is_needs: bool,
}

pub fn stale_clear_files(entries: &[FileEntry], now_ms: i64, max_age_ms: i64) -> Vec<String> {
    entries.iter().filter(|e| !e.is_needs && now_ms - e.mtime_ms > max_age_ms).map(|e| e.id.clone()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    const NOW: i64 = 1_800_000_000_000;

    fn mk(event: &str, ts: i64, pid: u32) -> Option<Event> {
        parse_event(&json!({"sessionId":"s1","event":event,"message":"m","cwd":"/a/b","pid":pid,"ts":ts}).to_string(), Some("s1"), NOW)
    }

    #[test]
    fn parse_event_accepts_needs_and_clamps() {
        let t = json!({"sessionId":"abc","event":"needs","message":"x".repeat(500),"cwd":"/home/u/proj/","pid":42,"ts":NOW}).to_string();
        let ev = parse_event(&t, Some("abc"), NOW).unwrap();
        assert!(ev.needs);
        assert_eq!(ev.message.len(), 200);
        assert_eq!(ev.pid, 42);
        assert_eq!(basename(&ev.cwd), "proj");
    }

    #[test]
    fn parse_event_rejects_bad_input() {
        let big = format!("{}{}", json!({"sessionId":"abc","event":"needs"}), " ".repeat(MAX_EVENT_BYTES));
        for bad in ["", "nope", "[]", "{}", r#"{"sessionId":"../x","event":"needs"}"#, r#"{"sessionId":"abc","event":"boom"}"#, big.as_str()] {
            assert!(parse_event(bad, None, NOW).is_none(), "{}", &bad[..bad.len().min(30)]);
        }
        assert!(parse_event(r#"{"sessionId":"abc","event":"needs"}"#, Some("other"), NOW).is_none(), "file name must match sessionId");
    }

    #[test]
    fn future_or_missing_ts_falls_back_to_now_and_pid_garbage_to_zero() {
        let ev = parse_event(&json!({"sessionId":"a","event":"needs","ts":NOW + 9_000_000_000i64,"pid":-3}).to_string(), Some("a"), NOW).unwrap();
        assert_eq!(ev.ts, NOW);
        assert_eq!(ev.pid, 0);
        let ev = parse_event(r#"{"sessionId":"a","event":"clear","ts":"1800000000123"}"#, Some("a"), NOW).unwrap();
        assert_eq!(ev.ts, 1_800_000_000_123);
    }

    #[test]
    fn needs_map_apply_clear_expiry() {
        let mut needs = HashMap::new();
        assert!(apply_event(&mut needs, mk("needs", NOW, 7).as_ref()));
        assert!(!apply_event(&mut needs, mk("needs", NOW, 7).as_ref()), "same event is no change");
        let l = needs_list(&needs);
        assert_eq!((l[0].session_id.as_str(), l[0].message.as_str(), project_of(&l[0].cwd).as_str(), l[0].pid, l[0].ts), ("s1", "m", "b", 7, NOW));
        assert!(!apply_event(&mut needs, mk("clear", NOW - 10, 7).as_ref()), "older clear does not clear a newer need");
        assert!(apply_event(&mut needs, mk("clear", NOW + 1, 7).as_ref()));
        assert!(needs.is_empty());
        apply_event(&mut needs, mk("needs", NOW, 7).as_ref());
        assert_eq!(expire_needs(&mut needs, NOW + 1000, |_| false), vec!["s1"], "dead pid expires");
        apply_event(&mut needs, mk("needs", NOW, 7).as_ref());
        assert!(expire_needs(&mut needs, NOW + 1000, |_| true).is_empty());
        assert_eq!(expire_needs(&mut needs, NOW + NEEDS_TTL_MS + 1, |_| true), vec!["s1"], "older than 6 h expires");
        apply_event(&mut needs, mk("needs", NOW, 0).as_ref());
        assert!(expire_needs(&mut needs, NOW + 1000, |_| false).is_empty(), "pid 0 = unknown: only age counts");
    }

    #[test]
    fn needs_list_is_bounded_and_ordered() {
        let mut needs = HashMap::new();
        for i in 0..50 {
            let ev = Event { session_id: format!("s{i}"), needs: true, message: String::new(), cwd: String::new(), pid: 0, ts: NOW + 100 - i };
            apply_event(&mut needs, Some(&ev));
        }
        assert_eq!(needs.len(), MAX_NEEDS);
        let l = needs_list(&needs);
        assert!(l.windows(2).all(|w| w[0].ts <= w[1].ts));
        assert_eq!(project_of(""), "?");
    }

    #[test]
    fn is_claude_proc_checks_comm_argv0_and_browser_bridge() {
        assert!(is_claude_proc("claude\n", b"/home/u/.local/bin/claude\0--resume\0"));
        assert!(is_claude_proc("claude\n", b"/x/native-binary/claude\0"));
        assert!(!is_claude_proc("claude\n", b"ugrep\0-r\0foo\0"), "tool carrying the comm claude");
        assert!(!is_claude_proc("vs-claude\n", b"/usr/share/vs-claude/vs-claude\0"));
        assert!(!is_claude_proc("claude\n", b"/home/u/.local/bin/claude\0--chrome-native-host\0"));
    }

    #[test]
    fn stale_clear_files_picks_old_clear_only() {
        let e = |id: &str, is_needs: bool, age: i64| FileEntry { id: id.into(), is_needs, mtime_ms: NOW - age };
        let r = stale_clear_files(&[e("a", false, 120_000), e("b", false, 5_000), e("c", true, 999_000)], NOW, 60_000);
        assert_eq!(r, vec!["a"]);
    }

    #[test]
    fn session_ids() {
        assert!(valid_session_id("abc-1_X"));
        for bad in ["", "a b", "a/b", "../x", &"x".repeat(65)] {
            assert!(!valid_session_id(bad), "{bad}");
        }
    }
}
