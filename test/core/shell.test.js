// Core modules against the fake shell (test/core/fakes): registry, panel hide, input, morph, island.
import {test} from 'node:test';
import assert from 'node:assert/strict';

import {world, reset, advance, frame, leftovers, fakeGlobal} from './fakes/world.mjs';
import * as Main from './fakes/shell-ui-main.js';
import Clutter from './fakes/gi-Clutter.mjs';
import St from './fakes/gi-St.mjs';

import {Registry} from '../../extension/core/registry.js';
import {PanelHide} from '../../extension/core/panel-hide.js';
import {Input} from '../../extension/core/input.js';
import {MorphModel, Crossfade} from '../../extension/core/morph.js';
import {Island} from '../../extension/core/island.js';
import {Actions} from '../../extension/core/actions.js';
import {makeGuard} from '../../extension/lib/safety.js';
import {IslandState} from '../../extension/core/state.js';

const quiet = () => {};

// ---- registry -----------------------------------------------------------------------------------------

test('registry: timers, intervals, signals, steps are all undone by dispose', () => {
	reset();
	const reg = new Registry({log: quiet});
	let fired = 0;
	reg.timeout(100, () => fired++);
	const iv = reg.interval(50, () => {
		fired++;
		return true;
	});
	const em = new St.Widget();
	reg.connect(em, 'foo', () => fired++);
	let steps = 0;
	reg.onDispose(() => steps++);
	advance(50);
	advance(50);
	assert.equal(fired, 3);         // timeout once, interval twice
	em.emit('foo');
	assert.equal(fired, 4);
	assert.equal(reg.counts().timers, 1);
	reg.clearTimer(iv);
	assert.equal(world.timers.size, 0);
	reg.timeout(10, () => fired++);
	reg.dispose();
	assert.equal(reg.alive, false);
	assert.equal(steps, 1);
	assert.equal(world.timers.size, 0);
	assert.equal(em.handlerCount(), 0);
	assert.equal(reg.timeout(1, () => {}), 0);
	assert.equal(reg.connect(em, 'foo', () => {}), 0);
	em.destroy();
});

test('registry: patches restore only if still ours', () => {
	reset();
	class Proto {
		show() { return 'proto'; }
	}
	const a = new Proto();
	const b = new Proto();
	b.show = () => 'own';
	const reg = new Registry({log: quiet});
	const ours = () => 'ours';
	assert.equal(reg.patch(a, 'show', ours).call(a), 'proto');
	reg.patch(b, 'show', ours);
	const c = new Proto();
	reg.patch(c, 'show', ours);
	c.show = () => 'someone else';
	reg.dispose();
	assert.equal(Object.prototype.hasOwnProperty.call(a, 'show'), false, 'own property deleted -> prototype again');
	assert.equal(a.show(), 'proto');
	assert.equal(b.show(), 'own', 'saved own value restored');
	assert.equal(c.show(), 'someone else', 'not ours any more: left alone');
});

test('registry: a throwing handler is guarded', () => {
	reset();
	const guard = makeGuard({log: quiet});
	const reg = new Registry({wrap: guard, log: quiet});
	reg.timeout(1, () => {
		throw new Error('x');
	});
	assert.doesNotThrow(() => advance(5));
	reg.dispose();
});

// ---- panel hide ---------------------------------------------------------------------------------------

function panelSnapshot() {
	const pb = Main.layoutManager.panelBox;
	return {translation_y: pb.translation_y, reactive: pb.reactive, parent: pb.get_parent(), tracked: {...Main.layoutManager.tracked(pb), actor: null}};
}

test('panel-hide: hides off screen without strut, slides in for the overview, restores exactly', () => {
	reset();
	const before = panelSnapshot();
	const reg = new Registry({log: quiet});
	const ph = new PanelHide(reg, {log: quiet});
	assert.ok(ph.hide());
	const pb = Main.layoutManager.panelBox;
	assert.equal(pb.translation_y, -32);
	assert.equal(pb.reactive, false);
	assert.deepEqual({...Main.layoutManager.tracked(pb), actor: null}, {actor: null, affectsStruts: false, trackFullscreen: true}, 're-tracked: no strut, fullscreen-tracked');
	assert.equal(pb.get_parent(), Main.layoutManager.uiGroup, 'still in uiGroup, still mapped');
	assert.equal(pb.mapped, true, 'toggle-quick-settings checks indicator.mapped: the panel stays mapped off screen');
	assert.equal(ph.hide(), false, 'second hide is a no-op');
	Main.overview.emit('showing');
	assert.equal(pb.translation_y, 0);
	Main.overview.emit('hiding');
	assert.equal(pb.translation_y, -32);
	pb.height = 40;
	pb.emit('notify::height');
	assert.equal(pb.translation_y, -40);
	pb.height = 32;
	ph.restore();
	assert.deepEqual(panelSnapshot(), before);
	assert.equal(ph.restore(), false);
	reg.dispose();
	assert.equal(leftovers().connections, 0);
});

test('panel-hide: overview gets room for the panel (margin on the search entry parent), restored exactly', () => {
	reset();
	const bin = Main.overview.searchBin;
	bin.style = 'padding: 2px;';
	const reg = new Registry({log: quiet});
	const ph = new PanelHide(reg, {log: quiet});
	ph.hide();
	assert.equal(Main.overview.searchEntry.get_parent(), bin);
	assert.equal(bin.style, 'padding: 2px; margin-top: 32px;');
	Main.panel.height = 40;
	Main.layoutManager.panelBox.height = 40;
	Main.layoutManager.panelBox.emit('notify::height');
	assert.equal(bin.style, 'padding: 2px; margin-top: 40px;', 'follows the panel height, no stacking');
	St.ThemeContext._ctx.scale_factor = 2;
	Main.layoutManager.emit('monitors-changed');
	assert.equal(bin.style, 'padding: 2px; margin-top: 20px;', 'css pixels: scaled height / scale factor');
	St.ThemeContext._ctx.scale_factor = 1;
	Main.panel.height = 32;
	Main.layoutManager.panelBox.height = 32;
	ph.restore();
	assert.equal(bin.style, 'padding: 2px;', 'old inline style back');
	assert.equal(ph.restore(), false);
	assert.equal(bin.style, 'padding: 2px;');
	reg.dispose();
	assert.equal(leftovers().connections, 0);
});

test('panel-hide: no style before -> null after; a style set by someone else meanwhile is left alone', () => {
	reset();
	const bin = Main.overview.searchBin;
	const reg = new Registry({log: quiet});
	const ph = new PanelHide(reg, {log: quiet});
	ph.hide();
	assert.equal(bin.style, 'margin-top: 32px;');
	ph.restore();
	assert.ok(bin.style == null, 'no inline style left behind');
	ph.hide();
	bin.style = 'margin-top: 15px;';
	ph.restore();
	assert.equal(bin.style, 'margin-top: 15px;', 'not ours any more: left alone');
	reg.dispose();
});

test('panel-hide: Just Perfection no-panel class on uiGroup means no second offset', () => {
	reset();
	const bin = Main.overview.searchBin;
	Main.layoutManager.uiGroup.add_style_class_name('just-perfection-api-no-panel');
	const reg = new Registry({log: quiet});
	const ph = new PanelHide(reg, {log: quiet});
	ph.hide();
	assert.ok(bin.style == null, 'JP already made room: we add nothing');
	ph.restore();
	assert.ok(bin.style == null);
	reg.dispose();
});

test('panel-hide: restore via dispose; works when hidden during the overview', () => {
	reset();
	const before = panelSnapshot();
	Main.overview.visible = true;
	const reg = new Registry({log: quiet});
	const ph = new PanelHide(reg, {log: quiet});
	reg.onDispose(() => ph.restore());
	ph.hide();
	assert.equal(Main.layoutManager.panelBox.translation_y, 0);
	reg.dispose();
	assert.deepEqual(panelSnapshot(), before);
});

test('panel-hide: leaves a panel alone that another extension moved (Just Perfection)', () => {
	reset();
	const lm = Main.layoutManager;
	const pb = lm.panelBox;
	lm.removeChrome(pb);
	lm.overviewGroup.add_child(pb);
	const reg = new Registry({log: quiet});
	const ph = new PanelHide(reg, {log: quiet});
	assert.equal(ph.hide(), false);
	assert.equal(pb.translation_y, 0);
	reg.dispose();
});

test('panel-hide: restore does not re-track if someone already did, and skips a moved panel', () => {
	reset();
	const lm = Main.layoutManager;
	const pb = lm.panelBox;
	const reg = new Registry({log: quiet});
	const ph = new PanelHide(reg, {log: quiet});
	ph.hide();
	lm.untrackChrome(pb);
	lm.trackChrome(pb, {affectsStruts: true, trackFullscreen: true});
	assert.doesNotThrow(() => ph.restore());
	assert.doesNotThrow(() => ph.hide(), 'hide on an already tracked panel does not double-track');
	assert.equal(lm._trackedActors.filter(d => d.actor === pb).length, 1);
	ph.restore();
	assert.equal(lm._trackedActors.filter(d => d.actor === pb).length, 1);
	ph.hide();
	lm.uiGroup.remove_child(pb);
	lm.overviewGroup.add_child(pb);
	assert.equal(ph.restore(), false);
	reg.dispose();
});

test('panel-hide: fullscreen hides the panel through the layout manager; unlock while fullscreen recovers', () => {
	reset();
	const lm = Main.layoutManager;
	const pb = lm.panelBox;
	// A fullscreen window before enable (unlock with a fullscreen app): the stock tracking already hid it.
	lm.primaryMonitor.inFullscreen = true;
	lm._updateVisibility();
	assert.equal(pb.visible, false);
	const reg = new Registry({log: quiet});
	const ph = new PanelHide(reg, {log: quiet});
	ph.hide();
	assert.equal(pb.visible, false, 'still hidden over the fullscreen window');
	// Overview: the layout manager shows it again (an untracked panel would stay visible=false).
	lm._inOverview = true;
	lm._updateVisibility();
	Main.overview.emit('showing');
	assert.equal(pb.visible, true);
	assert.equal(pb.translation_y, 0);
	lm._inOverview = false;
	Main.overview.emit('hiding');
	lm._updateVisibility();
	assert.equal(pb.visible, false);
	// Fullscreen ends: visible again, off screen, mapped (toggle-quick-settings keeps working).
	lm.primaryMonitor.inFullscreen = false;
	lm._updateVisibility();
	assert.equal(pb.visible, true);
	assert.equal(pb.translation_y, -32);
	assert.equal(pb.mapped, true);
	// Restore while fullscreen: stock params, visible follows fullscreen.
	lm.primaryMonitor.inFullscreen = true;
	lm._updateVisibility();
	ph.restore();
	assert.deepEqual({...lm.tracked(pb), actor: null}, {actor: null, affectsStruts: true, trackFullscreen: true});
	assert.equal(pb.visible, false);
	lm.primaryMonitor.inFullscreen = false;
	lm._updateVisibility();
	assert.equal(pb.visible, true);
	reg.dispose();
});

// ---- input --------------------------------------------------------------------------------------------

function makeInput() {
	reset();
	const reg = new Registry({log: quiet});
	const pill = new St.Widget({reactive: true, track_hover: true});
	const bubble = new St.Widget({reactive: true});
	const root = new St.Widget();
	Main.layoutManager.uiGroup.add_child(root);
	root.add_child(pill);
	root.add_child(bubble);
	pill.set_position(100, 12);
	pill.set_size(190, 56);
	const calls = [];
	const esc = {on: 0};
	const input = new Input(reg, {
		pill, bubble, stage: fakeGlobal.stage,
		escBinding: {add: fn => {
			esc.on++;
			esc.fn = fn;
		}, remove: () => esc.on--},
		onHover: h => calls.push(`hover:${h}`),
		onClick: () => calls.push('click'),
		onLongPress: () => calls.push('long'),
		onBubbleClick: () => calls.push('bubble'),
		onSecondaryClick: () => calls.push('right'),
		onClose: () => calls.push('close'),
	});
	input.attach();
	const ev = (type, extra = {}) => Clutter.makeEvent({type, ...extra});
	return {reg, pill, bubble, root, calls, esc, input, ev};
}

test('input: click under 500 ms is a click; holding 500 ms is a long press and no click', () => {
	const {reg, pill, calls, ev, root} = makeInput();
	pill.emit('button-press-event', ev(Clutter.EventType.BUTTON_PRESS));
	advance(499);
	pill.emit('button-release-event', ev(Clutter.EventType.BUTTON_RELEASE));
	assert.deepEqual(calls, ['click']);
	pill.emit('button-press-event', ev(Clutter.EventType.BUTTON_PRESS));
	advance(500);
	pill.emit('button-release-event', ev(Clutter.EventType.BUTTON_RELEASE));
	assert.deepEqual(calls, ['click', 'long']);
	// A right press is not a click or long press (it is the secondary click, on release); leaving cancels the press.
	pill.emit('button-press-event', ev(Clutter.EventType.BUTTON_PRESS, {button: 3}));
	advance(600);
	pill.emit('button-press-event', ev(Clutter.EventType.BUTTON_PRESS));
	pill.emit('leave-event', ev(Clutter.EventType.LEAVE));
	advance(600);
	pill.emit('button-release-event', ev(Clutter.EventType.BUTTON_RELEASE));
	assert.deepEqual(calls, ['click', 'long']);
	assert.equal(world.timers.size, 0);
	reg.dispose();
	root.destroy();
});

test('input: right-click on the pill or the bubble is the secondary click (release over the same actor; leave cancels)', () => {
	const {reg, pill, bubble, calls, ev, root} = makeInput();
	const r = (a, type) => a.emit(type, ev(type === 'button-press-event' ? Clutter.EventType.BUTTON_PRESS : Clutter.EventType.BUTTON_RELEASE, {button: 3}));
	assert.equal(r(pill, 'button-press-event'), true, 'press taken (no shell menu under it)');
	r(pill, 'button-release-event');
	r(bubble, 'button-press-event');
	r(bubble, 'button-release-event');
	assert.deepEqual(calls, ['right', 'right']);
	r(pill, 'button-press-event');
	r(bubble, 'button-release-event');        // released over another actor: nothing
	r(bubble, 'button-press-event');
	bubble.emit('leave-event', ev(Clutter.EventType.LEAVE));
	r(bubble, 'button-release-event');
	r(pill, 'button-release-event');          // stale: the pill press was replaced by the bubble press
	assert.deepEqual(calls, ['right', 'right']);
	pill.emit('button-press-event', ev(Clutter.EventType.BUTTON_PRESS, {button: 2}));
	pill.emit('button-release-event', ev(Clutter.EventType.BUTTON_RELEASE, {button: 2}));
	assert.deepEqual(calls, ['right', 'right'], 'middle button ignored');
	assert.equal(world.timers.size, 0);
	reg.dispose();
	root.destroy();
});

test('input: hover and bubble click', () => {
	const {reg, pill, bubble, calls, ev, root} = makeInput();
	pill.hover = true;
	pill.emit('notify::hover');
	bubble.emit('button-press-event', ev(Clutter.EventType.BUTTON_PRESS));
	bubble.emit('button-release-event', ev(Clutter.EventType.BUTTON_RELEASE));
	bubble.emit('button-release-event', ev(Clutter.EventType.BUTTON_RELEASE));   // no press: ignored
	assert.deepEqual(calls, ['hover:true', 'bubble']);
	reg.dispose();
	root.destroy();
});

test('input: Esc and click outside close only while expanded; capture is removed on close', () => {
	const {reg, calls, ev, esc, input, root} = makeInput();
	const stage = fakeGlobal.stage;
	assert.equal(stage.handlerCount('captured-event'), 0);
	input.setExpanded(true);
	input.setExpanded(true);
	assert.equal(stage.handlerCount('captured-event'), 1);
	assert.equal(esc.on, 1);
	assert.equal(stage.emit('captured-event', ev(Clutter.EventType.KEY_PRESS, {key: Clutter.KEY_Escape})), true);
	assert.equal(stage.emit('captured-event', ev(Clutter.EventType.KEY_PRESS, {key: 97})), false);
	assert.equal(stage.emit('captured-event', ev(Clutter.EventType.BUTTON_PRESS, {x: 150, y: 30})), false, 'inside: propagates, no close');
	assert.equal(stage.emit('captured-event', ev(Clutter.EventType.BUTTON_PRESS, {x: 2000, y: 700})), false, 'outside: closes but the click goes through');
	assert.deepEqual(calls, ['close', 'close']);
	esc.fn();
	assert.deepEqual(calls, ['close', 'close', 'close']);
	input.setExpanded(false);
	assert.equal(stage.handlerCount('captured-event'), 0);
	assert.equal(esc.on, 0);
	input.setExpanded(true);
	input.destroy();
	assert.equal(stage.handlerCount('captured-event'), 0);
	assert.equal(esc.on, 0);
	reg.dispose();
	root.destroy();
	assert.equal(leftovers().connections, 0);
});

// ---- morph --------------------------------------------------------------------------------------------

import * as G from '../../extension/lib/geometry.js';

const runMorph = (m, maxFrames = 2000, dt = 1 / 60, each = null) => {
	let frames = 0;
	while (m.step(dt) && frames < maxFrames) {
		frames++;
		each?.(m, frames);
	}
	return frames;
};

test('morph: converges to every target without NaN, also when redirected mid-flight', () => {
	const m = new MorphModel(G.sizeFor('idle', 'idle'));
	const targets = [G.sizeFor('expanded', 'control-centre'), G.sizeFor('idle', 'idle'), G.sizeFor('drop', 'notification'),
		G.sizeFor('compact', 'x', {lead: 120, trail: 40})];
	for (const [i, t] of targets.entries()) {
		m.setMain(t, {contentChanged: i % 2 === 0});
		for (let k = 0; k < 8; k++) {
			m.step(1 / 60);     // redirect before arriving
		}
	}
	const frames = runMorph(m, 600, 1 / 60, mm => {
		for (const v of Object.values(mm.shape)) {
			assert.ok(Number.isFinite(v), 'finite shape');
		}
	});
	assert.ok(m.settled, `settled after ${frames} frames`);
	const sh = m.shape;
	assert.deepEqual([sh.lead, sh.trail, sh.w, sh.h, sh.r], [120, 40, 350, 56, 28]);
	m.step(NaN);
	m.step(-1);
	assert.equal(m.shape.w, 350);
	m.setMain({w: NaN, h: 1, r: 1});
	assert.equal(m.target.lead, 120);
});

test('morph: spring choice: idle->compact compact spring with a bulge; expand; collapse', () => {
	const m = new MorphModel(G.sizeFor('idle', 'idle'));
	m.setMain(G.sizeFor('compact', 'music'), {contentChanged: true});
	assert.equal(m.lastSpring, 'compact');
	assert.equal(m.pinching, false, 'no pinch from idle');
	let maxBulge = 0, minTop = Infinity;
	runMorph(m, 600, 1 / 240, mm => {
		maxBulge = Math.max(maxBulge, mm.bulge);
	});
	assert.ok(maxBulge > 5.9 && maxBulge <= 6, `bulge ${maxBulge}`);
	assert.equal(m.shape.h, 56);
	m.setMain(G.sizeFor('idle', 'idle'), {contentChanged: true});
	assert.equal(m.lastSpring, 'collapse');
	runMorph(m);
	const n = new MorphModel(G.sizeFor('idle', 'idle'));
	n.setMain(G.sizeFor('expanded', 'control-centre'), {contentChanged: true});
	assert.equal(n.lastSpring, 'expand');
	assert.ok(minTop === Infinity);
});

test('morph: compact -> expanded pinches toward idle for 333 ms, then springs out with ~4 % overshoot', () => {
	const m = new MorphModel(G.sizeFor('compact', 'music'));
	const target = G.sizeFor('expanded', 'music');
	m.setMain(target, {contentChanged: true});
	assert.equal(m.pinching, true);
	let t = 0, minW = Infinity, pinchEnd = null, peakW = 0;
	runMorph(m, 4000, 1 / 240, mm => {
		t += 1 / 240;
		if (mm.pinching) {
			minW = Math.min(minW, mm.shape.w);
		} else if (pinchEnd === null) {
			pinchEnd = t;
		}
		peakW = Math.max(peakW, mm.shape.w);
	});
	assert.ok(Math.abs(pinchEnd - 0.333) < 0.01, `pinch ended at ${pinchEnd}`);
	assert.ok(minW > 222 && minW < 227, `pinched to ${minW} (mock: 79 % of the way to idle, 354 -> ~224)`);
	const over = (peakW - 557) / (557 - 190);
	assert.ok(over > 0.02 && over < 0.06, `overshoot ${over}`);
	assert.deepEqual([m.shape.w, m.shape.h, m.shape.r], [557, 240, 67]);
	assert.equal(m.shape.lead, m.shape.trail);
});

test('morph: same content, size change only: no pinch, no content fade', () => {
	const m = new MorphModel(G.sizeFor('compact', 'music'));
	m.setMain(G.sizeFor('compact', 'music', {lead: 100, trail: 100}));
	assert.equal(m.pinching, false);
	assert.ok(m.fade.done);
	m.setMain(G.hoverSize(G.sizeFor('compact', 'music', {lead: 100, trail: 100})), {hover: true});
	assert.equal(m.lastSpring, 'hover');
});

test('morph: content cross-fade: out over 230 ms; in starts 230 ms after growth starts, 200 ms fade', () => {
	const m = new MorphModel(G.sizeFor('idle', 'idle'));
	m.setMain(G.sizeFor('expanded', 'control-centre'), {contentChanged: true});
	let t = 0, inStart = null, outDone = null, inDone = null;
	runMorph(m, 4000, 1 / 240, mm => {
		t += 1000 / 240;
		if (inStart === null && mm.fade.inOpacity > 0) {
			inStart = t;
		}
		if (outDone === null && mm.fade.outOpacity === 0) {
			outDone = t;
		}
		if (inDone === null && mm.fade.inOpacity === 1) {
			inDone = t;
		}
	});
	assert.ok(outDone >= 229 && outDone <= 235, `out done at ${outDone}`);
	assert.ok(inStart >= 230 && inStart <= 236, `in started at ${inStart}`);
	assert.ok(inDone >= 429 && inDone <= 436, `in done at ${inDone}`);
	// With a pinch the new content waits for the pinch too.
	const p = new MorphModel(G.sizeFor('compact', 'music'));
	p.setMain(G.sizeFor('drop', 'notification'), {contentChanged: true});
	t = 0;
	inStart = null;
	runMorph(p, 4000, 1 / 240, mm => {
		t += 1000 / 240;
		if (inStart === null && mm.fade.inOpacity > 0) {
			inStart = t;
		}
	});
	assert.ok(inStart >= 563 && inStart <= 570, `in after pinch at ${inStart}`);
	const f = new Crossfade();
	f.start(0);
	f.step(100);
	assert.ok(f.outBlur > 0.4 && f.inScale > 0.8 && f.inScale < 1);
	f.step(500);
	assert.ok(f.done && f.inScale === 1 && f.outOpacity === 0);
});

test('morph: bubble splits out on the measured timeline and merges back', () => {
	const m = new MorphModel(G.sizeFor('compact', 'music'));
	m.setBubble(G.sizeFor('bubble', 'claude'));
	assert.equal(m.bubbleMode, 'in');
	let t = 0, breakAt = null, sawNeck = false;
	runMorph(m, 4000, 1 / 240, mm => {
		t += 1 / 240;
		const b = mm.bubbleState;
		if (b.neck > 0 && b.neck < 1) {
			sawNeck = true;
		}
		if (breakAt === null && b.neck === 0) {
			breakAt = t;
		}
	});
	assert.ok(sawNeck);
	assert.ok(Math.abs(breakAt - 0.733) < 0.01, `neck broke at ${breakAt}`);
	assert.equal(m.bubbleMode, 'shown');
	assert.deepEqual([m.bubbleState.dx, m.bubbleState.w, m.bubbleState.visible], [12, 60, true]);
	m.setBubble(null);
	runMorph(m);
	assert.equal(m.bubbleMode, 'hidden');
	assert.equal(m.bubbleState.visible, false);
});

// ---- island actors ------------------------------------------------------------------------------------

function makeIsland(factory = null) {
	reset();
	const guard = makeGuard({log: quiet});
	const reg = new Registry({wrap: guard, log: quiet});
	const actions = new Actions({log: quiet});
	const island = new Island(reg, {viewFactory: factory, ctx: {actions}, wrap: guard, log: quiet}).build();
	return {reg, island};
}

const settle = () => {
	for (let i = 0; i < 400; i++) {
		frame(1000 / 60);
	}
};

test('island: root is chrome without struts and without fullscreen tracking (maximized windows must not hide it), centred pill on the primary monitor', () => {
	const {reg, island} = makeIsland();
	const t = Main.layoutManager.tracked(island.root);
	assert.deepEqual({a: t.affectsStruts, f: t.trackFullscreen}, {a: false, f: false});
	assert.equal(island.root.reactive, false);
	assert.equal(island.pill.reactive, true);
	assert.equal(island.pill.track_hover, true);
	const s = new IslandState();
	s.setClock({hour: 3, minute: 42, format: '12h'});
	island.render(s.layout());
	settle();
	assert.deepEqual([island.pill.x, island.pill.y, island.pill.width, island.pill.height], [1625, 15, 190, 56]);
	assert.equal(island.mainView.actor.children[0].text, '3:42', 'fallback clock view');
	reg.dispose();
	assert.deepEqual(leftovers(), {timers: 0, connections: 0, actors: 0, playingTimelines: 0, timelineHandlers: 0, keybindings: 0});
});

test('island: shape repaint draws a black closed path at integer size; hover grows', () => {
	const {reg, island} = makeIsland();
	const s = new IslandState();
	island.render(s.layout());
	settle();
	const ops = island._shape.paintNow();
	assert.deepEqual(ops.slice(0, 2), [['op', 0], ['paint']]);
	assert.ok(ops.some(o => o[0] === 'Z'));
	assert.deepEqual(ops.find(o => o[0] === 'rgba'), ['rgba', 0, 0, 0, 1]);
	assert.ok(island._shape.lastCr.disposed);
	island.setHover(true);
	settle();
	assert.deepEqual([island.pill.width, island.pill.height], [201, 59]);
	for (const v of [island.pill.x, island.pill.width, island.pill.height]) {
		assert.ok(Number.isInteger(v));
	}
	island.setHover(false);
	reg.dispose();
});

test('island: expanded control centre, views from the factory get ctx.mode, old views are swept', () => {
	const built = [];
	const factory = (kind, ctx) => {
		const actor = new St.Widget();
		const v = {actor, kind, mode: ctx.mode, updates: [], progress: [], preferredSize: m => (kind === 'control-centre' && m === 'expanded' ? {h: 350} : kind === 'music' && m === 'compact' ? {lead: 100, trail: 60} : null),
			update(d) { this.updates.push(d); }, setVisibleProgress(p) { this.progress.push(p); }, destroy() { this.destroyed = true; actor.destroy(); }};
		built.push(v);
		return v;
	};
	const {reg, island} = makeIsland(factory);
	const s = new IslandState();
	s.setClock({hour: 1, minute: 2, format: '24h'});
	island.render(s.layout());
	settle();
	s.setExpanded(true, 0);
	island.render(s.layout());
	settle();
	assert.deepEqual([island.pill.width, island.pill.height], [557, 350]);
	assert.equal(island.pill.x, Math.round(1720 - 557 / 2));
	const cc = built.find(v => v.kind === 'control-centre');
	assert.equal(cc.mode, 'expanded');
	assert.equal(cc.progress.at(-1), 1);
	const idle = built.find(v => v.kind === 'idle');
	assert.equal(idle.mode, 'compact');
	assert.ok(idle.destroyed, 'the idle view was swept after it faded out');
	s.setExpanded(false, 0);
	s.setActivity('music', {title: 'x'}, 0);
	s.setActivity('claude', {running: 1}, 0);
	s.setActivity('privacy', {mic: true}, 0);
	island.render(s.layout());
	settle();
	// the mic dot widens the trailing side by 9 + 16 (mock render() extra); the leading side stays
	assert.deepEqual([island.pill.width, island.pill.height, island.pill.x], [350 + 25, 56, 1625 - 100]);
	assert.ok(island.bubble.visible);
	assert.equal(island.bubble.x, island.pill.x + 375 + 12);
	assert.equal(island.bubble.width, 60);
	assert.equal(island._bridge.visible, false, 'neck broken at rest');
	const music = built.find(v => v.kind === 'music' && v.mode === 'compact');
	assert.equal(music.actor.x, 0, 'content laid out at its final place');
	assert.equal(music.actor.scale_x, 1);
	assert.ok(built.some(v => v.kind === 'claude' && v.mode === 'bubble'));
	assert.ok(built.some(v => v.kind === 'privacy' && v.mode === 'overlay' && !v.destroyed));
	assert.ok(cc.destroyed);
	reg.dispose();
	assert.ok(built.every(v => v.destroyed), 'every view destroyed on dispose');
	assert.equal(leftovers().actors, 0);
});

test('island: a factory that throws or returns null falls back to the built-in view', () => {
	const {reg, island} = makeIsland(kind => {
		if (kind === 'idle') {
			throw new Error('broken view');
		}
		return null;
	});
	const s = new IslandState();
	s.setClock({hour: 9, minute: 5, format: '12h'});
	island.render(s.layout());
	settle();
	assert.equal(island.mainView.actor.children[0].text, '9:05');
	reg.dispose();
});

test('island: overview fade and quiet state', () => {
	const {reg, island} = makeIsland();
	island.render(new IslandState().layout());
	island.setOverviewHidden(true);
	assert.equal(island._inner.opacity, 0);
	assert.equal(island.pill.reactive, false);
	island.setOverviewHidden(false);
	assert.equal(island._inner.opacity, 255);
	assert.equal(island.pill.reactive, true);
	island.setQuiet();
	assert.equal(island.root.visible, true, 'quiet does not hide(): the layout manager owns visible');
	assert.equal(island.root.opacity, 0);
	assert.equal(island.pill.reactive, false);
	assert.equal(island.bubble.reactive, false);
	island.setOverviewHidden(true);
	island.setOverviewHidden(false);
	assert.equal(island.pill.reactive, false, 'the overview does not make a quiet island clickable again');
	reg.dispose();
});

test('island: the ticker only runs while something moves', () => {
	const {reg, island} = makeIsland();
	island.render(new IslandState().layout());
	const tl = [...world.timelines][0];
	settle();
	assert.equal(tl._playing, false);
	const s = new IslandState();
	s.setExpanded(true, 0);
	island.render(s.layout());
	assert.equal(tl._playing, true);
	settle();
	assert.equal(tl._playing, false);
	reg.dispose();
});

// Dots snap to whole pixels (crisp), so the centre may sit up to 0.5 px off the mock's fractional centre.
function nearDots(got, exp) {
	assert.ok(Math.abs(got.cy - exp.cy) <= 0.5, `cy ${got.cy} vs ${exp.cy}`);
	assert.deepEqual({...got, cy: exp.cy}, exp);
	assert.ok(Number.isInteger(got.cy - got.h / 2), 'dot top on a whole pixel');
}

test('island: privacy dots at the mock place (pill end 20 px, centre 28; card header rows), pill widens, clock stays centred', () => {
	const built = [];
	const factory = (kind, ctx) => {
		const actor = new St.Widget();
		const v = {actor, kind, mode: ctx.mode, insets: [],
			preferredSize: m => (kind === 'music' && m === 'compact' ? {lead: 82, trail: 82} : null),
			update() {}, setVisibleProgress() {}, setPrivacyInset(px) { this.insets.push(px); },
			destroy() { this.destroyed = true; actor.destroy(); }};
		built.push(v);
		return v;
	};
	const {reg, island} = makeIsland(factory);
	const s = new IslandState();
	s.setClock({hour: 3, minute: 42, format: '12h'});
	const dots = () => {
		const a = built.find(v => v.kind === 'privacy' && !v.destroyed).actor;
		return {right: island.pill.width - (a.x + a.width), cy: a.y + a.height / 2, w: a.width, h: a.height};
	};
	const clockCentre = () => {
		const a = built.find(v => v.kind === 'idle' && !v.destroyed).actor;
		return island.pill.x + a.x + a.width / 2;
	};

	// idle, all three dots: 37 wide box, 20 from the right end, centred 28 down; pill + (37 + 16) on BOTH sides
	s.setActivity('privacy', {camera: true, mic: true, screencast: true}, 0);
	island.render(s.layout());
	settle();
	assert.deepEqual([island.pill.width, island.pill.x], [190 + 2 * 53, 1625 - 53]);
	nearDots(dots(), {right: 20, cy: 28, w: 37, h: 9});
	assert.equal(clockCentre(), 1720, 'the clock stays centred on the monitor');

	// compact music, one dot: trailing side + (9 + 16) only, content keeps its un-widened size and place
	s.setActivity('privacy', {mic: true}, 0);
	s.setActivity('music', {title: 'x'}, 0);
	island.render(s.layout());
	settle();
	assert.deepEqual([island.pill.width, island.pill.x], [190 + 82 + 82 + 25, 1625 - 82]);
	nearDots(dots(), {right: 20, cy: 28, w: 9, h: 9});
	const music = built.find(v => v.kind === 'music' && v.mode === 'compact' && !v.destroyed);
	assert.deepEqual([music.actor.x, music.actor.width], [0, 354], 'content not stretched under the dots');

	// expanded music card: dots in the header row (centre 68, right 30), header item moved by dotsW + 12
	s.setExpanded(true, 0);
	island.render(s.layout());
	frame(1000 / 60);
	const mid = dots();
	assert.ok(mid.right > 20 && mid.right < 30, `moving, not jumping (${mid.right})`);
	settle();
	assert.equal(island.pill.width, 557, 'cards do not widen');
	nearDots(dots(), {right: 30, cy: 68, w: 9, h: 9});
	const mx = built.find(v => v.kind === 'music' && v.mode === 'expanded' && !v.destroyed);
	assert.deepEqual(mx.insets, [21]);

	// control centre header row (centre 65.5, right 42)
	s.setExpanded(false, 0);
	s.setActivity('music', null, 0);
	s.setExpanded(true, 0);
	island.render(s.layout());
	settle();
	nearDots(dots(), {right: 42, cy: 65.5, w: 9, h: 9});

	// dots gone: no overlay, inset back to 0, idle pill back to 190
	s.setExpanded(false, 0);
	s.setActivity('privacy', null, 0);
	island.render(s.layout());
	settle();
	assert.equal(island.pill.width, 190);
	assert.ok(built.filter(v => v.kind === 'privacy').every(v => v.destroyed));
	reg.dispose();
	assert.equal(leftovers().actors, 0);
});

// ---- content cross-fade on the frame clock (docs/mock.html Surface.show, reference 6.4) -------------------
// The new content must not wait for the springs (they take > 1 s to settle): it starts 230 ms after growth
// starts (growth starts after the 333 ms pinch when a card opens from a compact state), 200 ms fade.

function fadeRig() {
	const built = [];
	const factory = (kind, ctx) => {
		const actor = new St.Widget();
		const v = {actor, kind, mode: ctx.mode, p: 0, update() {}, setVisibleProgress(p) { this.p = p; },
			destroy() { actor.destroy(); }};
		built.push(v);
		return v;
	};
	const {reg, island} = makeIsland(factory);
	const s = new IslandState();
	s.setClock({hour: 1, minute: 2, format: '24h'});
	island.render(s.layout());
	settle();
	const view = (kind, mode) => built.filter(v => v.kind === kind && v.mode === mode).at(-1);
	// run the frame clock for ms of motion, return the progress of `v` at that moment
	const at = (ms, v) => {
		for (let t = 0; t < ms - 1e-6; t += 1000 / 60) {
			frame(1000 / 60);
		}
		return v.p;
	};
	return {reg, island, s, view, at};
}

test('island fade: new content is > 0.9 opaque 450 ms after motion start (idle to compact, collapse to compact)', () => {
	const {reg, island, s, view, at} = fadeRig();
	const idle = view('idle', 'compact');
	s.setActivity('music', {title: 'x'}, 0);
	island.render(s.layout());
	const music = view('music', 'compact');
	assert.equal(music.p, 0, 'new content starts invisible');
	assert.ok(at(100, music) === 0, 'not before 230 ms');
	assert.ok(idle.p > 0.3 && idle.p < 1, `old content is fading out, not hidden at once (${idle.p})`);
	assert.ok(at(450 - 100, music) > 0.9, `idle -> compact at 450 ms: ${music.p}`);
	assert.equal(idle.destroyed ?? false, false);
	settle();
	// expanded -> compact (no pinch)
	s.setExpanded(true, 0);
	island.render(s.layout());
	settle();
	const cc = view('music', 'expanded');
	s.setExpanded(false, 0);
	island.render(s.layout());
	const back = view('music', 'compact');
	assert.ok(cc.p > 0.99, 'the card is still fully shown at the start of its fade-out');
	assert.ok(at(450, back) > 0.9, `expanded -> compact at 450 ms: ${back.p}`);
	assert.ok(cc.p < 0.05, 'the card is gone by then');
	reg.dispose();
});

test('island fade: compact to expanded: new content > 0.9 at 450 ms after growth starts (333 ms pinch + 230 ms delay, as the mock)', () => {
	const {reg, island, s, view, at} = fadeRig();
	s.setActivity('music', {title: 'x'}, 0);
	island.render(s.layout());
	settle();
	const compact = view('music', 'compact');
	s.setExpanded(true, 0);
	island.render(s.layout());
	const card = view('music', 'expanded');
	assert.equal(card.p, 0);
	assert.ok(at(333, card) === 0, 'during the pinch the card is still empty (mock: 563 ms until it appears)');
	assert.ok(compact.p < 0.05, 'the compact content is long gone');
	assert.ok(at(450, card) > 0.9, `compact -> expanded at growth start + 450 ms: ${card.p}`);
	// and it did not wait for the spring: the shape is still growing then
	assert.equal(island.morph.main.done, false);
	reg.dispose();
});

test('island fade: blur and scale follow the mock (out 0 -> 10 px, in 6 px -> 0; pill content follows the ends, cards scale with the width)', () => {
	const {reg, island, s, view, at} = fadeRig();
	const idle = view('idle', 'compact');
	s.setActivity('music', {title: 'x'}, 0);
	island.render(s.layout());
	const music = view('music', 'compact');
	at(115, music);
	assert.ok(idle.actor.get_effect('island-blur').radius > 0 && idle.actor.get_effect('island-blur').radius <= 10, 'old content blurs out');
	at(230 + 100 - 115, music);
	const fx = music.actor.get_effect('island-blur');
	assert.ok(fx && fx.radius > 0 && fx.radius <= 6, 'new content comes in out of a 6 px blur');
	assert.equal(music.actor.scale_x ?? 1, 1, 'pill content is not scaled (mock .slot.pill)');
	assert.deepEqual([music.actor.x, music.actor.width], [0, island.pill.width], 'it spans the shape as it grows');
	settle();
	assert.equal(music.actor.get_effect('island-blur'), null);
	// a card scales with the shape's width (mock draw(): w / card.w) and rests at 1
	s.setExpanded(true, 0);
	island.render(s.layout());
	const card = view('music', 'expanded');
	at(333 + 300, card);
	const k = card.actor.scale_x;
	assert.ok(Math.abs(k - island.morph.shape.w / 557) < 0.01 && k < 1, `card scale follows the width (${k})`);
	settle();
	assert.equal(card.actor.scale_x, 1);
	reg.dispose();
});

test('island: holds one disable_unredirect while shown (drawn over maximized windows), releases it in true fullscreen and on destroy', () => {
	const {reg, island} = makeIsland();
	const c = fakeGlobal.compositor;
	assert.equal(c.unredirectDisabled, 1, 'held while shown');
	island.setFullscreenHidden(true, true);
	assert.equal(c.unredirectDisabled, 0, 'released in true fullscreen so games keep direct scanout');
	island.setFullscreenHidden(true, true);
	assert.equal(c.unredirectDisabled, 0, 'no double release');
	island.setFullscreenHidden(false, true);
	assert.equal(c.unredirectDisabled, 1, 'held again when revealed');
	reg.dispose?.() ?? island.destroy();
	island.destroy();
	assert.equal(c.unredirectDisabled, 0, 'balanced after destroy');
});
