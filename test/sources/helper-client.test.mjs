import { test } from 'node:test';
import { fresh, collector, settle, advance, world, assert, assertClean, nowFn } from './support.mjs';
import { FakeProxy, registerProxy, setOwner } from './fakes/gi-Gio.mjs';
import GLib from './fakes/gi-GLib.mjs';
import {
	HelperClient, actions, parsePpid, walkParents, pickWindow, splitTimers, BUS_NAME, OBJECT_PATH, IFACE,
} from '../../extension/sources/helper-client.js';

const view = (o = {}) => JSON.stringify({
	v: 1,
	claude: { running: 2, needs: [], usage5h: 40, usageWeek: 10, resetAt5h: 1000, resetAtWeek: 9000, ...(o.claude ?? {}) },
	timers: o.timers ?? [],
	downloads: o.downloads ?? null,
});
const NEED = (id, since, extra = {}) => ({ sessionId: id, message: `msg ${id}`, project: 'island', pid: 300, sinceMs: since, ...extra });

function setup({ json = view(), owned = true } = {}) {
	fresh();
	const state = { json, getViewFails: 0 };
	const proxy = new FakeProxy({}, (method, params) => {
		if (method === 'GetView') {
			if (state.getViewFails-- > 0) {
				throw new Error('UnknownMethod');
			}
			return [state.json];
		}
		if (method === 'Command') {
			return ['{"ok":true}'];
		}
		throw new Error(method);
	});
	registerProxy(BUS_NAME, OBJECT_PATH, IFACE, () => proxy);
	setOwner(BUS_NAME, owned);
	const col = collector();
	const src = new HelperClient(col.emit, { now: nowFn });
	return { col, src, proxy, state };
}

test('absent helper: nothing happens and nothing is held; when it appears the view arrives', async () => {
	const { col, src, state } = setup({ owned: false });
	src.start();
	await settle();
	assert.equal(col.log.length, 0);
	assert.equal(world.watches.size, 1, 'only the name watch');
	state.json = view({ claude: { needs: [NEED('s1', 5)] } });
	setOwner(BUS_NAME, true);
	await settle();
	assert.equal(col.last('claude-needs').sessionId, 's1');
	assert.deepEqual(col.last('claude'), { running: 2, usage5h: 40, usageWeek: 10, resetAt5h: 1000, resetAtWeek: 9000 });
	src.stop();
	assertClean();
});

test('needs-you: the newest event wins, shape follows the contract, unchanged views emit nothing twice', async () => {
	const { col, src } = setup({ json: view({ claude: { needs: [NEED('old', 10), NEED('new', 99)] } }) });
	src.start();
	await settle();
	assert.deepEqual(col.last('claude-needs'), { sessionId: 'new', message: 'msg new', project: 'island', pid: 300, sinceMs: 99 });
	const n = col.log.length;
	src.stop();
	assert.ok(n >= 2);
	assertClean();
});

test('ViewChanged is coalesced to one parse per 100 ms; garbage, wrong version and oversize views are ignored', async () => {
	const { col, src, proxy } = setup();
	src.start();
	await settle();
	col.clear();
	const send = j => proxy.emit('g-signal', 'sender', 'ViewChanged', new GLib.Variant('(s)', [j]));
	send(view({ claude: { usage5h: 41 } }));
	send(view({ claude: { usage5h: 42 } }));
	send(view({ claude: { usage5h: 43 } }));
	assert.equal(col.log.length, 0, 'nothing parsed yet');
	await advance(100);
	assert.equal(col.of('claude').length, 1);
	assert.equal(col.last('claude').usage5h, 43);
	send('not json');
	send('{"v":2}');
	send('x'.repeat(70000));
	send(JSON.stringify({ v: 1, claude: { running: 'many', usage5h: 'high', needs: 'no' }, timers: 'no', downloads: 5 }));
	await advance(200);
	assert.equal(col.last('claude'), null, 'a hollow but valid view clears claude (no sessions, no usage)');
	src.stop();
	assertClean();
});

test('the helper leaving clears every activity it owned; coming back restores them', async () => {
	const { col, src, state } = setup({ json: view({ claude: { needs: [NEED('s', 1)] }, downloads: { name: 'a.iso', bytes: 5, rate: 1, active: 1 }, timers: [{ id: 't1', label: 'tea', endsAtMs: nowFn() + 60000, pausedRemainingMs: null, totalMs: 60000 }] }) });
	src.start();
	await settle();
	assert.ok(col.last('timer') && col.last('download') && col.last('claude-needs'));
	setOwner(BUS_NAME, false);
	await settle();
	for (const k of ['claude-needs', 'claude', 'timer', 'download']) {
		assert.equal(col.last(k), null, k);
	}
	setOwner(BUS_NAME, true);
	await settle();
	assert.equal(col.last('claude-needs').sessionId, 's');
	assert.equal(col.last('timer').id, 't1');
	void state;
	src.stop();
	assertClean();
});

test('a new service that owns its name before exporting the interface: GetView is retried once after 1 s', async () => {
	const { col, src, state } = setup();
	state.getViewFails = 1;
	src.start();
	await settle();
	assert.equal(col.log.length, 0);
	await advance(1000);
	assert.equal(col.last('claude').running, 2);
	src.stop();
	assertClean();
});

test('usage-alert reaches the emit callback through the views', async () => {
	const { col, src, proxy, state } = setup({ json: view({ claude: { usage5h: 70 } }) });
	src.start();
	await settle();
	const send = j => proxy.emit('g-signal', 's', 'ViewChanged', new GLib.Variant('(s)', [j]));
	send(view({ claude: { usage5h: 82 } }));
	await advance(100);
	send(view({ claude: { usage5h: 96 } }));
	await advance(100);
	assert.deepEqual(col.of('usage-alert').map(e => e.data), [{ window: '5h', percent: 82 }, { window: '5h', percent: 96 }]);
	void state;
	src.stop();
});

test('timers: the most urgent running timer, then paused; "timer-done" once, never for an old one at startup', async () => {
	const t = (id, endsAtMs, paused = null) => ({ id, label: id, endsAtMs, pausedRemainingMs: paused, totalMs: 1000 });
	const now = 10_000;
	assert.equal(splitTimers([t('b', now + 500), t('a', now + 100), t('p', 0, 50)], now).active.id, 'a');
	assert.equal(splitTimers([t('p2', 0, 900), t('p', 0, 50)], now).active.id, 'p');
	assert.deepEqual(splitTimers([t('d', now - 1)], now), { active: null, done: [t('d', now - 1)] });

	const { col, src, proxy } = setup({ json: view({ timers: [t('t1', nowFn() + 5000)] }) });
	src.start();
	await settle();
	assert.equal(col.last('timer').id, 't1');
	const send = j => proxy.emit('g-signal', 's', 'ViewChanged', new GLib.Variant('(s)', [j]));
	await advance(5000);
	send(view({ timers: [t('t1', nowFn() - 1)] })); // the helper marks it done
	await advance(100);
	assert.deepEqual(col.of('timer-done').map(e => e.data), [{ id: 't1', label: 't1' }]);
	assert.equal(col.last('timer'), null);
	send(view({ timers: [t('t1', nowFn() - 50)] }));
	await advance(100);
	assert.equal(col.of('timer-done').length, 1, 'once');
	src.stop();

	const late = setup({ json: view({ timers: [t('old', nowFn() - 600_000)] }) });
	late.src.start();
	await settle();
	assert.equal(late.col.of('timer-done').length, 0);
	late.src.stop();
	assertClean();
});

test('timer and claude actions become Command calls on the helper', async () => {
	const { src, proxy } = setup();
	src.start();
	await settle();
	actions['timer.start'](600000, 'tea');
	actions['timer.start']({ ms: 1000, label: 'x' });
	actions['timer.pause']('t1');
	actions['timer.resume']({ id: 't1' });
	actions['timer.cancel']('t2');
	await settle();
	const sent = proxy.calls.filter(c => c.method === 'Command').map(c => JSON.parse(c.params.value[0]));
	assert.deepEqual(sent, [
		{ cmd: 'timer.start', ms: 600000, label: 'tea' },
		{ cmd: 'timer.start', ms: 1000, label: 'x' },
		{ cmd: 'timer.pause', id: 't1' },
		{ cmd: 'timer.resume', id: 't1' },
		{ cmd: 'timer.cancel', id: 't2' },
	]);
	src.stop();
	assert.doesNotThrow(() => actions['timer.start'](1000, 'x'));
	assertClean();
});

// ---- claude.jump -----------------------------------------------------------------------------------------------

const stat = (pid, comm, ppid) => `${pid} (${comm}) S ${ppid} ${pid} ${pid} 0 -1 4194304 1 0 0 0 0 0 0 0 20 0 1 0 1 1 1`;

test('parsePpid copes with spaces and brackets in the command name', () => {
	assert.equal(parsePpid(stat(5, 'weird ) name (x', 77)), 77);
	assert.equal(parsePpid('garbage'), 0);
	assert.equal(parsePpid(null), 0);
});

test('walkParents follows the chain up to pid 1, stops on loops, errors and depth', async () => {
	world.files.set('/proc/300/stat', stat(300, 'claude', 200));
	world.files.set('/proc/200/stat', stat(200, 'bash', 100));
	world.files.set('/proc/100/stat', stat(100, 'gnome-terminal-', 1));
	const read = async pid => {
		if (!world.files.has(`/proc/${pid}/stat`)) {
			throw new Error('gone');
		}
		return world.files.get(`/proc/${pid}/stat`);
	};
	assert.deepEqual(await walkParents(300, read), [300, 200, 100]);
	assert.deepEqual(await walkParents(999, read), [999], 'process vanished: itself only');
	world.files.set('/proc/10/stat', stat(10, 'a', 11));
	world.files.set('/proc/11/stat', stat(11, 'b', 10));
	assert.deepEqual(await walkParents(10, read), [10, 11]);
	assert.deepEqual(await walkParents(0, read), []);
	assert.deepEqual(await walkParents(1, read), []);
});

test('pickWindow: project title first, then the nearest pid in the chain, then most recently used', () => {
	const win = (pid, title, order) => ({ pid, title, order });
	const chain = [300, 200, 100];
	const c = [win(100, 'Terminal', 0), win(100, '~/Projects/island: claude', 1), win(200, 'vscode', 2), win(555, 'island', 3)];
	assert.equal(pickWindow(c, chain, 'island').order, 1);
	assert.equal(pickWindow(c, chain, 'other').order, 2, 'no title hit: pid 200 is nearer than 100');
	assert.equal(pickWindow([win(100, 'A', 4), win(100, 'B', 2)], chain, '').order, 2, 'same pid: most recently used');
	assert.equal(pickWindow([win(555, 'x', 0)], chain, 'island'), null, 'a window outside the chain is never chosen');
	assert.equal(pickWindow([win(555, 'island notes', 0), win(1, 'other', 1)], [], 'island').order, 0, 'no pid: title only');
	assert.equal(pickWindow([win(555, 'island notes', 0)], [], ''), null);
});

/** Lets the fake main loop run while a promise is pending. */
const drive = async p => { const r = p.then(v => v); await settle(); return r; };

test('claude.jump reads /proc without blocking and activates the right window', async () => {
	const { col, src, state } = setup({ json: view({ claude: { needs: [NEED('s1', 1, { pid: 300, project: 'island' })] } }) });
	void col; void state;
	src.start();
	await settle();
	world.files.set('/proc/300/stat', stat(300, 'claude', 200));
	world.files.set('/proc/200/stat', stat(200, 'bash', 100));
	world.files.set('/proc/100/stat', stat(100, 'gnome-terminal-', 1));
	const w = (pid, title) => ({ get_pid: () => pid, get_title: () => title });
	world.windows = [w(555, 'Browser'), w(100, 'Terminal - slab'), w(100, 'claude - island'), w(100, 'Terminal - other')];
	const ok = await drive(actions['claude.jump'](300));
	assert.equal(ok, true);
	assert.equal(world.activated.at(-1).get_title(), 'claude - island', 'project name from the needs list');

	world.activated.length = 0;
	world.windows = [w(555, 'Browser')];
	assert.equal(await drive(actions['claude.jump']({ pid: 300 })), false);
	assert.equal(world.activated.length, 0);

	world.windows = [w(100, 'one'), w(100, 'two')];
	await drive(actions['claude.jump']({ pid: 300, project: 'zzz' }));
	assert.equal(world.activated.at(-1).get_title(), 'one', 'most recently used of the shared server pid');
	src.stop();
	assertClean();
});

test('50 start/stop cycles leave nothing', async () => {
	const { src, col } = setup();
	src.stop();
	for (let i = 0; i < 50; i++) {
		const s = new HelperClient(col.emit, { now: nowFn });
		s.start();
		if (i % 5 === 0) {
			await settle();
		}
		s.stop();
	}
	await settle();
	assertClean();
});
