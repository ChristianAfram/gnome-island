// Unit tests for the pure modules in extension/lib (no fakes needed).
import {test} from 'node:test';
import assert from 'node:assert/strict';

import {Spring, SpringVec} from '../../extension/lib/spring.js';
import {pickLayout, swap, clickIntent, PRIORITY} from '../../extension/lib/priority.js';
import {validateHelperView, validateActivity, cleanString, MAX_VIEW_BYTES} from '../../extension/lib/view-model.js';
import {makeGuard} from '../../extension/lib/safety.js';
import {formatClock, formatDuration, formatBytes, formatPercent, formatRate} from '../../extension/lib/format.js';
import * as G from '../../extension/lib/geometry.js';

const run = (s, seconds, dt = 1 / 60) => {
	let t = 0, peak = -Infinity;
	while (t < seconds) {
		s.step(dt);
		peak = Math.max(peak, s.value);
		t += dt;
		if (s.done) {
			break;
		}
	}
	return {t, peak};
};

// ---- spring -------------------------------------------------------------------------------------------

test('spring: measured compact spring (k66.1 c8.27) overshoots ~15 % and settles near 1.1 s', () => {
	const s = new Spring({...G.SPRING_COMPACT, value: 0});
	s.setTarget(100);
	let peak = -Infinity, t = 0, settled1 = null;
	while (!s.done && t < 4) {
		s.step(1 / 240);
		t += 1 / 240;
		peak = Math.max(peak, s.value);
		if (settled1 === null && Math.abs(s.value - 100) < 1 && Math.abs(s.velocity) < 5) {
			settled1 = t;
		}
	}
	assert.ok(peak > 113 && peak < 118, `overshoot peak ${peak}`);
	assert.ok(settled1 > 0.9 && settled1 < 1.4, `1 % settle ${settled1}`);
});

test('spring: measured expand (k63.7 c11.4) overshoots ~4 %, collapse (k109.7 c16.3) ~2 %', () => {
	for (const [p, lo, hi] of [[G.SPRING_EXPAND, 102.5, 106], [G.SPRING_COLLAPSE, 100.8, 103.5]]) {
		const s = new Spring({...p, value: 0}).setTarget(100);
		const {peak} = run(s, 4, 1 / 240);
		assert.ok(peak > lo && peak < hi, `peak ${peak} for k${p.stiffness}`);
		assert.ok(s.done);
	}
});

test('spring: result does not depend on frame rate (fixed substeps)', () => {
	const a = new Spring({...G.SPRING_EXPAND, value: 0}).setTarget(300);
	const b = new Spring({...G.SPRING_EXPAND, value: 0}).setTarget(300);
	for (let i = 0; i < 30; i++) {
		a.step(1 / 60);
	}
	for (let i = 0; i < 90; i++) {
		b.step(1 / 180);
	}
	assert.ok(Math.abs(a.value - b.value) < 0.01, `${a.value} vs ${b.value}`);
});

test('spring: bad input never produces NaN', () => {
	const s = new Spring({stiffness: NaN, damping: -1, mass: 0, value: NaN});
	s.setTarget(NaN);
	s.setTarget(50);
	for (const dt of [NaN, -1, Infinity, 0, 1e9, 1 / 60]) {
		const v = s.step(dt);
		assert.ok(Number.isFinite(v), `value ${v} after dt ${dt}`);
	}
	assert.ok(Number.isFinite(s.velocity));
});

test('spring: a long stall is capped (no huge jump in one frame)', () => {
	const s = new Spring({...G.SPRING_EXPAND, value: 0}).setTarget(100);
	s.step(10);     // simulates at most 0.25 s
	assert.ok(s.value > 0 && Number.isFinite(s.value));
});

test('spring: redirect keeps velocity, snap stops', () => {
	const s = new Spring({...G.SPRING_EXPAND, value: 0}).setTarget(100);
	s.step(0.1);
	const v = s.velocity;
	s.setParams(G.SPRING_COLLAPSE).setTarget(0);
	assert.equal(s.velocity, v);
	s.snap(5);
	assert.equal(s.value, 5);
	assert.equal(s.velocity, 0);
	assert.ok(s.done);
});

test('SpringVec drives w/h/r together and reports done', () => {
	const v = new SpringVec({...G.SPRING_EXPAND, value: {w: 190, h: 56, r: 28}});
	v.setTarget({w: 557, h: 150, r: 67});
	assert.equal(v.done, false);
	for (let i = 0; i < 480 && !v.done; i++) {
		v.step(1 / 120);
	}
	assert.ok(v.done);
	assert.deepEqual(v.value, {w: 557, h: 150, r: 67});
	v.setTarget({extra: 3});
	assert.ok('extra' in v.value);
});

// ---- priority -----------------------------------------------------------------------------------------

test('priority: order is the contract order', () => {
	assert.deepEqual(PRIORITY, ['claude-needs', 'notification', 'hud', 'privacy', 'timer', 'download', 'charging', 'music', 'claude', 'idle']);
});

test('priority: nothing active -> idle, no bubble', () => {
	assert.deepEqual(pickLayout({}), {main: 'idle', bubble: null, expanded: null, overlay: null, pinned: null});
	assert.equal(pickLayout({music: null}).main, 'idle');
});

test('priority: two highest non-transient become main and bubble', () => {
	const l = pickLayout({music: {}, claude: {}, timer: {}});
	assert.equal(l.main, 'timer');
	assert.equal(l.bubble, 'music');
	const m = pickLayout(new Map([['music', {}], ['claude', {}]]));
	assert.deepEqual([m.main, m.bubble], ['music', 'claude']);
});

test('priority: transient kinds take main alone', () => {
	for (const t of ['notification', 'hud']) {
		const l = pickLayout({[t]: {}, music: {}, claude: {}});
		assert.equal(l.main, t);
		assert.equal(l.bubble, null);
	}
});

test('priority: claude-needs outranks notification and HUD only during its drop-in card', () => {
	const l = pickLayout({'claude-needs': {}, notification: {}, hud: {}, music: {}}, {needsDrop: true});
	assert.equal(l.main, 'claude-needs');
	assert.equal(l.bubble, 'music');
	// As the compact pulse: a notification or the HUD takes the island alone for a moment.
	const n = pickLayout({'claude-needs': {}, notification: {}, music: {}});
	assert.deepEqual([n.main, n.bubble], ['notification', null]);
	const h = pickLayout({'claude-needs': {}, hud: {}, music: {}});
	assert.deepEqual([h.main, h.bubble], ['hud', null]);
	// ...and the pulse is back when they end, still above everything else.
	const p = pickLayout({'claude-needs': {}, music: {}, timer: {}});
	assert.deepEqual([p.main, p.bubble], ['claude-needs', 'timer']);
});

test('priority: privacy is only an overlay', () => {
	const p = {camera: true};
	const l = pickLayout({privacy: p, music: {}});
	assert.equal(l.main, 'music');
	assert.equal(l.bubble, null);
	assert.equal(l.overlay, p);
	assert.equal(pickLayout({privacy: p}).main, 'idle');
});

test('priority: expanded idle opens the control centre, otherwise the main kind', () => {
	assert.equal(pickLayout({}, {expanded: true}).expanded, 'control-centre');
	assert.equal(pickLayout({music: {}}, {expanded: true}).expanded, 'music');
	assert.equal(pickLayout({music: {}}).expanded, null);
});

test('priority: swap pins the pair until one of them ends', () => {
	const acts = {music: {}, claude: {}};
	const l = pickLayout(acts);
	const pin = swap(l);
	assert.deepEqual(pin, {main: 'claude', bubble: 'music'});
	const l2 = pickLayout(acts, {pinned: pin});
	assert.deepEqual([l2.main, l2.bubble], ['claude', 'music']);
	assert.deepEqual(l2.pinned, pin);
	// A higher activity takes over; the pin waits.
	const l3 = pickLayout({...acts, timer: {}}, {pinned: pin});
	assert.deepEqual([l3.main, l3.bubble], ['timer', 'music']);
	assert.deepEqual(l3.pinned, pin);
	// One of them ends: the pin is gone.
	const l4 = pickLayout({claude: {}, timer: {}}, {pinned: pin});
	assert.equal(l4.pinned, null);
	assert.equal(swap(pickLayout({})), null);
});

test('priority: click intent per kind, long press opens the app', () => {
	assert.deepEqual(clickIntent('claude-needs', {pid: 42}), {action: 'claude.jump', args: [42]});
	const ref = {};
	assert.deepEqual(clickIntent('notification', {ref}), {action: 'notification.activate', args: [ref], dismiss: true});
	assert.deepEqual(clickIntent('idle', null), {expand: true});
	assert.deepEqual(clickIntent('music', {}), {expand: true});
	assert.deepEqual(clickIntent('idle', null, {longPress: true}), {action: 'island.overview', args: []});
	assert.deepEqual(clickIntent('music', {}, {longPress: true}), {action: 'media.raise', args: []});
	assert.deepEqual(clickIntent('timer', {}, {longPress: true}), {expand: true});
});

// ---- view-model ---------------------------------------------------------------------------------------

const goodView = {
	v: 1,
	claude: {running: 2, needs: [{sessionId: 'abc', message: 'Allow Bash?', project: 'island', pid: 1234, sinceMs: 5}],
		usage5h: 42.5, usageWeek: 81, resetAt5h: 1000, resetAtWeek: 2000},
	timers: [{id: 't1', label: 'tea', endsAtMs: 99, pausedRemainingMs: null, totalMs: 600000, done: false}],
	downloads: {name: 'x.iso', bytes: 1e6, rate: 2e5, active: 1},
};

test('view-model: a good helper view passes unchanged in shape', () => {
	const v = validateHelperView(JSON.stringify(goodView));
	assert.deepEqual(v, goodView);
});

test('view-model: garbage, wrong version and oversize input -> null', () => {
	for (const s of [null, '', 'nope', '[]', '{"v":2}', 'x'.repeat(MAX_VIEW_BYTES + 1), JSON.stringify({...goodView, pad: 'x'.repeat(MAX_VIEW_BYTES)})]) {
		assert.equal(validateHelperView(s), null);
	}
});

test('view-model: every field is clamped and bounded', () => {
	const evil = {
		v: 1,
		claude: {running: -5, needs: Array.from({length: 50}, (_, i) => ({sessionId: `s${i}\n\u0007`, message: 'm'.repeat(1000), pid: 1e12, sinceMs: -1})),
			usage5h: 400, usageWeek: 'x', resetAt5h: Infinity},
		timers: [{id: '', label: 'no id'}, {id: 'ok', label: 5, endsAtMs: NaN}, 'junk'],
		downloads: {name: {}, bytes: -1, rate: 1e30, active: 3.7},
	};
	const v = validateHelperView(JSON.stringify(evil));
	assert.equal(v.claude.running, 0);
	assert.equal(v.claude.needs.length, 20);
	assert.equal(v.claude.needs[0].sessionId, 's0 ');
	assert.equal(v.claude.needs[0].message.length, 200);
	assert.equal(v.claude.needs[0].pid, 4194304);
	assert.equal(v.claude.needs[0].sinceMs, 0);
	assert.equal(v.claude.usage5h, 100);
	assert.equal(v.claude.usageWeek, null);
	assert.equal(v.claude.resetAt5h, null);     // JSON turns Infinity into null
	assert.deepEqual(v.timers, [{id: 'ok', label: '', endsAtMs: 0, pausedRemainingMs: null, totalMs: 0, done: false}]);
	assert.deepEqual(v.downloads, {name: '', bytes: 0, rate: 1e15, active: 4});
});

test('view-model: activities are validated per kind; unknown or non-object -> null', () => {
	assert.equal(validateActivity('nope', {}), null);
	assert.equal(validateActivity('music', null), null);
	assert.equal(validateActivity('music', 'str'), null);
	const m = validateActivity('music', {title: 'a'.repeat(500), status: 'Weird', tint: '#ABCDEF', lengthUs: -1});
	assert.equal(m.title.length, 200);
	assert.equal(m.status, 'Paused');
	assert.equal(m.tint, '#abcdef');
	assert.equal(m.lengthUs, 0);
	assert.equal(validateActivity('music', {tint: 'red'}).tint, null);
	const h = validateActivity('hud', {kind: 'volume', level: 2, maxLevel: 0.2});
	assert.deepEqual([h.level, h.maxLevel, h.kind], [1, 1, 'volume']);
	assert.equal(validateActivity('privacy', {camera: false}), null);
	assert.deepEqual(validateActivity('privacy', {mic: 1}), {camera: false, mic: true, screencast: false});
	const ref = {activate() {}};
	const n = validateActivity('notification', {id: 7, title: 'hi\u0000', body: 'b', ref, gicon: 'notanobject', urgency: 9});
	assert.equal(n.ref, ref);
	assert.equal(n.gicon, null);
	assert.equal(n.title, 'hi');
	assert.equal(n.urgency, 3);
	assert.equal(n.id, '7');
	assert.equal(validateActivity('usage-alert', {window: 'day'}), null);
	assert.deepEqual(validateActivity('usage-alert', {window: '5h', percent: 81}), {window: '5h', percent: 81});
	assert.equal(validateActivity('claude-needs', {message: 'x'}), null);
	assert.ok(validateActivity('timer', {id: 'a', endsAtMs: 5}));
	assert.ok(validateActivity('cc', {wifi: true}));
});

test('view-model: cleanString strips control and separator characters', () => {
	assert.equal(cleanString('a\u2028b\u2029c\rd\te\nf'), 'abcd e f');
	assert.equal(cleanString(5), '');
	assert.equal(cleanString('xyz', 2), 'xy');
});

// ---- safety -------------------------------------------------------------------------------------------

test('guard: passes values through, logs once per error kind, trips after maxErrors in the window', () => {
	const logs = [];
	let trips = 0;
	let t = 0;
	const guard = makeGuard({maxErrors: 3, windowMs: 1000, onTrip: () => trips++, now: () => t, log: (...a) => logs.push(a.join(' '))});
	assert.equal(guard(x => x * 2)(21), 42);
	const bad = guard(() => {
		throw new Error('boom');
	}, 'bad', 'fallback');
	assert.equal(bad(), 'fallback');
	t = 2000;                       // the first error leaves the window
	assert.equal(bad(), 'fallback');
	assert.equal(logs.filter(l => l.includes('boom')).length, 1);
	assert.equal(guard.tripped, false);
	bad();
	bad();
	assert.equal(guard.tripped, true);
	assert.equal(trips, 1);
	assert.equal(guard(() => 1, 'x', 'quiet')(), 'quiet');
	bad();
	assert.equal(trips, 1);
	guard.reset();
	assert.equal(guard(() => 1)(), 1);
});

test('guard: rejected promises count as errors', async () => {
	let trips = 0;
	const guard = makeGuard({maxErrors: 2, onTrip: () => trips++, log: () => {}});
	const f = guard(async () => {
		throw new Error('async boom');
	});
	await f().catch(() => {});
	await f().catch(() => {});
	await new Promise(r => setTimeout(r, 0));
	assert.equal(trips, 1);
});

test('guard: a throwing onTrip does not escape', () => {
	const guard = makeGuard({maxErrors: 1, onTrip: () => {
		throw new Error('trip fail');
	}, log: () => {}});
	assert.doesNotThrow(() => guard(() => {
		throw new Error('x');
	})());
	assert.ok(guard.tripped);
});

// ---- format -------------------------------------------------------------------------------------------

test('format: clock 12h and 24h', () => {
	assert.equal(formatClock({hour: 15, minute: 42}), '3:42');
	assert.equal(formatClock({hour: 0, minute: 5}, '12h'), '12:05');
	assert.equal(formatClock({hour: 12, minute: 0}, '12h'), '12:00');
	assert.equal(formatClock({hour: 15, minute: 42}, '24h'), '15:42');
	assert.equal(formatClock({hour: 7, minute: 3}, '24h'), '07:03');
	assert.equal(formatClock(new Date(2026, 0, 1, 9, 30), '12h'), '9:30');
	assert.equal(formatClock(null), '');
});

test('format: durations, bytes, percent', () => {
	assert.equal(formatDuration(0), '0:00');
	assert.equal(formatDuration(-5), '0:00');
	assert.equal(formatDuration(5000), '0:05');
	assert.equal(formatDuration(754000), '12:34');
	assert.equal(formatDuration(3723000), '1:02:03');
	assert.equal(formatDuration(1001, {ceil: true}), '0:02');
	assert.equal(formatBytes(512), '512 B');
	assert.equal(formatBytes(12.34e6), '12.3 MB');
	assert.equal(formatBytes(999.96e3), '1.0 MB');
	assert.equal(formatBytes(-1), '0 B');
	assert.equal(formatRate(2e6), '2.0 MB/s');
	assert.equal(formatPercent(41.6), '42%');
	assert.equal(formatPercent(0.5, {fraction: true}), '50%');
	assert.equal(formatPercent(140), '100%');
	assert.equal(formatPercent(NaN), '');
});

// ---- geometry -----------------------------------------------------------------------------------------

test('geometry: measured sizes (reference 6.5)', () => {
	const pick = o => ({w: o.w, h: o.h, r: o.r});
	assert.equal(G.TOP_OFFSET, 15);
	assert.deepEqual(G.sizeFor('idle', 'idle'), {w: 190, h: 56, r: 28, lead: 0, trail: 0});
	assert.deepEqual(G.sizeFor('compact', 'music'), {w: 354, h: 56, r: 28, lead: 82, trail: 82});
	assert.deepEqual(G.sizeFor('compact', 'hud'), {w: 354, h: 56, r: 28, lead: 82, trail: 82});
	assert.deepEqual(G.sizeFor('compact', 'claude', {lead: 109, trail: 82}), {w: 381, h: 56, r: 28, lead: 109, trail: 82});
	assert.deepEqual(G.sizeFor('compact', 'claude', {lead: 500}), {w: 350, h: 56, r: 28, lead: 160, trail: 0});
	assert.deepEqual(G.sizeFor('compact', 'timer', {w: 300}), {w: 300, h: 56, r: 28, lead: 55, trail: 55});
	assert.deepEqual(pick(G.sizeFor('bubble', 'claude')), {w: 60, h: 56, r: 28});
	assert.deepEqual(pick(G.sizeFor('bubble', 'x', {w: 100})), {w: 60, h: 56, r: 28});
	assert.deepEqual(pick(G.sizeFor('drop', 'notification')), {w: 557, h: 150, r: 67});
	assert.deepEqual(pick(G.sizeFor('drop', 'notification', {h: 84})), {w: 557, h: 84, r: 42});
	assert.deepEqual(pick(G.sizeFor('expanded', 'music')), {w: 557, h: 240, r: 67});
	assert.deepEqual(pick(G.sizeFor('expanded', 'music', {h: 400})), {w: 557, h: 240, r: 67});
	assert.deepEqual(pick(G.sizeFor('expanded', 'control-centre')), {w: 557, h: 320, r: 67});
	assert.deepEqual(pick(G.sizeFor('expanded', 'control-centre', {h: 900})), {w: 557, h: 360, r: 67});
	assert.deepEqual(pick(G.sizeFor('expanded', 'control-centre', {h: 100})), {w: 557, h: 240, r: 67});
	assert.deepEqual(pick(G.sizeFor('nonsense', 'x')), {w: 190, h: 56, r: 28});
	const ex = G.sizeFor('expanded', 'timer');
	assert.equal(ex.lead, ex.trail, 'expanded cards are centred');
	assert.equal(G.BUBBLE_GAP, 12);
	assert.equal(G.EXPANDED_MARGIN, 17);
	assert.deepEqual(G.SPRING_COMPACT, {stiffness: 66.1, damping: 8.27, mass: 1});
	assert.deepEqual(G.SPRING_EXPAND, {stiffness: 63.7, damping: 11.4, mass: 1});
	assert.deepEqual(G.SPRING_COLLAPSE, {stiffness: 109.7, damping: 16.3, mass: 1});
	assert.equal(G.PINCH_MS, 333);
	assert.deepEqual([G.CONTENT_OUT_MS, G.CONTENT_IN_DELAY_MS, G.CONTENT_IN_MS], [230, 230, 200]);
});

test('geometry: hover keeps a stadium and the centre; placement keeps the idle pill centred', () => {
	const h = G.hoverSize(G.sizeFor('idle', 'idle'));
	assert.ok(Math.abs(h.w - 201.4) < 1e-9);
	assert.equal(h.r, h.h / 2);
	assert.ok(Math.abs(h.lead - 5.7) < 1e-9 && Math.abs(h.trail - 5.7) < 1e-9);
	assert.deepEqual(G.placeMain(3440, G.sizeFor('idle', 'idle')), {x: 1625, y: 15});
	const asym = G.sizeFor('compact', 'x', {lead: 100, trail: 50});
	assert.equal(G.placeMain(3440, asym).x, 1625 - 100);
	assert.equal(G.placeBubble(3440, G.sizeFor('idle', 'idle')).x, 1625 + 190 + 12);
});

test('geometry: height bulge +6 px peaks at 0.30 s, gone at 0.47 s, small dip, done by 1 s', () => {
	assert.equal(G.bulgeAt(0), 0);
	assert.equal(G.bulgeAt(0.30), 6);
	assert.ok(G.bulgeAt(0.15) > 0 && G.bulgeAt(0.15) < 6);
	assert.ok(Math.abs(G.bulgeAt(0.47)) < 1e-9);
	assert.equal(G.bulgeAt(0.77), -1);
	assert.equal(G.bulgeAt(1.0), 0);
	assert.equal(G.bulgeAt(NaN), 0);
});

test('geometry: split timeline: fused until 0.50 s, neck thins to 32 %, breaks at 0.733 s, gap settles at 12', () => {
	const a = G.splitAt(0);
	assert.deepEqual([a.dx, a.neck], [-60, 1]);
	const g = G.splitAt(0.49);
	assert.equal(g.neck, 1);
	assert.ok(g.dx < 0 && g.dx > -2);
	const n = G.splitAt(0.6);
	assert.ok(n.neck < 1 && n.neck > 0.32);
	assert.ok(n.dx > 0 && n.dx < 14);
	assert.ok(Math.abs(G.splitAt(0.7329).neck - 0.32) < 0.01);
	assert.equal(G.splitAt(0.734).neck, 0);
	let peak = 0;
	for (let t = 0; t <= 1.2; t += 0.01) {
		peak = Math.max(peak, G.splitAt(t).dx);
	}
	assert.ok(peak > 12 && peak <= 14, 'the gap overshoots a little');
	assert.deepEqual(G.splitAt(1.0), {dx: 12, neck: 0, done: true});
	assert.equal(G.mergeAt(0.3, 12).done, true);
	assert.equal(G.mergeAt(0.3, 12).dx, -60);
});

function endPoint(cmd) {
	switch (cmd[0]) {
	case 'M': case 'L': return [cmd[1], cmd[2]];
	case 'C': return [cmd[5], cmd[6]];
	case 'A': return [cmd[1] + cmd[3] * Math.cos(cmd[5]), cmd[2] + cmd[3] * Math.sin(cmd[5])];
	default: return null;
	}
}
function startPoint(cmd) {
	return cmd[0] === 'A' ? [cmd[1] + cmd[3] * Math.cos(cmd[4]), cmd[2] + cmd[3] * Math.sin(cmd[4])] : null;
}

function checkPath(w, h, r, s) {
	const cmds = G.cornerPath(w, h, r, s);
	assert.ok(cmds.length > 0);
	for (const c of cmds) {
		for (const n of c.slice(1)) {
			assert.ok(Number.isFinite(n), `NaN in ${c} for ${w}x${h} r${r} s${s}`);
		}
	}
	// Continuity: every arc starts where the previous segment ended (no hidden jumps).
	let prev = null;
	for (const c of cmds) {
		const st = startPoint(c);
		if (st && prev) {
			assert.ok(Math.hypot(st[0] - prev[0], st[1] - prev[1]) < 1e-6, `gap before arc in ${w}x${h} r${r} s${s}: ${prev} -> ${st}`);
		}
		prev = endPoint(c) ?? prev;
	}
	// Closed: last point equals the first.
	const first = endPoint(cmds[0]);
	const last = endPoint(cmds[cmds.length - 2]);
	assert.ok(Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-6);
	// Inside the box.
	for (const c of cmds) {
		const p = endPoint(c);
		if (p) {
			assert.ok(p[0] >= -1e-6 && p[0] <= w + 1e-6 && p[1] >= -1e-6 && p[1] <= h + 1e-6, `${p} outside ${w}x${h}`);
		}
	}
	return cmds;
}

test('geometry: corner path is continuous, closed and finite at every size of a morph', () => {
	for (const [w, h, r] of [[190, 56, 28], [346, 56, 28], [557, 150, 44], [640, 420, 44], [56, 56, 28], [1, 1, 28], [300, 100, 44], [201.4, 59.36, 29.68]]) {
		for (const s of [0, 0.3, 0.6, 1]) {
			checkPath(w, h, r, s);
		}
	}
	// Along a real morph from idle to the control centre.
	for (let t = 0; t <= 1; t += 0.05) {
		checkPath(190 + 367 * t, 56 + 304 * t, 28 + 39 * t, G.CORNER_SMOOTHING);
		checkPath(190 + 367 * t, 56 + 304 * t, 28 + 39 * t, 0.6);
	}
	assert.deepEqual(G.cornerPath(0, 10, 5), []);
	assert.equal(G.cornerPath(10, 10, 0)[0][0], 'M');
});

test('geometry: a pill whose height limits the radius is an exact stadium', () => {
	const cmds = G.cornerPath(190, 56, 28, 0.6);
	const arcs = cmds.filter(c => c[0] === 'A');
	assert.equal(arcs.length, 4);
	for (const a of arcs) {
		assert.ok(Math.abs(a[5] - a[4] - Math.PI / 2) < 1e-9, 'quarter arcs (no smoothing left)');
		assert.equal(a[3], 28);
	}
	// Expanded: smoothing makes the arcs shorter than a quarter.
	const sm = G.cornerPath(557, 150, 44, 0.6).filter(c => c[0] === 'A');
	assert.ok(sm[0][5] - sm[0][4] < Math.PI / 2 - 0.1, 'smoothing shortens the arcs');
	// The measured device corner is circular: the default draws quarter arcs of r 67.
	const ex = G.cornerPath(557, 150, 67).filter(c => c[0] === 'A');
	assert.equal(G.CORNER_SMOOTHING, 0);
	assert.ok(ex.every(a => Math.abs(a[5] - a[4] - Math.PI / 2) < 1e-9 && a[3] === 67));
});

test('geometry: privacy dots numbers match the mock (widths, widening, places, 420 ms ease)', async () => {
	const g = await import('../../extension/lib/geometry.js');
	assert.deepEqual([0, 1, 2, 3].map(g.dotsWidth), [0, 9, 23, 37]);
	assert.deepEqual([0, 1, 3].map(g.dotsHeaderInset), [0, 21, 49]);
	const idle = g.withPrivacy(g.sizeFor('idle', 'idle'), 'idle', 'idle', 3);
	assert.deepEqual([idle.w, idle.lead, idle.trail], [190 + 106, 53, 53]);
	const music = g.withPrivacy(g.sizeFor('compact', 'music', {lead: 82, trail: 82}), 'compact', 'music', 1);
	assert.deepEqual([music.w, music.lead, music.trail], [190 + 82 + 107, 82, 107]);
	const card = g.sizeFor('expanded', 'music');
	assert.equal(g.withPrivacy(card, 'expanded', 'music', 3), card, 'cards do not widen');
	assert.deepEqual(g.dotsPlace('compact', 'music', 56), {right: 20, cy: 28});
	assert.deepEqual(g.dotsPlace('idle', 'idle', 59.36), {right: 20, cy: 29.68});
	assert.deepEqual(g.dotsPlace('compact', 'music', 80), {right: 20, cy: 34}, '--vo clamped to 6');
	assert.deepEqual(g.dotsPlace('expanded', 'control-centre'), {right: 42, cy: 65.5});
	assert.deepEqual(g.dotsPlace('expanded', 'music'), {right: 30, cy: 68});
	assert.deepEqual(g.dotsPlace('expanded', 'timer'), {right: 30, cy: 43});
	assert.deepEqual(g.dotsPlace('drop', 'notification'), {right: 30, cy: 39.5});
	assert.deepEqual(g.dotsPlace('drop', 'claude-needs'), {right: 30, cy: 50.5});
	assert.deepEqual(g.dotsPlace('drop', 'usage-alert'), {right: 30, cy: 39.5});
	const e = g.dotsEase;
	assert.equal(e(0), 0);
	assert.equal(e(1), 1);
	assert.ok(e(0.5) > 0.9 && e(0.5) < 1, `cubic-bezier(.23,1,.32,1) is front-loaded (${e(0.5)})`);
	const linear = g.cubicBezier(0, 0, 1, 1);
	assert.ok(Math.abs(linear(0.3) - 0.3) < 1e-4);
});
