//! GNOME Island helper service. Session bus name dev.island.Helper, object /dev/island/Helper.
//! Reads: /proc, ~/.claude/usage/latest.json, ~/Downloads (names and sizes), $XDG_RUNTIME_DIR/island/.
//! Writes only $XDG_RUNTIME_DIR/island/. No network, never kills anything.
//! `island-helper ctl ...` is the command-line client.
mod claude;
mod command;
mod ctl;
mod downloads;
mod hub;
mod sources;
mod timers;
mod usage;
mod util;
mod view;
mod watch;

use hub::{Hub, Paths};
use std::os::unix::fs::{DirBuilderExt, MetadataExt};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::signal::unix::{signal, SignalKind};

const BUS_NAME: &str = "dev.island.Helper";
const OBJ_PATH: &str = "/dev/island/Helper";

struct Iface {
    hub: Arc<Hub>,
}

#[zbus::interface(name = "dev.island.Helper")]
impl Iface {
    async fn get_view(&self) -> String {
        self.hub.view_text()
    }

    async fn command(&self, json: String) -> String {
        self.hub.command(&json)
    }

    #[zbus(signal)]
    async fn view_changed(emitter: &zbus::object_server::SignalEmitter<'_>, view: &str) -> zbus::Result<()>;
}

fn env(k: &str) -> Option<String> {
    std::env::var(k).ok().filter(|v| !v.is_empty())
}

fn ensure_dir(p: &Path) {
    let _ = std::fs::DirBuilder::new().recursive(true).mode(0o700).create(p);
}

fn runtime_dir() -> Option<PathBuf> {
    env("XDG_RUNTIME_DIR").map(PathBuf::from).or_else(|| std::fs::metadata("/proc/self").ok().map(|m| PathBuf::from(format!("/run/user/{}", m.uid()))))
}

fn make_paths() -> Option<Paths> {
    let rt = runtime_dir()?.join("island");
    let home = env("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/"));
    Some(Paths {
        events: rt.join("claude"),
        timers: rt.join("timers.json"),
        usage: env("ISLAND_USAGE_FILE").map(PathBuf::from).unwrap_or_else(|| home.join(".claude/usage/latest.json")),
        downloads: env("ISLAND_DOWNLOADS_DIR").map(PathBuf::from).unwrap_or_else(|| home.join("Downloads")),
        proc: PathBuf::from("/proc"),
        // test mode only (ISLAND_TEST_MODE=1): scan another folder than /proc for sessions, so a test sees only its own fakes
        proc_scan: (env("ISLAND_TEST_MODE").as_deref() == Some("1")).then(|| env("ISLAND_PROC_ROOT")).flatten().map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/proc")),
    })
}

/// change -> recompute (coalesced 10 ms) -> throttle (250 ms) -> signal
async fn emit_task(hub: Arc<Hub>, conn: zbus::Connection) {
    loop {
        hub.changed.notified().await;
        tokio::time::sleep(Duration::from_millis(10)).await;
        loop {
            match hub.emit_decision() {
                Ok(None) => break,
                Ok(Some(text)) => {
                    if let Err(e) = conn.emit_signal(None::<&str>, OBJ_PATH, "dev.island.Helper", "ViewChanged", &(text.as_str(),)).await {
                        eprintln!("[island-helper] emit failed {e}");
                    }
                    break;
                }
                Err(wait) => tokio::time::sleep(wait).await,
            }
        }
    }
}

async fn serve() -> i32 {
    let Some(paths) = make_paths() else {
        eprintln!("[island-helper] no XDG_RUNTIME_DIR");
        return 1;
    };
    if let Some(rt) = paths.timers.parent() {
        ensure_dir(rt);
    }
    ensure_dir(&paths.events);
    let hub = Arc::new(Hub::new(paths));
    let built = zbus::connection::Builder::session()
        .and_then(|b| b.serve_at(OBJ_PATH, Iface { hub: hub.clone() }))
        .and_then(|b| b.name(BUS_NAME))
        // zbus defaults to AllowReplacement | ReplaceExisting: a second helper would steal the name. The GJS helper used DO_NOT_QUEUE only.
        .map(|b| b.allow_name_replacements(false).replace_existing_names(false));
    let conn = match built {
        Ok(b) => b.build().await,
        Err(e) => Err(e),
    };
    let conn = match conn {
        Ok(c) => c,
        Err(e) => {
            eprintln!("[island-helper] could not own {BUS_NAME} (already running, or no session bus): {e}");
            return 1;
        }
    };
    let (Ok(mut term), Ok(mut int)) = (signal(SignalKind::terminate()), signal(SignalKind::interrupt())) else {
        eprintln!("[island-helper] cannot install signal handlers");
        return 1;
    };
    // sources start once the name is ours
    let tasks = [
        tokio::spawn(sources::claude_task(hub.clone())),
        tokio::spawn(sources::usage_task(hub.clone())),
        tokio::spawn(sources::downloads_task(hub.clone())),
        tokio::spawn(sources::timers_task(hub.clone())),
        tokio::spawn(emit_task(hub.clone(), conn.clone())),
    ];
    hub.notify_changed();
    tokio::select! {
        _ = term.recv() => {}
        _ = int.recv() => {}
    }
    for t in &tasks {
        t.abort();
    }
    drop(conn);
    0
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let rt = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
        Ok(rt) => rt,
        Err(e) => {
            eprintln!("[island-helper] cannot start the runtime: {e}");
            std::process::exit(1);
        }
    };
    let code = if args.first().map(String::as_str) == Some("ctl") { rt.block_on(ctl::run(&args[1..])) } else { rt.block_on(serve()) };
    std::process::exit(code);
}
