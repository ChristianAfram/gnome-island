// All seven sources together, the way CORE loads them (extension.js _loadSource): every module has exactly one source class,
// every action name is the contract's, everything emitted passes CORE's validator, and enable/disable leaves nothing.
import { test } from 'node:test';
import { fresh, collector, settle, advance, world, assert, assertClean, nowFn } from './support.mjs';
import Gio, { FakeProxy, registerProxy, setOwner } from './fakes/gi-Gio.mjs';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { validateActivity, ACTIVITY_KINDS } from '../../extension/lib/view-model.js';
import { SOURCE_CLASSES, SOURCE_ACTIONS } from '../../extension/sources/index.js';

const MODULES = ['mpris', 'osd', 'notifications', 'privacy', 'power', 'helper-client', 'control'];
const isSource = v => typeof v === 'function' && v.prototype && typeof v.prototype.start === 'function' && typeof v.prototype.stop === 'function';
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

const CONTRACT_ACTIONS = [
	'media.playPause', 'media.next', 'media.prev', 'media.seek', 'media.raise',
	'notification.activate', 'notification.dismiss',
	'claude.jump', 'timer.start', 'timer.pause', 'timer.resume', 'timer.cancel',
	'cc.wifiToggle', 'cc.btToggle', 'cc.airplaneToggle', 'cc.dndToggle', 'cc.setVolume', 'cc.setBrightness', 'cc.lock', 'cc.suspend', 'cc.powerOff',
	'cc.logout', 'cc.settings', 'cc.moreSettings', 'cc.workspace',
];

test('each source module offers exactly one source class (CORE picks default or every class with start and stop)', async () => {
	for (const name of MODULES) {
		const mod = await import(`../../extension/sources/${name}.js`);
		const classes = isSource(mod.default) ? [mod.default] : [...new Set(Object.values(mod).filter(isSource))];
		assert.equal(classes.length, 1, name);
		assert.equal(classes[0].length <= 2, true, `${name}: constructor(emit, ctx)`);
		const all = [...new Set(Object.values(mod).filter(isSource))];
		assert.equal(all.length, 1, `${name}: no second class with start/stop would be picked up`);
	}
});

test('every action of the contract is exported by exactly one module as a function', () => {
	for (const name of CONTRACT_ACTIONS) {
		assert.equal(typeof SOURCE_ACTIONS[name], 'function', name);
	}
	const extra = Object.keys(SOURCE_ACTIONS).filter(n => !CONTRACT_ACTIONS.includes(n));
	assert.deepEqual(extra.sort(), ['cc.muteToggle', 'notification.ended', 'notification.shown'], 'the only extra actions (shown/ended are called by CORE)');
});

function desktop() {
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
	const helper = new FakeProxy({}, m => (m === 'GetView' ? [JSON.stringify({ v: 1, claude: { running: 1, needs: [], usage5h: 20, usageWeek: 5, resetAt5h: 1e12, resetAtWeek: 1e12 }, timers: [], downloads: null })] : ['{"ok":true}']));
	registerProxy('dev.island.Helper', '/dev/island/Helper', 'dev.island.Helper', () => helper);
	setOwner('dev.island.Helper', true);
	world.nmClient = null;
	return { islandSettings, bat, player };
}

function startAll(islandSettings, col) {
	const ctx = { settings: islandSettings, now: nowFn, getAnchor: () => ({}) };
	const list = Object.values(SOURCE_CLASSES).map(C => new C(col.emit, ctx));
	list.forEach(s => s.start());
	return list;
}

test('everything emitted passes the CORE validator; kinds are all known', async () => {
	const { islandSettings, bat } = desktop();
	const col = collector();
	const list = startAll(islandSettings, col);
	await advance(200);
	// provoke the event-style sources
	Main.osdWindowManager.showAll(new Gio.ThemedIcon({ name: 'audio-volume-high-symbolic' }), null, 0.4, 1);
	Main.messageTray._notificationQueue.push({ title: 'Hi', body: 'x', source: { title: 'App' }, urgency: 1, gicon: null, activate() {} });
	Main.messageTray.updateState();
	world.cameraMonitor.cameras_in_use = true;
	world.cameraMonitor.emit('notify::cameras-in-use');
	bat.setProps({ State: 1 });
	await advance(100);
	const kinds = new Set(col.log.map(e => e.kind));
	for (const k of ['music', 'hud', 'notification', 'privacy', 'charging', 'claude', 'cc']) {
		assert.ok(kinds.has(k), `emitted ${k}`);
	}
	for (const e of col.log) {
		assert.ok(ACTIVITY_KINDS.includes(e.kind), `${e.kind} is a known kind`);
		if (e.data !== null) {
			assert.notEqual(validateActivity(e.kind, e.data), null, `${e.kind} passes the validator`);
		}
	}
	list.reverse().forEach(s => s.stop());
	assert.ok(!own(Main.osdWindowManager, '_showOsdWindow'));
	assert.ok(!own(Main.messageTray, '_showNotification'));
	await settle();
	assertClean();
});

test('50 enable/disable cycles of all sources: no timer, signal, subscription, watch or patch is left', async () => {
	const { islandSettings } = desktop();
	const col = collector();
	for (let i = 0; i < 50; i++) {
		const list = startAll(islandSettings, col);
		if (i % 10 === 0) {
			await advance(150);
		}
		list.reverse().forEach(s => s.stop());
	}
	await settle();
	assert.ok(!own(Main.osdWindowManager, '_showOsdWindow'));
	assert.ok(!own(Main.messageTray, '_showNotification'));
	assert.equal(islandSettings.handlerCount(), 0);
	assertClean();
});

test('stop() twice and start() twice are harmless', async () => {
	const { islandSettings } = desktop();
	const col = collector();
	const list = startAll(islandSettings, col);
	list.forEach(s => s.start());
	list.reverse().forEach(s => { s.stop(); s.stop(); });
	await settle();
	assertClean();
});

test('an emit that throws never lets an exception or a rejected promise out into the shell', async () => {
	const { islandSettings, bat } = desktop();
	const rejections = [];
	const onRejection = e => rejections.push(e);
	process.on('unhandledRejection', onRejection);
	const list = startAll(islandSettings, { emit: () => { throw new Error('consumer broke'); } });
	assert.doesNotThrow(() => {
		Main.osdWindowManager.showAll(new Gio.ThemedIcon({ name: 'audio-volume-high-symbolic' }), null, 0.4, 1);
		Main.messageTray._notificationQueue.push({ title: 'Hi', body: 'x', source: { title: 'App' }, urgency: 1, activate() {} });
		Main.messageTray.updateState();
		world.cameraMonitor.cameras_in_use = true;
		world.cameraMonitor.emit('notify::cameras-in-use');
		bat.setProps({ State: 1 });
	});
	await advance(5000);
	await new Promise(r => setImmediate(r));
	process.off('unhandledRejection', onRejection);
	assert.deepEqual(rejections, []);
	list.reverse().forEach(s => s.stop());
	await settle();
	assertClean();
});
