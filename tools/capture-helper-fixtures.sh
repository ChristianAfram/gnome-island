#!/usr/bin/env bash
# Captures the RUST helper's real GetView output for each state into test/sources/fixtures/helper-views/*.json
# (the client / validator cross-test, test/sources/helper-cross.test.mjs, replays them).
# Runs the release binary on a PRIVATE session bus (dbus-run-session, GIO_USE_VFS=local) with a private 0700 runtime
# dir that is never under /run/user. Touches no live bus, no systemd, no ~/.claude, no ~/Downloads.
#   build first:  cargo build --release --manifest-path helper-rs/Cargo.toml
#   env:          ISLAND_CAPTURE_TMP  parent of the scratch dir (default $TMPDIR or /tmp)
# Each fixture is the helper's raw JSON (pretty-printed, key order kept). _meta.json holds the epoch ms at which each
# was taken: the test shifts the absolute times (endsAtMs, sinceMs, resetAt*) to its own clock.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
bin="${ISLAND_HELPER_BIN:-$here/helper-rs/target/release/island-helper}"
out="$here/test/sources/fixtures/helper-views"
hook="$here/extension/helper/island-hook.sh"

if [ ! -x "$bin" ]; then
	echo "capture: $bin missing, build it first (cargo build --release --manifest-path helper-rs/Cargo.toml)" >&2
	exit 1
fi

if [ -z "${ISLAND_CAPTURE_INNER:-}" ]; then
	base="${ISLAND_CAPTURE_TMP:-${TMPDIR:-/tmp}}"
	case "$base" in /run/user*) echo "capture: refusing a scratch dir under /run/user" >&2; exit 2;; esac
	rt="$(mktemp -d "$base/island-capture-XXXXXX")"
	chmod 0700 "$rt"
	trap 'rm -rf "$rt"' EXIT
	env -u DBUS_SESSION_BUS_ADDRESS ISLAND_CAPTURE_INNER=1 ISLAND_CAPTURE_RT="$rt" GIO_USE_VFS=local XDG_RUNTIME_DIR="$rt" \
		dbus-run-session -- bash "$0"
	exit $?
fi

rt="$ISLAND_CAPTURE_RT"
case "$XDG_RUNTIME_DIR" in /run/user*) echo "capture: XDG_RUNTIME_DIR must not be under /run/user" >&2; exit 2;; esac
case "${DBUS_SESSION_BUS_ADDRESS:-}" in *"$rt"*|/tmp/*|*unix:path=/tmp*|*unix:abstract=*|*/tmp/*) ;; *) echo "capture: not on a private bus" >&2; exit 2;; esac

work="$rt/work"
mkdir -p "$work/dl" "$work/bin" "$work/proc" "$out"
usage="$work/usage.json"
helper_pid=""
fake_pid=""
cleanup() {
	[ -n "$fake_pid" ] && kill "$fake_pid" 2>/dev/null || true
	[ -n "$helper_pid" ] && kill "$helper_pid" 2>/dev/null || true
}
trap cleanup EXIT

ISLAND_USAGE_FILE="$usage" ISLAND_DOWNLOADS_DIR="$work/dl" ISLAND_TEST_MODE=1 ISLAND_PROC_ROOT="$work/proc" "$bin" &
helper_pid=$!

view() { "$bin" ctl view; }
now_ms() { python3 -I -c 'import time;print(int(time.time()*1000))'; }
# jq-free JSON probes: expression over v (the view)
probe() { python3 -I -c 'import json,sys;v=json.loads(sys.stdin.read());sys.exit(0 if (eval(sys.argv[1])) else 1)' "$1"; }
wait_for() { # wait_for <expr> [seconds]
	local n=$(( ${2:-8} * 20 ))
	while [ $n -gt 0 ]; do
		if view 2>/dev/null | probe "$1" 2>/dev/null; then return 0; fi
		sleep 0.05; n=$((n - 1))
	done
	echo "capture: timed out waiting for: $1" >&2
	return 1
}
meta="$work/meta.txt"; : > "$meta"
save() { # save <name>
	local t; t="$(now_ms)"
	view | python3 -I -c 'import json,sys;json.dump(json.loads(sys.stdin.read()),sys.stdout,indent=1,ensure_ascii=False);print()' > "$out/$1.json"
	echo "$1 $t" >> "$meta"
	echo "capture: saved $1.json"
}
timer_id() { view | python3 -I -c 'import json,sys;v=json.loads(sys.stdin.read());print([t["id"] for t in v["timers"] if t["label"]==sys.argv[1]][0])' "$1"; }

wait_for 'v["v"]==1' 10
save idle

# a running Claude session: a copy of sleep named claude, linked into the private proc folder
cp /usr/bin/sleep "$work/bin/claude"
"$work/bin/claude" 300 &
fake_pid=$!
ln -s "/proc/$fake_pid" "$work/proc/$fake_pid"
wait_for 'v["claude"]["running"]==1' 10
save claude-running

# needs-you through the real hook script
needs='{"session_id":"capture-session-1","transcript_path":"/x/y.jsonl","cwd":"/home/u/Projects/island","hook_event_name":"Notification","message":"Claude needs your permission to use Bash","notification_type":"permission_prompt"}'
printf '%s' "$needs" | sh "$hook" >/dev/null
wait_for 'len(v["claude"]["needs"])==1' 5
save needs-you
printf '%s' '{"session_id":"capture-session-1","cwd":"/x","hook_event_name":"Stop"}' | sh "$hook" >/dev/null
wait_for 'len(v["claude"]["needs"])==0' 5

# timers
"$bin" ctl timer 10m tea >/dev/null
tea="$(timer_id tea)"
wait_for 'len(v["timers"])==1' 3
save timer-running
"$bin" ctl timer 2m eggs >/dev/null
eggs="$(timer_id eggs)"
"$bin" ctl timer pause "$eggs" >/dev/null
wait_for 'any(t["pausedRemainingMs"] is not None for t in v["timers"])' 3
save timers-running-and-paused
"$bin" ctl timer cancel "$tea" >/dev/null
wait_for 'len(v["timers"])==1' 3
save timer-paused
"$bin" ctl timer cancel "$eggs" >/dev/null
wait_for 'len(v["timers"])==0' 3
"$bin" ctl timer 2s short >/dev/null
wait_for 'any(t["done"] for t in v["timers"])' 6
save timer-done
wait_for 'len(v["timers"])==0' 20

# usage: fresh file, then a stale one (shown as nulls)
at="$(( $(now_ms) / 1000 ))"
printf '{"at":%s,"five_hour_pct":41.5,"five_hour_resets_at":%s,"seven_day_pct":12,"seven_day_resets_at":%s}' "$at" "$((at + 3600))" "$((at + 86400))" > "$usage"
wait_for 'v["claude"]["usage5h"]==41.5' 6
save usage
printf '{"at":%s,"five_hour_pct":99,"seven_day_pct":99}' "$((at - 3600))" > "$usage"
wait_for 'v["claude"]["usage5h"] is None' 6
save usage-stale
: > "$usage"

# downloads
printf '%1000s' x > "$work/dl/movie.mkv.part"
wait_for 'v["downloads"] is not None and v["downloads"]["name"]=="movie.mkv"' 4
save downloads

# meta: epoch ms of each capture
python3 -I -c 'import json,sys;d={l.split()[0]:int(l.split()[1]) for l in open(sys.argv[1])};json.dump(d,open(sys.argv[2],"w"),indent=1);open(sys.argv[2],"a").write("\n")' "$meta" "$out/_meta.json"
echo "capture: done, $(ls "$out" | wc -l) files in $out"
