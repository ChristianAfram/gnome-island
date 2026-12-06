// The island on screen: actors, the black shape, the morph, and the content views.
// Root actor (reactive:false, transparent) spans the top band of the primary monitor and is added with
// addChrome({affectsStruts:false, trackFullscreen:false}): the layout manager must NOT hide it, because mutter
// counts every monitor-sized (maximized) window as fullscreen. A true fullscreen window hides it through
// setFullscreenHidden() (core/fullscreen.js decides), with a slide plus opacity, and the pointer reveal brings it back.
// Inside: an inner group (faded for the overview), the bridge, the bubble and the pill
// (reactive + track_hover). The shape is an St.DrawingArea repainted at integer sizes, so it stays crisp:
// a stadium while height limits the radius, continuous (smoothed) corners when expanded.

import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import Cairo from 'cairo';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    sizeFor, scaleSize, cornerPath, IDLE, COMPACT, TOP_OFFSET, BAND_HEIGHT, OVERVIEW_FADE_MS, CORNER_SMOOTHING, HOVER_SCALE,
    PRESS_SCALE, CONTENT_OUT_BLUR, CONTENT_IN_BLUR, CONTENT_IN_DELAY_MS, FULLSCREEN_HIDE_MS, FULLSCREEN_SHOW_MS, DOTS, dotsWidth,
    withPrivacy, dotsPlace, dotsHeaderInset, dotsEase,
} from '../lib/geometry.js';
import {MorphModel, FrameTicker, Crossfade} from './morph.js';
import {createFallbackView} from './fallback-view.js';

const BLACK = [0, 0, 0, 1];
// Card content follows the shape's width (mock draw(): scale = w / card.w, clamped).
const CARD_SCALE_MIN = 0.3;
const CARD_SCALE_MAX = 1.06;
// Privacy dots leaving: the overlay fades out before its view is destroyed.
const DOTS_OUT_MS = 300;
const QUIET_FADE_MS = 200;
const clampN = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// org.gnome.desktop.interface enable-animations (St.Settings mirrors it): off means every change is instant.
export function animationsEnabled() {
    try {
        return St.Settings?.get?.()?.enable_animations !== false;
    } catch {
        return true;
    }
}

// Clutter's ease-out-quint, or ease-out-cubic on a Clutter without it.
const EASE_OUT_QUINT = () => Clutter.AnimationMode.EASE_OUT_QUINT ?? Clutter.AnimationMode.EASE_OUT_CUBIC;

export function drawPath(cr, cmds) {
    for (const c of cmds) {
        switch (c[0]) {
        case 'M': cr.moveTo(c[1], c[2]); break;
        case 'L': cr.lineTo(c[1], c[2]); break;
        case 'C': cr.curveTo(c[1], c[2], c[3], c[4], c[5], c[6]); break;
        case 'A': cr.arc(c[1], c[2], c[3], c[4], c[5]); break;
        case 'Z': cr.closePath(); break;
        }
    }
}

// Concave "neck" between pill and bubble, drawn across `width` px (it overlaps both ends by 0.69 r, where the
// stadium ends are 0.95 r tall); neck = 0..1 thickness in the middle (1 = fused into one blob).
export const BRIDGE_OVERLAP = 0.69;
export function bridgePath(width, h, r, neck) {
    if (!(width > 0) || !(neck > 0))
        return [];
    const e = 0.95 * r;
    const m = Math.max(0.5, e * Math.min(1, neck));
    const cy = h / 2;
    const x1 = width;
    const mid = x1 / 2;
    return [
        ['M', 0, cy - e],
        ['C', x1 * 0.4, cy - e, x1 * 0.3, cy - m, mid, cy - m],
        ['C', x1 * 0.7, cy - m, x1 * 0.6, cy - e, x1, cy - e],
        ['L', x1, cy + e],
        ['C', x1 * 0.6, cy + e, x1 * 0.7, cy + m, mid, cy + m],
        ['C', x1 * 0.3, cy + m, x1 * 0.4, cy + e, 0, cy + e],
        ['Z'],
    ];
}

function makeShape(getPath) {
    const area = new St.DrawingArea({reactive: false, x_expand: false, y_expand: false});
    area.connect('repaint', () => {
        const cr = area.get_context();
        try {
            const [w, h] = area.get_surface_size();
            cr.setOperator(Cairo.Operator.CLEAR);
            cr.paint();
            cr.setOperator(Cairo.Operator.OVER);
            const cmds = getPath(w, h);
            if (cmds.length) {
                drawPath(cr, cmds);
                cr.setSourceRGBA(...BLACK);
                cr.fill();
            }
        } finally {
            cr.$dispose();
        }
    });
    return area;
}

const viewModeFor = mode => (mode === 'idle' ? 'compact' : mode);

export class Island {
    /**
     * @param registry core/registry.js Registry
     * @param opts {viewFactory(kind, ctx) -> view|null, ctx: {settings, actions}, wrap(fn,label,fallback),
     *              log}
     */
    constructor(registry, {viewFactory = null, ctx = {}, wrap = fn => fn, log = (...a) => console.error('[island]', ...a)} = {}) {
        this._reg = registry;
        this._factory = viewFactory;
        this._ctx = ctx;
        this._wrap = wrap;
        this._log = log;
        this._views = new Map();       // `${kind}:${mode}` -> view
        this._main = null;             // {key, view, size}
        this._leaving = null;          // {key, view, size}
        this._bubble = null;           // {key, view, size}
        this._overlay = null;          // privacy view
        this._dotsN = 0;               // privacy dots showing
        this._dotsAt = null;           // {right, cy} where the dots box is now
        this._dotsAnim = null;         // {from, to, t} 420 ms move between pill end and card header
        this._dotsTarget = null;       // {mode, kind} the dots are placed for
        this._overlayOut = null;       // {t} ms into the overlay's fade-out (dots all gone)
        this._bubbleLeaving = null;    // {key, view, size} bubble content fading out after a swap
        this._bubbleFade = new Crossfade();
        this._pressed = false;
        this._spec = null;
        this._hover = false;
        this._hiddenForOverview = false;
        this._hiddenForFullscreen = false;
        this._shapeR = 28;
        this._bubbleR = 28;
        this._bridgeT = 0;
        this._monitorWidth = 0;
        this.quiet = false;
        this.root = null;
    }

    build() {
        const root = new St.Widget({name: 'island-root', style_class: 'island-root', reactive: false});
        this.root = root;
        // Registered first, so a throw anywhere below still destroys what was built.
        this._reg.onDispose(() => this.destroy());
        this._inner = new St.Widget({name: 'island-inner', reactive: false});
        root.add_child(this._inner);

        this._bridge = makeShape((w, h) => bridgePath(w, h, this._bubbleR, this._bridgeT));
        this._bridge.hide();
        this._inner.add_child(this._bridge);

        this.bubble = new St.Widget({name: 'island-bubble', style_class: 'island-bubble', reactive: true, track_hover: true, clip_to_allocation: true});
        this._bubbleShape = makeShape((w, h) => cornerPath(w, h, this._bubbleR, 0));
        this._bubbleContent = new St.Widget({reactive: false});
        this.bubble.add_child(this._bubbleShape);
        this.bubble.add_child(this._bubbleContent);
        this.bubble.hide();
        this._inner.add_child(this.bubble);

        this.pill = new St.Widget({name: 'island-pill', style_class: 'island-pill', reactive: true, track_hover: true, clip_to_allocation: true});
        this._shape = makeShape((w, h) => cornerPath(w, h, this._shapeR, CORNER_SMOOTHING));
        this._content = new St.Widget({name: 'island-content', reactive: false});
        this._overlayBox = new St.Widget({reactive: false});
        this.pill.add_child(this._shape);
        this.pill.add_child(this._content);
        this.pill.add_child(this._overlayBox);
        this._inner.add_child(this.pill);

        this._morph = new MorphModel(sizeFor('idle', 'idle'));
        this._ticker = new FrameTicker(root, this._wrap(dt => this._frame(dt), 'morph frame'));

        Main.layoutManager.addChrome(root, {affectsStruts: false, trackFullscreen: false});
        // Over a monitor-sized (maximized) window mutter unredirects it and stops drawing chrome; like the
        // stock OSD and popups we hold one disable_unredirect while shown (released in true fullscreen).
        this._unredirectHeld = false;
        this._holdUnredirect(true);
        this._reg.connect(Main.layoutManager, 'monitors-changed', () => this.place(), 'island monitors-changed');
        this.place();
        this._apply();
        return this;
    }

    place() {
        const m = Main.layoutManager.primaryMonitor;
        if (!m || !this.root)
            return;
        this._monitorWidth = m.width;
        this.root.set_position(m.x, m.y);
        this.root.set_size(m.width, Math.ceil(BAND_HEIGHT));
        this._inner.set_size(m.width, Math.ceil(BAND_HEIGHT));
        this._apply();
    }

    _view(kind, mode) {
        const key = `${kind}:${mode}`;
        let v = this._views.get(key);
        if (v)
            return {key, view: v};
        const ctx = {...this._ctx, mode: viewModeFor(mode)};
        if (this._factory) {
            try {
                v = this._factory(kind, ctx);
            } catch (e) {
                this._log(`view ${kind} failed to build:`, e?.message);
                v = null;
            }
        }
        if (!v || !v.actor)
            v = createFallbackView(kind, ctx);
        this._views.set(key, v);
        return {key, view: v};
    }

    _destroyView(key) {
        const v = this._views.get(key);
        if (!v)
            return;
        this._views.delete(key);
        try {
            v.destroy();
        } catch (e) {
            this._log('view destroy failed:', e?.message);
        }
    }

    _preferred(view, mode) {
        try {
            return view.preferredSize?.(viewModeFor(mode)) ?? null;
        } catch {
            return null;
        }
    }

    _update(view, data) {
        try {
            view.update(data);
        } catch (e) {
            this._log('view update failed:', e?.message);
        }
    }

    // Optional view hook; a missing or throwing hook never breaks the island.
    _call(view, name, ...args) {
        try {
            view?.[name]?.(...args);
        } catch (e) {
            this._log(`view ${name} failed:`, e?.message);
        }
    }

    _attach(container, view) {
        const a = view.actor;
        if (a && a.get_parent() !== container) {
            a.get_parent()?.remove_child(a);
            container.add_child(a);
        }
    }

    setHover(hover) {
        if (this._hover === !!hover)
            return;
        this._hover = !!hover;
        if (this._spec)
            this.render(this._spec);
    }

    // Press feedback (mock render(): a pressed pill shrinks to 96.5 % with the hover spring, back on release).
    setPressed(pressed) {
        if (this._pressed === !!pressed)
            return;
        this._pressed = !!pressed;
        if (this._spec)
            this.render(this._spec);
    }

    /**
     * spec: output of IslandState.layout() — {mainKind, mainMode, mainData, bubble, bubbleData, overlay}.
     */
    render(spec) {
        if (!this.root || !spec)
            return;
        this._spec = spec;
        // Main.
        const {key, view} = this._view(spec.mainKind, spec.mainMode);
        // Privacy dots widen a pill on its trailing side (both sides for the clock); the content keeps the
        // un-widened size and place (mock render(): extra = dotsW + 16, --dx).
        const dotsN = spec.overlay ? ['screencast', 'mic', 'camera'].filter(k => spec.overlay[k]).length : 0;
        const base = sizeFor(spec.mainMode, spec.mainKind, this._preferred(view, spec.mainMode));
        const pillMode = spec.mainMode === 'idle' || spec.mainMode === 'compact';
        // Pill content (compact, idle, the greeting) spans the shape and follows its ends every frame (mock
        // .slot.pill: left 0, right 0); cards keep their own size, centred, and scale with the shape's width.
        const pill = pillMode || base.h <= COMPACT.h + 0.5;
        let size = withPrivacy(base, spec.mainMode, spec.mainKind, dotsN);
        let content = base;
        const f = pillMode ? (this._hover ? HOVER_SCALE : 1) * (this._pressed && !spec.bubble ? PRESS_SCALE : 1) : 1;
        if (f !== 1) {
            size = scaleSize(size, f);
            content = scaleSize(base, f);
        }
        const inset = {l: size.lead - (content.lead ?? (content.w - IDLE.w) / 2), t: size.trail - (content.trail ?? (content.w - IDLE.w) / 2)};
        if (!this._main || this._main.key !== key) {
            if (this._leaving && this._leaving.key !== key)
                this._detach(this._leaving);
            // The old content leaves from the opacity it has now (the mock fades from the computed opacity).
            const outFrom = this._main ? this._morph.fade.inOpacity : 1;
            const first = !this._main;
            this._leaving = this._main && this._main.key !== key ? this._main : null;
            if (this._leaving)
                this._leaving.insetNow = {...this._morph.contentInset};   // it keeps the insets it had
            this._main = {key, view, size: content, pill};
            this._attach(this._content, view);
            view.setVisibleProgress?.(0);
            this._update(view, spec.mainData);
            this._mainData = spec.mainData;
            this._morph.setMain(size, {contentChanged: true, firstContent: first, outFrom, inset});
        } else {
            const hoverOnly = this._main.f !== f;
            this._main.size = content;
            this._main.pill = pill;
            if (spec.mainData !== this._mainData) {
                this._update(view, spec.mainData);
                this._mainData = spec.mainData;
            }
            this._morph.setMain(size, {hover: hoverOnly, inset});
        }
        this._main.f = f;

        // Bubble.
        if (spec.bubble) {
            const b = this._view(spec.bubble, 'bubble');
            const bsize = sizeFor('bubble', spec.bubble, this._preferred(b.view, 'bubble'));
            if (!this._bubble || this._bubble.key !== b.key) {
                if (this._bubbleLeaving && this._bubbleLeaving.key !== b.key)
                    this._detach(this._bubbleLeaving);
                this._bubbleLeaving = null;
                // A swap while the bubble shows: the old content fades out and the new one in (mock bub.show).
                if (this._bubble && this._morph.bubbleState.visible && this._morph.bubbleContentOpacity > 0) {
                    this._bubbleLeaving = this._bubble;
                    this._bubbleFade.start(CONTENT_IN_DELAY_MS, this._bubbleFade.inOpacity);
                } else {
                    if (this._bubble)
                        this._detach(this._bubble);
                    this._bubbleFade.finish();
                }
                this._bubble = {key: b.key, view: b.view, size: bsize};
                this._attach(this._bubbleContent, b.view);
                b.view.setVisibleProgress?.(0);
                this._update(b.view, spec.bubbleData);
                this._bubbleData = spec.bubbleData;
            } else {
                this._bubble.size = bsize;
                if (spec.bubbleData !== this._bubbleData) {
                    this._update(b.view, spec.bubbleData);
                    this._bubbleData = spec.bubbleData;
                }
            }
            this._morph.setBubble(bsize);
        } else {
            this._morph.setBubble(null);
        }

        // Privacy dots overlay: pill end or card header row (mock .dots), moving between them in 420 ms.
        if (spec.overlay) {
            if (this._overlay && this._overlayOut) {
                // back before it finished leaving: fade it in again from where it is
                this._overlayOut = null;
                this._overlay.view.setVisibleProgress?.(1);
            }
            if (!this._overlay) {
                const o = this._view('privacy', 'overlay');
                this._overlay = o;
                this._attach(this._overlayBox, o.view);
                o.view.setVisibleProgress?.(1);
                this._dotsAt = null;
                this._dotsAnim = null;
                this._dotsTarget = null;
            }
            this._update(this._overlay.view, spec.overlay);
            const t = this._dotsTarget;
            if (t && (t.mode !== spec.mainMode || t.kind !== spec.mainKind) && this._dotsAt)
                this._dotsAnim = {from: {...this._dotsAt}, t: 0};
            this._dotsTarget = {mode: spec.mainMode, kind: spec.mainKind};
        } else if (this._overlay && !this._overlayOut) {
            // The last dot went: the dots fade out where they are, then the view goes (_frame).
            this._overlayOut = {t: 0};
            this._dotsTarget = {mode: spec.mainMode, kind: spec.mainKind};
        }
        // The card's trailing header item makes room for the dots (mock --dotsw).
        if (this._main.inset !== dotsN || this._main.insetView !== view) {
            this._main.inset = dotsN;
            this._main.insetView = view;
            this._call(view, 'setPrivacyInset', dotsHeaderInset(dotsN));
        }
        if (dotsN)
            this._dotsN = dotsN;          // a leaving overlay keeps its box width while it fades

        // Reduced motion, or nobody can see the island (true fullscreen, quiet, faded out for the overview): every
        // change lands at once and no clock runs.
        if (!animationsEnabled() || this._hiddenForFullscreen || this.quiet ||
            (this._hiddenForOverview && this._inner.opacity === 0)) {
            this._finishAll();
            return;
        }
        this._ticker.start();
        this._apply();
    }

    // Every running motion jumps to its end (reduced motion, tests).
    _finishAll() {
        this._morph.snap();
        this._dotsAnim = null;
        this._bubbleFade.finish();
        if (this._overlayOut)
            this._dropOverlay();
        this._apply();
        if (this._leaving) {
            this._detach(this._leaving);
            this._leaving = null;
        }
        if (this._bubbleLeaving) {
            this._detach(this._bubbleLeaving);
            this._bubbleLeaving = null;
        }
        this._ticker?.stop();
        this._sweep();
    }

    _dropOverlay() {
        if (this._overlay)
            this._destroyView(this._overlay.key);
        this._overlay = null;
        this._overlayOut = null;
        this._dotsN = 0;
        this._dotsAt = this._dotsAnim = this._dotsTarget = null;
    }

    // Per-frame tick from the ticker (also runs from tests with a fake dt).
    _frame(dt) {
        let moving = this._morph.step(dt);
        if (this._dotsAnim) {
            this._dotsAnim.t += dt * 1000;
            if (this._dotsAnim.t >= DOTS.moveMs)
                this._dotsAnim = null;
            else
                moving = true;
        }
        if (this._overlayOut) {
            this._overlayOut.t += dt * 1000;
            moving = true;
        }
        if (!this._bubbleFade.step(dt * 1000))
            moving = true;
        this._apply();
        if (this._overlayOut && this._overlayOut.t >= DOTS_OUT_MS)
            this._dropOverlay();
        if (this._morph.fade.done && this._leaving) {
            this._detach(this._leaving);
            this._leaving = null;
        }
        if (this._bubbleFade.done && this._bubbleLeaving) {
            this._detach(this._bubbleLeaving);
            this._bubbleLeaving = null;
        }
        if (!moving) {
            this._ticker.stop();
            this._sweep();
        }
    }

    // Remove a view's actor from the screen, and destroy it unless it is still shown somewhere.
    _detach(entry) {
        const a = entry.view.actor;
        if (a) {
            this._blur(a, 0);
            a.set_scale?.(1, 1);
        }
        a?.get_parent()?.remove_child(a);
        if (this._main?.key !== entry.key && this._bubble?.key !== entry.key)
            this._destroyView(entry.key);
    }

    // After a morph settles, drop cached views that are not on screen.
    _sweep() {
        if (!this._spec?.bubble && this._bubble && !this._morph.bubbleState.visible) {
            const b = this._bubble;
            this._bubble = null;
            this._detach(b);
        }
        for (const key of [...this._views.keys()]) {
            if (key !== this._main?.key && key !== this._bubble?.key && key !== this._overlay?.key &&
                key !== this._leaving?.key && key !== this._bubbleLeaving?.key)
                this._destroyView(key);
        }
    }

    _apply() {
        if (!this.root || !this._morph)
            return;
        const mw = this._monitorWidth;
        const sh = this._morph.shape;
        const w = Math.max(1, Math.round(sh.w));
        const h = Math.max(1, Math.round(sh.h));
        const x = Math.round(mw / 2 - IDLE.w / 2 - sh.lead);
        const half = Math.round(sh.bulge / 2);
        const y = TOP_OFFSET - half;
        this._shapeR = Math.min(sh.r, h / 2, w / 2);
        this.pill.set_position(x, y);
        this.pill.set_size(w, h);
        this._shape.set_size(w, h);
        this._shape.queue_repaint();
        this._content.set_size(w, h);

        // Pill content spans the shape and follows its ends every frame (mock .slot.pill: left 0, right 0, top
        // --vo): lead content stays at the leading inset, trail content at the trailing inset of the CURRENT size,
        // through hover, morphs, the bulge, the split and the dots. Card content keeps its size, centred, and
        // scales with the shape's width (mock draw(): scale = w / card.w); a leaving card keeps its last scale.
        const vo = Math.round(clampN((sh.h - COMPACT.h) / 2, -6, 6));
        this._placeContent(this._main, true, sh, w, x, half, vo);
        this._placeContent(this._leaving, false, sh, w, x, half, vo);

        if (this._overlay && this._dotsTarget) {
            const a = this._overlay.view.actor;
            const target = dotsPlace(this._dotsTarget.mode, this._dotsTarget.kind, sh.h);
            let at = target;
            if (this._dotsAnim) {
                const k = dotsEase(this._dotsAnim.t / DOTS.moveMs);
                const f = this._dotsAnim.from;
                at = {right: f.right + (target.right - f.right) * k, cy: f.cy + (target.cy - f.cy) * k};
            }
            this._dotsAt = at;
            const dw = Math.max(DOTS.size, dotsWidth(this._dotsN));
            a?.set_size(dw, DOTS.size);
            a?.set_position(Math.round(w - at.right - dw), Math.round(at.cy - DOTS.size / 2));
            this._overlayBox.set_size(w, h);
            if (this._overlayOut) {
                // the dots shrink and fade where they are (mock dotIn backwards)
                const u = Math.min(1, this._overlayOut.t / DOTS_OUT_MS);
                const k = 1 - u * u * (3 - 2 * u);
                this._overlay.view.setVisibleProgress?.(k);
                a?.set_pivot_point?.(1, 0.5);
                a?.set_scale?.(0.2 + 0.8 * k, 0.2 + 0.8 * k);
            } else {
                a?.set_scale?.(1, 1);
            }
        }

        // Bubble and the neck between it and the pill.
        const b = this._morph.bubbleState;
        if (b.visible && this._bubble) {
            const bw = Math.max(1, Math.round(b.w));
            const bh = Math.max(1, Math.round(b.h));
            this._bubbleR = Math.min(b.r, bh / 2, bw / 2);
            const by = TOP_OFFSET + Math.round((IDLE.h - bh) / 2);
            this.bubble.set_position(x + w + Math.round(b.dx), by);
            this.bubble.set_size(bw, bh);
            this._bubbleShape.set_size(bw, bh);
            this._bubbleShape.queue_repaint();
            this._bubbleContent.set_size(bw, bh);
            // Bubble content: centred, in with the split timeline (mock bub.show at phase B), crossfaded on a swap.
            const split = this._morph.bubbleContentOpacity;
            this._placeBubbleContent(this._bubble, true, split, bw, bh);
            this._placeBubbleContent(this._bubbleLeaving, false, split, bw, bh);
            this.bubble.show();

            const ov = 0.69 * this._bubbleR;
            const bridgeW = b.dx + 2 * ov;
            this._bridgeT = b.neck;
            if (b.neck > 0 && bridgeW > 0) {
                this._bridge.set_position(Math.round(x + w - ov), by);
                this._bridge.set_size(Math.max(1, Math.round(bridgeW)), bh);
                this._bridge.queue_repaint();
                this._bridge.show();
            } else {
                this._bridge.hide();
            }
        } else {
            this.bubble.hide();
            this._bridge.hide();
            this._bridgeT = 0;
        }
    }

    // One content entry on this frame (no allocations: called twice per frame from _apply).
    _placeContent(entry, arriving, sh, w, x, half, vo) {
        const a = entry?.view.actor;
        if (!a)
            return;
        const fade = this._morph.fade;
        if (entry.pill) {
            const ins = arriving ? this._morph.contentInset : entry.insetNow;
            const l = ins ? Math.round(ins.l) : 0;
            a.set_position(l, vo);
            a.set_size(Math.max(1, w - l - (ins ? Math.round(ins.t) : 0)), COMPACT.h);
            if (arriving)
                a.set_scale?.(1, 1);
        } else {
            const lead = entry.size.lead ?? (entry.size.w - IDLE.w) / 2;
            a.set_size(Math.round(entry.size.w), Math.round(entry.size.h));
            a.set_position(Math.round(this._monitorWidth / 2 - IDLE.w / 2 - lead) - x, half);
            if (arriving) {
                const k = clampN(sh.w / Math.max(1, entry.size.w), CARD_SCALE_MIN, CARD_SCALE_MAX);
                a.set_pivot_point?.(0.5, 0);
                a.set_scale?.(k, k);
            }
        }
        if (arriving) {
            entry.view.setVisibleProgress?.(fade.inOpacity);
            this._blur(a, fade.inBlur, CONTENT_IN_BLUR);
        } else {
            this._blur(a, fade.outBlur, CONTENT_OUT_BLUR);
            entry.view.setVisibleProgress?.(fade.outOpacity);
        }
    }

    // Bubble content: centred, in with the split timeline (mock bub.show at phase B), crossfaded on a swap.
    _placeBubbleContent(entry, arriving, split, bw, bh) {
        if (!entry)
            return;
        const bf = this._bubbleFade;
        const ba = entry.view.actor;
        const tw = Math.round(entry.size.w);
        ba?.set_size(tw, Math.round(entry.size.h));
        ba?.set_position(Math.round((bw - tw) / 2), Math.round((bh - entry.size.h) / 2));
        entry.view.setVisibleProgress?.(split * (arriving ? bf.inOpacity : bf.outOpacity));
        if (ba)
            this._blur(ba, arriving ? Math.max(1 - split, bf.inBlur) : bf.outBlur, arriving ? CONTENT_IN_BLUR : CONTENT_OUT_BLUR);
    }

    // Blur on leaving content (0 -> CONTENT_OUT_BLUR) and on arriving content (CONTENT_IN_BLUR -> 0), Shell.BlurEffect in
    // actor mode; removed when it reaches 0.
    _blur(actor, amount, maxRadius = 1) {
        if (!Shell.BlurEffect)
            return;
        let fx = actor.get_effect?.('island-blur') ?? null;
        if (Math.round(maxRadius * amount) <= 0) {
            if (fx)
                actor.remove_effect(fx);
            return;
        }
        if (!fx) {
            fx = new Shell.BlurEffect({radius: 0, brightness: 1, mode: Shell.BlurMode.ACTOR});
            actor.add_effect_with_name('island-blur', fx);
        }
        fx.radius = Math.round(maxRadius * amount);
    }

    // Overview: island fades out (and stops taking clicks); back in when the overview hides.
    setOverviewHidden(hidden) {
        if (!this.root || this._hiddenForOverview === !!hidden)
            return;
        this._hiddenForOverview = !!hidden;
        this._syncReactive();
        this._inner.remove_all_transitions();
        this._inner.ease({
            opacity: hidden ? 0 : 255,
            duration: OVERVIEW_FADE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,     // a whole-island fade: quint drops 35 % in the first frame
        });
    }

    _syncReactive() {
        const on = !this._hiddenForOverview && !this._hiddenForFullscreen && !this.quiet;
        if (this.pill)
            this.pill.reactive = on;
        if (this.bubble)
            this.bubble.reactive = on;
    }

    // A true fullscreen window covers the island: it slides up and fades out and stops taking clicks (the root
    // keeps its place, so nothing reactive is left at the screen edge). Shown again (slide + fade in) when the
    // window goes or the pointer reveal asks for it. instant: no animation (at enable).
    setFullscreenHidden(hidden, instant = false) {
        if (!this.root || this._hiddenForFullscreen === !!hidden)
            return;
        this._hiddenForFullscreen = !!hidden;
        this._holdUnredirect(!hidden);
        this._syncReactive();
        if (this.quiet)
            return;
        const away = -(TOP_OFFSET + IDLE.h + 8);
        this.root.remove_all_transitions();
        // Hidden, the inner group is unmapped too, so the views' frame clocks (waveform, pulse) stop; a motion
        // still running lands at its end. The root is chrome whose visibility the layout manager owns: never hide it.
        const park = () => {
            if (this._hiddenForFullscreen && this.root) {
                this._finishAll();
                this._inner.hide();
            }
        };
        if (!hidden)
            this._inner.show();
        if (instant) {
            this.root.opacity = hidden ? 0 : 255;
            this.root.translation_y = hidden ? away : 0;
            if (hidden)
                park();
            return;
        }
        this.root.ease({
            opacity: hidden ? 0 : 255,
            translation_y: hidden ? away : 0,
            duration: hidden ? FULLSCREEN_HIDE_MS : FULLSCREEN_SHOW_MS,
            mode: hidden ? Clutter.AnimationMode.EASE_IN_QUAD : EASE_OUT_QUINT(),
            onComplete: hidden ? park : undefined,
        });
    }

    // Where the island is on the stage right now, as [x, y, w, h] rectangles (pill, and bubble when shown).
    hitRects() {
        const rects = [];
        if (!this.root || !this.pill)
            return rects;
        const [rx, ry] = this.root.get_transformed_position();
        rects.push([rx + this.pill.x, ry + this.pill.y, this.pill.width, this.pill.height]);
        if (this.bubble?.visible)
            rects.push([rx + this.bubble.x, ry + this.bubble.y, this.bubble.width, this.bubble.height]);
        return rects;
    }

    // Views with a tick(nowMs) method (countdowns, progress bars) get one call per second while shown.
    get wantsTick() {
        return [this._main, this._bubble].some(e => e && typeof e.view.tick === 'function');
    }

    tickViews(nowMs) {
        for (const e of [this._main, this._bubble]) {
            if (e && typeof e.view.tick === 'function') {
                try {
                    e.view.tick(nowMs);
                } catch (err) {
                    this._log('view tick failed:', err?.message);
                }
            }
        }
    }

    // Swap the view factory (VIEWS loaded late): every cached view is rebuilt on the next render.
    setViewFactory(factory) {
        this._factory = factory;
        if (!this.root)
            return;
        // The content showing now (the built-in clock, usually) stays on screen and crossfades into the new view
        // instead of vanishing: it is kept under its own key until its fade-out ends.
        const keep = this._main;
        for (const key of [...this._views.keys()]) {
            if (key !== keep?.key)
                this._destroyView(key);
        }
        if (keep) {
            this._views.delete(keep.key);
            keep.key = `${keep.key}:replaced`;
            this._views.set(keep.key, keep.view);
        }
        this._main = keep;
        this._leaving = this._bubble = this._bubbleLeaving = this._overlay = null;
        this._overlayOut = null;
        this._mainData = this._bubbleData = undefined;
        if (this._spec)
            this.render(this._spec);
    }

    // Quiet state after the guard trips: invisible and click-through, ticker stopped. Opacity + reactive
    // instead of hide(): a tracked chrome actor's visibility is owned by the layout manager.
    setQuiet() {
        if (!this.root)
            return;
        this.quiet = true;
        this._ticker?.stop();
        this.root.remove_all_transitions();
        // fades out (a short ease, no frame clock of ours involved); instant with animations off
        const park = () => {
            if (this.quiet && this.root)
                this._inner.hide();      // unmapped: the views' frame clocks stop too
        };
        if (animationsEnabled() && typeof this.root.ease === 'function') {
            this.root.ease({opacity: 0, duration: QUIET_FADE_MS, mode: Clutter.AnimationMode.EASE_OUT_CUBIC, onComplete: park});
        } else {
            this.root.opacity = 0;
            park();
        }
        this._syncReactive();
    }

    // Jump to the target at once (tests, reduced motion).
    snap() {
        if (this._morph)
            this._finishAll();
    }

    get morph() {
        return this._morph;
    }

    get mainView() {
        return this._main?.view ?? null;
    }

    _holdUnredirect(hold) {
        if (this._unredirectHeld === hold)
            return;
        const c = global.compositor;
        if (hold)
            c?.disable_unredirect?.();
        else
            c?.enable_unredirect?.();
        this._unredirectHeld = hold;
    }

    destroy() {
        if (!this.root)
            return;
        this._holdUnredirect(false);
        this._ticker?.destroy();
        this._ticker = null;
        for (const key of [...this._views.keys()])
            this._destroyView(key);
        this._main = this._leaving = this._bubble = this._bubbleLeaving = this._overlay = null;
        this._overlayOut = null;
        const root = this.root;
        this.root = null;
        if (root.get_parent())
            Main.layoutManager.removeChrome(root);
        root.destroy();
        this._morph = null;
    }
}

