// Pure logic for Claude sessions and needs-you events. No gi imports: node and gjs both test it.

export const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const NEEDS_TTL_MS = 6 * 60 * 60 * 1000;
export const MAX_EVENT_BYTES = 16 * 1024;
export const MAX_NEEDS = 20;

const clip = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, n);

export function basename(p) {
	const s = String(p ?? '').replace(/\/+$/, '');
	return s.slice(s.lastIndexOf('/') + 1);
}

/**
 * Parses one event file ({sessionId, event:'needs'|'clear', message, cwd, pid, ts}). Returns a clamped event or null.
 * `fileId` is the file name without .json; the content must agree with it, so one session cannot write another's file.
 */
export function parseEvent(text, fileId, nowMs) {
	if (typeof text !== 'string' || text.length > MAX_EVENT_BYTES) {
		return null;
	}
	let raw;
	try {
		raw = JSON.parse(text);
	} catch {
		return null;
	}
	if (!raw || typeof raw !== 'object' || typeof raw.sessionId !== 'string' || !SESSION_ID_RE.test(raw.sessionId)) {
		return null;
	}
	if (fileId !== undefined && raw.sessionId !== fileId) {
		return null;
	}
	if (raw.event !== 'needs' && raw.event !== 'clear') {
		return null;
	}
	let ts = Number(raw.ts);
	if (!Number.isFinite(ts) || ts <= 0 || ts > nowMs + 3600e3) {
		ts = nowMs;
	}
	const pid = Number(raw.pid);
	return {
		sessionId: raw.sessionId,
		event: raw.event,
		message: clip(raw.message, 200),
		cwd: clip(raw.cwd, 500),
		pid: Number.isInteger(pid) && pid > 0 && pid < 4194305 ? pid : 0,
		ts: Math.floor(ts),
	};
}

/** Applies one event to the needs map (sessionId -> entry). Returns true when the map changed. */
export function applyEvent(needs, ev) {
	if (!ev) {
		return false;
	}
	if (ev.event === 'clear') {
		const had = needs.get(ev.sessionId);
		if (had && ev.ts >= had.ts) {
			needs.delete(ev.sessionId);
			return true;
		}
		return false;
	}
	const had = needs.get(ev.sessionId);
	if (had && had.ts === ev.ts && had.message === ev.message) {
		return false;
	}
	if (!had && needs.size >= MAX_NEEDS) {
		return false;
	}
	needs.set(ev.sessionId, { sessionId: ev.sessionId, message: ev.message, cwd: ev.cwd, pid: ev.pid, ts: ev.ts });
	return true;
}

/** Drops entries older than 6 h or whose pid is gone (pid 0 = unknown, only age counts). Returns the removed ids. */
export function expireNeeds(needs, nowMs, pidAlive) {
	const gone = [];
	for (const [id, e] of needs) {
		if (nowMs - e.ts > NEEDS_TTL_MS || (e.pid > 0 && !pidAlive(e.pid))) {
			gone.push(id);
		}
	}
	for (const id of gone) {
		needs.delete(id);
	}
	return gone;
}

/** View shape for claude.needs, oldest first. */
export function needsList(needs) {
	return [...needs.values()]
		.sort((a, b) => a.ts - b.ts || (a.sessionId < b.sessionId ? -1 : 1))
		.map(e => ({
			sessionId: e.sessionId,
			message: e.message,
			project: basename(e.cwd) || '?',
			pid: e.pid,
			sinceMs: e.ts,
		}));
}

/**
 * Is this /proc entry a Claude Code session? comm must be "claude" AND argv[0] must be claude: tools started by Claude can
 * carry the comm "claude" while running something else (ugrep does). The browser bridge (--chrome-native-host) is no session.
 */
export function isClaudeProc(comm, cmdline) {
	if (String(comm).trim() !== 'claude') {
		return false;
	}
	const args = String(cmdline).split('\0');
	if (basename(args[0]) !== 'claude') {
		return false;
	}
	return !args.includes('--chrome-native-host');
}

/** Ids of event files that are `clear` and older than maxAgeMs by mtime, safe to remove from the runtime folder. */
export function staleClearFiles(entries, nowMs, maxAgeMs = 60e3) {
	return entries.filter(e => e.event === 'clear' && nowMs - e.mtimeMs > maxAgeMs).map(e => e.id);
}
