// extension.js end to end in the fake shell: enable/disable, sources, actions, alerts, guard, greeting.
import {test} from 'node:test';
import assert from 'node:assert/strict';

import {world, reset, advance, frame, leftovers, fakeGlobal, setSetting} from './fakes/world.mjs';
import * as Main from './fakes/shell-ui-main.js';
import Clutter from './fakes/gi-Clutter.mjs';
import Meta from './fakes/gi-Meta.mjs';
import * as good from './fixtures/good-source.js';
import * as broken from './fixtures/broken-source.js';
import * as asyncBroken from './fixtures/async-broken-source.js';
import * as fakeViews from './fixtures/fake-views.js';

const {default: IslandExtension, _resetGreetingForTests} = await import('../../extension/extension.js');

const here = p => new URL(p, import.meta.url).href;
const GOOD = here('./fixtures/good-source.js');
const BROKEN = here('./fixtures/broken-source.js');
const ASYNC_BROKEN = here('./fixtures/async-broken-source.js');
const THROWS = here('./fixtures/throws-on-import.js');
const MISSING = here('./fixtures/does-not-exist.js');

let current = null;
const settleAsync = async () => {
	await current?._sourcesLoading;
	await current?._viewsLoading;
	for (let i = 0; i < 5; i++) {
		await new Promise(r => setImmediate(r));
	}
};
const settleFrames = () => {
	for (let i = 0; i < 400; i++) {
		frame(1000 / 60);
	}
};
const origError = console.error;

function setup({sources = [GOOD], views = null, startingUp = false} = {}) {
	reset();
	_resetGreetingForTests();
	good.log.length = 0;
	broken.log.length = 0;
	asyncBroken.log.length = 0;
	fakeViews.built.length = 0;
	console.error = (...a) => world.logs.push(a.join(' '));
	IslandExtension.SOURCE_MODULES = sources;
	IslandExtension.VIEWS_MODULE = views;
	Main.layoutManager._startingUp = startingUp;
	current = new IslandExtension();
	return current;
}

function teardown() {
	console.error = origError;
}

const panelState = () => {
	const pb = Main.layoutManager.panelBox;
	const d = Main.layoutManager.tracked(pb);
	return {t: pb.translation_y, reactive: pb.reactive, tracked: d ? d.affectsStruts : null};
};

const pill = () => Main.layoutManager.uiGroup.children.find(c => c.name === 'island-root')?.children[0].children.find(c => c.name === 'island-pill');

// A window for the fullscreen logic (core/fullscreen.js): new window, focused, announced like mutter does.
const addWindow = (props = {}) => {
	const w = new Meta.Window(props);
	fakeGlobal.display.windows.push(w);
	fakeGlobal.display.emit('window-created', w);
	return w;
};
const setFullscreen = (w, on) => {
	w.fullscreen = on;
	fakeGlobal.display.focus_window = w;
	w.emit('notify::fullscreen');
};
const ev = (type, extra = {}) => Clutter.makeEvent({type, ...extra});

test('enable: island chrome, top bar hidden, keybinding, source started; disable leaves nothing', async () => {
	const ext = setup();
	const before = panelState();
	ext.enable();
	await settleAsync();
	assert.ok(pill(), 'pill exists');
	assert.deepEqual(panelState(), {t: -32, reactive: false, tracked: false});
	assert.ok(world.keybindings.has('toggle-shortcut'));
	assert.deepEqual(good.log, ['construct', 'start']);
	assert.equal(typeof good.instance().ctx.getAnchor, 'function');
	assert.equal(good.instance().ctx.getAnchor(), pill());
	ext.disable();
	assert.deepEqual(good.log, ['construct', 'start', 'stop']);
	assert.deepEqual(panelState(), before);
	assert.deepEqual(leftovers(), {timers: 0, connections: 0, actors: 0, playingTimelines: 0, timelineHandlers: 0, keybindings: 0});
	assert.equal(Main.layoutManager.uiGroup.children.filter(c => c.name === 'island-root').length, 0);
	teardown();
});

test('50 enable/disable cycles (with renders, morphs, expanded state) leak no timers, signals, actors or bindings', async () => {
	const ext = setup();
	const before = panelState();
	for (let i = 0; i < 50; i++) {
		ext.enable();
		await settleAsync();
		good.instance().emit('music', {title: `t${i}`, status: 'Playing'});
		good.instance().emit('notification', {id: i, title: 'hi'});
		advance(150);
		frame(16);
		if (i % 3 === 0) {
			world.keybindings.get('toggle-shortcut')();      // expanded: captured-event + Esc binding live
			assert.ok(world.keybindings.has('close-shortcut'));
		}
		if (i % 5 === 0) {
			Main.overview.emit('showing');
		}
		ext.disable();
		assert.deepEqual(leftovers(), {timers: 0, connections: 0, actors: 0, playingTimelines: 0, timelineHandlers: 0, keybindings: 0}, `cycle ${i}`);
		assert.deepEqual(panelState(), before, `panel after cycle ${i}`);
	}
	assert.equal(fakeGlobal.stage.handlerCount(), 0);
	teardown();
});

test('startup: sources and panel hide wait for startup-complete', async () => {
	const ext = setup({startingUp: true});
	ext.enable();
	await settleAsync();
	assert.deepEqual(good.log, []);
	assert.equal(panelState().t, 0);
	Main.layoutManager._startingUp = false;
	Main.layoutManager.emit('startup-complete');
	await settleAsync();
	assert.deepEqual(good.log, ['construct', 'start']);
	assert.equal(panelState().t, -32);
	assert.equal(Main.layoutManager.handlerCount('startup-complete'), 0, 'one-shot handler removed');
	ext.disable();
	assert.equal(leftovers().connections, 0);
	teardown();
});

test('disable before startup-complete: nothing starts later', async () => {
	const ext = setup({startingUp: true});
	ext.enable();
	ext.disable();
	Main.layoutManager.emit('startup-complete');
	await settleAsync();
	assert.deepEqual(good.log, []);
	assert.deepEqual(leftovers().connections, 0);
	teardown();
});

test('broken, async-broken, throwing and missing source modules disable only themselves', async () => {
	const ext = setup({sources: [BROKEN, ASYNC_BROKEN, THROWS, MISSING, GOOD]});
	ext.enable();
	await settleAsync();
	assert.deepEqual(good.log, ['construct', 'start']);
	assert.deepEqual(broken.log, ['construct', 'stop']);
	assert.deepEqual(asyncBroken.log, ['stop']);
	assert.equal(ext._sources.length, 1);
	assert.ok(world.logs.some(l => l.includes('does-not-exist.js not loaded')));
	assert.ok(world.logs.some(l => l.includes('module body throws')));
	ext.disable();
	assert.deepEqual(leftovers().timers, 0);
	teardown();
});

test('greeting shows once per shell lifetime, not again on re-enable', async () => {
	const ext = setup();
	ext.enable();
	advance(150);
	assert.equal(ext._spec.mainKind, 'greeting');
	assert.equal(ext._spec.mainMode, 'drop');
	advance(1100);
	assert.equal(ext._spec.mainKind, 'idle');
	ext.disable();
	ext.enable();
	advance(150);
	assert.equal(ext._spec.mainKind, 'idle');
	ext.disable();
	_resetGreetingForTests();
	setSetting('org.gnome.shell.extensions.island', 'greeting-enabled', false);
	ext.enable();
	advance(150);
	assert.equal(ext._spec.mainKind, 'idle');
	ext.disable();
	teardown();
});

test('clock follows clock-format and ticks on the minute', async () => {
	const ext = setup();
	_resetGreetingForTests();
	setSetting('org.gnome.shell.extensions.island', 'greeting-enabled', false);
	ext.enable();
	advance(150);
	assert.deepEqual(ext._spec.mainData, {hour: 15, minute: 42, format: '12h'});
	setSetting('org.gnome.desktop.interface', 'clock-format', '24h');
	advance(150);
	assert.equal(ext._spec.mainData.format, '24h');
	world.clock = {hour: 15, minute: 43, second: 0, microsecond: 0};
	advance(60000);
	assert.equal(ext._spec.mainData.minute, 43);
	ext.disable();
	teardown();
});

test('renders are coalesced to one layout pass per 100 ms under a flood', async () => {
	const ext = setup();
	ext.enable();
	await settleAsync();
	advance(1200);
	let passes = 0;
	const orig = ext._island.render.bind(ext._island);
	ext._island.render = spec => {
		passes++;
		orig(spec);
	};
	for (let i = 0; i < 500; i++) {
		good.instance().emit('music', {title: `t${i}`, status: 'Playing'});
		if (i % 50 === 0) {
			advance(10);
		}
	}
	advance(200);
	assert.ok(passes >= 1 && passes <= 3, `${passes} passes`);
	assert.equal(ext._spec.mainData.title, 't499');
	ext.disable();
	teardown();
});

test('unknown kinds and invalid data are dropped; validated data reaches the state', async () => {
	const ext = setup();
	ext.enable();
	await settleAsync();
	good.instance().emit('weird-kind', {});
	good.instance().emit('weird-kind', {});
	assert.equal(world.logs.filter(l => l.includes('unknown kind weird-kind')).length, 1);
	good.instance().emit('music', {title: 'x'.repeat(999), status: 'Playing'});
	assert.equal(ext._state.activities.get('music').title.length, 200);
	good.instance().emit('music', 'not an object');
	assert.equal(ext._state.activities.has('music'), false);
	ext.disable();
	teardown();
});

test('click, long press, bubble swap, Esc and click-outside go through the right paths', async () => {
	const ext = setup();
	_resetGreetingForTests();
	setSetting('org.gnome.shell.extensions.island', 'greeting-enabled', false);
	ext.enable();
	await settleAsync();
	advance(150);
	const p = pill();
	// Long press on idle -> overview.
	p.emit('button-press-event', ev(Clutter.EventType.BUTTON_PRESS));
	advance(500);
	p.emit('button-release-event', ev(Clutter.EventType.BUTTON_RELEASE));
	assert.equal(Main.overview.toggles, 1);
	// Click on idle -> control centre.
	p.emit('button-press-event', ev(Clutter.EventType.BUTTON_PRESS));
	p.emit('button-release-event', ev(Clutter.EventType.BUTTON_RELEASE));
	assert.equal(ext._spec.mainKind, 'control-centre');
	assert.equal(fakeGlobal.stage.handlerCount('captured-event'), 1);
	settleFrames();
	assert.deepEqual([p.width, p.height], [557, 320]);
	// Click outside closes; the stage capture goes away.
	fakeGlobal.stage.emit('captured-event', ev(Clutter.EventType.BUTTON_PRESS, {x: 10, y: 900}));
	assert.equal(ext._spec.mainMode, 'idle');
	assert.equal(fakeGlobal.stage.handlerCount('captured-event'), 0);
	assert.equal(world.keybindings.has('close-shortcut'), false);
	// Shortcut toggles; Esc binding closes.
	world.keybindings.get('toggle-shortcut')();
	assert.equal(ext._spec.mainMode, 'expanded');
	world.keybindings.get('close-shortcut')();
	assert.equal(ext._spec.mainMode, 'idle');
	// Music + claude: bubble; bubble click swaps.
	good.instance().emit('music', {title: 'song', status: 'Playing'});
	good.instance().emit('claude', {running: 2});
	advance(150);
	assert.deepEqual([ext._spec.main, ext._spec.bubble], ['music', 'claude']);
	const bubble = p.get_parent().children.find(c => c.name === 'island-bubble');
	bubble.emit('button-press-event', ev(Clutter.EventType.BUTTON_PRESS));
	bubble.emit('button-release-event', ev(Clutter.EventType.BUTTON_RELEASE));
	assert.deepEqual([ext._spec.main, ext._spec.bubble], ['claude', 'music']);
	bubble.emit('button-press-event', ev(Clutter.EventType.BUTTON_PRESS));
	bubble.emit('button-release-event', ev(Clutter.EventType.BUTTON_RELEASE));
	// Long press on music -> media.raise via the source's module-level actions.
	p.emit('button-press-event', ev(Clutter.EventType.BUTTON_PRESS));
	advance(600);
	assert.ok(good.log.includes('raise'));
	// Claude needs you: click jumps to the session.
	good.instance().emit('claude-needs', {sessionId: 's', message: 'Allow?', project: 'p', pid: 4242, sinceMs: 1});
	advance(150);
	assert.equal(ext._spec.mainKind, 'claude-needs');
	assert.equal(ext._spec.mainMode, 'drop');
	p.emit('button-press-event', ev(Clutter.EventType.BUTTON_PRESS));
	p.emit('button-release-event', ev(Clutter.EventType.BUTTON_RELEASE));
	assert.ok(good.log.includes('jump 4242'));
	advance(4100);
	assert.equal(ext._spec.mainMode, 'compact', 'after 4 s it stays as a compact pulse');
	good.instance().emit('claude-needs', null);
	// Notification: click activates and dismisses.
	good.instance().emit('notification', {id: 9, title: 'mail', ref: {id: 9}});
	advance(150);
	assert.equal(ext._spec.mainKind, 'notification');
	p.emit('button-press-event', ev(Clutter.EventType.BUTTON_PRESS));
	p.emit('button-release-event', ev(Clutter.EventType.BUTTON_RELEASE));
	assert.ok(good.log.includes('activate 9'));
	assert.notEqual(ext._spec.mainKind, 'notification');
	// Views can run core actions.
	ext._actions.run('island.expand');
	assert.equal(ext._spec.mainMode, 'expanded');
	ext._actions.run('island.close');
	assert.equal(ext._spec.mainMode, 'compact');
	ext.disable();
	teardown();
});

test('fullscreen: alerts wait and show after; overview: island fades, panel slides in, alerts wait', async () => {
	const ext = setup();
	_resetGreetingForTests();
	setSetting('org.gnome.shell.extensions.island', 'greeting-enabled', false);
	ext.enable();
	await settleAsync();
	const win = addWindow();
	setFullscreen(win, true);
	good.instance().emit('notification', {id: 1, title: 'later'});
	advance(10000);
	assert.equal(ext._spec.mainKind, 'idle', 'not shown (and not used up) in fullscreen');
	setFullscreen(win, false);
	advance(150);
	assert.equal(ext._spec.mainKind, 'notification');
	advance(5100);
	assert.equal(ext._spec.mainKind, 'idle');

	world.keybindings.get('toggle-shortcut')();
	Main.overview.emit('showing');
	assert.equal(ext._spec.mainMode, 'idle', 'the overview closes the expanded card');
	const inner = pill().get_parent();
	assert.equal(inner.opacity, 0);
	assert.equal(Main.layoutManager.panelBox.translation_y, 0);
	good.instance().emit('notification', {id: 2, title: 'wait'});
	advance(6000);
	Main.overview.emit('hiding');
	assert.equal(inner.opacity, 255);
	assert.equal(Main.layoutManager.panelBox.translation_y, -32);
	advance(150);
	assert.equal(ext._spec.mainKind, 'notification');
	ext.disable();
	teardown();
});

test('hide-top-bar setting restores and hides the panel live', async () => {
	const ext = setup();
	ext.enable();
	assert.equal(panelState().t, -32);
	setSetting('org.gnome.shell.extensions.island', 'hide-top-bar', false);
	assert.deepEqual(panelState(), {t: 0, reactive: true, tracked: true});
	setSetting('org.gnome.shell.extensions.island', 'hide-top-bar', true);
	assert.equal(panelState().t, -32);
	ext.disable();
	assert.deepEqual(panelState(), {t: 0, reactive: true, tracked: true});
	teardown();
});

test('guard trips after repeated errors: quiet state (sources stopped, top bar back, island hidden), disable still clean', async () => {
	const ext = setup();
	ext.enable();
	await settleAsync();
	ext._actions.register('boom', () => {
		throw new Error('handler exploded');
	});
	for (let i = 0; i < 5; i++) {
		ext._actions.run('boom');
	}
	assert.equal(ext._guard.tripped, true);
	assert.deepEqual(good.log, ['construct', 'start', 'stop']);
	assert.deepEqual(panelState(), {t: 0, reactive: true, tracked: true});
	const root = Main.layoutManager.uiGroup.children.find(c => c.name === 'island-root');
	assert.equal(root.opacity, 0);
	assert.equal(pill().reactive, false);
	assert.equal(world.logs.filter(l => l.includes('handler exploded')).length, 1, 'logged once per kind');
	good.instance()?.emit('music', {title: 'x'});
	ext.disable();
	assert.deepEqual(leftovers(), {timers: 0, connections: 0, actors: 0, playingTimelines: 0, timelineHandlers: 0, keybindings: 0});
	teardown();
});

test('views: loaded lazily from the views module; a null view falls back', async () => {
	const ext = setup({views: here('./fixtures/fake-views.js')});
	_resetGreetingForTests();
	setSetting('org.gnome.shell.extensions.island', 'greeting-enabled', false);
	ext.enable();
	await settleAsync();
	advance(150);
	const idle = fakeViews.built.find(v => v.kind === 'idle');
	assert.ok(idle, 'idle view built by VIEWS');
	assert.equal(idle.ctx.mode, 'compact');
	assert.equal(typeof idle.ctx.actions.run, 'function');
	assert.ok(idle.ctx.settings);
	assert.deepEqual(idle.data, {hour: 15, minute: 42, format: '12h'});
	ext.disable();
	assert.ok(fakeViews.built.every(v => v.destroyed));
	assert.equal(leftovers().actors, 0);
	teardown();
});

test('views: a missing views module keeps the built-in clock', async () => {
	const ext = setup({views: here('./fixtures/no-views-here.js')});
	_resetGreetingForTests();
	setSetting('org.gnome.shell.extensions.island', 'greeting-enabled', false);
	ext.enable();
	await settleAsync();
	advance(150);
	const content = pill().children.find(c => c.name === 'island-content');
	assert.equal(content.children[0].children[0].text, '3:42');
	assert.ok(world.logs.some(l => l.includes('built-in fallback view')));
	ext.disable();
	teardown();
});

test('views with tick() get one call per second only while shown', async () => {
	const ext = setup({views: here('./fixtures/fake-views.js')});
	_resetGreetingForTests();
	setSetting('org.gnome.shell.extensions.island', 'greeting-enabled', false);
	ext.enable();
	await settleAsync();
	advance(150);
	const timersIdle = world.timers.size;
	good.instance().emit('timer', {id: 't', label: 'tea', endsAtMs: Date.now() + 60000, totalMs: 60000});
	advance(3150);
	const tv = fakeViews.built.find(v => v.kind === 'timer' && v.ctx.mode === 'compact');
	assert.ok(tv.ticks.length >= 3 && tv.ticks.length <= 4, `${tv.ticks.length} ticks`);
	good.instance().emit('timer', null);
	advance(2150);
	const n = tv.ticks.length;
	advance(3000);
	assert.equal(tv.ticks.length, n, 'no ticks after the view is gone');
	assert.equal(world.timers.size, timersIdle, 'tick interval stopped');
	ext.disable();
	assert.equal(leftovers().timers, 0);
	teardown();
});

// ---- enable() failure safety (review item 1) -------------------------------------------------------------

const {Island} = await import('../../extension/core/island.js');
const {Input} = await import('../../extension/core/input.js');
const {PanelHide} = await import('../../extension/core/panel-hide.js');
const {IslandState} = await import('../../extension/core/state.js');

// Patch obj[name] for one run; returns an undo function.
function patchOnce(obj, name, makeReplacement) {
	const had = Object.prototype.hasOwnProperty.call(obj, name);
	const orig = obj[name];
	obj[name] = makeReplacement(orig);
	return () => {
		if (had) {
			obj[name] = orig;
		} else {
			delete obj[name];
		}
	};
}
const boom = label => () => {
	throw new Error(`injected ${label}`);
};
const after = label => orig => function (...a) {
	orig.apply(this, a);
	throw new Error(`injected ${label}`);
};

const STAGES = {
	'getSettings': ext => patchOnce(ext, 'getSettings', () => boom('getSettings')),
	'island build (after addChrome)': () => patchOnce(Main.layoutManager, 'addChrome', after('addChrome')),
	'input attach (after connecting)': () => patchOnce(Input.prototype, 'attach', after('attach')),
	'panel hide (after re-track)': () => patchOnce(PanelHide.prototype, 'hide', after('panel hide')),
	'toggle keybinding (after binding)': () => patchOnce(Main.wm, 'addKeybinding', after('keybinding')),
	'interface settings': () => {
		const saved = world.settings.get('org.gnome.desktop.interface');
		world.settings.delete('org.gnome.desktop.interface');
		return () => world.settings.set('org.gnome.desktop.interface', saved);
	},
	'overview connect': () => patchOnce(Main.overview, 'connect', () => boom('overview connect')),
	'fullscreen connect': () => patchOnce(fakeGlobal.display, 'connect', () => boom('display connect')),
	'greeting push': () => patchOnce(IslandState.prototype, 'pushAlert', () => boom('greeting')),
	'startup-complete connect': () => patchOnce(Main.layoutManager, 'connect', orig => function (sig, fn) {
		if (sig === 'startup-complete') {
			throw new Error('injected startup connect');
		}
		return orig.call(this, sig, fn);
	}),
};

for (const [stage, inject] of Object.entries(STAGES)) {
	test(`enable() that throws at "${stage}" cleans up and rethrows; nothing is left behind`, async () => {
		const ext = setup({startingUp: stage === 'startup-complete connect'});
		const before = panelState();
		const osdKeys = Object.keys(Main.osdWindowManager).length;
		const undo = inject(ext);
		try {
			assert.throws(() => ext.enable(), /injected|no key/);
		} finally {
			undo();
		}
		await settleAsync();
		advance(10000);
		assert.deepEqual(leftovers(), {timers: 0, connections: 0, actors: 0, playingTimelines: 0, timelineHandlers: 0, keybindings: 0});
		assert.deepEqual(panelState(), before, 'panel restored');
		assert.equal(Main.layoutManager.panelBox.visible, true);
		assert.equal(Main.layoutManager.uiGroup.children.filter(c => c.name === 'island-root').length, 0);
		assert.equal(Object.keys(Main.osdWindowManager).length, osdKeys, 'no patch left');
		assert.equal(fakeGlobal.stage.handlerCount(), 0);
		assert.deepEqual(good.log, [], 'no source started');
		assert.ok(world.logs.some(l => l.includes('enable failed')));
		assert.doesNotThrow(() => ext.disable(), 'a second disable is safe');
		// And a clean enable works afterwards.
		Main.layoutManager._startingUp = false;
		ext.enable();
		await settleAsync();
		assert.deepEqual(good.log, ['construct', 'start']);
		ext.disable();
		assert.deepEqual(leftovers(), {timers: 0, connections: 0, actors: 0, playingTimelines: 0, timelineHandlers: 0, keybindings: 0});
		teardown();
	});
}

test('disable() on a never-enabled or half-built extension does not throw', () => {
	const ext = setup();
	assert.doesNotThrow(() => ext.disable());
	teardown();
});

test('a throwing render is caught by the guard, not thrown out of enable()', async () => {
	const ext = setup();
	const undo = patchOnce(Island.prototype, 'render', () => boom('render'));
	try {
		assert.doesNotThrow(() => ext.enable());
	} finally {
		undo();
	}
	assert.ok(world.logs.some(l => l.includes('render') && l.includes('injected render')));
	ext.disable();
	assert.deepEqual(leftovers(), {timers: 0, connections: 0, actors: 0, playingTimelines: 0, timelineHandlers: 0, keybindings: 0});
	teardown();
});

test('missing settings keys: defaults are used and logged once, get_* is never called on them', async () => {
	const ext = setup();
	const m = world.settings.get('org.gnome.shell.extensions.island');
	for (const k of ['hide-top-bar', 'greeting-enabled', 'greeting-text', 'toggle-shortcut', 'close-shortcut'])
		m.delete(k);
	ext.enable();
	await settleAsync();
	advance(150);
	assert.equal(ext._spec.mainKind, 'greeting', 'greeting-enabled defaults to true');
	assert.equal(ext._spec.mainData.text, 'hey Chris');
	assert.equal(panelState().t, -32, 'hide-top-bar defaults to true');
	assert.equal(world.keybindings.has('toggle-shortcut'), false, 'no binding without its key');
	assert.equal(world.logs.filter(l => l.includes('settings key greeting-text is missing')).length, 1);
	assert.ok(!world.logs.some(l => l.includes('no key')), 'get_* never reached a missing key');
	ext.disable();
	assert.deepEqual(leftovers(), {timers: 0, connections: 0, actors: 0, playingTimelines: 0, timelineHandlers: 0, keybindings: 0});
	teardown();
});

test('right-click and Ctrl+Alt+K: the control centre from any state; again closes it and the activity returns', async () => {
	const ext = setup();
	_resetGreetingForTests();
	setSetting('org.gnome.shell.extensions.island', 'greeting-enabled', false);
	ext.enable();
	await settleAsync();
	advance(150);
	const p = pill();
	const right = a => {
		a.emit('button-press-event', ev(Clutter.EventType.BUTTON_PRESS, {button: 3}));
		a.emit('button-release-event', ev(Clutter.EventType.BUTTON_RELEASE, {button: 3}));
	};
	const left = a => {
		a.emit('button-press-event', ev(Clutter.EventType.BUTTON_PRESS));
		a.emit('button-release-event', ev(Clutter.EventType.BUTTON_RELEASE));
	};
	const shown = () => [ext._spec.mainKind, ext._spec.mainMode];
	// idle: right-click -> control centre; right-click again -> idle
	right(p);
	assert.deepEqual(shown(), ['control-centre', 'expanded']);
	right(p);
	assert.deepEqual(shown(), ['idle', 'idle']);
	// music: right-click -> control centre (not the player); closing returns to the music pill
	good.instance().emit('music', {title: 'song', status: 'Playing'});
	advance(150);
	assert.deepEqual(shown(), ['music', 'compact']);
	right(p);
	assert.deepEqual(shown(), ['control-centre', 'expanded']);
	settleFrames();
	assert.deepEqual([p.width, p.height], [557, 320]);
	right(p);
	assert.deepEqual(shown(), ['music', 'compact']);
	// left-click still expands the activity; a right-click on the open player morphs to the control centre
	left(p);
	assert.deepEqual(shown(), ['music', 'expanded']);
	right(p);
	assert.deepEqual(shown(), ['control-centre', 'expanded']);
	right(p);
	assert.deepEqual(shown(), ['music', 'compact']);
	// the bubble's right-click does the same
	good.instance().emit('claude', {running: 2});
	advance(150);
	const bubble = p.get_parent().children.find(c => c.name === 'island-bubble');
	right(bubble);
	assert.deepEqual(shown(), ['control-centre', 'expanded']);
	right(bubble);
	assert.equal(ext._spec.mainMode, 'compact');
	// Ctrl+Alt+K: control centre specifically, from the player too; again closes
	left(p);
	assert.equal(ext._spec.mainMode, 'expanded');
	world.keybindings.get('toggle-shortcut')();
	assert.deepEqual(shown(), ['control-centre', 'expanded']);
	world.keybindings.get('toggle-shortcut')();
	assert.equal(ext._spec.mainMode, 'compact');
	world.keybindings.get('toggle-shortcut')();
	assert.deepEqual(shown(), ['control-centre', 'expanded']);
	ext._actions.run('island.controlCentre');
	assert.equal(ext._spec.mainMode, 'compact');
	ext.disable();
	teardown();
});

test('shortcuts ignore autorepeat; Ctrl+Alt+K does nothing while the overview is visible', async () => {
	const ext = setup();
	_resetGreetingForTests();
	setSetting('org.gnome.shell.extensions.island', 'greeting-enabled', false);
	ext.enable();
	await settleAsync();
	const Shell = (await import('./fakes/gi-Shell.mjs')).default;
	assert.equal(Main.wm.bindingInfo.get('toggle-shortcut').flags, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT);
	assert.equal(Main.wm.bindingInfo.get('toggle-shortcut').modes, Shell.ActionMode.NORMAL);
	Main.overview.visible = true;
	world.keybindings.get('toggle-shortcut')();
	assert.equal(ext._state.expanded, false);
	Main.overview.visible = false;
	world.keybindings.get('toggle-shortcut')();
	assert.equal(ext._state.expanded, true);
	assert.equal(Main.wm.bindingInfo.get('close-shortcut').flags, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT);
	ext.disable();
	teardown();
});

test('notification drop-ins: shown once really on screen, ended when they expire (not when they only wait)', async () => {
	const ext = setup();
	_resetGreetingForTests();
	setSetting('org.gnome.shell.extensions.island', 'greeting-enabled', false);
	ext.enable();
	await settleAsync();
	const marks = () => good.log.filter(l => /^(shown|ended)/.test(l));
	const win = addWindow();
	setFullscreen(win, true);
	good.instance().emit('notification', {id: 1, title: 'a', ref: {id: 1}});
	advance(6000);
	assert.deepEqual(marks(), [], 'waiting in fullscreen: not shown, not ended');
	setFullscreen(win, false);
	advance(150);
	assert.deepEqual(marks(), ['shown 1']);
	// An update of the showing notification (same id) is not a new drop-in and does not end it.
	good.instance().emit('notification', {id: 1, title: 'a2', ref: {id: 1}});
	advance(150);
	assert.equal(ext._spec.mainData.title, 'a2');
	assert.deepEqual(marks(), ['shown 1']);
	// Expanding pauses it (back to the queue): not ended.
	world.keybindings.get('toggle-shortcut')();
	world.keybindings.get('toggle-shortcut')();
	advance(150);
	assert.ok(!marks().includes('ended 1'));
	advance(5200);
	assert.equal(marks().at(-1), 'ended 1');
	assert.equal(marks().filter(m => m === 'ended 1').length, 1);
	ext.disable();
	teardown();
});

// ---- true fullscreen: maximized windows keep the island, the top-edge barrier reveals it ------------------

const root = () => Main.layoutManager.uiGroup.children.find(c => c.name === 'island-root');
const hit = (dy = -70) => [...world.barriers][0].emit('hit', {dx: 0, dy, time: world.now});

async function enabled() {
	const ext = setup();
	_resetGreetingForTests();
	setSetting('org.gnome.shell.extensions.island', 'greeting-enabled', false);
	ext.enable();
	await settleAsync();
	return ext;
}

test('fullscreen: a maximized (monitor-sized) window does not hide the island; an is_fullscreen window does', async () => {
	const ext = await enabled();
	const win = addWindow();
	Main.layoutManager.primaryMonitor.inFullscreen = true;       // what mutter says for a maximized window here
	fakeGlobal.display.emit('in-fullscreen-changed');
	fakeGlobal.display.focus_window = win;
	fakeGlobal.display.emit('notify::focus-window');
	assert.equal(root().opacity, 255);
	assert.equal(pill().reactive, true);
	assert.equal(ext._state.blocked.fullscreen, false);
	assert.equal(world.barriers.size, 0, 'no barrier unless a true fullscreen window hides the island');
	setFullscreen(win, true);
	assert.equal(root().opacity, 0);
	assert.equal(root().translation_y < 0, true, 'slides up');
	assert.equal(pill().reactive, false, 'no clickable island under the fullscreen window');
	assert.equal(ext._state.blocked.fullscreen, true);
	assert.equal(world.barriers.size, 1);
	const b = [...world.barriers][0];
	assert.deepEqual([b.x1, b.x2, b.y1, b.y2, b.directions], [0, 3440, 0, 0, Meta.BarrierDirection.POSITIVE_Y]);
	setFullscreen(win, false);
	assert.equal(root().opacity, 255);
	assert.equal(root().translation_y, 0);
	assert.equal(pill().reactive, true);
	assert.equal(world.barriers.size, 0, 'barrier destroyed on unhide');
	ext.disable();
	teardown();
});

test('fullscreen: only a window on the primary monitor, active workspace, not minimized and on top counts', async () => {
	const ext = await enabled();
	const other = addWindow({workspace: 1});
	setFullscreen(other, true);
	assert.equal(root().opacity, 255, 'fullscreen on another workspace');
	fakeGlobal.workspace_manager.active = 1;
	fakeGlobal.workspace_manager.emit('active-workspace-changed');
	assert.equal(root().opacity, 0, 'switching to that workspace hides the island');
	fakeGlobal.workspace_manager.active = 0;
	fakeGlobal.workspace_manager.emit('active-workspace-changed');
	assert.equal(root().opacity, 255);
	const away = addWindow({monitor: 1});
	setFullscreen(away, true);
	assert.equal(root().opacity, 255, 'fullscreen on another monitor');
	const full = addWindow();
	setFullscreen(full, true);
	assert.equal(root().opacity, 0);
	full.minimized = true;
	full.emit('notify::minimized');
	assert.equal(root().opacity, 255, 'minimized');
	full.minimized = false;
	full.emit('notify::minimized');
	assert.equal(root().opacity, 0);
	// another normal window above it, and the fullscreen window not focused: it is covered
	const above = addWindow();
	fakeGlobal.display.focus_window = above;
	fakeGlobal.display.emit('restacked');
	assert.equal(root().opacity, 255, 'covered by a window above it');
	fakeGlobal.display.windows = fakeGlobal.display.windows.filter(w => w !== above);
	fakeGlobal.display.focus_window = full;
	fakeGlobal.display.emit('restacked');
	assert.equal(root().opacity, 0);
	// the fullscreen window closes
	full.emit('unmanaged');
	fakeGlobal.display.windows = fakeGlobal.display.windows.filter(w => w !== full);
	fakeGlobal.display.emit('restacked');
	assert.equal(root().opacity, 255);
	assert.equal(world.barriers.size, 0);
	ext.disable();
	assert.equal(leftovers().connections, 0);
	teardown();
});

test('fullscreen: the barrier trigger reveals the island, it hides 600 ms after the pointer left it', async () => {
	const ext = await enabled();
	const win = addWindow();
	setFullscreen(win, true);
	world.pointer = {x: 1000, y: 500};
	assert.equal(root().opacity, 0);
	world.keybindings.get('toggle-shortcut')();
	assert.equal(ext._state.expanded, false, 'Ctrl+Alt+K is ignored while hidden');
	hit(-30);
	assert.equal(root().opacity, 0, 'a small push does not reveal');
	hit(-40);
	assert.equal(root().opacity, 255, 'enough pressure reveals');
	assert.equal(root().translation_y, 0);
	assert.equal(pill().reactive, true);
	assert.equal(ext._state.blocked.fullscreen, true, 'alerts still wait');
	world.pointer = {x: 1720, y: 2};                     // at the top edge strip: stays
	advance(2000);
	assert.equal(root().opacity, 255);
	world.pointer = {x: 1720, y: 40};                    // on the pill (15 + 56 high)
	advance(2000);
	assert.equal(root().opacity, 255, 'pointer on the island keeps it');
	world.pointer = {x: 1000, y: 500};                   // left both
	advance(400);
	assert.equal(root().opacity, 255, 'not yet');
	advance(400);
	assert.equal(root().opacity, 0, 'hidden about 600 ms after leaving');
	assert.equal(pill().reactive, false);
	assert.equal(world.barriers.size, 1, 'barrier stays while fullscreen goes on');
	[...world.barriers][0].emit('left', {});             // pointer left the barrier (real mutter does this)
	hit();                                               // can be revealed again
	assert.equal(root().opacity, 255);
	// expanded: stays open however long the pointer is away
	world.pointer = {x: 1720, y: 40};
	ext._actions.run('island.expand');
	world.pointer = {x: 1000, y: 500};
	advance(5000);
	assert.equal(root().opacity, 255, 'expanded island is not hidden');
	ext._actions.run('island.close');
	advance(400);
	assert.equal(root().opacity, 255);
	advance(400);
	assert.equal(root().opacity, 0, 'after Esc / click outside the 600 ms start');
	ext.disable();
	assert.equal(world.barriers.size, 0);
	teardown();
});

test('fullscreen: the reveal ends when the fullscreen window goes; barrier is rebuilt on monitors-changed', async () => {
	const ext = await enabled();
	const win = addWindow();
	setFullscreen(win, true);
	const first = [...world.barriers][0];
	Main.layoutManager.primaryMonitor = {x: 0, y: 0, width: 2560, height: 1440, index: 0, inFullscreen: false};
	Main.layoutManager.monitors = [Main.layoutManager.primaryMonitor];
	Main.layoutManager.emit('monitors-changed');
	assert.equal(first.destroyed, true);
	assert.equal(world.barriers.size, 1);
	assert.equal([...world.barriers][0].x2, 2560);
	hit();
	assert.equal(root().opacity, 255);
	setFullscreen(win, false);
	assert.equal(world.barriers.size, 0);
	assert.equal(root().opacity, 255);
	setFullscreen(win, true);
	assert.equal(root().opacity, 0, 'hidden again, not left revealed');
	ext.disable();
	teardown();
});

test('fullscreen: 20 enable/disable cycles with a fullscreen window leave no barrier, timer or connection', async () => {
	for (let i = 0; i < 20; i++) {
		const ext = await enabled();
		const win = addWindow();
		setFullscreen(win, true);
		if (i % 2) {
			hit();
		}
		assert.equal(world.barriers.size, 1);
		ext.disable();
		assert.equal(world.barriers.size, 0, `cycle ${i}`);
		assert.equal(leftovers().timers, 0);
		assert.equal(leftovers().connections, 0);
		teardown();
	}
	// already fullscreen when the extension enables (lock/unlock re-enable): hidden at once
	const ext = setup();
	const win = new Meta.Window({fullscreen: true});
	fakeGlobal.display.windows.push(win);
	fakeGlobal.display.focus_window = win;
	ext.enable();
	await settleAsync();
	assert.equal(root().opacity, 0);
	assert.equal(world.barriers.size, 1);
	ext.disable();
	assert.equal(world.barriers.size, 0);
	assert.equal(leftovers().connections, 0);
	teardown();
});
