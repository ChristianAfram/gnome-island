//! Pure usage logic (port of lib-usage.js): parse ~/.claude/usage/latest.json and build the view part.
use crate::util::str_to_number;
use serde_json::Value;

pub const STALE_AFTER_SEC: f64 = 15.0 * 60.0;

/// Parsed file. `five`/`week` are percent (one decimal), reset times are epoch ms.
#[derive(Debug, Clone, PartialEq)]
pub struct Usage {
    pub ok: bool,
    pub stale: bool,
    pub five: Option<f64>,
    pub week: Option<f64>,
    pub reset_five_ms: Option<i64>,
    pub reset_week_ms: Option<i64>,
}

/// The usage fields of the helper view; all None when the file is missing, broken or stale.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct UsageView {
    pub usage5h: Option<f64>,
    pub usage_week: Option<f64>,
    pub reset_at_5h: Option<i64>,
    pub reset_at_week: Option<i64>,
}

fn as_number(v: Option<&Value>) -> Option<f64> {
    match v {
        None | Some(Value::Null) | Some(Value::Bool(_)) => None,
        Some(Value::String(s)) if s.trim().is_empty() => Some(0.0), // JS: Number("") is 0, but pct('') is null: handled by callers
        Some(Value::Number(n)) => n.as_f64().filter(|x| x.is_finite()),
        Some(Value::String(s)) => {
            let n = str_to_number(s);
            n.is_finite().then_some(n)
        }
        Some(_) => None,
    }
}

pub fn pct(v: Option<&Value>) -> Option<f64> {
    if let Some(Value::String(s)) = v {
        if s.is_empty() {
            return None; // JS: value === '' is null; a string of only blanks becomes 0
        }
    }
    let n = as_number(v)?;
    Some((n.clamp(0.0, 100.0) * 10.0 + 0.5).floor() / 10.0)
}

pub fn epoch_sec(v: Option<&Value>) -> Option<i64> {
    if let Some(Value::String(s)) = v {
        if s.is_empty() {
            return None;
        }
    }
    let n = as_number(v)?;
    (n > 0.0 && n < 4e10).then(|| n.floor() as i64)
}

pub fn parse_usage(text: &str, now_sec: i64) -> Usage {
    let empty = Usage { ok: false, stale: false, five: None, week: None, reset_five_ms: None, reset_week_ms: None };
    let Ok(raw) = serde_json::from_str::<Value>(text) else { return empty };
    let Some(o) = raw.as_object() else { return empty };
    let at = epoch_sec(o.get("at"));
    let five = pct(o.get("five_hour_pct"));
    let week = pct(o.get("seven_day_pct"));
    let r5 = epoch_sec(o.get("five_hour_resets_at"));
    let rw = epoch_sec(o.get("seven_day_resets_at"));
    Usage {
        ok: five.is_some() || week.is_some(),
        stale: at.is_none_or(|a| (now_sec - a) as f64 > STALE_AFTER_SEC),
        five,
        week,
        reset_five_ms: r5.map(|s| s * 1000),
        reset_week_ms: rw.map(|s| s * 1000),
    }
}

pub fn usage_view(u: &Usage) -> UsageView {
    if !(u.ok && !u.stale) {
        return UsageView::default();
    }
    UsageView { usage5h: u.five, usage_week: u.week, reset_at_5h: u.reset_five_ms, reset_at_week: u.reset_week_ms }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_the_real_file_format_incl_string_numbers() {
        let u = parse_usage(r#"{"at":1796568861,"five_hour_pct":9.0,"five_hour_resets_at":"1796584199","seven_day_pct":"47.0","seven_day_resets_at":"1796993999"}"#, 1796568900);
        assert_eq!(u, Usage { ok: true, stale: false, five: Some(9.0), week: Some(47.0), reset_five_ms: Some(1796584199000), reset_week_ms: Some(1796993999000) });
        assert_eq!(usage_view(&u), UsageView { usage5h: Some(9.0), usage_week: Some(47.0), reset_at_5h: Some(1796584199000), reset_at_week: Some(1796993999000) });
    }

    #[test]
    fn stale_or_broken_shows_nothing_and_values_clamp() {
        let stale = parse_usage(r#"{"at":1,"five_hour_pct":50}"#, 1_000_000_000);
        assert!(stale.stale);
        assert_eq!(usage_view(&stale), UsageView::default());
        assert!(!parse_usage("garbage", 5).ok);
        assert!(!parse_usage("[1,2]", 5).ok);
        assert_eq!(parse_usage(r#"{"at":5,"five_hour_pct":250,"seven_day_pct":-3}"#, 6).five, Some(100.0));
        assert_eq!(parse_usage(r#"{"at":5,"five_hour_pct":250,"seven_day_pct":-3}"#, 6).week, Some(0.0));
        // exactly 15 minutes old is still fresh, one second more is stale
        assert!(!parse_usage(r#"{"at":100,"five_hour_pct":1}"#, 1000).stale);
        assert!(parse_usage(r#"{"at":100,"five_hour_pct":1}"#, 1001).stale);
        // no "at" at all counts as stale
        assert!(parse_usage(r#"{"five_hour_pct":1}"#, 1001).stale);
    }

    #[test]
    fn pct_rounds_to_one_decimal_and_rejects_non_numbers() {
        assert_eq!(pct(Some(&serde_json::json!(12.34))), Some(12.3));
        assert_eq!(pct(Some(&serde_json::json!("12.56"))), Some(12.6));
        assert_eq!(pct(Some(&serde_json::json!(true))), None);
        assert_eq!(pct(Some(&serde_json::json!(null))), None);
        assert_eq!(pct(Some(&serde_json::json!(""))), None);
        assert_eq!(pct(Some(&serde_json::json!("abc"))), None);
        assert_eq!(epoch_sec(Some(&serde_json::json!(5e10))), None);
        assert_eq!(epoch_sec(Some(&serde_json::json!(0))), None);
    }
}
