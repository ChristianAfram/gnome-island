// Pure 80 / 95 % crossing detector (extension/lib/usage-alerts.js), moved here from the old GJS helper.
import test from 'node:test';
import assert from 'node:assert/strict';
import { crossings, LEVELS } from '../../extension/lib/usage-alerts.js';

const mk = (five, reset = 1000) => ({ ok: true, stale: false, five, week: null, resetFiveMs: reset, resetWeekMs: null });

test('usage-alerts: crossings fire once per level per reset, never on the first reading', () => {
	assert.deepEqual(LEVELS, [80, 95]);
	let r = crossings({}, mk(85));
	assert.deepEqual(r.alerts, [], 'already high at start: baseline only');
	r = crossings(r.state, mk(90));
	assert.deepEqual(r.alerts, []);
	r = crossings(r.state, mk(96));
	assert.deepEqual(r.alerts, [{ window: '5h', percent: 96, level: 95 }]);
	r = crossings(r.state, mk(97));
	assert.deepEqual(r.alerts, []);
	r = crossings(r.state, mk(10, 2000)); // reset
	assert.deepEqual(r.alerts, []);
	r = crossings(r.state, mk(81, 2000));
	assert.deepEqual(r.alerts, [{ window: '5h', percent: 81, level: 80 }]);
	const s = crossings({}, mk(10)).state;
	r = crossings(s, mk(96)); // jump over both levels: one alert, the highest
	assert.deepEqual(r.alerts.map(a => a.level), [95]);
});

test('usage-alerts: a stale or not-ok reading changes nothing; the week window is separate', () => {
	let r = crossings({}, mk(10));
	const kept = crossings(r.state, { ...mk(99), stale: true });
	assert.deepEqual(kept.alerts, []);
	assert.deepEqual(kept.state, r.state);
	r = crossings({}, { ok: true, stale: false, five: null, week: 10, resetFiveMs: null, resetWeekMs: 5 });
	r = crossings(r.state, { ok: true, stale: false, five: null, week: 96, resetFiveMs: null, resetWeekMs: 5 });
	assert.deepEqual(r.alerts, [{ window: 'week', percent: 96, level: 95 }]);
});
