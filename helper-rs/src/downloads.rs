//! Pure download tracking (port of lib-downloads.js): which partial files are active, how fast they grow.
use crate::util::{blank_controls, slice_utf16};
use serde::Serialize;
use std::collections::HashMap;

pub const ACTIVE_WINDOW_MS: i64 = 20_000;
pub const MAX_NAME: usize = 200;

fn strip_partial(name: &str) -> Option<&str> {
    name.strip_suffix(".part").or_else(|| name.strip_suffix(".crdownload"))
}

/// `*.part` / `*.crdownload`, except Chrome's own temp files.
pub fn is_partial(name: &str) -> bool {
    strip_partial(name).is_some() && !name.starts_with(".com.google.Chrome.")
}

pub fn clean_name(name: &str) -> String {
    slice_utf16(&blank_controls(strip_partial(name).unwrap_or(name)), MAX_NAME)
}

#[derive(Debug, Clone)]
pub struct FileInfo {
    pub name: String,
    pub bytes: i64,
    pub mtime_ms: i64,
}

#[derive(Debug, Clone, Copy, Default)]
struct Seen {
    bytes: i64,
    at_ms: i64,
    rate: f64,
}

#[derive(Debug, Default)]
pub struct DownState {
    files: HashMap<String, Seen>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Download {
    pub name: String,
    pub bytes: i64,
    pub rate: i64,
    pub active: u32,
}

/// One directory scan. The featured file is the one that changed last (the first on a tie, like the GJS code).
pub fn step_downloads(state: &mut DownState, files: &[FileInfo], now_ms: i64) -> Option<Download> {
    let mut next: HashMap<String, Seen> = HashMap::new();
    let mut best: Option<(&FileInfo, f64)> = None;
    let mut active = 0u32;
    for f in files {
        if !is_partial(&f.name) || f.bytes < 0 {
            continue;
        }
        let old = state.files.get(&f.name);
        let mut rate = 0.0;
        if let Some(o) = old {
            if now_ms > o.at_ms {
                let inst = ((f.bytes - o.bytes) as f64 / ((now_ms - o.at_ms) as f64 / 1000.0)).max(0.0);
                rate = if o.rate != 0.0 { o.rate * 0.5 + inst * 0.5 } else { inst };
            }
        }
        next.insert(f.name.clone(), Seen { bytes: f.bytes, at_ms: now_ms, rate });
        let growing = old.is_some_and(|o| f.bytes > o.bytes);
        if growing || now_ms - f.mtime_ms <= ACTIVE_WINDOW_MS {
            active += 1;
            if best.is_none_or(|(b, _)| f.mtime_ms > b.mtime_ms) {
                best = Some((f, rate));
            }
        }
    }
    state.files = next;
    best.map(|(f, rate)| Download { name: clean_name(&f.name), bytes: f.bytes, rate: (rate + 0.5).floor() as i64, active })
}

#[cfg(test)]
mod tests {
    use super::*;
    const NOW: i64 = 1_800_000_000_000;
    fn f(name: &str, bytes: i64, mtime_ms: i64) -> FileInfo {
        FileInfo { name: name.into(), bytes, mtime_ms }
    }

    #[test]
    fn partial_names_rate_active_window() {
        assert!(is_partial("a.crdownload"));
        assert!(is_partial("a.part"));
        assert!(!is_partial("a.zip"));
        assert!(!is_partial(".com.google.Chrome.abc.part"));
        assert_eq!(clean_name("movie.mkv.part"), "movie.mkv");
        let mut s = DownState::default();
        let d = step_downloads(&mut s, &[f("a.zip.part", 1000, NOW), f("b.txt", 5, NOW)], NOW);
        assert_eq!(d, Some(Download { name: "a.zip".into(), bytes: 1000, rate: 0, active: 1 }));
        let d = step_downloads(&mut s, &[f("a.zip.part", 3000, NOW + 1000)], NOW + 1000).unwrap();
        assert_eq!(d.bytes, 3000);
        assert_eq!(d.rate, 2000);
        assert_eq!(step_downloads(&mut s, &[f("a.zip.part", 3000, NOW + 1000)], NOW + 60_000), None, "stalled file is not active");
        assert_eq!(step_downloads(&mut s, &[], NOW + 61_000), None);
    }

    #[test]
    fn two_files_the_one_changed_last_is_featured_and_active_counts_both() {
        let mut s = DownState::default();
        let d = step_downloads(&mut s, &[f("a.part", 1, NOW - 5000), f("b.crdownload", 2, NOW - 1000)], NOW).unwrap();
        assert_eq!(d.name, "b");
        assert_eq!(d.active, 2);
    }

    #[test]
    fn control_characters_in_names_become_spaces() {
        assert_eq!(clean_name("a\nb.part"), "a b");
    }
}
