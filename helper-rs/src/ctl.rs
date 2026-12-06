//! `island-helper ctl ...`: talk to the helper from a terminal (replaces island-ctl.js).
use crate::timers::parse_duration;
use serde_json::{json, Value};
use std::time::Duration;

const USAGE: &str = "usage: island-helper ctl timer <duration> [label] | timer list | timer cancel|pause|resume <id> | view";

async fn call(conn: &zbus::Connection, method: &str, arg: Option<&str>) -> Result<String, String> {
    let fut = async {
        let msg = match arg {
            Some(a) => conn.call_method(Some("dev.island.Helper"), "/dev/island/Helper", Some("dev.island.Helper"), method, &(a,)).await,
            None => conn.call_method(Some("dev.island.Helper"), "/dev/island/Helper", Some("dev.island.Helper"), method, &()).await,
        }
        .map_err(|e| e.to_string())?;
        msg.body().deserialize::<String>().map_err(|e| e.to_string())
    };
    match tokio::time::timeout(Duration::from_millis(3000), fut).await {
        Ok(r) => r,
        Err(_) => Err("timeout".to_string()),
    }
}

pub fn fmt(ms: i64) -> String {
    let s = ((ms as f64 / 1000.0) + 0.5).floor().max(0.0) as i64;
    if s >= 3600 {
        format!("{}:{:02}:{:02}", s / 3600, (s / 60) % 60, s % 60)
    } else {
        format!("{}:{:02}", s / 60, s % 60)
    }
}

fn parse(text: &str) -> Result<Value, String> {
    serde_json::from_str(text).map_err(|e| format!("bad reply: {e}"))
}

async fn command(conn: &zbus::Connection, body: Value) -> Result<Value, String> {
    parse(&call(conn, "Command", Some(&body.to_string())).await?)
}

/// Returns the exit code.
pub async fn run(args: &[String]) -> i32 {
    match run_inner(args).await {
        Ok(code) => code,
        Err(e) => {
            eprintln!("island-helper ctl: {e} (is island-helper running?)");
            1
        }
    }
}

async fn run_inner(args: &[String]) -> Result<i32, String> {
    let cmd = args.first().map(String::as_str);
    if cmd == Some("view") {
        let conn = zbus::Connection::session().await.map_err(|e| e.to_string())?;
        println!("{}", call(&conn, "GetView", None).await?);
        return Ok(0);
    }
    let a = args.get(1).map(String::as_str);
    let (Some("timer"), Some(a)) = (cmd, a) else {
        eprintln!("{USAGE}");
        return Ok(2);
    };
    let rest = &args[2..];
    if a == "list" {
        let conn = zbus::Connection::session().await.map_err(|e| e.to_string())?;
        let view = parse(&call(&conn, "GetView", None).await?)?;
        let timers = view["timers"].as_array().cloned().unwrap_or_default();
        if timers.is_empty() {
            println!("no timers");
        }
        let now = crate::util::now_ms();
        for t in timers {
            let left = if t["done"].as_bool() == Some(true) {
                "done".to_string()
            } else if let Some(p) = t["pausedRemainingMs"].as_i64() {
                format!("paused {}", fmt(p))
            } else {
                fmt(t["endsAtMs"].as_i64().unwrap_or(0) - now)
            };
            println!("{}  {}  {}", t["id"].as_str().unwrap_or("?"), left, t["label"].as_str().unwrap_or(""));
        }
        return Ok(0);
    }
    if matches!(a, "cancel" | "pause" | "resume") {
        let Some(id) = rest.first() else {
            eprintln!("{USAGE}");
            return Ok(2);
        };
        let conn = zbus::Connection::session().await.map_err(|e| e.to_string())?;
        let res = command(&conn, json!({"cmd": format!("timer.{a}"), "id": id})).await?;
        if res["ok"].as_bool() == Some(true) {
            println!("{a} {id}: ok");
            return Ok(0);
        }
        println!("error: {}", res["error"].as_str().unwrap_or("?"));
        return Ok(1);
    }
    let Some(ms) = parse_duration(a) else {
        eprintln!("cannot read duration \"{a}\"");
        return Ok(2);
    };
    let conn = zbus::Connection::session().await.map_err(|e| e.to_string())?;
    let res = command(&conn, json!({"cmd": "timer.start", "ms": ms, "label": rest.join(" ")})).await?;
    if res["ok"].as_bool() == Some(true) {
        println!("started {} ({})", res["id"].as_str().unwrap_or("?"), fmt(ms));
        Ok(0)
    } else {
        println!("error: {}", res["error"].as_str().unwrap_or("?"));
        Ok(1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fmt_like_island_ctl() {
        assert_eq!(fmt(600_000), "10:00");
        assert_eq!(fmt(90_000), "1:30");
        assert_eq!(fmt(5_400_000), "1:30:00");
        assert_eq!(fmt(-5), "0:00");
        assert_eq!(fmt(499), "0:00");
        assert_eq!(fmt(500), "0:01");
    }
}
