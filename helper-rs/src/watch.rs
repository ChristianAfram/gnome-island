//! A small inotify wrapper: one directory, an async `next()` that never ends when the watch could not be made.
use futures_core::Stream;
use inotify::{Event, EventStream, Inotify, WatchMask};
use std::ffi::OsString;
use std::path::Path;
use std::pin::Pin;

pub struct Watcher {
    stream: Option<EventStream<Vec<u8>>>,
}

impl Watcher {
    /// Must be called inside the runtime. On failure it logs once and the watcher stays silent (the periodic polls cover for it).
    pub fn new(dir: &Path, mask: WatchMask) -> Watcher {
        let made = Inotify::init().and_then(|i| {
            i.watches().add(dir, mask)?;
            i.into_event_stream(vec![0u8; 4096])
        });
        match made {
            Ok(s) => Watcher { stream: Some(s) },
            Err(e) => {
                eprintln!("[island-helper] cannot watch {}: {e}", dir.display());
                Watcher { stream: None }
            }
        }
    }

    pub async fn next(&mut self) -> Event<OsString> {
        loop {
            if let Some(s) = self.stream.as_mut() {
                match std::future::poll_fn(|cx| Pin::new(&mut *s).poll_next(cx)).await {
                    Some(Ok(ev)) => return ev,
                    other => {
                        eprintln!("[island-helper] watch ended: {:?}", other.and_then(|r| r.err()));
                        self.stream = None;
                    }
                }
            }
            std::future::pending::<()>().await;
        }
    }
}
