// Node unit tests for the pure helper modules. Run: node --test test/helper/
import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../../extension/helper/lib-claude.js';
import * as U from '../../extension/helper/lib-usage.js';
import * as D from '../../extension/helper/lib-downloads.js';
import * as T from '../../extension/helper/lib-timers.js';
import { parseCommand } from '../../extension/helper/lib-command.js';
import { buildView, throttleDecision } from '../../extension/helper/lib-view.js';

const NOW = 1_800_000_000_000;

test('claude: parseEvent accepts a needs event and clamps', () => {
	const ev = C.parseEvent(JSON.stringify({ sessionId: 'abc', event: 'needs', message: 'x'.repeat(500), cwd: '/home/u/proj/', pid: 42, ts: NOW }), 'abc', NOW);
	assert.equal(ev.event, 'needs');
	assert.equal(ev.message.length, 200);
	assert.equal(ev.pid, 42);
	assert.equal(C.basename(ev.cwd), 'proj');
});
test('claude: parseEvent rejects bad input', () => {
	for (const bad of ['', 'nope', '[]', '{}', JSON.stringify({ sessionId: '../x', event: 'needs' }), JSON.stringify({ sessionId: 'abc', event: 'boom' }), JSON.stringify({ sessionId: 'abc', event: 'needs' }) + ' '.repeat(C.MAX_EVENT_BYTES)]) {
		assert.equal(C.parseEvent(bad, undefined, NOW), null, bad.slice(0, 30));
	}
	assert.equal(C.parseEvent(JSON.stringify({ sessionId: 'abc', event: 'needs' }), 'other', NOW), null, 'file name must match sessionId');
});
test('claude: future or missing ts falls back to now, pid garbage to 0', () => {
	const ev = C.parseEvent(JSON.stringify({ sessionId: 'a', event: 'needs', ts: NOW + 9e9, pid: -3 }), 'a', NOW);
	assert.equal(ev.ts, NOW);
	assert.equal(ev.pid, 0);
});
test('claude: needs map apply, clear, expiry', () => {
	const needs = new Map();
	const mk = (event, ts, extra = {}) => C.parseEvent(JSON.stringify({ sessionId: 's1', event, message: 'm', cwd: '/a/b', pid: 7, ts, ...extra }), 's1', NOW);
	assert.equal(C.applyEvent(needs, mk('needs', NOW)), true);
	assert.equal(C.applyEvent(needs, mk('needs', NOW)), false, 'same event is no change');
	assert.deepEqual(C.needsList(needs), [{ sessionId: 's1', message: 'm', project: 'b', pid: 7, sinceMs: NOW }]);
	assert.equal(C.applyEvent(needs, mk('clear', NOW - 10)), false, 'older clear does not clear a newer need');
	assert.equal(C.applyEvent(needs, mk('clear', NOW + 1)), true);
	assert.equal(needs.size, 0);
	C.applyEvent(needs, mk('needs', NOW));
	assert.deepEqual(C.expireNeeds(needs, NOW + 1000, () => false), ['s1'], 'dead pid expires');
	C.applyEvent(needs, mk('needs', NOW));
	assert.deepEqual(C.expireNeeds(needs, NOW + 1000, () => true), []);
	assert.deepEqual(C.expireNeeds(needs, NOW + C.NEEDS_TTL_MS + 1, () => true), ['s1'], 'older than 6 h expires');
	C.applyEvent(needs, mk('needs', NOW, { pid: 0 }));
	assert.deepEqual(C.expireNeeds(needs, NOW + 1000, () => false), [], 'pid 0 = unknown: only age counts');
});
test('claude: needs list is bounded', () => {
	const needs = new Map();
	for (let i = 0; i < 50; i++) {
		C.applyEvent(needs, { sessionId: `s${i}`, event: 'needs', message: '', cwd: '', pid: 0, ts: NOW + i });
	}
	assert.equal(needs.size, C.MAX_NEEDS);
});
test('claude: isClaudeProc checks comm, argv0 and the browser bridge', () => {
	assert.equal(C.isClaudeProc('claude\n', '/home/u/.local/bin/claude\0--resume\0'), true);
	assert.equal(C.isClaudeProc('claude\n', '/x/native-binary/claude\0'), true);
	assert.equal(C.isClaudeProc('claude\n', 'ugrep\0-r\0foo\0'), false, 'tool carrying the comm claude');
	assert.equal(C.isClaudeProc('vs-claude\n', '/usr/share/vs-claude/vs-claude\0'), false);
	assert.equal(C.isClaudeProc('claude\n', '/home/u/.local/bin/claude\0--chrome-native-host\0'), false);
});
test('claude: staleClearFiles', () => {
	const r = C.staleClearFiles([{ id: 'a', event: 'clear', mtimeMs: NOW - 120e3 }, { id: 'b', event: 'clear', mtimeMs: NOW - 5e3 }, { id: 'c', event: 'needs', mtimeMs: NOW - 999e3 }], NOW);
	assert.deepEqual(r, ['a']);
});

test('usage: parses the real file format incl. string numbers', () => {
	const u = U.parseUsage('{"at":1796568861,"five_hour_pct":9.0,"five_hour_resets_at":"1796584199","seven_day_pct":"47.0","seven_day_resets_at":"1796993999"}', 1796568900);
	assert.deepEqual(u, { ok: true, stale: false, five: 9, week: 47, resetFiveMs: 1796584199000, resetWeekMs: 1796993999000 });
	assert.deepEqual(U.usageView(u), { usage5h: 9, usageWeek: 47, resetAt5h: 1796584199000, resetAtWeek: 1796993999000 });
});
test('usage: stale or broken shows nothing; values clamp', () => {
	const stale = U.parseUsage('{"at":1,"five_hour_pct":50}', 1e9);
	assert.equal(stale.stale, true);
	assert.deepEqual(U.usageView(stale), { usage5h: null, usageWeek: null, resetAt5h: null, resetAtWeek: null });
	assert.equal(U.parseUsage('garbage', 5).ok, false);
	assert.equal(U.parseUsage('{"at":5,"five_hour_pct":250,"seven_day_pct":-3}', 6).five, 100);
	assert.equal(U.parseUsage('{"at":5,"five_hour_pct":250,"seven_day_pct":-3}', 6).week, 0);
});
test('usage: crossings fire once per level per reset, never on the first reading', () => {
	const mk = (five, reset = 1000) => ({ ok: true, stale: false, five, week: null, resetFiveMs: reset, resetWeekMs: null });
	let r = U.crossings({}, mk(85));
	assert.deepEqual(r.alerts, [], 'already high at start: baseline only');
	r = U.crossings(r.state, mk(90));
	assert.deepEqual(r.alerts, []);
	r = U.crossings(r.state, mk(96));
	assert.deepEqual(r.alerts, [{ window: '5h', percent: 96, level: 95 }]);
	r = U.crossings(r.state, mk(97));
	assert.deepEqual(r.alerts, []);
	r = U.crossings(r.state, mk(10, 2000)); // reset
	assert.deepEqual(r.alerts, []);
	r = U.crossings(r.state, mk(81, 2000));
	assert.deepEqual(r.alerts, [{ window: '5h', percent: 81, level: 80 }]);
	let s = U.crossings({}, mk(10)).state;
	r = U.crossings(s, mk(96)); // jump over both levels: one alert, the highest
	assert.deepEqual(r.alerts.map(a => a.level), [95]);
});

test('downloads: partial names, rate, active window', () => {
	assert.equal(D.isPartial('a.crdownload'), true);
	assert.equal(D.isPartial('a.part'), true);
	assert.equal(D.isPartial('a.zip'), false);
	assert.equal(D.cleanName('movie.mkv.part'), 'movie.mkv');
	let s = { files: new Map() };
	let r = D.stepDownloads(s, [{ name: 'a.zip.part', bytes: 1000, mtimeMs: NOW }, { name: 'b.txt', bytes: 5, mtimeMs: NOW }], NOW);
	assert.deepEqual(r.download, { name: 'a.zip', bytes: 1000, rate: 0, active: 1 });
	r = D.stepDownloads(r.state, [{ name: 'a.zip.part', bytes: 3000, mtimeMs: NOW + 1000 }], NOW + 1000);
	assert.equal(r.download.bytes, 3000);
	assert.equal(r.download.rate, 2000);
	r = D.stepDownloads(r.state, [{ name: 'a.zip.part', bytes: 3000, mtimeMs: NOW + 1000 }], NOW + 60e3);
	assert.equal(r.download, null, 'stalled file is not active');
	r = D.stepDownloads(r.state, [], NOW + 61e3);
	assert.equal(r.download, null);
});
test('downloads: two files, the one changed last is featured, active counts both', () => {
	const r = D.stepDownloads({ files: new Map() }, [{ name: 'a.part', bytes: 1, mtimeMs: NOW - 5000 }, { name: 'b.crdownload', bytes: 2, mtimeMs: NOW - 1000 }], NOW);
	assert.equal(r.download.name, 'b');
	assert.equal(r.download.active, 2);
});

test('timers: parseDuration', () => {
	const cases = { '10m': 600e3, '90s': 90e3, '1h30m': 5400e3, '1h': 3600e3, '45': 2700e3, '2:30': 150e3, '1.5': 90e3, '5 min': 300e3 };
	for (const [k, v] of Object.entries(cases)) {
		assert.equal(T.parseDuration(k), v, k);
	}
	for (const bad of ['', 'abc', '10x', '-5m', null]) {
		assert.equal(T.parseDuration(bad), null, String(bad));
	}
});
test('timers: start, pause, resume, finish, drop', () => {
	const s = T.emptyState();
	assert.equal(T.start(s, { ms: 500, label: 'x' }, NOW).ok, false);
	assert.equal(T.start(s, { ms: T.MAX_MS + 1, label: 'x' }, NOW).ok, false);
	const { id } = T.start(s, { ms: 60e3, label: 'tea\n' }, NOW);
	assert.equal(id, 't1');
	assert.equal(s.timers[0].label, 'tea');
	assert.equal(T.nextWake(s, NOW), 60e3);
	assert.equal(T.pause(s, id, NOW + 20e3).ok, true);
	assert.equal(s.timers[0].pausedRemainingMs, 40e3);
	assert.equal(T.nextWake(s, NOW + 99e3), null, 'paused: nothing pending');
	assert.equal(T.pause(s, id, NOW).ok, false);
	assert.equal(T.resume(s, id, NOW + 100e3).ok, true);
	assert.equal(s.timers[0].endsAtMs, NOW + 140e3);
	assert.equal(T.tick(s, NOW + 139e3), false);
	assert.equal(T.tick(s, NOW + 140e3), true);
	assert.equal(T.timersView(s)[0].done, true);
	assert.equal(T.tick(s, NOW + 140e3 + T.DONE_KEEP_MS + 1), true);
	assert.equal(s.timers.length, 0);
	assert.equal(T.cancel(s, 't1').ok, false);
});
test('timers: view order and limit', () => {
	const s = T.emptyState();
	T.start(s, { ms: 300e3, label: 'late' }, NOW);
	T.start(s, { ms: 100e3, label: 'soon' }, NOW);
	const paused = T.start(s, { ms: 50e3, label: 'paused' }, NOW).id;
	T.pause(s, paused, NOW);
	assert.deepEqual(T.timersView(s).map(t => t.label), ['soon', 'late', 'paused']);
	for (let i = 0; i < 40; i++) {
		T.start(s, { ms: 1e5, label: 'n' }, NOW);
	}
	assert.equal(s.timers.length, T.MAX_TIMERS);
});
test('timers: persistence round trip, restart keeps ids, late timers are not revived', () => {
	const s = T.emptyState();
	T.start(s, { ms: 600e3, label: 'tea' }, NOW);
	const p = T.start(s, { ms: 300e3, label: 'p' }, NOW).id;
	T.pause(s, p, NOW + 1000);
	const r = T.restore(T.serialize(s), NOW + 5000);
	assert.deepEqual(T.timersView(r), T.timersView(s));
	assert.equal(T.start(r, { ms: 5000, label: 'new' }, NOW).id, 't3');
	const late = T.restore(T.serialize(s), NOW + 10 * 60e3 + T.RESTORE_LATE_MS + 5000);
	assert.deepEqual(late.timers.map(t => t.label), ['p'], 'ended long ago: dropped');
	const justEnded = T.restore(T.serialize(s), NOW + 600e3 + 2000);
	assert.equal(justEnded.timers.find(t => t.label === 'tea').done, true, 'just ended: shows as done');
	assert.equal(T.restore('garbage', NOW).timers.length, 0);
	assert.equal(T.restore(JSON.stringify({ timers: [{ id: 'evil', totalMs: 1 }, { id: 't1', totalMs: 5000, endsAtMs: 'x' }] }), NOW).timers.length, 0);
});

test('command: valid commands', () => {
	assert.deepEqual(parseCommand('{"cmd":"timer.start","ms":600000,"label":"tea"}'), { ok: true, cmd: 'timer.start', args: { ms: 600000, label: 'tea' } });
	assert.deepEqual(parseCommand('{"cmd":"timer.start","args":{"ms":5000}}').args, { ms: 5000, label: '' });
	assert.equal(parseCommand('{"cmd":"timer.cancel","id":"t12"}').args.id, 't12');
	assert.equal(parseCommand('{"cmd":"timer.pause","id":"t1"}').ok, true);
	assert.equal(parseCommand('{"cmd":"timer.resume","id":"t1"}').ok, true);
	assert.equal(parseCommand('{"cmd":"claude.clear","sessionId":"abc-1"}').args.sessionId, 'abc-1');
});
test('command: everything else is refused', () => {
	const bad = ['', 'x', '[]', 'null', '{"cmd":5}', '{"cmd":"rm.all"}', '{"cmd":"timer.start","ms":10}', '{"cmd":"timer.start","ms":"abc"}', '{"cmd":"timer.start","ms":5000,"label":{"a":1}}',
		'{"cmd":"timer.cancel","id":"../etc"}', '{"cmd":"timer.cancel"}', '{"cmd":"claude.clear","sessionId":"a/b"}', '{"cmd":"__proto__"}'];
	for (const b of bad) {
		assert.equal(parseCommand(b).ok, false, b);
	}
	assert.equal(parseCommand(' '.repeat(70000)).ok, false);
	assert.equal(parseCommand(`{"cmd":"timer.start","ms":5000,"label":"${'é'.repeat(40000)}"}`).error, 'too large', 'bytes, not characters');
	assert.equal(parseCommand(undefined).ok, false);
	assert.equal(parseCommand('{"cmd":"timer.start","ms":5000,"label":"' + 'x'.repeat(500) + '"}').args.label.length, 200);
});

test('view: shape and throttle', () => {
	const v = buildView({ running: 2, needs: [], usage: { usage5h: 1, usageWeek: 2, resetAt5h: 3, resetAtWeek: 4 }, timers: [], download: null });
	assert.deepEqual(Object.keys(v), ['v', 'claude', 'timers', 'downloads']);
	assert.deepEqual(Object.keys(v.claude), ['running', 'needs', 'usage5h', 'usageWeek', 'resetAt5h', 'resetAtWeek']);
	assert.equal(v.v, 1);
	assert.deepEqual(throttleDecision('a', 'a', 0, 1000), { emit: false, waitMs: 0 });
	assert.deepEqual(throttleDecision('a', 'b', 0, 1000), { emit: true, waitMs: 0 });
	assert.deepEqual(throttleDecision('a', 'b', 900, 1000), { emit: false, waitMs: 150 });
});
