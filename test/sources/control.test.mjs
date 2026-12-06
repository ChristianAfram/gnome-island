import { test } from 'node:test';
import { fresh, collector, settle, advance, world, assert, assertClean } from './support.mjs';
import { Emitter } from './fakes/world.mjs';
import Gio from './fakes/gi-Gio.mjs';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { getMixerControl } from 'resource:///org/gnome/shell/ui/status/volume.js';
import { ControlSource, actions, rawVolume } from '../../extension/sources/control.js';

const enc = s => new TextEncoder().encode(s);

function makeNm({ ssid = 'Home', on = true, hw = true, devices = true } = {}) {
	const dev = Object.assign(new Emitter(), {
		get_device_type: () => 2,
		ap: ssid === null ? null : { get_ssid: () => ({ get_data: () => enc(ssid) }) },
		get_active_access_point() { return this.ap; },
	});
	const nm = Object.assign(new Emitter(), {
		wireless_enabled: on, wireless_hardware_enabled: hw, nm_running: true, dev, sets: [],
		get_devices: () => (devices ? [dev] : []),
		dbus_set_property(path, iface, prop, variant, timeout, cancellable, cb) {
			nm.sets.push({ path, iface, prop, value: variant.value });
			nm.wireless_enabled = variant.value;
			nm.emit('notify::wireless-enabled');
			cb(nm, {});
		},
		dbus_set_property_finish() { return true; },
	});
	world.nmClient = nm;
	return nm;
}

function makeBt({ checked = false, visible = true } = {}) {
	const t = Object.assign(new Emitter(), { checked, visible, clicks: 0 });
	const emit = t.emit.bind(t);
	t.emit = (name, ...a) => {
		emit(name, ...a);
		if (name === 'clicked') {
			t.clicks++;
			t.checked = !t.checked;
			emit('notify::checked');
		}
	};
	Main.panel.statusArea.quickSettings._bluetooth = { quickSettingsItems: [t] };
	return t;
}

function makeBrightness(value = 0.7) {
	const scale = Object.assign(new Emitter(), { value });
	const mgr = Object.assign(new Emitter(), { globalScale: scale, scales: [scale] });
	Main.setBrightnessManager(mgr);
	return { scale, mgr };
}

function setup(opts = {}) {
	fresh();
	const nm = makeNm(opts.nm);
	const bt = opts.noBt ? null : makeBt();
	const br = opts.noBrightness ? null : makeBrightness();
	const dnd = new Gio.Settings({ schema_id: 'org.gnome.desktop.notifications' });
	dnd._s.values.set('show-banners', true);
	const writes = { get length() { return world.settingWrites.length; } };
	const col = collector();
	const anchor = { island: true };
	const src = new ControlSource(col.emit, { getAnchor: () => anchor });
	return { col, src, nm, bt, br, dnd, writes, anchor, mixer: getMixerControl() };
}

test('rawVolume: the stock rule, below one raw unit means 0 (muted)', () => {
	assert.equal(rawVolume(0.5, 65536), 32768);
	assert.equal(rawVolume(0, 65536), 0);
	assert.equal(rawVolume(1e-9, 65536), 0);
	assert.equal(rawVolume(7, 65536), 65536);
	assert.equal(rawVolume(NaN, 65536), 0);
});

test('first state: wifi, bluetooth, DND, volume, brightness, workspaces; nothing is written to any setting', async () => {
	const { col, src, writes } = setup();
	src.start();
	await advance(60);
	await advance(60); // airplane state arrives after a lazy import: at most one more emit
	assert.deepEqual(col.last('cc'), {
		wifi: { available: true, on: true, ssid: 'Home' },
		bt: { available: true, on: false },
		airplane: { available: true, on: false },
		dnd: false, volume: 0.5, muted: false, brightness: 0.7,
		workspaces: { count: 3, active: 0 },
	});
	assert.ok(col.of('cc').length <= 2);
	assert.equal(writes.length, 0);
	src.stop();
	assertClean();
});

test('everything updates live, and a burst of changes is one emit', async () => {
	const { col, src, nm, bt, br, dnd, mixer } = setup();
	src.start();
	await advance(60);
	col.clear();
	mixer.sink.volume = 65536;
	mixer.sink.emit('notify::volume');
	mixer.sink.is_muted = true;
	mixer.sink.emit('notify::is-muted');
	br.scale.value = 0.2;
	br.scale.emit('notify::value');
	assert.equal(col.log.length, 0);
	await advance(60);
	assert.equal(col.of('cc').length, 1);
	let s = col.last('cc');
	assert.deepEqual([s.volume, s.muted, s.brightness], [1, true, 0.2]);

	dnd.set_boolean('show-banners', false);
	global.workspace_manager._active = 2;
	global.workspace_manager.emit('active-workspace-changed');
	nm.wireless_enabled = false;
	nm.emit('notify::wireless-enabled');
	bt.checked = true;
	bt.emit('notify::checked');
	await advance(60);
	s = col.last('cc');
	assert.equal(s.dnd, true);
	assert.equal(s.workspaces.active, 2);
	assert.equal(s.wifi.on, false);
	assert.equal(s.bt.on, true);

	nm.dev.ap = { get_ssid: () => ({ get_data: () => enc('Café ☕') }) };
	nm.dev.emit('notify::active-access-point');
	await advance(60);
	assert.equal(col.last('cc').wifi.ssid, 'Café ☕');

	// sink replaced: the new stream is the one watched
	const { FakeStream } = await import('resource:///org/gnome/shell/ui/status/volume.js');
	const sink2 = new FakeStream({ volume: 16384 });
	mixer.sink = sink2;
	mixer.emit('default-sink-changed');
	await advance(60);
	assert.equal(col.last('cc').volume, 0.25);
	sink2.volume = 32768;
	sink2.emit('notify::volume');
	await advance(60);
	assert.equal(col.last('cc').volume, 0.5);
	src.stop();
	assertClean();
});

test('missing pieces are reported as unavailable, not as errors: no brightness scale, no wifi device, no Bluetooth item', async () => {
	const { col, src } = setup({ noBrightness: true, noBt: true, nm: { devices: false } });
	src.start();
	await advance(60);
	const s = col.last('cc');
	assert.equal(s.brightness, null);
	assert.equal(s.wifi.available, false);
	assert.equal(s.bt.available, false);
	src.stop();
	assertClean();
});

test('the stock Bluetooth toggle is built later: found on a retry, and the retries stop at stop()', async () => {
	const { col, src } = setup({ noBt: true });
	src.start();
	await advance(60);
	assert.equal(col.last('cc').bt.available, false);
	makeBt({ checked: true });
	await advance(2000);
	await advance(60);
	assert.deepEqual(col.last('cc').bt, { available: true, on: true });
	src.stop();
	assertClean();

	const again = setup({ noBt: true });
	again.src.start();
	await advance(4000);
	again.src.stop();
	assertClean();
});

test('volume actions follow the stock slider rules', async () => {
	const { src, mixer } = setup();
	src.start();
	await advance(60);
	const sink = mixer.sink;
	actions['cc.setVolume'](0.25);
	assert.equal(sink.volume, 16384);
	assert.equal(sink.pushed, 1);
	actions['cc.setVolume'](0);
	assert.deepEqual([sink.volume, sink.is_muted], [0, true]);
	actions['cc.setVolume'](0.5);
	assert.deepEqual([sink.volume, sink.is_muted], [32768, false], 'moving the slider unmutes');
	actions['cc.muteToggle']();
	assert.equal(sink.is_muted, true);
	sink.volume = 0;
	actions['cc.muteToggle']();
	assert.deepEqual([sink.is_muted, sink.volume], [false, 16384], 'unmuting a silent sink uses the stock 25 %');
	src.stop();
	assertClean();
});

test('brightness, DND (only on the click), Bluetooth, Wi-Fi actions', async () => {
	const { src, br, dnd, bt, nm } = setup();
	src.start();
	await advance(60);
	actions['cc.setBrightness'](0.4);
	assert.equal(br.scale.value, 0.4);
	actions['cc.setBrightness'](9);
	assert.equal(br.scale.value, 1);
	assert.equal(world.settingWrites.length, 0);
	actions['cc.dndToggle']();
	assert.deepEqual(world.settingWrites, [['org.gnome.desktop.notifications', 'show-banners', false]]);
	assert.equal(dnd.get_boolean('show-banners'), false);
	actions['cc.dndToggle']();
	assert.equal(dnd.get_boolean('show-banners'), true);
	actions['cc.btToggle']();
	assert.equal(bt.clicks, 1);
	bt.visible = false;
	actions['cc.btToggle']();
	assert.equal(bt.clicks, 1, 'a hidden toggle is not clicked');
	actions['cc.wifiToggle']();
	assert.deepEqual(nm.sets.map(x => [x.prop, x.value]), [['WirelessEnabled', false]]);
	actions['cc.wifiToggle']();
	assert.equal(nm.sets.at(-1).value, true);
	nm.wireless_hardware_enabled = false;
	actions['cc.wifiToggle']();
	assert.equal(nm.sets.length, 2, 'hardware switch off: nothing to toggle');
	src.stop();
	assertClean();
});

test('system actions go through the shell action object; a missing capability is skipped', async () => {
	const { src } = setup();
	src.start();
	for (const a of ['lock', 'suspend', 'powerOff', 'logout']) {
		actions[`cc.${a}`]();
	}
	assert.deepEqual(world.systemCalls, ['lock', 'suspend', 'powerOff', 'logout']);
	world.systemCalls.length = 0;
	world.systemCan = { lock: false };
	actions['cc.lock']();
	assert.deepEqual(world.systemCalls, []);
	world.systemCan = undefined;
	src.stop();
});

test('settings app, workspaces', async () => {
	const { src } = setup();
	src.start();
	let activated = 0;
	world.apps.set('org.gnome.Settings.desktop', { activate: () => activated++ });
	actions['cc.settings']();
	assert.equal(activated, 1);
	world.apps.clear();
	world.apps.set('org.gnome.Settings.desktop', undefined);
	world.apps.delete('org.gnome.Settings.desktop');
	actions['cc.settings'](); // no app known: harmless
	actions['cc.workspace'](1);
	assert.deepEqual(world.activatedWorkspace, [1, 4242]);
	world.activatedWorkspace = null;
	actions['cc.workspace'](7);
	actions['cc.workspace'](-1);
	actions['cc.workspace']('x');
	assert.equal(world.activatedWorkspace, null);
	src.stop();
});

test('moreSettings opens the stock menu anchored to the island, toggles it shut, and closes it on stop if we opened it', async () => {
	const { src, anchor } = setup();
	src.start();
	const menu = world.main.qsMenu;
	actions['cc.moreSettings']();
	assert.equal(menu.isOpen, true);
	assert.deepEqual(menu._boxPointer.positions, [[anchor, 0.5]]);
	actions['cc.moreSettings']();
	assert.equal(menu.isOpen, false);
	assert.equal(menu.handlerCount(), 0, 'our open-state listener is gone');
	actions['cc.moreSettings']();
	assert.equal(menu.isOpen, true);
	src.stop();
	assert.equal(menu.isOpen, false, 'closed by stop()');
	assert.equal(menu.handlerCount(), 0);
	assertClean();

	// opened by someone else: stop leaves it alone
	const b = setup();
	b.src.start();
	world.main.qsMenu.open();
	b.src.stop();
	assert.equal(world.main.qsMenu.isOpen, true);
});

test('a late NM callback after stop changes nothing; actions after stop do nothing', async () => {
	const { col, src } = setup();
	src.start();
	src.stop();
	await settle();
	assert.equal(col.log.length, 0);
	assert.doesNotThrow(() => {
		actions['cc.wifiToggle']();
		actions['cc.setVolume'](0.3);
		actions['cc.lock']();
	});
	assertClean();
});

test('a broken piece does not stop the rest: no Gvc, no settings schema', async () => {
	fresh();
	const col = collector();
	const real = Gio.Settings;
	Gio.Settings = class { constructor() { throw new Error('schema missing'); } };
	const src = new ControlSource(col.emit, {});
	src.start();
	await advance(60);
	Gio.Settings = real;
	assert.equal(col.last('cc').dnd, false);
	assert.deepEqual(col.last('cc').workspaces, { count: 3, active: 0 });
	src.stop();
	assertClean();
});

test('a schema that is not installed is never opened (that would abort the shell): DND is just off', async () => {
	const { col, src } = setup();
	world.missingSchemas = new Set(['org.gnome.desktop.notifications']);
	const real = Gio.Settings;
	Gio.Settings = class { constructor() { throw new Error('would abort the shell'); } };
	src.start();
	await advance(60);
	Gio.Settings = real;
	world.missingSchemas = null;
	assert.equal(col.last('cc').dnd, false);
	assert.doesNotThrow(() => actions['cc.dndToggle']());
	src.stop();
	assertClean();
});

test('50 start/stop cycles leave nothing', async () => {
	setup().src.stop();
	for (let i = 0; i < 50; i++) {
		const c = setup();
		c.src.start();
		if (i % 10 === 0) {
			await advance(60);
		}
		c.src.stop();
	}
	assertClean();
});

test('airplane mode: state from the shell rfkill manager, live; cc.airplaneToggle flips it; hidden when not shown', async () => {
	const { col, src } = setup();
	src.start();
	await advance(60);
	await advance(60); // the rfkill module is imported lazily; its first state may need one more flush
	assert.deepEqual(col.last('cc').airplane, { available: true, on: false });
	const m = world.rfkill;
	actions['cc.airplaneToggle']();
	assert.deepEqual(m.writes, [true]);
	await advance(60);
	assert.deepEqual(col.last('cc').airplane, { available: true, on: true });
	m.setShow(false);
	await advance(60);
	assert.deepEqual(col.last('cc').airplane, { available: false, on: true });
	actions['cc.airplaneToggle']();
	assert.deepEqual(m.writes, [true], 'not shown by the shell: nothing toggled');
	src.stop();
	assert.equal(m.handlerCount(), 0, 'rfkill signals undone');
	assertClean();
});

test('airplane mode: no rfkill manager -> available false, toggle harmless, rest still works', async () => {
	const { col, src } = setup();
	world.rfkillThrows = true;
	src.start();
	await advance(60);
	await advance(60);
	assert.deepEqual(col.last('cc').airplane, { available: false, on: false });
	assert.equal(col.last('cc').wifi.on, true);
	assert.doesNotThrow(() => actions['cc.airplaneToggle']());
	src.stop();
	assertClean();
});
