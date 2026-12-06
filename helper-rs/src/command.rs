//! Validation of D-Bus Command(s) input (port of lib-command.js).
use crate::claude::valid_session_id;
use crate::timers::{timer_id_number, MAX_MS, MIN_MS};
use crate::util::{js_number, slice_utf16};
use serde_json::Value;

pub const MAX_COMMAND_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, PartialEq)]
pub enum Command {
    TimerStart { ms: f64, label: String },
    TimerPause(String),
    TimerResume(String),
    TimerCancel(String),
    ClaudeClear(String),
}

/// Text -> command, or the error text the GJS helper returned.
pub fn parse_command(text: &str) -> Result<Command, &'static str> {
    if text.len() > MAX_COMMAND_BYTES {
        return Err("too large");
    }
    let raw: Value = serde_json::from_str(text).map_err(|_| "bad json")?;
    let obj = raw.as_object().ok_or("missing cmd")?;
    let cmd = obj.get("cmd").and_then(Value::as_str).ok_or("missing cmd")?;
    let a = match obj.get("args") {
        Some(Value::Object(m)) => m,
        _ => obj,
    };
    let id = || match a.get("id") {
        Some(Value::String(s)) if timer_id_number(s).is_some() => Ok(s.clone()),
        _ => Err("bad id"),
    };
    match cmd {
        "timer.start" => {
            let ms = js_number(a.get("ms"));
            if !ms.is_finite() || ms < MIN_MS as f64 || ms > MAX_MS as f64 {
                return Err("ms out of range");
            }
            let label = match a.get("label") {
                None => String::new(),
                Some(Value::String(s)) => s.clone(),
                Some(_) => return Err("label must be text"),
            };
            Ok(Command::TimerStart { ms: (ms + 0.5).floor(), label: slice_utf16(&label, 200) })
        }
        "timer.pause" => id().map(Command::TimerPause),
        "timer.resume" => id().map(Command::TimerResume),
        "timer.cancel" => id().map(Command::TimerCancel),
        "claude.clear" => match a.get("sessionId") {
            Some(Value::String(s)) if valid_session_id(s) => Ok(Command::ClaudeClear(s.clone())),
            _ => Err("bad sessionId"),
        },
        _ => Err("unknown command"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn valid_commands() {
        assert_eq!(parse_command(r#"{"cmd":"timer.start","ms":600000,"label":"tea"}"#), Ok(Command::TimerStart { ms: 600000.0, label: "tea".into() }));
        assert_eq!(parse_command(r#"{"cmd":"timer.start","args":{"ms":5000}}"#), Ok(Command::TimerStart { ms: 5000.0, label: "".into() }));
        assert_eq!(parse_command(r#"{"cmd":"timer.cancel","id":"t12"}"#), Ok(Command::TimerCancel("t12".into())));
        assert!(parse_command(r#"{"cmd":"timer.pause","id":"t1"}"#).is_ok());
        assert!(parse_command(r#"{"cmd":"timer.resume","id":"t1"}"#).is_ok());
        assert_eq!(parse_command(r#"{"cmd":"claude.clear","sessionId":"abc-1"}"#), Ok(Command::ClaudeClear("abc-1".into())));
    }

    #[test]
    fn everything_else_is_refused() {
        let long = format!(r#"{{"cmd":"timer.start","ms":5000,"label":"{}"}}"#, "é".repeat(40000));
        let bad = [
            "", "x", "[]", "null", r#"{"cmd":5}"#, r#"{"cmd":"rm.all"}"#, r#"{"cmd":"timer.start","ms":10}"#, r#"{"cmd":"timer.start","ms":"abc"}"#,
            r#"{"cmd":"timer.start","ms":5000,"label":{"a":1}}"#, r#"{"cmd":"timer.start","ms":5000,"label":null}"#, r#"{"cmd":"timer.cancel","id":"../etc"}"#,
            r#"{"cmd":"timer.cancel"}"#, r#"{"cmd":"claude.clear","sessionId":"a/b"}"#, r#"{"cmd":"__proto__"}"#, r#"{"cmd":"timer.cancel","id":"t1234567890"}"#,
        ];
        for b in bad {
            assert!(parse_command(b).is_err(), "{b}");
        }
        assert!(parse_command(&" ".repeat(70000)).is_err());
        assert_eq!(parse_command(&long), Err("too large"), "bytes, not characters");
        let l = format!(r#"{{"cmd":"timer.start","ms":5000,"label":"{}"}}"#, "x".repeat(500));
        match parse_command(&l) {
            Ok(Command::TimerStart { label, .. }) => assert_eq!(label.len(), 200),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn error_texts_match_the_gjs_helper() {
        assert_eq!(parse_command("x"), Err("bad json"));
        assert_eq!(parse_command("[]"), Err("missing cmd"));
        assert_eq!(parse_command(r#"{"cmd":"timer.start","ms":1}"#), Err("ms out of range"));
        assert_eq!(parse_command(r#"{"cmd":"timer.cancel","id":"x"}"#), Err("bad id"));
        assert_eq!(parse_command(r#"{"cmd":"claude.clear"}"#), Err("bad sessionId"));
        assert_eq!(parse_command(r#"{"cmd":"zzz"}"#), Err("unknown command"));
    }
}
