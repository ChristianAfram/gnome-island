// Jump detector: the real island with the real views in the fake shell, the frame clock at 60 fps, every ease
// running on that clock (world.animateEases). Each frame records every visible actor's transformed box, opacity
// and scale (plus the geometry the DrawingAreas paint), and a scenario fails when something SNAPS in one frame:
//   - opacity changes by more than 0.35, or
//   - x, y, width or height (or a painted point) changes by more than 24 px AND by more than 24 px against its
//     own motion of the frame before (so a fast spring that is already moving is not a snap, a cut is).
// What counts is what is seen: an actor's opacity is scaled by the part of it a clip_to_allocation ancestor
// shows and the part not hidden under the opaque pill (the bubble and the neck sit below it); only actors that
// draw something are judged (leaves, labels, icons, drawing areas, styled tiles and buttons), since a plain
// container's motion shows in its children. Whitelisted: the neck's break (reference 6.3d: it breaks at 0.73 s,
// by design). Layout follows St 51: a BinLayout child sits at its x_align / y_align (with margins) only when it
// expands, else it is centred.
import {test} from 'node:test';
import assert from 'node:assert/strict';

import {world, reset, frame, fireDueTimers, leftovers} from './fakes/world.mjs';
import Clutter from './fakes/gi-Clutter.mjs';
import St from './fakes/gi-St.mjs';

import {Registry} from '../../extension/core/registry.js';
import {Island} from '../../extension/core/island.js';
import {Actions} from '../../extension/core/actions.js';
import {makeGuard} from '../../extension/lib/safety.js';
import {IslandState} from '../../extension/core/state.js';
import {createView} from '../../extension/views/index.js';

const DT = 1000 / 60;
const MAX_PX = 24;
const MAX_OPACITY = 0.35;
const VISIBLE = 0.05;
// Second rule, for the small snaps 24 px misses (a hover snap is ~11 px): a STEP is a frame whose motion differs
// from the frame before by more than STEP_PX and is undone by the frame after (accelerate, then brake at once):
// a spring or an ease keeps its acceleration's sign for several frames, a jump-and-stay does not.
const STEP_PX = 4;
const quiet = () => {};

// ---- layout model and recorder -------------------------------------------------------------------------

const A = Clutter.ActorAlign;
function placeIn(c, parent, pw, ph, flow) {
	const lm = parent.layout_manager;
	const bin = lm instanceof Clutter.BinLayout || (parent instanceof St.Bin && parent.child === c);
	let x = c.x, y = c.y, w = c.width, h = c.height;
	if (bin) {
		const axis = (expand, align, size, pSize, m0, m1) => {
			if (!expand) {
				return [(pSize - size) / 2 + (m0 - m1) / 2, size];
			}
			switch (align) {
			case A.START: return [m0, size];
			case A.END: return [pSize - size - m1, size];
			case A.CENTER: return [(pSize - size) / 2 + (m0 - m1) / 2, size];
			default: return [m0, Math.max(0, pSize - m0 - m1)];
			}
		};
		[x, w] = axis(c.x_expand, c.x_align ?? A.FILL, w, pw, c.margin_left, c.margin_right);
		[y, h] = axis(c.y_expand, c.y_align ?? A.FILL, h, ph, c.margin_top, c.margin_bottom);
	} else if (parent instanceof St.BoxLayout) {
		const vertical = parent.orientation === Clutter.Orientation.VERTICAL;
		if (vertical) {
			x = 0;
			y = flow.at;
			flow.at += h;
		} else {
			x = flow.at;
			y = 0;
			flow.at += w;
		}
	}
	return {x, y, w, h};
}

function points(ops) {
	const pts = [];
	for (const o of ops) {
		switch (o[0]) {
		case 'M': case 'L': pts.push(o[1], o[2]); break;
		case 'C': pts.push(...o.slice(1, 7)); break;
		case 'rect': pts.push(o[1], o[2], o[1] + o[3], o[2] + o[4]); break;
		case 'A': case 'arc': {
			const [, cx, cy, r, a0, a1] = o;
			pts.push(cx + r * Math.cos(a0), cy + r * Math.sin(a0), cx + r * Math.cos(a1), cy + r * Math.sin(a1));
			break;
		}
		}
	}
	return pts;
}

const area = r => Math.max(0, r.w) * Math.max(0, r.h);
function meet(a, b) {
	const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
	return {x, y, w: Math.min(a.x + a.w, b.x + b.w) - x, h: Math.min(a.y + a.h, b.y + b.h) - y};
}
function absRect(a) {
	let x = a.x + (a.translation_x ?? 0), y = a.y + (a.translation_y ?? 0);
	for (let p = a.parent; p; p = p.parent) {
		x += p.x + (p.translation_x ?? 0);
		y += p.y + (p.translation_y ?? 0);
	}
	return {x, y, w: a.width, h: a.height};
}
const BACKGROUNDS = ['island-cc-tile', 'island-cc-btn', 'island-cc-round', 'island-appicon', 'island-mx-btn', 'island-tx-btn',
	'island-cal-today', 'island-art-box'];
const paints = a => typeof a.paintNow === 'function' || a.isLabel || a instanceof St.Icon ||
	(!a.children?.length && a.classes?.size > 0) || BACKGROUNDS.some(c => a.classes?.has(c));

function snapshot(root, island) {
	const out = new Map();
	const pill = absRect(island.pill);
	const bubble = island.bubble.visible ? absRect(island.bubble) : null;
	const under = new Map([[island.bubble, [pill]], [island._bridge, bubble ? [pill, bubble] : [pill]]]);
	const walk = (a, P, flow) => {
		const lb = P.parent ? placeIn(a, P.parent, P.w, P.h, flow) : {x: a.x, y: a.y, w: a.width, h: a.height};
		const sx = a.scale_x ?? 1, sy = a.scale_y ?? 1;
		const [px, py] = a.pivot ?? [0, 0];
		const ox = P.ox + P.sx * (lb.x + (a.translation_x ?? 0) + px * lb.w * (1 - sx));
		const oy = P.oy + P.sy * (lb.y + (a.translation_y ?? 0) + py * lb.h * (1 - sy));
		const s = {ox, oy, sx: P.sx * sx, sy: P.sy * sy};
		const box = {x: ox, y: oy, w: lb.w * s.sx, h: lb.h * s.sy};
		const op = P.op * (a.opacity ?? 255) / 255;
		const visible = P.visible && a.visible !== false;
		const occ = under.get(a) ?? P.occ;
		let seen = 1;
		// A clip edge hides content the way the moving shape does: judge the part shown as geometry (a rect that
		// shrinks to nothing at the edge), not as an opacity cut.
		let shown = box;
		if (P.clip) {
			const m = meet(box, P.clip);
			shown = {x: Math.min(Math.max(box.x, P.clip.x), P.clip.x + P.clip.w), y: Math.min(Math.max(box.y, P.clip.y), P.clip.y + P.clip.h),
				w: Math.max(0, m.w), h: Math.max(0, m.h)};
		}
		const A0 = area(shown);
		if (A0 > 0) {
			const inClip = shown;
			let hidden = 0;
			for (const o of occ ?? []) {
				hidden += area(meet(inClip, o));
			}
			if (occ?.length === 2) {
				hidden -= area(meet(meet(inClip, occ[0]), occ[1]));
			}
			seen = Math.max(0, area(inClip) - hidden) / A0;
		}
		let clip = P.clip;
		if (a.clip_to_allocation) {
			clip = clip ? meet(clip, box) : {x: box.x, y: box.y, w: box.w, h: box.h};
		}
		const judged = paints(a) && a !== island._bridge;
		const clipped = shown.w !== box.w || shown.h !== box.h;
		const rec = {...shown, op: visible && judged ? op * seen : 0, scale: s.sx, clipped};
		if (rec.op >= VISIBLE && typeof a.paintNow === 'function' && box.w >= 1 && box.h >= 1) {
			const ops = a.paintNow();
			rec.paint = {sig: ops.map(o => o[0]).join(), pts: points(ops).map((v, i) => (i % 2 ? oy + v * s.sy : ox + v * s.sx))};
		}
		out.set(a, rec);
		const childFlow = {at: 0};
		for (const c of a.children ?? []) {
			walk(c, {parent: a, w: lb.w, h: lb.h, ox: s.ox, oy: s.oy, sx: s.sx, sy: s.sy, op, visible, clip, occ}, childFlow);
		}
	};
	walk(root, {parent: null, w: 0, h: 0, ox: 0, oy: 0, sx: 1, sy: 1, op: 1, visible: true, clip: null, occ: null}, {at: 0});
	return out;
}

const describe = a => [a.name, ...(a.classes ?? [])].filter(Boolean).join('.') || a.constructor.name;

class Detector {
	constructor(island) {
		this.island = island;
		this.prev = null;
		this.prev2 = null;
		this.prev3 = null;
		this.jumps = [];
		this.scenario = '';
		this.frameNo = 0;
	}

	begin(name) {
		this.scenario = name;
		this.frameNo = 0;
	}

	record() {
		const now = snapshot(this.island.root, this.island);
		if (this.prev) {
			this._compare(this.prev2, this.prev, now);
		}
		if (this.prev3) {
			this._steps(this.prev3, this.prev2, this.prev, now);
		}
		this.prev3 = this.prev2;
		this.prev2 = this.prev;
		this.prev = now;
		this.frameNo++;
	}

	_jump(a, what, from, to) {
		this.jumps.push(`${this.scenario} f${this.frameNo} ${describe(a)} ${what} ${from.toFixed(2)} -> ${to.toFixed(2)}`);
	}

	// f0..f3 are four frames in a row; the move f1 -> f2 is a step when it jumps out of the f0 -> f1 motion and the
	// f2 -> f3 motion jumps back (opposite signs), each by more than STEP_PX.
	_steps(f0, f1, f2, f3) {
		// a part cut by a clip edge moves with that edge (the shape, judged itself): no step rule on it
		const seen = b => b && b.op >= VISIBLE && !b.clipped;
		const series = (a, get) => [f0, f1, f2, f3].map(f => get(f.get(a)));
		for (const a of f2.keys()) {
			if (![f0, f1, f2, f3].every(f => seen(f.get(a))))
				continue;
			const check = (what, vals) => {
				if (vals.some(v => v === undefined))
					return;
				const [d1, d2, d3] = [vals[1] - vals[0], vals[2] - vals[1], vals[3] - vals[2]];
				const a1 = d2 - d1, a2 = d3 - d2;
				if (Math.abs(a1) > STEP_PX && Math.abs(a2) > STEP_PX && Math.sign(a1) !== Math.sign(a2) && Math.abs(d2) > STEP_PX)
					this._jump(a, `${what} step`, vals[1], vals[2]);
			};
			for (const k of ['x', 'y', 'w', 'h'])
				check(k, series(a, b => b[k]));
			const sigs = [f0, f1, f2, f3].map(f => f.get(a).paint?.sig);
			if (sigs[0] && sigs.every(x => x === sigs[0])) {
				f2.get(a).paint.pts.forEach((_v, i) => check(`paint[${i}]`, series(a, b => b.paint.pts[i])));
			}
		}
	}

	_compare(p2, p, n) {
		const keys = new Set([...p.keys(), ...n.keys()]);
		for (const a of keys) {
			const b0 = p.get(a), b1 = n.get(a);
			const o0 = b0?.op ?? 0, o1 = b1?.op ?? 0;
			if (Math.max(o0, o1) < VISIBLE) {
				continue;
			}
			if (Math.abs(o1 - o0) > MAX_OPACITY) {
				this._jump(a, 'opacity', o0, o1);
			}
			if (!b0 || !b1 || o0 < VISIBLE || o1 < VISIBLE) {
				continue;
			}
			const bp = p2?.get(a);
			for (const k of ['x', 'y', 'w', 'h']) {
				const d = b1[k] - b0[k];
				const v = bp && bp.op >= VISIBLE ? b0[k] - bp[k] : 0;
				if (Math.abs(d) > MAX_PX && Math.abs(d - v) > MAX_PX) {
					this._jump(a, k, b0[k], b1[k]);
				}
			}
			if (b0.paint && b1.paint && b0.paint.sig === b1.paint.sig) {
				const pp = bp?.paint?.sig === b0.paint.sig ? bp.paint.pts : null;
				b1.paint.pts.forEach((v1, i) => {
					const d = v1 - b0.paint.pts[i];
					const v = pp ? b0.paint.pts[i] - pp[i] : 0;
					if (Math.abs(d) > MAX_PX && Math.abs(d - v) > MAX_PX) {
						this._jump(a, `paint[${i}]`, b0.paint.pts[i], v1);
					}
				});
			}
		}
	}
}

// ---- rig -------------------------------------------------------------------------------------------------

function rig() {
	reset();
	world.animateEases = true;
	const guard = makeGuard({log: quiet});
	const reg = new Registry({wrap: guard, log: quiet});
	const actions = new Actions({log: quiet});
	const island = new Island(reg, {viewFactory: (kind, ctx) => createView(kind, ctx), ctx: {actions}, wrap: guard, log: quiet}).build();
	const s = new IslandState();
	s.setClock({hour: 3, minute: 42, format: '12h'});
	const det = new Detector(island);
	const run = (ms = 1500) => {
		for (let t = 0; t < ms; t += DT) {
			world.now += DT;
			frame(DT);
			fireDueTimers();
			det.record();
		}
	};
	const show = (name, fn, ms) => {
		det.begin(name);
		fn();
		island.render(s.layout());
		det.record();
		run(ms);
	};
	island.render(s.layout());
	run(1500);
	return {reg, island, s, det, run, show};
}

const MUSIC = {player: 'Spotify', title: 'Only You', artist: 'Intense', artUrl: 'file:///tmp/art/a.jpg', status: 'Playing',
	canNext: true, canPrev: true, canSeek: true, lengthUs: 255e6, positionUs: 84e6, positionAtMs: 0, tint: '#c13dd8'};
const CC = {wifi: {available: true, on: true, ssid: 'home'}, bt: {available: true, on: false}, dnd: false,
	volume: 0.56, muted: false, brightness: 0.72, workspaces: {count: 4, active: 1}};

test('jump detector: every scripted state change moves without a one-frame snap', () => {
	const {reg, island, s, det, run, show} = rig();

	show('hover in (idle)', () => island.setHover(true), 800);
	show('hover out (idle)', () => island.setHover(false), 800);
	show('idle -> compact music', () => s.setActivity('music', MUSIC, 0), 1500);
	show('hover in (music)', () => island.setHover(true), 800);
	show('press (music)', () => island.setPressed(true), 400);
	show('release (music)', () => island.setPressed(false), 600);
	show('hover out (music)', () => island.setHover(false), 800);
	show('track change (compact)', () => s.setActivity('music', {...MUSIC, title: 'Next', artUrl: 'file:///tmp/art/b.jpg'}, 0), 800);
	show('pause (waveform to rest)', () => s.setActivity('music', {...MUSIC, title: 'Next', artUrl: 'file:///tmp/art/b.jpg', status: 'Paused'}, 0), 600);
	show('play (waveform from rest)', () => s.setActivity('music', {...MUSIC, title: 'Next', artUrl: 'file:///tmp/art/b.jpg'}, 0), 600);
	show('compact -> expanded music', () => s.setExpanded(true, 0), 1800);
	show('track change (expanded)', () => s.setActivity('music', {...MUSIC, title: 'Third', artist: 'Other', artUrl: 'file:///tmp/art/c.jpg'}, 0), 800);
	show('dots on (expanded)', () => s.setActivity('privacy', {mic: true}, 0), 800);
	show('expanded -> compact', () => s.setExpanded(false, 0), 1500);
	show('dots: second dot (compact)', () => s.setActivity('privacy', {mic: true, camera: true}, 0), 1500);
	show('dots: one off (compact)', () => s.setActivity('privacy', {camera: true}, 0), 1500);
	show('dots: all off (compact)', () => s.setActivity('privacy', null, 0), 1500);
	show('split (claude bubble)', () => s.setActivity('claude', {running: 2, usage5h: 42, usageWeek: 63, resetAt5h: null, resetAtWeek: null}, 0), 1800);
	show('bubble swap', () => s.swap(), 1800);
	show('usage rings change', () => s.setActivity('claude', {running: 3, usage5h: 85, usageWeek: 70, resetAt5h: null, resetAtWeek: null}, 0), 1200);
	show('merge (bubble gone)', () => s.setActivity('music', null, 0), 1800);
	show('HUD in', () => s.setActivity('hud', {kind: 'volume', iconName: 'audio-volume-medium-symbolic', level: 0.56, maxLevel: 1, label: ''}, 0), 1500);
	show('HUD level', () => s.setActivity('hud', {kind: 'volume', iconName: 'audio-volume-medium-symbolic', level: 0.7, maxLevel: 1, label: ''}, 0), 800);
	show('HUD out', () => {
		s.setActivity('hud', null, 0);
		s.setActivity('claude', null, 0);
	}, 1500);
	show('control centre open', () => {
		s.setActivity('cc', CC, 0);
		s.setExpanded(true, 0, 'control-centre');
	}, 1800);
	show('cc: wifi toggle off, bt on', () => s.setActivity('cc', {...CC, wifi: {...CC.wifi, on: false}, bt: {available: true, on: true}}, 0), 600);
	show('cc: volume from outside', () => s.setActivity('cc', {...CC, volume: 0.2}, 0), 600);
	show('cc: workspace change', () => s.setActivity('cc', {...CC, volume: 0.2, workspaces: {count: 4, active: 3}}, 0), 800);
	show('control centre close', () => s.setExpanded(false, 0), 1500);
	show('notification drop-in', () => s.pushAlert('notification', {id: 1, appName: 'Messages', title: 'Sam', body: 'Hi', gicon: null, urgency: 1}, 0), 1500);
	show('next notification', () => {
		s.pushAlert('notification', {id: 2, appName: 'Mail', title: 'Ann', body: 'Lunch?', gicon: null, urgency: 1}, 0);
		s.dismissAlert(0);
	}, 800);
	show('notification back to idle', () => s.dismissAlert(0), 1500);
	show('greeting', () => s.pushAlert('greeting', {text: 'hey Chris'}, 0), 1500);
	show('greeting gone', () => s.dismissAlert(0), 1500);
	show('timer in', () => s.setActivity('timer', {id: 't1', label: 'tea', endsAtMs: Date.now() + 754_000, pausedRemainingMs: null, totalMs: 900_000}, 0), 1500);
	show('timer expanded', () => s.setExpanded(true, 0), 1800);
	show('timer paused', () => s.setActivity('timer', {id: 't1', label: 'tea', endsAtMs: 0, pausedRemainingMs: 61_000, totalMs: 900_000}, 0), 600);
	show('timer collapsed and gone', () => {
		s.setExpanded(false, 0);
		s.setActivity('timer', null, 0);
	}, 1500);
	show('download in', () => s.setActivity('download', {name: 'a.iso', bytes: 512, rate: 0, active: 1}, 0), 1500);
	show('download wing grows with the text', () => s.setActivity('download', {name: 'a.iso', bytes: 1_234_567_890, rate: 1e6, active: 1}, 0), 1500);
	show('download gone, charging in', () => {
		s.setActivity('download', null, 0);
		s.setActivity('charging', {percent: 64, state: 'charging'}, 0);
	}, 1500);
	show('charging gone', () => s.setActivity('charging', null, 0), 1500);
	show('claude needs you (drop, then pulse)', () => s.setActivity('claude-needs', {sessionId: 's1', message: 'permission', project: 'island', pid: 1, sinceMs: Date.now()}, 0), 1500);
	show('claude needs you answered', () => s.setActivity('claude-needs', null, 0), 1500);
	show('fullscreen hide', () => island.setFullscreenHidden(true), 600);
	show('fullscreen reveal', () => island.setFullscreenHidden(false), 600);
	show('overview hide', () => island.setOverviewHidden(true), 500);
	show('overview back', () => island.setOverviewHidden(false), 500);

	show('quiet (guard tripped)', () => island.setQuiet(), 400);

	assert.deepEqual(det.jumps, []);
	reg.dispose();
	assert.deepEqual(leftovers(), {timers: 0, connections: 0, actors: 0, playingTimelines: 0, timelineHandlers: 0, keybindings: 0});
	assert.equal(world.transitions.size, 0, 'no ease left running after dispose');
});

test('jump detector: it does catch a snap (a pill content jump and an instant opacity cut)', () => {
	const {reg, island, det, run} = rig();
	det.begin('synthetic');
	const a = island.mainView.actor;
	a.x += 60;
	det.record();
	a.opacity = 0;
	det.record();
	run(100);
	assert.ok(det.jumps.some(j => / x /.test(j)), det.jumps.join('\n'));
	assert.ok(det.jumps.some(j => /opacity/.test(j)), det.jumps.join('\n'));
	reg.dispose();
});

test('jump detector: it catches the old hover snap (content laid out at its final size, revealed by the shape)', () => {
	const {reg, island, s, det, run, show} = rig();
	show('music', () => s.setActivity('music', MUSIC, 0), 1500);
	// the layout before 2026-12-06: pill content sized to the target at once, anchored at the idle centre
	const apply = island._apply.bind(island);
	island._apply = () => {
		apply();
		const e = island._main;
		if (!e?.pill)
			return;
		const target = island.morph.target;
		const w = 190 + target.lead + target.trail - island.morph.contentInset.t;
		e.view.actor.set_size(Math.round(w), 56);
		e.view.actor.set_position(Math.round(3440 / 2 - 95 - target.lead) - island.pill.x, 0);
	};
	show('old hover in', () => island.setHover(true), 600);
	assert.ok(det.jumps.some(j => /old hover in .*island-art-icon x step|old hover in .*island-wave-bar x step/.test(j)), det.jumps.join('\n'));
	run(10);
	reg.dispose();
});

test('reduced motion (enable-animations off): every change is instant, nothing keeps a clock running', () => {
	const {reg, island, s} = rig();
	world.enableAnimations = false;
	s.setActivity('music', MUSIC, 0);
	island.render(s.layout());
	const tl = [...world.timelines].find(t => t.actor === island.root);
	assert.equal(tl._playing, false, 'no morph clock');
	assert.equal(island.mainView.kind, 'music');
	assert.equal(island.mainView.actor.opacity, 255, 'content shown at once');
	assert.equal(island.pill.width, 190 + 82 + 82);
	s.setExpanded(true, 0);
	island.render(s.layout());
	assert.deepEqual([island.pill.width, island.pill.height], [557, 240]);
	island.setFullscreenHidden(true);
	assert.equal(island.root.opacity, 0);
	island.setFullscreenHidden(false);
	assert.equal(island.root.opacity, 255);
	reg.dispose();
});

test('frame cost: the per-frame layout of the island stays far under a 16.7 ms frame', () => {
	const {reg, island, s} = rig();
	s.setActivity('music', MUSIC, 0);
	s.setActivity('claude', {running: 2, usage5h: 42, usageWeek: 63, resetAt5h: null, resetAtWeek: null}, 0);
	s.setActivity('privacy', {mic: true}, 0);
	island.render(s.layout());
	const t0 = performance.now();
	for (let i = 0; i < 1000; i++) {
		if (i % 120 === 0) {
			island.setHover(i % 240 === 0);       // keep the springs moving
		}
		world.now += DT;
		island._frame(DT / 1000);
	}
	const perFrame = (performance.now() - t0) / 1000;
	console.log(`# island frame cost (fake shell, node): ${(perFrame * 1000).toFixed(1)} us per frame over 1000 frames`);
	assert.ok(perFrame < 2, `${perFrame.toFixed(3)} ms per frame`);
	reg.dispose();
});
