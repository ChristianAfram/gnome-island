//! The helper view JSON (contract: {v:1, claude:{...}, timers:[...], downloads}) and the signal throttle. Field order matches JSON.stringify of the GJS helper.
use crate::claude::{needs_list, project_of, Need};
use crate::downloads::Download;
use crate::timers::{timers_view, State as TimerState, Timer};
use crate::usage::UsageView;
use crate::util::{ser_opt_num};
use serde::Serialize;
use std::collections::HashMap;

pub const VIEW_VERSION: u32 = 1;

#[derive(Serialize)]
struct NeedView<'a> {
    #[serde(rename = "sessionId")]
    session_id: &'a str,
    message: &'a str,
    project: String,
    pid: u32,
    #[serde(rename = "sinceMs")]
    since_ms: i64,
}

#[derive(Serialize)]
struct ClaudeView<'a> {
    running: u32,
    needs: Vec<NeedView<'a>>,
    #[serde(rename = "usage5h", serialize_with = "ser_opt_num")]
    usage_5h: Option<f64>,
    #[serde(rename = "usageWeek", serialize_with = "ser_opt_num")]
    usage_week: Option<f64>,
    #[serde(rename = "resetAt5h")]
    reset_at_5h: Option<i64>,
    #[serde(rename = "resetAtWeek")]
    reset_at_week: Option<i64>,
}

#[derive(Serialize)]
struct View<'a> {
    v: u32,
    claude: ClaudeView<'a>,
    timers: Vec<Timer>,
    downloads: Option<&'a Download>,
}

pub fn build_view_text(running: u32, needs: &HashMap<String, Need>, usage: &UsageView, timers: &TimerState, download: Option<&Download>) -> String {
    let list = needs_list(needs);
    let mut tv = timers_view(timers);
    tv.truncate(20);
    let view = View {
        v: VIEW_VERSION,
        claude: ClaudeView {
            running: running.min(999),
            needs: list
                .iter()
                .take(20)
                .map(|n| NeedView { session_id: &n.session_id, message: &n.message, project: project_of(&n.cwd), pid: n.pid, since_ms: n.ts })
                .collect(),
            usage_5h: usage.usage5h,
            usage_week: usage.usage_week,
            reset_at_5h: usage.reset_at_5h,
            reset_at_week: usage.reset_at_week,
        },
        timers: tv,
        downloads: download,
    };
    serde_json::to_string(&view).unwrap_or_else(|_| "{}".to_string())
}

#[derive(Debug, PartialEq)]
pub enum Throttle {
    /// Nothing to send.
    Skip,
    Emit,
    /// Try again after this many ms.
    Wait(f64),
}

/// Emit gate: at most one emission per min_interval_ms, only when the text changed.
pub fn throttle_decision(last_text: &str, next_text: &str, last_emit_ms: f64, now_ms: f64, min_interval_ms: f64) -> Throttle {
    if next_text == last_text {
        return Throttle::Skip;
    }
    let since = now_ms - last_emit_ms;
    if since >= min_interval_ms {
        Throttle::Emit
    } else {
        Throttle::Wait(min_interval_ms - since)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::timers;

    #[test]
    fn shape_and_key_order() {
        let t = build_view_text(2, &HashMap::new(), &UsageView { usage5h: Some(1.0), usage_week: Some(2.5), reset_at_5h: Some(3), reset_at_week: Some(4) }, &TimerState::default(), None);
        assert_eq!(t, r#"{"v":1,"claude":{"running":2,"needs":[],"usage5h":1,"usageWeek":2.5,"resetAt5h":3,"resetAtWeek":4},"timers":[],"downloads":null}"#);
    }

    #[test]
    fn full_view_with_need_timer_and_download() {
        let mut needs = HashMap::new();
        needs.insert("s1".to_string(), Need { session_id: "s1".into(), message: "m".into(), cwd: "/a/proj".into(), pid: 7, ts: 5 });
        let mut ts = TimerState::default();
        timers::start(&mut ts, 5000.0, "tea", 1000);
        let d = Download { name: "x.mkv".into(), bytes: 10, rate: 2, active: 1 };
        let t = build_view_text(1000, &needs, &UsageView::default(), &ts, Some(&d));
        assert_eq!(
            t,
            r#"{"v":1,"claude":{"running":999,"needs":[{"sessionId":"s1","message":"m","project":"proj","pid":7,"sinceMs":5}],"usage5h":null,"usageWeek":null,"resetAt5h":null,"resetAtWeek":null},"timers":[{"id":"t1","label":"tea","endsAtMs":6000,"pausedRemainingMs":null,"totalMs":5000,"done":false}],"downloads":{"name":"x.mkv","bytes":10,"rate":2,"active":1}}"#
        );
    }

    #[test]
    fn throttle() {
        assert_eq!(throttle_decision("a", "a", 0.0, 1000.0, 250.0), Throttle::Skip);
        assert_eq!(throttle_decision("a", "b", 0.0, 1000.0, 250.0), Throttle::Emit);
        assert_eq!(throttle_decision("a", "b", 900.0, 1000.0, 250.0), Throttle::Wait(150.0));
    }
}
