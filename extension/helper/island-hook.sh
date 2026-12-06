#!/bin/sh
# island-hook.sh: Claude Code hook command for GNOME Island. Reads the hook JSON on stdin and writes a tiny event file
# $XDG_RUNTIME_DIR/island/claude/<session_id>.json (atomic: temp file + mv) that the island helper watches.
#   Notification (permission_prompt, idle_prompt, elicitation_dialog, agent_needs_input) -> event "needs"
#   UserPromptSubmit, PreToolUse, PostToolUse, Stop, SessionEnd -> event "clear" (only when a file for that session exists)
# POSIX sh + awk + head + date + mv. Prints nothing (UserPromptSubmit stdout would reach the model), always exits 0, never blocks.

umask 077
in=$(head -c 65536 2>/dev/null)
# Drain the rest, so a writer with a bigger payload does not get EPIPE/SIGPIPE from our early exit.
cat >/dev/null 2>&1
[ -n "$XDG_RUNTIME_DIR" ] || exit 0
[ -n "$in" ] || exit 0

# first top-level string value of a JSON key, no escapes inside (ids, event names). Result in $REPLY.
field() {
	REPLY=
	case $in in *\"$1\"*) ;; *) return 0 ;; esac
	r=${in#*\"$1\"}
	while :; do case $r in ' '*|'	'*) r=${r#?} ;; *) break ;; esac; done
	case $r in :*) r=${r#:} ;; *) return 0 ;; esac
	while :; do case $r in ' '*|'	'*) r=${r#?} ;; *) break ;; esac; done
	case $r in \"*) r=${r#\"} ;; *) return 0 ;; esac
	REPLY=${r%%\"*}
}

field session_id; sid=$REPLY
case $sid in ''|*[!A-Za-z0-9_-]*) exit 0 ;; esac
[ ${#sid} -le 64 ] || exit 0
field hook_event_name; ev=$REPLY

base=$XDG_RUNTIME_DIR/island/claude
now() { date +%s%3N 2>/dev/null; }

case $ev in
	UserPromptSubmit|PreToolUse|PostToolUse|Stop|SessionEnd)
		[ -e "$base/$sid.json" ] || exit 0
		ts=$(now)
		case $ts in ''|*[!0-9]*) ts=$(date +%s)000 ;; esac
		tmp=$base/.$sid.$$.tmp
		printf '{"sessionId":"%s","event":"clear","message":"","cwd":"","pid":0,"ts":%s}\n' "$sid" "$ts" > "$tmp" 2>/dev/null && mv -f "$tmp" "$base/$sid.json" 2>/dev/null
		exit 0
		;;
	Notification)
		field notification_type; nt=$REPLY
		case $nt in
			''|permission_prompt|idle_prompt|elicitation_dialog|elicitation_url_dialog|agent_needs_input) ;;
			*) exit 0 ;;
		esac
		field cwd; cwd=$REPLY
		case $cwd in *\\*) cwd= ;; esac
		# message: raw JSON string content (escapes kept as they are, so no re-escaping), cut at 400 characters on an escape boundary
		msg=$(printf '%s' "$in" | awk 'BEGIN { RS = "\001"; MAX = 400 }
			{ s = $0; i = index(s, "\"message\""); if (!i) exit
			  s = substr(s, i + 9)
			  if (!match(s, /^[ \t\r\n]*:[ \t\r\n]*"/)) exit
			  s = substr(s, RLENGTH + 1); n = length(s); j = 1; out = ""
			  while (j <= n) {
			    c = substr(s, j, 1)
			    if (c == "\"") break
			    if (c == "\\") { u = (substr(s, j + 1, 1) == "u") ? substr(s, j, 6) : substr(s, j, 2) } else u = c
			    if (length(out) + length(u) > MAX) break
			    out = out u; j += length(u)
			  }
			  printf "%s", out }' 2>/dev/null)
		# find the claude process: walk up from our parent until a process whose comm is "claude"
		pid=0; p=$PPID; n=0
		while [ "$n" -lt 12 ]; do
			case $p in ''|*[!0-9]*) break ;; esac
			[ "$p" -gt 1 ] || break
			IFS= read -r st < "/proc/$p/stat" 2>/dev/null || break
			c=${st#*\(}; c=${c%\) *}
			if [ "$c" = claude ]; then pid=$p; break; fi
			r=${st##*\) }; r=${r#* }; p=${r%% *}
			n=$((n + 1))
		done
		ts=$(now)
		case $ts in ''|*[!0-9]*) ts=$(date +%s)000 ;; esac
		[ -d "$base" ] || mkdir -p "$base" 2>/dev/null || exit 0
		tmp=$base/.$sid.$$.tmp
		printf '{"sessionId":"%s","event":"needs","message":"%s","cwd":"%s","pid":%s,"ts":%s}\n' "$sid" "$msg" "$cwd" "$pid" "$ts" > "$tmp" 2>/dev/null && mv -f "$tmp" "$base/$sid.json" 2>/dev/null
		exit 0
		;;
esac
exit 0
