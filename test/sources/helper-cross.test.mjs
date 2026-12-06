// Cross-test of both halves: the REAL output of the Rust helper (island-helper GetView, captured on a private bus by
// tools/capture-helper-fixtures.sh into test/sources/fixtures/helper-views/*.json) feeds the client, and everything the
// client emits goes through CORE's REAL validator (extension/lib/view-model.js validateActivity).
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fresh, collector, settle, advance, world, assert, assertClean, nowFn } from './support.mjs';
import { FakeProxy, registerProxy, setOwner } from './fakes/gi-Gio.mjs';
import GLib from './fakes/gi-GLib.mjs';
import { HelperClient, BUS_NAME, OBJECT_PATH, IFACE } from '../../extension/sources/helper-client.js';
import { validateActivity, validateHelperView } from '../../extension/lib/view-model.js';

const dir = path.join(path.dirname(new URL(import.meta.url).pathname), 'fixtures/helper-views');
const meta = JSON.parse(fs.readFileSync(path.join(dir, '_meta.json'), 'utf8'));

/** A captured view with its absolute times moved from the capture clock to the test clock. */
function fixture(name, at = nowFn()) {
	const v = JSON.parse(fs.readFileSync(path.join(dir, `${name}.json`), 'utf8'));
	const d = at - meta[name];
	for (const n of v.claude.needs) {
		n.sinceMs += d;
	}
	for (const k of ['resetAt5h', 'resetAtWeek']) {
		if (v.claude[k] != null) {
			v.claude[k] += d;
		}
	}
	for (const t of v.timers) {
		if (t.endsAtMs > 0) {
			t.endsAtMs += d;
		}
	}
	return v;
}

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

async function play(name) {
	const r = rig();
	r.st.json = JSON.stringify(fixture(name));
	r.src.start();
	await settle();
	return r;
}

const NAMES = ['idle', 'claude-running', 'needs-you', 'timer-running', 'timers-running-and-paused', 'timer-paused', 'timer-done', 'usage',
	'usage-stale', 'downloads'];

test('the fixtures captured from the Rust helper exist and pass the CORE view validator', () => {
	for (const n of NAMES) {
		assert.ok(meta[n] > 1.7e12, `${n} has a capture time`);
		assert.notEqual(validateHelperView(JSON.stringify(fixture(n))), null, `${n} is a valid helper view`);
	}
});

test('every captured Rust view is understood by the client, and every emitted kind validates', async () => {
	for (const n of NAMES) {
		const { col, src } = await play(n);
		for (const e of col.log) {
			if (e.data !== null) {
				assert.notEqual(validateActivity(e.kind, e.data), null, `${n}: ${e.kind} must pass the CORE validator`);
			}
		}
		src.stop();
		assertClean(n);
	}
});

test('captured states give the expected activities', async () => {
	const nowMs = nowFn();
	let r = await play('idle');
	assert.equal(r.col.last('claude'), null);
	assert.equal(r.col.last('claude-needs'), null);
	assert.equal(r.col.last('timer'), null);
	r.src.stop();

	r = await play('claude-running');
	assert.equal(r.col.last('claude').running, 1);
	r.src.stop();

	r = await play('needs-you');
	const need = r.col.last('claude-needs');
	assert.deepEqual({ ...need, pid: typeof need.pid, sinceMs: typeof need.sinceMs }, { sessionId: 'capture-session-1',
		message: 'Claude needs your permission to use Bash', project: 'island', pid: 'number', sinceMs: 'number' });
	assert.ok(Math.abs(need.sinceMs - nowMs) < 5000, 'sinceMs rebased to the test clock');
	r.src.stop();

	r = await play('timers-running-and-paused');
	assert.equal(r.col.last('timer').label, 'tea', 'the running timer is the urgent one, the paused one waits');
	assert.ok(Math.abs(r.col.last('timer').endsAtMs - (nowMs + 600000)) < 5000);
	r.src.stop();

	r = await play('timer-paused');
	assert.equal(r.col.last('timer').label, 'eggs');
	assert.equal(r.col.last('timer').endsAtMs, 0, 'a paused timer has endsAtMs 0');
	r.src.stop();

	r = await play('usage');
	assert.equal(r.col.last('claude').usage5h, 41.5);
	assert.equal(r.col.last('claude').usageWeek, 12);
	r.src.stop();

	r = await play('usage-stale');
	assert.equal(r.col.last('claude').usage5h ?? null, null, 'a stale usage file shows nothing');
	r.src.stop();

	r = await play('downloads');
	assert.deepEqual(r.col.last('download'), { name: 'movie.mkv', bytes: 1000, rate: 0, active: 1 });
	r.src.stop();
});

test('timer flow on real captures: running, then paused alone, then finishing gives one timer-done', async () => {
	const { col, src, send } = rig();
	src.start();
	await settle();
	send(fixture('timers-running-and-paused'));
	await advance(100);
	assert.equal(col.last('timer').label, 'tea');
	send(fixture('timer-paused'));
	await advance(100);
	assert.equal(col.last('timer').label, 'eggs');
	assert.equal(col.last('timer').endsAtMs, 0);
	assert.notEqual(validateActivity('timer', col.last('timer')), null);
	send(fixture('timer-done'));
	await advance(100);
	assert.deepEqual(col.of('timer-done').map(e => e.data), [{ id: 't3', label: 'short' }]);
	assert.equal(col.last('timer'), null);
	send(fixture('timer-done'));
	await advance(100);
	assert.equal(col.of('timer-done').length, 1, 'only once');
	send(fixture('idle'));
	await advance(100);
	assert.equal(col.of('timer-done').length, 1);
	src.stop();
	assertClean();
});

test('usage: the 80 then 95 % alerts once per reset on a captured usage view, a stale one says nothing', async () => {
	const { col, src, send } = rig();
	src.start();
	await settle();
	const t0 = nowFn(); // one clock reading: the reset times must stay equal between views of the same window
	const feed = async (five, week = 10, resetShift = 0) => {
		const v = fixture('usage', t0);
		v.claude.usage5h = five;
		v.claude.usageWeek = week;
		v.claude.resetAt5h += resetShift;
		send(v);
		await advance(100);
	};
	await feed(70);
	await feed(79);
	assert.equal(col.of('usage-alert').length, 0);
	await feed(81.4);
	await feed(90);
	await feed(96);
	await feed(97);
	assert.deepEqual(col.of('usage-alert').map(e => e.data), [{ window: '5h', percent: 81 }, { window: '5h', percent: 96 }]);
	for (const e of col.of('usage-alert')) {
		assert.notEqual(validateActivity('usage-alert', e.data), null);
	}
	send(fixture('usage-stale')); // nulls in the view, state kept
	await advance(100);
	assert.equal(col.of('usage-alert').length, 2);
	assert.equal(col.last('claude').usage5h, null, 'stale: no usage number');
	await feed(3, 10, 5 * 3600e3); // a new window (reset time moved): silent baseline, then alerts again
	await feed(83, 10, 5 * 3600e3);
	assert.equal(col.of('usage-alert').length, 3);
	await feed(3, 96, 5 * 3600e3); // the week window
	assert.deepEqual(col.of('usage-alert').at(-1).data, { window: 'week', percent: 96 });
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
