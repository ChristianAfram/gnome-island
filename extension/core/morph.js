// Morph engine (measured motion, docs/reference.md 6.3-6.5).
// - The pill is {lead, trail, h, r}: wings left and right of the idle pill, which stays centred on the
//   monitor, so compact wings may be asymmetric. Springs (lib/spring.js) drive all four together.
// - idle -> compact (sideways grow): SPRING_COMPACT plus a height bulge (+6 px, symmetric).
// - expand / content change between two non-idle states: a PINCH_MS ease toward the idle size first
//   (no overshoot), then SPRING_EXPAND (or SPRING_COMPACT for a compact target).
// - collapse: SPRING_COLLAPSE.
// - Bubble: a fixed timeline (splitAt / mergeAt in lib/geometry.js): grows out of the pill, a neck forms
//   and breaks at 0.73 s, the pieces settle without overshoot.
// - Content: old content out over 230 ms (blur grows) from the start of motion; new content starts
//   230 ms after growth starts and fades in over 200 ms while scaling up to 1.
// MorphModel is pure and tested in node; FrameTicker wraps one Clutter.Timeline that runs only while
// something moves.

import Clutter from 'gi://Clutter';

import {SpringVec} from '../lib/spring.js';
import {
    IDLE, SPRING_COMPACT, SPRING_EXPAND, SPRING_COLLAPSE, SPRING_HOVER, PINCH_MS, BULGE_DONE_S, bulgeAt,
    splitAt, mergeAt, SPLIT_SETTLE_S, BUBBLE, CONTENT_OUT_MS, CONTENT_IN_DELAY_MS, CONTENT_IN_MS, CONTENT_IN_SCALE,
} from '../lib/geometry.js';

const finite = v => typeof v === 'number' && Number.isFinite(v);
const clamp01 = v => Math.min(1, Math.max(0, v));
const smooth = t => t * t * (3 - 2 * t);

export function toShape(size) {
    const lead = finite(size.lead) ? size.lead : (size.w - IDLE.w) / 2;
    const trail = finite(size.trail) ? size.trail : size.w - IDLE.w - lead;
    return {lead, trail, h: size.h, r: Math.min(size.r, size.h / 2)};
}

// Apple contracts ~79 % of the way toward idle, not all the way (220 -> 145 pt with idle at 126, docs/reference.md §6.3b),
// exactly as the approved mock's pinchTo() does.
const PINCH_DEPTH = 0.79;
function pinchShape(f) {
    const side = e => e > 5 ? e * (1 - PINCH_DEPTH) : -0.08 * IDLE.w / 2;
    const h = f.h > IDLE.h + 4 ? f.h - PINCH_DEPTH * (f.h - IDLE.h) : IDLE.h;
    return {lead: side(f.lead), trail: side(f.trail), h, r: Math.min(f.r - PINCH_DEPTH * (f.r - IDLE.r), h / 2)};
}

const isIdleShape = s => s.lead + s.trail <= 1 && Math.abs(s.h - IDLE.h) <= 1;
const sameShape = (a, b) => ['lead', 'trail', 'h', 'r'].every(k => Math.abs(a[k] - b[k]) < 0.01);

export class Crossfade {
    constructor() {
        this.finish();
    }

    // inDelayMs: when the new content may start to appear, from now.
    start(inDelayMs = CONTENT_IN_DELAY_MS) {
        this._out = 0;
        this._in = 0;
        this._delay = Math.max(0, finite(inDelayMs) ? inDelayMs : CONTENT_IN_DELAY_MS);
        this._update();
    }

    finish() {
        this._out = CONTENT_OUT_MS;
        this._delay = 0;
        this._in = CONTENT_IN_MS;
        this._update();
    }

    _update() {
        this.outOpacity = 1 - clamp01(this._out / CONTENT_OUT_MS);
        this.inOpacity = clamp01((this._in - this._delay) / CONTENT_IN_MS);
    }

    step(dtMs) {
        if (!finite(dtMs) || dtMs < 0)
            dtMs = 0;
        this._out = Math.min(CONTENT_OUT_MS, this._out + dtMs);
        this._in = Math.min(this._delay + CONTENT_IN_MS, this._in + dtMs);
        this._update();
        return this.done;
    }

    // 0..1: how far the leaving content is blurred.
    get outBlur() {
        return 1 - this.outOpacity;
    }

    // Scale of the arriving content (grows with the shape).
    get inScale() {
        return CONTENT_IN_SCALE + (1 - CONTENT_IN_SCALE) * this.inOpacity;
    }

    get done() {
        return this.outOpacity === 0 && this.inOpacity === 1;
    }
}

export class MorphModel {
    constructor(initial = {w: IDLE.w, h: IDLE.h, r: IDLE.r}) {
        this.main = new SpringVec({...SPRING_COMPACT, value: toShape(initial)});
        this.fade = new Crossfade();
        this._pinch = null;          // {t, from, final, opts}
        this._bulgeT = null;         // seconds since a sideways grow started
        this._split = {mode: 'hidden', t: 0, fromDx: -BUBBLE.w};
        this.bubbleSize = {w: BUBBLE.w, h: BUBBLE.h, r: BUBBLE.r};
        this.lastSpring = 'compact';
    }

    // Current target (the pinch's final target while pinching).
    get target() {
        return this._pinch ? {...this._pinch.final} : this.main.target;
    }

    /**
     * target: {w, h, r, lead?, trail?} (geometry.sizeFor output)
     * opts: {contentChanged: bool, hover: bool}
     */
    setMain(target, {contentChanged = false, hover = false} = {}) {
        if (!target || !finite(target.w) || !finite(target.h) || !finite(target.r))
            return;
        const final = toShape(target);
        if (![final.lead, final.trail].every(finite))
            return;
        const cur = this.target;
        const moving = !sameShape(cur, final);
        if (!moving && !contentChanged)
            return;
        // as the mock: only a change INTO a card (expanded / drop) pinches; a collapse or pill -> pill change springs directly
        const pinch = contentChanged && !isIdleShape(cur) && !isIdleShape(final) && final.h > IDLE.h + 8;
        if (pinch) {
            this._pinch = {t: 0, from: this.main.value, to: pinchShape(this.main.value), final, opts: {hover}};
            this._bulgeT = null;
            this.lastSpring = 'pinch';
        } else {
            this._pinch = null;
            this._go(cur, final, {hover});
        }
        if (contentChanged)
            this.fade.start((pinch ? PINCH_MS : 0) + CONTENT_IN_DELAY_MS);
    }

    _go(from, final, {hover = false} = {}) {
        let spring = SPRING_COMPACT;
        let name = 'compact';
        if (hover) {
            spring = SPRING_HOVER;
            name = 'hover';
        } else if (final.h > from.h + 0.5) {
            spring = SPRING_EXPAND;
            name = 'expand';
        } else if (final.h < from.h - 0.5 || final.lead + final.trail < from.lead + from.trail - 0.5) {
            spring = SPRING_COLLAPSE;
            name = 'collapse';
        } else if (final.lead + final.trail > from.lead + from.trail + 0.5) {
            this._bulgeT = 0;   // growing sideways at the same height: the height bulges
        }
        this.lastSpring = name;
        this.main.setParams(spring);
        this.main.setTarget(final);
    }

    setBubble(size) {
        const s = this._split;
        if (size && finite(size.w) && finite(size.h)) {
            this.bubbleSize = {w: size.w, h: size.h, r: Math.min(size.r ?? size.h / 2, size.h / 2)};
            if (s.mode === 'hidden' || s.mode === 'out')
                this._split = {mode: 'in', t: 0, fromDx: -this.bubbleSize.w};
        } else if (s.mode === 'in' || s.mode === 'shown') {
            this._split = {mode: 'out', t: 0, fromDx: this.bubbleState.dx};
        }
    }

    snap() {
        if (this._pinch) {
            this.main.snap(this._pinch.final);
            this.main.setTarget(this._pinch.final);
            this._pinch = null;
        }
        this.main.snap();
        this._bulgeT = null;
        this.fade.finish();
        if (this._split.mode === 'in')
            this._split = {mode: 'shown', t: 0, fromDx: 0};
        else if (this._split.mode === 'out')
            this._split = {mode: 'hidden', t: 0, fromDx: -this.bubbleSize.w};
    }

    // Returns true while anything still moves.
    step(dtSeconds) {
        if (!finite(dtSeconds) || dtSeconds < 0)
            dtSeconds = 0;
        dtSeconds = Math.min(dtSeconds, 0.25);
        if (this._pinch) {
            const p = this._pinch;
            p.t += dtSeconds;
            const u = smooth(clamp01(p.t / (PINCH_MS / 1000)));
            const v = {};
            for (const k of ['lead', 'trail', 'h', 'r'])
                v[k] = p.from[k] + (p.to[k] - p.from[k]) * u;
            this.main.snap(v);
            if (p.t >= PINCH_MS / 1000) {
                this._pinch = null;
                this.main.snap(p.to);
                this._go(p.to, p.final, p.opts);
            }
        } else {
            this.main.step(dtSeconds);
        }
        if (this._bulgeT !== null) {
            this._bulgeT += dtSeconds;
            if (this._bulgeT >= BULGE_DONE_S)
                this._bulgeT = null;
        }
        this.fade.step(dtSeconds * 1000);
        const s = this._split;
        if (s.mode === 'in' || s.mode === 'out') {
            s.t += dtSeconds;
            if (this.bubbleState.done)
                this._split = {mode: s.mode === 'in' ? 'shown' : 'hidden', t: 0, fromDx: 0};
        }
        return !this.settled;
    }

    get bulge() {
        return this._bulgeT === null ? 0 : bulgeAt(this._bulgeT);
    }

    // The pill right now: {lead, trail, w, h (with bulge), r, bulge}.
    get shape() {
        const v = this.main.value;
        const bulge = this.bulge;
        const lead = Math.max(0, v.lead);
        const trail = Math.max(0, v.trail);
        const h = Math.max(1, v.h + bulge);
        const w = IDLE.w + lead + trail;
        return {lead, trail, w, h, r: Math.min(Math.max(0, v.r), h / 2, w / 2), bulge};
    }

    // Bubble right now: {dx, neck, visible, done, w, h, r}.
    get bubbleState() {
        const s = this._split;
        const {w, h, r} = this.bubbleSize;
        let st;
        switch (s.mode) {
        case 'in': st = splitAt(s.t, w); break;
        case 'out': st = mergeAt(s.t, s.fromDx, w); break;
        case 'shown': st = splitAt(SPLIT_SETTLE_S, w); break;
        default: st = {dx: -w, neck: 0, done: true};
        }
        return {...st, visible: s.mode !== 'hidden' && st.dx > -w, w, h, r};
    }

    get bubbleMode() {
        return this._split.mode;
    }

    get pinching() {
        return !!this._pinch;
    }

    get settled() {
        const m = this._split.mode;
        return !this._pinch && this.main.done && this._bulgeT === null && this.fade.done && m !== 'in' && m !== 'out';
    }
}

// One Clutter.Timeline that only plays while the morph moves; calls onFrame(dtSeconds) per frame.
export class FrameTicker {
    constructor(actor, onFrame) {
        this._timeline = new Clutter.Timeline({actor, duration: 1000, repeat_count: -1});
        this._id = this._timeline.connect('new-frame', () => onFrame(this._timeline.get_delta() / 1000));
        // the shell's own shutdown destroys the stage without disable(): stop before the island's actors are disposed
        actor.connect('destroy', () => this.destroy());
    }

    get playing() {
        return this._timeline ? this._timeline.is_playing() : false;
    }

    start() {
        if (this._timeline && !this._timeline.is_playing())
            this._timeline.start();
    }

    stop() {
        if (this._timeline && this._timeline.is_playing())
            this._timeline.stop();
    }

    destroy() {
        if (!this._timeline)
            return;
        this.stop();
        this._timeline.disconnect(this._id);
        this._timeline = null;
    }
}
