// Morph engine (measured motion, docs/reference.md 6.3-6.5).
// - The pill is {lead, trail, h, r}: wings left and right of the idle pill, which stays centred on the
//   monitor, so compact wings may be asymmetric. Springs (lib/spring.js) drive all four together.
// - idle -> compact (sideways grow): SPRING_COMPACT plus a height bulge (+6 px, symmetric).
// - expand / content change between two non-idle states: a PINCH_MS ease toward the idle size first
//   (no overshoot), then SPRING_EXPAND (or SPRING_COMPACT for a compact target).
// - collapse: SPRING_COLLAPSE.
// - Bubble: a fixed timeline (splitAt / mergeAt in lib/geometry.js): grows out of the pill, a neck forms
//   and breaks at 0.73 s, the pieces settle without overshoot.
// - Content (docs/mock.html Surface.show, reference 6.4): old content out over 230 ms (cubic-bezier .3,0,.7,1,
//   blur 0 -> 10 px) from the start of motion; new content starts 230 ms after growth starts (60 ms when there
//   was no old content), fades in over 200 ms (cubic-bezier .2,0,.2,1, blur 6 -> 0 px) while scaling up to 1.
//   The timers run on frame time only; nothing waits for a spring to settle (they take > 1 s). After a pinch
//   "growth starts" is the end of the 333 ms pinch, as in the mock (inDelay = 333 + 230).
// - Content insets (privacy dots, mock --dx): how far the pill content's ends sit inside the shape's ends. They
//   ride the same spring as the shape, so a trailing slot stays put while the pill widens for the dots.
// - Bubble content: fades in 60 ms after the bubble starts to leave the pill (split phase B, mock bub.show), out
//   over 230 ms when it merges back.
// MorphModel is pure and tested in node; FrameTicker wraps one Clutter.Timeline that runs only while
// something moves.

import Clutter from 'gi://Clutter';

import {SpringVec} from '../lib/spring.js';
import {
    IDLE, SPRING_COMPACT, SPRING_EXPAND, SPRING_COLLAPSE, SPRING_HOVER, PINCH_MS, BULGE_DONE_S, bulgeAt,
    splitAt, mergeAt, SPLIT_SETTLE_S, SPLIT_GROW_S, BUBBLE, CONTENT_OUT_MS, CONTENT_IN_DELAY_MS, CONTENT_IN_FIRST_DELAY_MS,
    CONTENT_IN_MS, CONTENT_IN_SCALE,
} from '../lib/geometry.js';

const finite = v => typeof v === 'number' && Number.isFinite(v);
const clamp01 = v => Math.min(1, Math.max(0, v));
const smooth = t => t * t * (3 - 2 * t);

// CSS cubic-bezier(x1, y1, x2, y2) as a function of time 0..1 (the mock's animation easings).
export function cubicBezier(x1, y1, x2, y2) {
    const ax = 3 * x1 - 3 * x2 + 1, bx = 3 * x2 - 6 * x1, cx = 3 * x1;
    const ay = 3 * y1 - 3 * y2 + 1, by = 3 * y2 - 6 * y1, cy = 3 * y1;
    const X = t => ((ax * t + bx) * t + cx) * t;
    const Y = t => ((ay * t + by) * t + cy) * t;
    return x => {
        if (x <= 0)
            return 0;
        if (x >= 1)
            return 1;
        let lo = 0, hi = 1, t = x;
        for (let i = 0; i < 24; i++) {
            const v = X(t);
            if (Math.abs(v - x) < 1e-6)
                break;
            if (v < x)
                lo = t;
            else
                hi = t;
            t = (lo + hi) / 2;
        }
        return Y(t);
    };
}
const EASE_OUT_OLD = cubicBezier(0.3, 0, 0.7, 1);
const EASE_IN_NEW = cubicBezier(0.2, 0, 0.2, 1);

// Opacity of the bubble's content at split time t (s) / merge time t (s), as the mock's Surface.show on the bubble.
export function bubbleInOpacity(t) {
    return EASE_IN_NEW((t * 1000 - SPLIT_GROW_S * 1000 - CONTENT_IN_FIRST_DELAY_MS) / CONTENT_IN_MS);
}
export function bubbleOutOpacity(t) {
    return 1 - EASE_OUT_OLD(t * 1000 / CONTENT_OUT_MS);
}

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

    // inDelayMs: when the new content may start to appear, from now. outFrom: opacity the old content leaves
    // from (below 1 when it was itself still fading in, like the mock).
    start(inDelayMs = CONTENT_IN_DELAY_MS, outFrom = 1) {
        this._out = 0;
        this._in = 0;
        this._outFrom = clamp01(finite(outFrom) ? outFrom : 1);
        this._delay = Math.max(0, finite(inDelayMs) ? inDelayMs : CONTENT_IN_DELAY_MS);
        this._update();
    }

    finish() {
        this._out = CONTENT_OUT_MS;
        this._delay = 0;
        this._in = CONTENT_IN_MS;
        this._outFrom = 1;
        this._update();
    }

    _update() {
        const eo = EASE_OUT_OLD(this._out / CONTENT_OUT_MS);
        this.outOpacity = this._outFrom * (1 - eo);
        this._outEase = eo;
        this.inOpacity = EASE_IN_NEW((this._in - this._delay) / CONTENT_IN_MS);
    }

    step(dtMs) {
        if (!finite(dtMs) || dtMs < 0)
            dtMs = 0;
        this._out = Math.min(CONTENT_OUT_MS, this._out + dtMs);
        this._in = Math.min(this._delay + CONTENT_IN_MS, this._in + dtMs);
        this._update();
        return this.done;
    }

    // 0..1: how far the leaving content is blurred (1 = the full CONTENT_OUT_BLUR).
    get outBlur() {
        return this._outEase;
    }

    // 0..1: how much of the arriving content's start blur (CONTENT_IN_BLUR) is left.
    get inBlur() {
        return 1 - this.inOpacity;
    }

    // Scale of the arriving content (grows with the shape).
    get inScale() {
        return CONTENT_IN_SCALE + (1 - CONTENT_IN_SCALE) * this.inOpacity;
    }

    get done() {
        return this._out >= CONTENT_OUT_MS && this._in >= this._delay + CONTENT_IN_MS;
    }
}

export class MorphModel {
    constructor(initial = {w: IDLE.w, h: IDLE.h, r: IDLE.r}) {
        this.main = new SpringVec({...SPRING_COMPACT, value: toShape(initial)});
        this.inset = new SpringVec({...SPRING_COMPACT, value: {l: 0, t: 0}});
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
     * opts: {contentChanged: bool, hover: bool, firstContent: bool (nothing was showing: the new content comes
     *        in after 60 ms, as in the mock), outFrom: opacity the leaving content starts from,
     *        inset: {l, t} px the content's ends sit inside the shape's ends (privacy dots)}
     */
    setMain(target, {contentChanged = false, hover = false, firstContent = false, outFrom = 1, inset = null} = {}) {
        if (!target || !finite(target.w) || !finite(target.h) || !finite(target.r))
            return;
        const final = toShape(target);
        if (![final.lead, final.trail].every(finite))
            return;
        const ins = {l: finite(inset?.l) ? inset.l : 0, t: finite(inset?.t) ? inset.t : 0};
        if (contentChanged)
            this.inset.snap(ins);       // new content starts at its own insets (it is invisible then)
        const cur = this.target;
        const moving = !sameShape(cur, final);
        if (!moving && !contentChanged) {
            this.inset.setTarget(ins);
            return;
        }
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
        this.inset.setTarget(ins);
        if (contentChanged)
            this.fade.start((pinch ? PINCH_MS : 0) + (firstContent ? CONTENT_IN_FIRST_DELAY_MS : CONTENT_IN_DELAY_MS), outFrom);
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
        this.inset.setParams(spring);
    }

    setBubble(size) {
        const s = this._split;
        if (size && finite(size.w) && finite(size.h)) {
            this.bubbleSize = {w: size.w, h: size.h, r: Math.min(size.r ?? size.h / 2, size.h / 2)};
            if (s.mode === 'hidden' || s.mode === 'out')
                this._split = {mode: 'in', t: 0, fromDx: -this.bubbleSize.w};
        } else if (s.mode === 'in' || s.mode === 'shown') {
            this._split = {mode: 'out', t: 0, fromDx: this.bubbleState.dx, outFrom: this.bubbleContentOpacity};
        }
    }

    snap() {
        if (this._pinch) {
            this.main.snap(this._pinch.final);
            this.main.setTarget(this._pinch.final);
            this._pinch = null;
        }
        this.main.snap();
        this.inset.snap();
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
        this.inset.step(dtSeconds);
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

    // The content insets right now: {l, t}, never negative.
    // (one object, reused every frame: copy it to keep it)
    get contentInset() {
        const out = this._insetOut ??= {l: 0, t: 0};
        out.l = Math.max(0, this.inset.get('l'));
        out.t = Math.max(0, this.inset.get('t'));
        return out;
    }

    // Opacity of the bubble's content from the split / merge timeline (1 while shown, 0 while hidden).
    get bubbleContentOpacity() {
        const s = this._split;
        switch (s.mode) {
        case 'in': return bubbleInOpacity(s.t);
        case 'out': return (s.outFrom ?? 1) * bubbleOutOpacity(s.t);
        case 'shown': return 1;
        default: return 0;
        }
    }

    get bubbleMode() {
        return this._split.mode;
    }

    get pinching() {
        return !!this._pinch;
    }

    get settled() {
        const m = this._split.mode;
        return !this._pinch && this.main.done && this.inset.done && this._bulgeT === null && this.fade.done && m !== 'in' && m !== 'out';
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
