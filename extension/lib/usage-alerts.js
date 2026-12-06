// Pure usage-alert logic (formerly in the old GJS helper, replaced by helper-rs/): detect the 80 / 95 % crossings of the usage windows.
// No shell imports, tested with node.

export const LEVELS = [80, 95];

const levelOf = p => (p === null ? 0 : LEVELS.reduce((l, t) => (p >= t ? t : l), 0));

/**
 * Crossing detector. state = {five:{level,resetAt}, week:{...}} (start with {}).
 * u = {ok, stale, five, week, resetFiveMs, resetWeekMs} (percent values or null).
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
