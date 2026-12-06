//! Small helpers that mimic the JavaScript semantics the GJS helper relied on (Number(), String(), slice()).
use serde_json::Value;

/// JS `Number(v)` for a parsed JSON value (`None` = the key was missing = undefined). Non-numbers give NaN.
pub fn js_number(v: Option<&Value>) -> f64 {
    match v {
        None => f64::NAN,
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(s)) => str_to_number(s),
        Some(Value::Bool(b)) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        Some(Value::Null) => 0.0,
        Some(_) => f64::NAN,
    }
}

/// JS `Number("...")`: empty after trim is 0, anything unparsable is NaN, infinities count as NaN here (callers reject them anyway).
pub fn str_to_number(s: &str) -> f64 {
    let t = trim_js(s);
    if t.is_empty() {
        return 0.0;
    }
    match t.parse::<f64>() {
        Ok(n) if n.is_finite() => n,
        _ => f64::NAN,
    }
}

/// JS `String.prototype.trim` (white space plus the byte order mark).
pub fn trim_js(s: &str) -> &str {
    s.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
}

/// JS `String(v ?? '')` for the value types an event or command file can carry.
pub fn js_string(v: Option<&Value>) -> String {
    match v {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => match n.as_f64() {
            Some(f) if f.fract() == 0.0 && f.abs() < 1e21 => format!("{}", f as i128),
            Some(f) => format!("{f}"),
            None => String::new(),
        },
        Some(Value::Array(a)) => a.iter().map(|x| js_string(Some(x))).collect::<Vec<_>>().join(","),
        Some(Value::Object(_)) => "[object Object]".to_string(),
    }
}

/// Replaces C0 control characters and DEL with a space (JS: `/[\u0000-\u001f\u007f]/g`).
pub fn blank_controls(s: &str) -> String {
    s.chars().map(|c| if (c as u32) < 0x20 || c as u32 == 0x7f { ' ' } else { c }).collect()
}

/// JS `s.slice(0, n)` counted in UTF-16 units; a surrogate pair is never split (it is dropped whole).
pub fn slice_utf16(s: &str, n: usize) -> String {
    let mut units = 0;
    let mut out = String::new();
    for c in s.chars() {
        units += c.len_utf16();
        if units > n {
            break;
        }
        out.push(c);
    }
    out
}

/// `clip(v, n)` of lib-claude.js.
pub fn clip(v: Option<&Value>, n: usize) -> String {
    slice_utf16(&blank_controls(&js_string(v)), n)
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Serializes a number the way JSON.stringify does: whole numbers without ".0".
pub fn ser_num<S: serde::Serializer>(v: &f64, s: S) -> Result<S::Ok, S::Error> {
    if v.fract() == 0.0 && v.abs() < 1e15 {
        s.serialize_i64(*v as i64)
    } else {
        s.serialize_f64(*v)
    }
}

pub fn ser_opt_num<S: serde::Serializer>(v: &Option<f64>, s: S) -> Result<S::Ok, S::Error> {
    match v {
        Some(n) => ser_num(n, s),
        None => s.serialize_none(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn numbers_follow_js() {
        assert_eq!(js_number(Some(&json!("47.0"))), 47.0);
        assert_eq!(js_number(Some(&json!(" 12 "))), 12.0);
        assert_eq!(js_number(Some(&json!(""))), 0.0);
        assert!(js_number(Some(&json!("abc"))).is_nan());
        assert!(js_number(None).is_nan());
        assert_eq!(js_number(Some(&json!(null))), 0.0);
        assert!(js_number(Some(&json!({"a": 1}))).is_nan());
    }

    #[test]
    fn clip_blanks_controls_and_cuts() {
        assert_eq!(clip(Some(&json!("a\nb\u{7f}c")), 10), "a b c");
        assert_eq!(clip(Some(&json!("x".repeat(500))), 200).len(), 200);
        assert_eq!(clip(None, 5), "");
        assert_eq!(clip(Some(&json!(5)), 5), "5");
        // an emoji is two UTF-16 units and is never cut in half
        assert_eq!(slice_utf16("ab\u{1F600}", 3), "ab");
        assert_eq!(slice_utf16("ab\u{1F600}", 4), "ab\u{1F600}");
    }

    #[test]
    fn numbers_print_like_json_stringify() {
        #[derive(serde::Serialize)]
        struct S {
            #[serde(serialize_with = "ser_num")]
            a: f64,
            #[serde(serialize_with = "ser_num")]
            b: f64,
            #[serde(serialize_with = "ser_opt_num")]
            c: Option<f64>,
        }
        assert_eq!(serde_json::to_string(&S { a: 47.0, b: 12.5, c: None }).unwrap(), r#"{"a":47,"b":12.5,"c":null}"#);
    }
}
