// Pure timer logic. state = {nextId, timers:[{id,label,endsAtMs,pausedRemainingMs,totalMs,done}]}. All functions mutate the
// state they are given and take the clock as an argument, so tests need no real time.

export const MIN_MS = 1000;
export const MAX_MS = 24 * 3600e3;
export const MAX_TIMERS = 20;
export const MAX_LABEL = 60;
export const DONE_KEEP_MS = 15e3;
export const RESTORE_LATE_MS = 60e3;

const clipLabel = v => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, MAX_LABEL);

export function emptyState() {
	return { nextId: 1, timers: [] };
}

/** "10m", "90s", "1h30m", "1h", "45" (minutes), "2:30" (minutes:seconds) -> ms, or null. */
export function parseDuration(text) {
	const s = String(text ?? '').trim().toLowerCase();
	if (!s) {
		return null;
	}
	let m = /^(\d{1,3}):([0-5]?\d)$/.exec(s);
	if (m) {
		return (Number(m[1]) * 60 + Number(m[2])) * 1000;
	}
	m = /^(\d+(?:\.\d+)?)$/.exec(s);
	if (m) {
		return Math.round(Number(m[1]) * 60e3);
	}
	m = /^(?:(\d+)\s*h)?\s*(?:(\d+)\s*m(?:in)?)?\s*(?:(\d+)\s*s(?:ec)?)?$/.exec(s);
	if (m && (m[1] || m[2] || m[3])) {
		return ((Number(m[1] || 0) * 60 + Number(m[2] || 0)) * 60 + Number(m[3] || 0)) * 1000;
	}
	return null;
}

export function start(state, { ms, label }, nowMs) {
	const n = Number(ms);
	if (!Number.isFinite(n) || n < MIN_MS || n > MAX_MS) {
		return { ok: false, error: 'ms out of range (1000..86400000)' };
	}
	if (state.timers.length >= MAX_TIMERS) {
		return { ok: false, error: 'too many timers' };
	}
	const id = `t${state.nextId++}`;
	const total = Math.round(n);
	state.timers.push({ id, label: clipLabel(label) || 'Timer', endsAtMs: nowMs + total, pausedRemainingMs: null, totalMs: total, done: false });
	return { ok: true, id };
}

const find = (state, id) => state.timers.find(t => t.id === id);

export function pause(state, id, nowMs) {
	const t = find(state, id);
	if (!t) {
		return { ok: false, error: 'unknown timer' };
	}
	if (t.done || t.pausedRemainingMs !== null) {
		return { ok: false, error: 'not running' };
	}
	t.pausedRemainingMs = Math.max(0, t.endsAtMs - nowMs);
	t.endsAtMs = 0;
	return { ok: true, id };
}

export function resume(state, id, nowMs) {
	const t = find(state, id);
	if (!t) {
		return { ok: false, error: 'unknown timer' };
	}
	if (t.pausedRemainingMs === null) {
		return { ok: false, error: 'not paused' };
	}
	t.endsAtMs = nowMs + t.pausedRemainingMs;
	t.pausedRemainingMs = null;
	return { ok: true, id };
}

export function cancel(state, id) {
	const i = state.timers.findIndex(t => t.id === id);
	if (i < 0) {
		return { ok: false, error: 'unknown timer' };
	}
	state.timers.splice(i, 1);
	return { ok: true, id };
}

/** Marks finished timers done and drops done ones after DONE_KEEP_MS. Returns true when anything changed. */
export function tick(state, nowMs) {
	let changed = false;
	for (const t of state.timers) {
		if (!t.done && t.pausedRemainingMs === null && t.endsAtMs <= nowMs) {
			t.done = true;
			changed = true;
		}
	}
	const keep = state.timers.filter(t => !(t.done && nowMs - t.endsAtMs > DONE_KEEP_MS));
	if (keep.length !== state.timers.length) {
		state.timers = keep;
		changed = true;
	}
	return changed;
}

/** Milliseconds until tick() would change something, or null when nothing is pending. */
export function nextWake(state, nowMs) {
	let best = null;
	for (const t of state.timers) {
		if (t.pausedRemainingMs !== null) {
			continue;
		}
		const at = t.done ? t.endsAtMs + DONE_KEEP_MS + 1 : t.endsAtMs;
		const d = Math.max(0, at - nowMs);
		best = best === null ? d : Math.min(best, d);
	}
	return best;
}

/** View shape: done timers first, then running by end time, then paused by remaining time. */
export function timersView(state) {
	const rank = t => (t.done ? 0 : t.pausedRemainingMs === null ? 1 : 2);
	const key = t => (t.done ? t.endsAtMs : t.pausedRemainingMs === null ? t.endsAtMs : t.pausedRemainingMs);
	return [...state.timers]
		.sort((a, b) => rank(a) - rank(b) || key(a) - key(b))
		.map(t => ({ id: t.id, label: t.label, endsAtMs: t.endsAtMs, pausedRemainingMs: t.pausedRemainingMs, totalMs: t.totalMs, done: t.done }));
}

/** Text -> state. Anything invalid is dropped; timers that ended long ago are not revived. */
export function restore(text, nowMs) {
	const state = emptyState();
	let raw;
	try {
		raw = JSON.parse(text);
	} catch {
		return state;
	}
	if (!raw || typeof raw !== 'object' || !Array.isArray(raw.timers)) {
		return state;
	}
	let maxId = 0;
	for (const t of raw.timers.slice(0, MAX_TIMERS)) {
		const m = /^t(\d{1,9})$/.exec(String(t?.id));
		const total = Number(t?.totalMs);
		if (!m || !(total >= MIN_MS && total <= MAX_MS) || state.timers.some(x => x.id === t.id)) {
			continue;
		}
		const paused = t.pausedRemainingMs === null || t.pausedRemainingMs === undefined ? null : Number(t.pausedRemainingMs);
		const ends = Number(t.endsAtMs);
		if (paused !== null && !(paused >= 0 && paused <= MAX_MS)) {
			continue;
		}
		if (paused === null && !(Number.isFinite(ends) && ends > 0)) {
			continue;
		}
		if (paused === null && nowMs - ends > RESTORE_LATE_MS) {
			continue;
		}
		maxId = Math.max(maxId, Number(m[1]));
		state.timers.push({ id: t.id, label: clipLabel(t.label) || 'Timer', endsAtMs: paused === null ? Math.floor(ends) : 0, pausedRemainingMs: paused === null ? null : Math.floor(paused), totalMs: Math.floor(total), done: false });
	}
	state.nextId = Math.max(maxId + 1, Math.min(Number(raw.nextId) || 1, 1e9));
	tick(state, nowMs);
	return state;
}

export function serialize(state) {
	return JSON.stringify({ v: 1, nextId: state.nextId, timers: state.timers });
}
