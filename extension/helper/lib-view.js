// Builds the helper view JSON (contract: {v:1, claude:{...}, timers:[...], downloads}). Pure.

export const VIEW_VERSION = 1;

export function buildView({ running, needs, usage, timers, download }) {
	return {
		v: VIEW_VERSION,
		claude: {
			running: Math.max(0, Math.min(999, Math.floor(running) || 0)),
			needs: needs.slice(0, 20),
			usage5h: usage.usage5h,
			usageWeek: usage.usageWeek,
			resetAt5h: usage.resetAt5h,
			resetAtWeek: usage.resetAtWeek,
		},
		timers: timers.slice(0, 20),
		downloads: download,
	};
}

export const serializeView = view => JSON.stringify(view);

/** Emit gate: at most one emission per minIntervalMs, only when the text changed. Returns {emit, waitMs}. */
export function throttleDecision(lastText, nextText, lastEmitMs, nowMs, minIntervalMs = 250) {
	if (nextText === lastText) {
		return { emit: false, waitMs: 0 };
	}
	const since = nowMs - lastEmitMs;
	return since >= minIntervalMs ? { emit: true, waitMs: 0 } : { emit: false, waitMs: minIntervalMs - since };
}
