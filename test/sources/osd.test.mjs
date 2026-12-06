import { test } from 'node:test';
import { fresh, collector, advance, world, assert, assertClean } from './support.mjs';
import Gio from './fakes/gi-Gio.mjs';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { OsdSource, hudKind, hudData, HUD_CLEAR_MS } from '../../extension/sources/osd.js';

const icon = name => new Gio.ThemedIcon({ name });
const island = (values = {}) => {
	const s = new Gio.Settings({ schema_id: 'org.gnome.shell.extensions.island' });
	for (const [k, v] of Object.entries(values)) {
		s._s.values.set(k, v);
	}
	return s;
};
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

test('hudKind and hudData: kinds, normalised level, bounded label', () => {
	assert.equal(hudKind('audio-volume-high-symbolic'), 'volume');
	assert.equal(hudKind('display-brightness-symbolic'), 'brightness');
	assert.equal(hudKind('keyboard-brightness-symbolic'), 'brightness');
	assert.equal(hudKind('input-keyboard-symbolic'), 'other');
	const amp = hudData(icon('audio-volume-high-symbolic'), 'x'.repeat(500), 1.2, 1.5);
	assert.equal(amp.maxLevel, 1.5);
	assert.ok(Math.abs(amp.level - 0.8) < 1e-9);
	assert.equal(amp.label.length, 120);
	assert.equal(hudData(icon('a'), null, null, -1).maxLevel, 1);
	assert.equal(hudData(icon('a'), null, 7, 1).level, 1);
});

test('every public OSD path ends in the patched method; the stock OSD stays quiet on the primary monitor', async () => {
	fresh();
	const col = collector();
	const src = new OsdSource(col.emit, { settings: island({ 'replace-osd': true }) });
	src.start();
	const mgr = Main.osdWindowManager;
	mgr.showAll(icon('audio-volume-high-symbolic'), null, 0.5, 1);
	mgr.showOne(0, icon('display-brightness-symbolic'), null, 0.25);
	mgr.show(icon('input-keyboard-symbolic'), 'US', { 0: { level: null } });
	assert.equal(mgr.shown.length, 0, 'stock OSD not shown');
	assert.deepEqual(col.of('hud').map(e => e.data.kind), ['volume', 'brightness', 'other']);
	assert.equal(col.of('hud')[0].data.level, 0.5);
	assert.equal(col.of('hud')[2].data.label, 'US');
	src.stop();
	assertClean();
});

test('the HUD clears 1500 ms after the LAST event', async () => {
	fresh();
	const col = collector();
	const src = new OsdSource(col.emit, { settings: island({ 'replace-osd': true }) });
	src.start();
	Main.osdWindowManager.showAll(icon('audio-volume-low-symbolic'), null, 0.1, 1);
	await advance(1000);
	Main.osdWindowManager.showAll(icon('audio-volume-low-symbolic'), null, 0.2, 1);
	await advance(HUD_CLEAR_MS - 1);
	assert.equal(col.last('hud').level, 0.2, 'still showing');
	await advance(1);
	assert.equal(col.last('hud'), null);
	assert.equal(col.of('hud').filter(e => e.data === null).length, 1, 'cleared once');
	src.stop();
	assertClean();
});

test('replace-osd false or another monitor: stock OSD runs, nothing is emitted', () => {
	fresh();
	const col = collector();
	const s = island({ 'replace-osd': false });
	const src = new OsdSource(col.emit, { settings: s });
	src.start();
	Main.osdWindowManager.showAll(icon('audio-volume-low-symbolic'), null, 0.1, 1);
	assert.equal(Main.osdWindowManager.shown.length, 1);
	s.set_boolean('replace-osd', true);
	Main.osdWindowManager._showOsdWindow(1, icon('audio-volume-low-symbolic'), null, 0.3, 1);
	assert.equal(Main.osdWindowManager.shown.length, 2, 'second monitor keeps the stock OSD');
	assert.equal(col.log.length, 0);
	src.stop();
});

test('stop deletes our own property only if it is still ours', () => {
	fresh();
	const mgr = Main.osdWindowManager;
	const proto = Object.getPrototypeOf(mgr)._showOsdWindow;

	// plain case
	let src = new OsdSource(() => {}, {});
	src.start();
	assert.ok(own(mgr, '_showOsdWindow'));
	src.stop();
	assert.ok(!own(mgr, '_showOsdWindow'));
	assert.equal(mgr._showOsdWindow, proto);

	// someone patched on top of us: we leave their function alone, and our wrapper still passes through
	src = new OsdSource(() => {}, {});
	src.start();
	const ours = mgr._showOsdWindow;
	const seen = [];
	const theirs = function (...a) { seen.push('theirs'); return ours.apply(this, a); };
	mgr._showOsdWindow = theirs;
	src.stop();
	assert.equal(mgr._showOsdWindow, theirs);
	mgr._showOsdWindow(0, icon('audio-volume-low-symbolic'), null, 0.2, 1);
	assert.deepEqual(seen, ['theirs']);
	assert.equal(mgr.shown.length, 1, 'dead wrapper passes through to the stock method');
	delete mgr._showOsdWindow;
});

test('an own property that was there before us comes back; Just Perfection replacing show/showOne/showAll is untouched', () => {
	fresh();
	const mgr = Main.osdWindowManager;
	const jp = () => 'jp';
	mgr.show = jp;
	mgr.showOne = jp;
	mgr.showAll = jp;
	const before = function () { return 'other ext'; };
	mgr._showOsdWindow = before;
	const src = new OsdSource(() => {}, {});
	src.start();
	assert.notEqual(mgr._showOsdWindow, before);
	src.stop();
	assert.equal(mgr._showOsdWindow, before);
	assert.deepEqual([mgr.show, mgr.showOne, mgr.showAll], [jp, jp, jp]);
});

test('50 start/stop cycles leave nothing behind and no patch', () => {
	fresh();
	const mgr = Main.osdWindowManager;
	const col = collector();
	for (let i = 0; i < 50; i++) {
		const src = new OsdSource(col.emit, {});
		src.start();
		mgr.showAll(icon('audio-volume-low-symbolic'), null, 0.1, 1);
		src.stop();
	}
	assert.ok(!own(mgr, '_showOsdWindow'));
	assertClean();
});

test('a throwing stock function does not break the shell: errors are caught', () => {
	fresh();
	const col = collector();
	const src = new OsdSource(() => { throw new Error('view broke'); }, {});
	src.start();
	assert.doesNotThrow(() => Main.osdWindowManager.showAll(icon('audio-volume-low-symbolic'), null, 0.1, 1));
	src.stop();
	void col; void world;
});

test('when the island cannot be seen the stock OSD shows (fullscreen, overview, faded or quiet island)', () => {
	fresh();
	const col = collector();
	const parent = { opacity: 255, visible: true, get_parent: () => null };
	const pill = { opacity: 255, visible: true, mapped: true, get_parent: () => parent };
	let anchor = pill;
	const src = new OsdSource(col.emit, { settings: island({ 'replace-osd': true }), getAnchor: () => anchor });
	src.start();
	const mgr = Main.osdWindowManager;
	const vol = () => mgr.showAll(icon('audio-volume-high-symbolic'), null, 0.5, 1);
	vol();
	assert.equal(mgr.shown.length, 0, 'visible island: HUD in the island');
	Main.layoutManager.primaryMonitor = { inFullscreen: true };
	vol();
	assert.equal(mgr.shown.length, 0, 'a maximized (monitor-sized) window does not hide the island: HUD stays in the island');
	Main.layoutManager.primaryMonitor = { inFullscreen: false };
	Main.overview.visible = true;
	vol();
	assert.equal(mgr.shown.length, 1, 'overview: stock OSD');
	Main.overview.visible = false;
	parent.opacity = 0;
	vol();
	assert.equal(mgr.shown.length, 2, 'true fullscreen or quiet (root opacity 0): stock OSD');
	parent.opacity = 255;
	pill.mapped = false;
	vol();
	assert.equal(mgr.shown.length, 3, 'unmapped: stock OSD');
	anchor = null;
	vol();
	assert.equal(mgr.shown.length, 4, 'no island: stock OSD');
	anchor = pill;
	pill.mapped = true;
	vol();
	assert.equal(mgr.shown.length, 4, 'visible again: island');
	assert.equal(col.of('hud').length, 3);
	src.stop();
	advance(HUD_CLEAR_MS);
	assertClean();
});
