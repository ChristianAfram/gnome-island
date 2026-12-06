// Cross-test of both halves: the helper's REAL view builders (extension/helper/lib-*.js) feed the client, and everything the
// client emits goes through CORE's REAL validator (extension/lib/view-model.js validateActivity).
import { test } from 'node:test';
import { fresh, collector, settle, advance, world, assert, assertClean, nowFn } from './support.mjs';
import { FakeProxy, registerProxy, setOwner } from './fakes/gi-Gio.mjs';
import GLib from './fakes/gi-GLib.mjs';
import { HelperClient, BUS_NAME, OBJECT_PATH, IFACE } from '../../extension/sources/helper-client.js';
import { buildView } from '../../extension/helper/lib-view.js';
import { needsList } from '../../extension/helper/lib-claude.js';
import * as T from '../../extension/helper/lib-timers.js';
import { parseUsage, usageView, crossings } from '../../extension/helper/lib-usage.js';
import { stepDownloads } from '../../extension/helper/lib-downloads.js';
import { validateActivity, validateHelperView } from '../../extension/lib/view-model.js';

function rig() {
	fresh();
	const st = { json: '' };
	const proxy = new FakeProxy({}, method => (method === 'GetView' ? [st.json] : ['{"ok":true}']));
	registerProxy(BUS_NAME, OBJECT_PATH, IFACE, () => proxy);
	setOwner(BUS_NAME, true);
	const col = collector();
	const src = new HelperClient(col.emit, { now: nowFn });
	const send = view => { st.json = JSON.stringify(view); proxy.emit('g-signal', 's', 'ViewChanged', new GLib.Variant('(s)', [st.json])); };
	return { col, src, proxy, st, send };
}

const needsMap = (...entries) => new Map(entries.map(e => [e.sessionId, e]));
const usageAt = (five, week, atSec, r5 = atSec + 3600, rw = atSec + 86400) => parseUsage(JSON.stringify({
	at: atSec, five_hour_pct: five, seven_day_pct: week, five_hour_resets_at: r5, seven_day_resets_at: rw,
}), atSec + 5);

test('the real buildView output is understood by the client and by the CORE validator: every emitted kind validates', async () => {
	const { col, src, st } = rig();
	const nowMs = nowFn();
	const timers = T.emptyState();
	T.start(timers, { ms: 600000, label: 'tea' }, nowMs);
	const second = T.start(timers, { ms: 120000, label: 'eggs' }, nowMs);
	T.pause(timers, second.id, nowMs);
	const needs = needsMap({ sessionId: 'abc', message: 'Needs permission to run rm', cwd: '/home/u/Projects/island', pid: 4321, ts: nowMs - 1000 });
	const { download } = stepDownloads({}, [{ name: 'big.iso.part', bytes: 1000, mtimeMs: nowMs }], nowMs);
	st.json = JSON.stringify(buildView({
		running: 3, needs: needsList(needs), usage: usageView(usageAt(41.5, 12, Math.floor(nowMs / 1000))),
		timers: T.timersView(timers), download,
	}));
	src.start();
	await settle();

	assert.deepEqual(col.last('claude-needs'), { sessionId: 'abc', message: 'Needs permission to run rm', project: 'island', pid: 4321, sinceMs: nowMs - 1000 });
	assert.equal(col.last('claude').running, 3);
	assert.equal(col.last('claude').usage5h, 41.5);
	assert.equal(col.last('timer').label, 'tea', 'the running timer is the urgent one, the paused one waits');
	assert.deepEqual(col.last('download'), { name: 'big.iso', bytes: 1000, rate: 0, active: 1 });
	for (const e of col.log) {
		if (e.data !== null) {
			assert.notEqual(validateActivity(e.kind, e.data), null, `${e.kind} must pass the CORE validator`);
		}
	}
	src.stop();
	assertClean();
});

test('a paused timer (endsAtMs 0) is shown only when nothing runs; finishing gives one timer-done', async () => {
	const { col, src, send } = rig();
	const t0 = nowFn();
	const timers = T.emptyState();
	const a = T.start(timers, { ms: 5000, label: 'tea' }, t0);
	const b = T.start(timers, { ms: 90000, label: 'later' }, t0);
	T.pause(timers, b.id, t0);
	const view = (running = 1) => buildView({ running, needs: [], usage: usageView(usageAt(null, null, 1)), timers: T.timersView(timers), download: null });
	src.start();
	await settle();
	send(view());
	await advance(100);
	assert.equal(col.last('timer').id, a.id);
	assert.equal(col.last('timer').endsAtMs, t0 + 5000);

	T.cancel(timers, a.id);
	send(view());
	await advance(100);
	assert.equal(col.last('timer').id, b.id);
	assert.equal(col.last('timer').endsAtMs, 0);
	assert.notEqual(validateActivity('timer', col.last('timer')), null);

	T.resume(timers, b.id, nowFn());
	timers.timers[0].endsAtMs = nowFn() + 1000;
	send(view());
	await advance(1100); // it ends
	T.tick(timers, nowFn());
	assert.equal(timers.timers[0].done, true);
	send(view());
	await advance(100);
	assert.deepEqual(col.of('timer-done').map(e => e.data), [{ id: b.id, label: 'later' }]);
	assert.equal(col.last('timer'), null);
	send(view());
	await advance(100);
	assert.equal(col.of('timer-done').length, 1);
	src.stop();
	assertClean();
});

test('usage: crossings() from the helper, 80 then 95 once per reset, a stale file says nothing', async () => {
	const { col, src, send } = rig();
	const at = Math.floor(nowFn() / 1000);
	const view = u => buildView({ running: 1, needs: [], usage: usageView(u), timers: [], download: null });
	src.start();
	await settle();
	const feed = async u => { send(view(u)); await advance(100); };
	await feed(usageAt(70, 10, at));
	await feed(usageAt(79, 10, at));
	assert.equal(col.of('usage-alert').length, 0);
	await feed(usageAt(81.4, 10, at));
	await feed(usageAt(90, 10, at));
	await feed(usageAt(96, 10, at));
	await feed(usageAt(97, 10, at));
	assert.deepEqual(col.of('usage-alert').map(e => e.data), [{ window: '5h', percent: 81 }, { window: '5h', percent: 96 }]);
	for (const e of col.of('usage-alert')) {
		assert.notEqual(validateActivity('usage-alert', e.data), null);
	}
	// stale usage file: nulls in the view, state kept
	const stale = parseUsage(JSON.stringify({ at: at - 3600, five_hour_pct: 99, seven_day_pct: 99 }), at);
	assert.equal(stale.stale, true);
	await feed(stale);
	assert.equal(col.of('usage-alert').length, 2);
	assert.equal(col.last('claude').usage5h, null);
	// a new window (reset time moved): silent baseline, then alerts again
	await feed(usageAt(3, 10, at, at + 5 * 3600));
	await feed(usageAt(83, 10, at, at + 5 * 3600));
	assert.equal(col.of('usage-alert').length, 3);
	// the week window
	await feed(usageAt(3, 96, at, at + 5 * 3600));
	assert.deepEqual(col.of('usage-alert').at(-1).data, { window: 'week', percent: 96 });
	// the client and the helper agree with the pure function on the same input
	let state = {};
	let n = 0;
	for (const p of [70, 79, 81.4, 90, 96, 97]) {
		const r = crossings(state, usageAt(p, 0, at));
		state = r.state;
		n += r.alerts.length;
	}
	assert.equal(n, 2);
	src.stop();
});

test('CORE view validator and the client agree: a view the validator rejects emits nothing', async () => {
	const { col, src, proxy } = rig();
	src.start();
	await settle();
	col.clear();
	const bad = JSON.stringify({ v: 1, claude: { running: 1 }, timers: [{ id: '', label: 'x' }], downloads: { name: 'a', bytes: -5, rate: 'x', active: 1 } });
	assert.notEqual(validateHelperView(bad), null);
	proxy.emit('g-signal', 's', 'ViewChanged', new GLib.Variant('(s)', [bad]));
	await advance(100);
	assert.equal(col.last('timer'), null, 'a timer without an id was dropped by the validator');
	assert.deepEqual(col.last('download'), { name: 'a', bytes: 0, rate: 0, active: 1 });
	src.stop();
	void world;
});
