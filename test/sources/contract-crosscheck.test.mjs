// Source half of the source <-> view cross-check (table: test/contract-table.mjs). All seven sources run together
// in the fake shell on a busy desktop (music, OSD, a notification, camera, charging, helper with needs-you, usage
// over 80 %, a running and a finished timer, a download, control state); every object emitted must have exactly the
// table's fields with the table's units, and every action in the table must be registered by a source or by CORE.
import { test } from 'node:test';
import fs from 'node:fs';
import { fresh, collector, advance, settle, world, assert, assertClean, nowFn } from './support.mjs';
import Gio, { FakeProxy, registerProxy, setOwner } from './fakes/gi-Gio.mjs';
import GLib from './fakes/gi-GLib.mjs';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { validateActivity } from '../../extension/lib/view-model.js';
import { SOURCE_CLASSES, SOURCE_ACTIONS } from '../../extension/sources/index.js';
import { SHAPES, ACTIONS } from '../contract-table.mjs';

function busyDesktop() {
	fresh();
	const islandSettings = new Gio.Settings({ schema_id: 'org.gnome.shell.extensions.island' });
	islandSettings._s.values.set('replace-osd', true);
	islandSettings._s.values.set('notifications-in-island', true);
	new Gio.Settings({ schema_id: 'org.gnome.desktop.notifications' })._s.values.set('show-banners', true);
	world.dbusHandler = c => (c.method === 'ListNames' ? [[...world.owners]] : [0]);
	world.positions = {};
	const spot = 'org.mpris.MediaPlayer2.spotify';
	const player = new FakeProxy({ PlaybackStatus: 'Playing', Metadata: { 'xesam:title': 'Song', 'xesam:artist': ['A'], 'mpris:length': 100, 'mpris:artUrl': 'file:///c.png' }, CanSeek: true });
	registerProxy(spot, '/org/mpris/MediaPlayer2', 'org.mpris.MediaPlayer2.Player', () => player);
	registerProxy(spot, '/org/mpris/MediaPlayer2', 'org.mpris.MediaPlayer2', () => new FakeProxy({ Identity: 'Spotify' }));
	world.uris.set('file:///c.png', { pixbuf: { pixels: new Uint8Array([200, 20, 20]), width: 1, height: 1, channels: 3 } });
	setOwner(spot, true);
	const bat = new FakeProxy({ IsPresent: true, State: 2, Percentage: 50 });
	registerProxy('org.freedesktop.UPower', '/org/freedesktop/UPower/devices/DisplayDevice', 'org.freedesktop.UPower.Device', () => bat);
	const now = nowFn();
	const view = {
		v: 1,
		claude: { running: 2, needs: [{ sessionId: 's1', message: 'permission', project: 'island', pid: 4242, sinceMs: now - 1000 }],
			usage5h: 70, usageWeek: 40, resetAt5h: now + 3_600_000, resetAtWeek: now + 86_400_000 },
		timers: [
			{ id: 'run', label: 'tea', endsAtMs: now + 600_000, pausedRemainingMs: null, totalMs: 900_000, done: false },
			{ id: 'fin', label: 'eggs', endsAtMs: now - 1000, pausedRemainingMs: null, totalMs: 60_000, done: true },
		],
		downloads: { name: 'fedora.iso', bytes: 1_000_000, rate: 20_000, active: 1 },
	};
	const helper = new FakeProxy({}, m => (m === 'GetView' ? [JSON.stringify(view)] : ['{"ok":true}']));
	registerProxy('dev.island.Helper', '/dev/island/Helper', 'dev.island.Helper', () => helper);
	setOwner('dev.island.Helper', true);
	world.nmClient = null;
	// later: usage crosses 80 % (an alert needs a crossing, not a first value above it)
	const cross = () => helper.emit('g-signal', 's', 'ViewChanged',
		new GLib.Variant('(s)', [JSON.stringify({ ...view, claude: { ...view.claude, usage5h: 85 } })]));
	return { islandSettings, bat, cross };
}

test('every emitted object has exactly the contract table fields, with its units (epoch ms, 0..1, 0..100)', async () => {
	const { islandSettings, bat, cross } = busyDesktop();
	const col = collector();
	const list = Object.values(SOURCE_CLASSES).map(C => new C(col.emit, { settings: islandSettings, now: nowFn, getAnchor: () => ({}) }));
	list.forEach(s => s.start());
	await advance(200);
	Main.osdWindowManager.showAll(new Gio.ThemedIcon({ name: 'audio-volume-high-symbolic' }), null, 0.4, 1);
	Main.messageTray._notificationQueue.push({ title: 'Hi', body: 'x', source: { title: 'App' }, urgency: 1, gicon: null, activate() {} });
	Main.messageTray.updateState();
	world.cameraMonitor.cameras_in_use = true;
	world.cameraMonitor.emit('notify::cameras-in-use');
	bat.setProps({ State: 1 });
	cross();
	await advance(200);

	const seen = new Map();
	for (const e of col.log) {
		if (e.data === null) {
			continue;
		}
		const shape = SHAPES[e.kind];
		assert.ok(shape && shape.from !== 'core', `${e.kind}: a kind of the table, emitted by a source`);
		const keys = Object.keys(e.data).sort();
		assert.deepEqual(keys, Object.keys(shape.fields).sort(), `${e.kind}: exactly the table's fields`);
		for (const [k, check] of Object.entries(shape.fields)) {
			assert.ok(check(e.data[k]), `${e.kind}.${k} = ${JSON.stringify(e.data[k])} has the table's type and unit`);
		}
		// What reaches the view (after CORE's validator) keeps the same fields.
		const v = validateActivity(e.kind, e.data);
		assert.deepEqual(Object.keys(v).sort(), keys, `${e.kind}: the validator keeps the fields`);
		seen.set(e.kind, (seen.get(e.kind) ?? 0) + 1);
	}
	const sourceKinds = Object.keys(SHAPES).filter(k => SHAPES[k].from !== 'core');
	assert.deepEqual([...seen.keys()].sort(), sourceKinds.sort(), 'every source kind of the table was emitted and checked');
	list.reverse().forEach(s => s.stop());
	await settle();
	assertClean();
});

test('every action a view may call is registered by a source module or by CORE (extension.js)', () => {
	const ext = fs.readFileSync(new URL('../../extension/extension.js', import.meta.url), 'utf8');
	const core = new Set([...ext.matchAll(/\.register\('([a-zA-Z.]+)'/g)].map(m => m[1]));
	for (const name of ACTIONS) {
		assert.ok(typeof SOURCE_ACTIONS[name] === 'function' || core.has(name), `${name} is registered`);
	}
});
