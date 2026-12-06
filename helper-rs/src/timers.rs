//! Pure timer logic (port of lib-timers.js). All functions take the clock as an argument.
use crate::util::{blank_controls, js_number, js_string, slice_utf16, trim_js};
use serde::Serialize;
use serde_json::Value;

pub const MIN_MS: i64 = 1000;
pub const MAX_MS: i64 = 24 * 3600 * 1000;
pub const MAX_TIMERS: usize = 20;
pub const MAX_LABEL: usize = 60;
pub const DONE_KEEP_MS: i64 = 15_000;
pub const RESTORE_LATE_MS: i64 = 60_000;

/// Field order is the order JSON.stringify gave in the GJS helper.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Timer {
    pub id: String,
    pub label: String,
    #[serde(rename = "endsAtMs")]
    pub ends_at_ms: i64,
    #[serde(rename = "pausedRemainingMs")]
    pub paused_remaining_ms: Option<i64>,
    #[serde(rename = "totalMs")]
    pub total_ms: i64,
    pub done: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct State {
    pub next_id: i64,
    pub timers: Vec<Timer>,
}

impl Default for State {
    fn default() -> Self {
        State { next_id: 1, timers: Vec::new() }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Res {
    pub ok: bool,
    pub id: Option<String>,
    pub error: Option<String>,
}

impl Res {
    fn ok(id: &str) -> Res {
        Res { ok: true, id: Some(id.to_string()), error: None }
    }
    fn err(e: &str) -> Res {
        Res { ok: false, id: None, error: Some(e.to_string()) }
    }
}

fn clip_label(v: &str) -> String {
    slice_utf16(trim_js(&blank_controls(v)), MAX_LABEL)
}

/// "10m", "90s", "1h30m", "1h", "45" (minutes), "2:30" (minutes:seconds), "1.5" -> ms, or None.
pub fn parse_duration(text: &str) -> Option<i64> {
    let s = trim_js(text).to_lowercase();
    let s = s.as_str();
    if s.is_empty() {
        return None;
    }
    let digits = |t: &str| !t.is_empty() && t.bytes().all(|b| b.is_ascii_digit());
    // mm:ss
    if let Some((a, b)) = s.split_once(':') {
        if digits(a) && a.len() <= 3 && digits(b) && b.len() <= 2 && b.parse::<i64>().ok()? <= 59 {
            return Some((a.parse::<i64>().ok()? * 60 + b.parse::<i64>().ok()?) * 1000);
        }
        return None;
    }
    // plain number (minutes), optional decimals
    let plain = match s.split_once('.') {
        Some((a, b)) => digits(a) && digits(b),
        None => digits(s),
    };
    if plain {
        let n: f64 = s.parse().ok()?;
        return Some((n * 60e3 + 0.5).floor() as i64);
    }
    // 1h30m / 5 min / 90s: units in the order h, m, s, each at most once, at least one present
    let b = s.as_bytes();
    let mut i = 0;
    let mut rank = 0; // last unit used: h=1, m=2, s=3
    let mut total: i64 = 0;
    let mut any = false;
    let skip_ws = |i: &mut usize| {
        while *i < b.len() && (b[*i] as char).is_whitespace() {
            *i += 1;
        }
    };
    loop {
        skip_ws(&mut i);
        if i >= b.len() {
            break;
        }
        let st = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if st == i {
            return None;
        }
        let n: i64 = s[st..i].parse().ok()?;
        skip_ws(&mut i);
        let rest = &s[i..];
        let (r, mult, len) = if rest.starts_with('h') {
            (1, 3600, 1)
        } else if rest.starts_with("min") {
            (2, 60, 3)
        } else if rest.starts_with('m') {
            (2, 60, 1)
        } else if rest.starts_with("sec") {
            (3, 1, 3)
        } else if rest.starts_with('s') {
            (3, 1, 1)
        } else {
            return None;
        };
        if r <= rank {
            return None;
        }
        rank = r;
        total = total.checked_add(n.checked_mul(mult)?)?;
        any = true;
        i += len;
    }
    if any {
        total.checked_mul(1000)
    } else {
        None
    }
}

pub fn start(state: &mut State, ms: f64, label: &str, now_ms: i64) -> Res {
    if !ms.is_finite() || ms < MIN_MS as f64 || ms > MAX_MS as f64 {
        return Res::err("ms out of range (1000..86400000)");
    }
    if state.timers.len() >= MAX_TIMERS {
        return Res::err("too many timers");
    }
    let id = format!("t{}", state.next_id);
    state.next_id += 1;
    let total = (ms + 0.5).floor() as i64;
    let l = clip_label(label);
    state.timers.push(Timer {
        id: id.clone(),
        label: if l.is_empty() { "Timer".to_string() } else { l },
        ends_at_ms: now_ms + total,
        paused_remaining_ms: None,
        total_ms: total,
        done: false,
    });
    Res::ok(&id)
}

pub fn pause(state: &mut State, id: &str, now_ms: i64) -> Res {
    let Some(t) = state.timers.iter_mut().find(|t| t.id == id) else { return Res::err("unknown timer") };
    if t.done || t.paused_remaining_ms.is_some() {
        return Res::err("not running");
    }
    t.paused_remaining_ms = Some((t.ends_at_ms - now_ms).max(0));
    t.ends_at_ms = 0;
    Res::ok(id)
}

pub fn resume(state: &mut State, id: &str, now_ms: i64) -> Res {
    let Some(t) = state.timers.iter_mut().find(|t| t.id == id) else { return Res::err("unknown timer") };
    let Some(rem) = t.paused_remaining_ms else { return Res::err("not paused") };
    t.ends_at_ms = now_ms + rem;
    t.paused_remaining_ms = None;
    Res::ok(id)
}

pub fn cancel(state: &mut State, id: &str) -> Res {
    match state.timers.iter().position(|t| t.id == id) {
        Some(i) => {
            state.timers.remove(i);
            Res::ok(id)
        }
        None => Res::err("unknown timer"),
    }
}

/// Marks finished timers done and drops done ones after DONE_KEEP_MS. Returns true when anything changed.
pub fn tick(state: &mut State, now_ms: i64) -> bool {
    let mut changed = false;
    for t in &mut state.timers {
        if !t.done && t.paused_remaining_ms.is_none() && t.ends_at_ms <= now_ms {
            t.done = true;
            changed = true;
        }
    }
    let before = state.timers.len();
    state.timers.retain(|t| !(t.done && now_ms - t.ends_at_ms > DONE_KEEP_MS));
    changed || state.timers.len() != before
}

/// Milliseconds until tick() would change something, or None when nothing is pending.
pub fn next_wake(state: &State, now_ms: i64) -> Option<i64> {
    state
        .timers
        .iter()
        .filter(|t| t.paused_remaining_ms.is_none())
        .map(|t| {
            let at = if t.done { t.ends_at_ms + DONE_KEEP_MS + 1 } else { t.ends_at_ms };
            (at - now_ms).max(0)
        })
        .min()
}

/// View shape: done timers first, then running by end time, then paused by remaining time.
pub fn timers_view(state: &State) -> Vec<Timer> {
    let rank = |t: &Timer| if t.done { 0 } else if t.paused_remaining_ms.is_none() { 1 } else { 2 };
    let key = |t: &Timer| match (t.done, t.paused_remaining_ms) {
        (false, Some(p)) => p,
        _ => t.ends_at_ms,
    };
    let mut v = state.timers.clone();
    v.sort_by(|a, b| rank(a).cmp(&rank(b)).then(key(a).cmp(&key(b)))); // stable, like Array.sort
    v
}

/// "t123" -> 123 (`^t(\d{1,9})$`).
pub fn timer_id_number(id: &str) -> Option<i64> {
    let d = id.strip_prefix('t')?;
    if d.is_empty() || d.len() > 9 || !d.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    d.parse().ok()
}

/// Text -> state. Anything invalid is dropped; timers that ended long ago are not revived.
pub fn restore(text: &str, now_ms: i64) -> State {
    let mut state = State::default();
    let Ok(raw) = serde_json::from_str::<Value>(text) else { return state };
    let Some(list) = raw.as_object().and_then(|o| o.get("timers")).and_then(Value::as_array) else { return state };
    let mut max_id = 0;
    for t in list.iter().take(MAX_TIMERS) {
        let g = |k: &str| t.as_object().and_then(|o| o.get(k));
        let id_str = match g("id") {
            Some(Value::String(s)) => s.clone(),
            other => js_string(other),
        };
        let Some(n) = timer_id_number(&id_str) else { continue };
        let total = js_number(g("totalMs"));
        if !(total >= MIN_MS as f64 && total <= MAX_MS as f64) || state.timers.iter().any(|x| x.id == id_str) {
            continue;
        }
        let paused = match g("pausedRemainingMs") {
            None | Some(Value::Null) => None,
            other => Some(js_number(other)),
        };
        let ends = js_number(g("endsAtMs"));
        if let Some(p) = paused {
            if !(p >= 0.0 && p <= MAX_MS as f64) {
                continue;
            }
        } else {
            if !(ends.is_finite() && ends > 0.0) {
                continue;
            }
            if now_ms as f64 - ends > RESTORE_LATE_MS as f64 {
                continue;
            }
        }
        max_id = max_id.max(n);
        let label = clip_label(&js_string(g("label")));
        state.timers.push(Timer {
            id: id_str,
            label: if label.is_empty() { "Timer".to_string() } else { label },
            ends_at_ms: if paused.is_none() { ends.floor() as i64 } else { 0 },
            paused_remaining_ms: paused.map(|p| p.floor() as i64),
            total_ms: total.floor() as i64,
            done: false,
        });
    }
    let n = js_number(raw.as_object().and_then(|o| o.get("nextId")));
    let n = if n.is_finite() && n != 0.0 { n } else { 1.0 };
    state.next_id = (max_id + 1).max(n.min(1e9) as i64);
    tick(&mut state, now_ms);
    state
}

#[derive(Serialize)]
struct Persist<'a> {
    v: u32,
    #[serde(rename = "nextId")]
    next_id: i64,
    timers: &'a [Timer],
}

pub fn serialize(state: &State) -> String {
    serde_json::to_string(&Persist { v: 1, next_id: state.next_id, timers: &state.timers }).unwrap_or_else(|_| "{}".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    const NOW: i64 = 1_800_000_000_000;

    #[test]
    fn parse_duration_cases() {
        for (k, v) in [("10m", 600e3), ("90s", 90e3), ("1h30m", 5400e3), ("1h", 3600e3), ("45", 2700e3), ("2:30", 150e3), ("1.5", 90e3), ("5 min", 300e3), ("1h 30m", 5400e3), ("2 SEC", 2e3)] {
            assert_eq!(parse_duration(k), Some(v as i64), "{k}");
        }
        for bad in ["", "abc", "10x", "-5m", "5ms", "30s 1m", "1m1m", "2:75", "1234:00", "h"] {
            assert_eq!(parse_duration(bad), None, "{bad}");
        }
    }

    #[test]
    fn start_pause_resume_finish_drop() {
        let mut s = State::default();
        assert!(!start(&mut s, 500.0, "x", NOW).ok);
        assert!(!start(&mut s, (MAX_MS + 1) as f64, "x", NOW).ok);
        let id = start(&mut s, 60e3, "tea\n", NOW).id.unwrap();
        assert_eq!(id, "t1");
        assert_eq!(s.timers[0].label, "tea");
        assert_eq!(next_wake(&s, NOW), Some(60_000));
        assert!(pause(&mut s, &id, NOW + 20_000).ok);
        assert_eq!(s.timers[0].paused_remaining_ms, Some(40_000));
        assert_eq!(next_wake(&s, NOW + 99_000), None, "paused: nothing pending");
        assert!(!pause(&mut s, &id, NOW).ok);
        assert!(resume(&mut s, &id, NOW + 100_000).ok);
        assert_eq!(s.timers[0].ends_at_ms, NOW + 140_000);
        assert!(!tick(&mut s, NOW + 139_000));
        assert!(tick(&mut s, NOW + 140_000));
        assert!(timers_view(&s)[0].done);
        assert!(tick(&mut s, NOW + 140_000 + DONE_KEEP_MS + 1));
        assert!(s.timers.is_empty());
        assert!(!cancel(&mut s, "t1").ok);
    }

    #[test]
    fn view_order_and_limit() {
        let mut s = State::default();
        start(&mut s, 300e3, "late", NOW);
        start(&mut s, 100e3, "soon", NOW);
        let p = start(&mut s, 50e3, "paused", NOW).id.unwrap();
        pause(&mut s, &p, NOW);
        let labels: Vec<_> = timers_view(&s).into_iter().map(|t| t.label).collect();
        assert_eq!(labels, ["soon", "late", "paused"]);
        for _ in 0..40 {
            start(&mut s, 1e5, "n", NOW);
        }
        assert_eq!(s.timers.len(), MAX_TIMERS);
    }

    #[test]
    fn persistence_round_trip_and_late_timers() {
        let mut s = State::default();
        start(&mut s, 600e3, "tea", NOW);
        let p = start(&mut s, 300e3, "p", NOW).id.unwrap();
        pause(&mut s, &p, NOW + 1000);
        let mut r = restore(&serialize(&s), NOW + 5000);
        assert_eq!(timers_view(&r), timers_view(&s));
        assert_eq!(start(&mut r, 5000.0, "new", NOW).id.unwrap(), "t3");
        let late = restore(&serialize(&s), NOW + 10 * 60_000 + RESTORE_LATE_MS + 5000);
        assert_eq!(late.timers.iter().map(|t| t.label.as_str()).collect::<Vec<_>>(), ["p"], "ended long ago: dropped");
        let just = restore(&serialize(&s), NOW + 600_000 + 2000);
        assert!(just.timers.iter().find(|t| t.label == "tea").unwrap().done, "just ended: shows as done");
        assert!(restore("garbage", NOW).timers.is_empty());
        assert!(restore(r#"{"timers":[{"id":"evil","totalMs":1},{"id":"t1","totalMs":5000,"endsAtMs":"x"}]}"#, NOW).timers.is_empty());
    }

    #[test]
    fn serialized_format_matches_the_gjs_helper() {
        let mut s = State::default();
        start(&mut s, 60e3, "tea", NOW);
        assert_eq!(
            serialize(&s),
            format!(r#"{{"v":1,"nextId":2,"timers":[{{"id":"t1","label":"tea","endsAtMs":{},"pausedRemainingMs":null,"totalMs":60000,"done":false}}]}}"#, NOW + 60_000)
        );
    }

    #[test]
    fn restore_keeps_next_id_above_stored_value() {
        let r = restore(r#"{"v":1,"nextId":50,"timers":[]}"#, NOW);
        assert_eq!(r.next_id, 50);
    }
}
