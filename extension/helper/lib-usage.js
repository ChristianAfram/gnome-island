// Pure usage logic: parse ~/.claude/usage/latest.json, build the view part, detect 80 / 95 crossings.

export const STALE_AFTER_SEC = 15 * 60;
export const LEVELS = [80, 95];

export function pct(value) {
	if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
		return null;
	}
	const n = typeof value === 'number' ? value : Number(String(value).trim());
	if (!Number.isFinite(n)) {
		return null;
	}
	return Math.round(Math.min(100, Math.max(0, n)) * 10) / 10;
}

export function epochSec(value) {
	if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
		return null;
	}
	const n = typeof value === 'number' ? value : Number(String(value).trim());
	return Number.isFinite(n) && n > 0 && n < 4e10 ? Math.floor(n) : null;
}

/** File text -> {ok, stale, five, week, resetFiveMs, resetWeekMs}. Values are null when missing; reset times are epoch ms. */
export function parseUsage(text, nowSec) {
	const empty = { ok: false, stale: false, five: null, week: null, resetFiveMs: null, resetWeekMs: null };
	let raw;
	try {
		raw = JSON.parse(text);
	} catch {
		return empty;
	}
	if (!raw || typeof raw !== 'object') {
		return empty;
	}
	const at = epochSec(raw.at);
	const five = pct(raw.five_hour_pct);
	const week = pct(raw.seven_day_pct);
	const r5 = epochSec(raw.five_hour_resets_at);
	const rw = epochSec(raw.seven_day_resets_at);
	return {
		ok: five !== null || week !== null,
		stale: at === null || nowSec - at > STALE_AFTER_SEC,
		five,
		week,
		resetFiveMs: r5 === null ? null : r5 * 1000,
		resetWeekMs: rw === null ? null : rw * 1000,
	};
}

/** The usage fields of the helper view. A stale file shows nothing rather than an old number. */
export function usageView(u) {
	const live = u.ok && !u.stale;
	return {
		usage5h: live ? u.five : null,
		usageWeek: live ? u.week : null,
		resetAt5h: live ? u.resetFiveMs : null,
		resetAtWeek: live ? u.resetWeekMs : null,
	};
}

const levelOf = p => (p === null ? 0 : LEVELS.reduce((l, t) => (p >= t ? t : l), 0));

/**
 * Crossing detector. state = {five:{level,resetAt}, week:{...}} (start with {}).
 * Returns {state, alerts:[{window:'5h'|'week', percent, level}]}: one alert per window per reset, for the highest newly crossed level.
 * The first reading only sets the level (no alert for a value that was already high when the helper started).
 */
export function crossings(state, u) {
	const next = { five: state.five ? { ...state.five } : null, week: state.week ? { ...state.week } : null };
	const alerts = [];
	if (!u.ok || u.stale) {
		return { state: next, alerts };
	}
	for (const [key, window, p, resetAt] of [['five', '5h', u.five, u.resetFiveMs], ['week', 'week', u.week, u.resetWeekMs]]) {
		if (p === null) {
			continue;
		}
		const lvl = levelOf(p);
		const cur = next[key];
		if (!cur || cur.resetAt !== resetAt) {
			next[key] = { level: lvl, resetAt }; // first sight, or a new window after a reset: silent baseline
			continue;
		}
		if (lvl > cur.level) {
			alerts.push({ window, percent: p, level: lvl });
			cur.level = lvl;
		}
	}
	return { state: next, alerts };
}
