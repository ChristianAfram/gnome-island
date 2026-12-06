// Shared building blocks of the content views (owner: VIEWS). Shell-side: St / Clutter / Gio / GLib.
// Rules: text only through set_text, every label ellipsized, every animation on one frame-synced
// Clutter.Timeline per view that runs only while the view is visible, every signal undone in destroy().

import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';

const ICON_DIR = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('icons');
const giconCache = new Map();

/** Gio.Icon of one of our baked SVG glyphs (extension/views/icons/<name>.svg). */
export function glyphGicon(name) {
    let g = giconCache.get(name);
    if (!g) {
        g = new Gio.FileIcon({file: ICON_DIR.get_child(`${name}.svg`)});
        giconCache.set(name, g);
    }
    return g;
}

/** St.Icon showing our glyph `name` at `size` px. */
export function glyph(name, size, styleClass = 'island-glyph') {
    return new St.Icon({style_class: styleClass, gicon: glyphGicon(name), icon_size: size,
        x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
}

export function setGlyph(icon, name) {
    if (icon && icon._glyphName !== name) {
        icon._glyphName = name;
        icon.gicon = glyphGicon(name);
    }
}

/** Single-line St.Label, ellipsized at the end. */
export function label(styleClass, props = {}) {
    const l = new St.Label({style_class: styleClass, y_align: Clutter.ActorAlign.CENTER, ...props});
    l.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    l.clutter_text.single_line_mode = true;
    return l;
}

/** Wrapping label clamped to `lines` lines (max-height), ellipsized at the end. */
export function multiLabel(styleClass, lineH, lines, props = {}) {
    const l = new St.Label({style_class: styleClass, ...props});
    l.clutter_text.line_wrap = true;
    l.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    l.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    // St has no line clamp: the max height cuts the wrapped text and ClutterText ellipsizes the last line.
    // Pango rounds every line up to whole pixels (Inter Display 16 px: 20, not 19.36): clamp per rounded line, or the
    // last line that should fit is ellipsized away (seen in a real shell: the 2-line body showed 1 line)
    l.set_style(`max-height: ${Math.ceil(lineH) * lines}px;`);
    l._maxLines = lines;
    return l;
}

export function setText(l, text) {
    if (l && l.text !== text)
        l.set_text(text);
}

/** Widget that centres (or aligns) its children: Clutter.BinLayout. */
export function binBox(styleClass, props = {}) {
    return new St.Widget({style_class: styleClass, layout_manager: new Clutter.BinLayout(), ...props});
}

/** Widget that places its children at fixed positions (set_position / set_size). */
export function fixedBox(styleClass, props = {}) {
    return new St.Widget({style_class: styleClass, layout_manager: new Clutter.FixedLayout(), ...props});
}

export function place(actor, x, y, w = null, h = null) {
    actor.set_position(Math.round(x), Math.round(y));
    if (w !== null && h !== null)
        actor.set_size(Math.round(w), Math.round(h));
    return actor;
}

// Inter's natural line height (ascender 1984 + descender 494 over 2048 units). St has no line-height,
// so a label is placed where the mock's line box would centre its text.
export const LINE = 1.21;

/** Place a label of font size `px` as if inside a CSS line box of `lineH` starting at `lineTop`. */
export function textAt(l, x, lineTop, w, lineH, px) {
    const nat = Math.ceil(px * LINE);
    l.set_position(Math.round(x), Math.round(lineTop + (lineH - nat) / 2));
    l.set_size(Math.round(w), nat);
    return l;
}

/**
 * Set an actor's margins (BinLayout honours them): {top, right, bottom, left}; sides not given keep their value.
 * St (GNOME 51) resets margin_* to the CSS margin on every style recompute (seen in a real headless shell: the HUD
 * bar and the music slots lost their insets after a hover), so St widgets also get them as inline CSS.
 */
export function margins(actor, m = {}) {
    const v = actor._islandMargins = {top: 0, right: 0, bottom: 0, left: 0, ...actor._islandMargins, ...m};
    for (const k of ['top', 'right', 'bottom', 'left'])
        actor[`margin_${k}`] = v[k];
    if (typeof actor.set_style === 'function') {
        const base = String((typeof actor.get_style === 'function' ? actor.get_style() : actor.style) ?? '');
        actor.set_style(`${base.replace(/margin:[^;]*;\s*/g, '')}margin: ${v.top}px ${v.right}px ${v.bottom}px ${v.left}px;`);
    }
    return actor;
}

/** A circular button (St.Button) with one glyph in the middle. */
export function roundButton(styleClass, glyphName, size, iconSize, onClick, pressScale = null) {
    const b = new St.Button({style_class: styleClass, reactive: true, can_focus: false, track_hover: true,
        x_expand: false, y_expand: false});
    b.set_size(size, size);
    const icon = glyph(glyphName, iconSize);
    b.set_child(icon);
    b._icon = icon;
    if (onClick)
        b._clickId = b.connect('clicked', () => onClick());
    if (pressScale)
        pressFeedback(b, pressScale);
    return b;
}

// Mock :active press-shrink (transform .2s cubic-bezier(.23,1,.32,1)): St.Button's `pressed` property
// drives a short scale ease around the centre and back on release; a new press reverses a running ease.
export const PRESS_MS = 200;
export function pressFeedback(b, scale) {
    b.set_pivot_point?.(0.5, 0.5);
    b._pressScale = scale;
    b.connect('notify::pressed', () => {
        const s = b.pressed ? scale : 1;
        if (typeof b.ease === 'function')
            b.ease({scale_x: s, scale_y: s, duration: PRESS_MS, mode: Clutter.AnimationMode.EASE_OUT_QUINT});
        else
            b.set_scale(s, s);
    });
    return b;
}

/** org.gnome.desktop.interface enable-animations (St.Settings mirrors it); off: every change is instant. */
export function animationsEnabled() {
    try {
        return St.Settings?.get?.()?.enable_animations !== false;
    } catch {
        return true;
    }
}

/** Slide an actor property (a margin, x, width) like the mock's .42s margin transition; set at once without ease. */
export function easeTo(actor, props, ms = 420) {
    if (!actor)
        return;
    if (typeof actor.ease === 'function' && ms > 0) {
        actor.ease({...props, duration: ms, mode: Clutter.AnimationMode.EASE_OUT_QUINT});
    } else {
        Object.assign(actor, props);
    }
}

/**
 * Swap what a group of actors shows without a cut: they fade out (120 ms), apply() runs, they fade back in
 * (200 ms, ease-out-cubic). Used when the same view gets new content (next track, next notification). Calls
 * while one runs only replace the pending apply. Instant when hidden, without ease or with animations off.
 */
export const SWAP_OUT_MS = 120;
export const SWAP_IN_MS = 200;
export function fadeSwap(actors, apply, {visible = true, alive = () => true} = {}) {
    const list = actors.filter(Boolean);
    const lead = list[0];
    if (!lead || !visible || !animationsEnabled() || typeof lead.ease !== 'function') {
        if (lead?._swap)
            lead._swap.apply = null;
        apply();
        return;
    }
    const st = lead._swap ??= {apply: null, running: false};
    st.apply = apply;
    if (st.running)
        return;
    st.running = true;
    list.forEach((a, i) => a.ease({opacity: 0, duration: SWAP_OUT_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        onComplete: i ? undefined : () => {
            st.running = false;
            const f = st.apply;
            st.apply = null;
            if (!alive())
                return;
            f?.();
            for (const b of list)
                b.ease({opacity: 255, duration: SWAP_IN_MS, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        }}));
}

/** Cairo colour from [r, g, b, a]. */
export function source(cr, c) {
    cr.setSourceRGBA(c[0], c[1], c[2], c[3]);
}

/** Rounded rectangle path (circular corners) for cairo. */
export function roundRect(cr, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 1.5 * Math.PI);
    cr.closePath();
}

/** St.DrawingArea that calls draw(cr, w, h) on each repaint and disposes the context. */
export function drawingArea(styleClass, w, h, draw) {
    const a = new St.DrawingArea({style_class: styleClass});
    a.set_size(w, h);
    a.connect('repaint', area => {
        const cr = area.get_context();
        try {
            const [sw, sh] = area.get_surface_size();
            draw(cr, sw, sh);
        } finally {
            cr.$dispose();
        }
    });
    return a;
}

/**
 * One frame-synced animation clock per view: a repeating Clutter.Timeline on the view's actor
 * (it only ticks while the actor is on a mapped stage). onFrame(ms since start) runs each frame.
 */
export class FrameClock {
    constructor(actor, onFrame) {
        this._onFrame = onFrame;
        this._t0 = 0;
        this._tl = new Clutter.Timeline({actor, duration: 1000, repeat_count: -1});
        // the shell's own shutdown destroys the stage without disable(): stop before the children are disposed
        actor.connect('destroy', () => this.destroy());
        this._id = this._tl.connect('new-frame', () => {
            try {
                this._onFrame(GLib.get_monotonic_time() / 1000 - this._t0);
            } catch (e) {
                console.error('[island] view frame:', e?.message);
                this.stop();
            }
        });
    }

    get running() {
        return !!this._tl && this._tl.is_playing();
    }

    start() {
        if (!this._tl || this._tl.is_playing())
            return;
        if (!this._t0)
            this._t0 = GLib.get_monotonic_time() / 1000;
        this._tl.start();
    }

    stop() {
        if (this._tl && this._tl.is_playing())
            this._tl.stop();
    }

    destroy() {
        if (!this._tl)
            return;
        this.stop();
        this._tl.disconnect(this._id);
        this._tl = null;
        this._onFrame = null;
    }
}

/**
 * Base of every view: owns the root actor, the visible progress, an optional FrameClock, an action
 * helper and the signal list. Subclasses build into this._root and implement update(data).
 */
export class BaseView {
    constructor(kind, ctx, styleClass, {fixed = null} = {}) {
        this.kind = kind;
        this.mode = ctx?.mode ?? 'compact';
        // Cards (expanded, drop) are laid out at fixed positions; pills and bubbles align to their ends.
        if (fixed === null)
            fixed = this.mode === 'expanded' || this.mode === 'drop';
        this._ctx = ctx ?? {};
        this._signals = [];
        this._clock = null;
        this._visible = 0;
        this._data = null;
        const cls = `island-view island-view-${kind} island-mode-${this.mode} ${styleClass ?? ''}`.trim();
        this._root = fixed ? fixedBox(cls) : binBox(cls);
        this._root.opacity = 0;
    }

    get actor() {
        return this._root;
    }

    preferredSize(_mode) {
        return null;
    }

    /** Run a CORE action; never throws into the shell. */
    run(name, ...args) {
        try {
            this._ctx.actions?.run?.(name, ...args);
        } catch (e) {
            console.error('[island] action', name, e?.message);
        }
    }

    _connect(obj, signal, fn) {
        const id = obj.connect(signal, fn);
        this._signals.push([obj, id]);
        return id;
    }

    /**
     * Clicks on a reactive actor: the press is taken too (so the island's own press / long press does
     * not start under a control), the action runs on release over the actor. Primary button only.
     */
    _onClick(actor, fn, {onPress = null} = {}) {
        actor.reactive = true;
        let pressed = false;
        const primary = event => !event?.get_button || event.get_button() === 1;
        this._connect(actor, 'button-press-event', (_a, event) => {
            if (!primary(event))
                return Clutter.EVENT_PROPAGATE;
            pressed = true;
            onPress?.(event);
            return Clutter.EVENT_STOP;
        });
        this._connect(actor, 'button-release-event', (_a, event) => {
            if (!primary(event) || !pressed)
                return Clutter.EVENT_PROPAGATE;
            pressed = false;
            fn(event);
            return Clutter.EVENT_STOP;
        });
        this._connect(actor, 'leave-event', () => {
            pressed = false;
            return Clutter.EVENT_PROPAGATE;
        });
    }

    _animate(onFrame) {
        this._clock = new FrameClock(this._root, onFrame);
        return this._clock;
    }

    /** Whether the view's animation should run now (subclasses refine: e.g. music only while playing). */
    _wantsAnimation() {
        return !!this._clock;
    }

    _syncAnimation() {
        if (!this._clock)
            return;
        if (this._visible > 0 && this._wantsAnimation())
            this._clock.start();
        else
            this._clock.stop();
    }

    setVisibleProgress(p) {
        if (!this._root)
            return;
        const v = Math.min(1, Math.max(0, Number.isFinite(p) ? p : 0));
        this._visible = v;
        this._root.opacity = Math.round(255 * v);
        this._syncAnimation();
    }

    update(data) {
        this._data = data ?? null;
    }

    /**
     * CORE: privacy dots show in this card's header row; move the header's trailing item left by px (mock --dotsw:
     * dotsW + 12, 0 when no dots). Cards override; pills and bubbles ignore it (CORE widens the pill instead).
     */
    setPrivacyInset(_px) {}

    /** False from the moment destroy() starts (transitions stopped by the destroy run their onComplete then). */
    get alive() {
        return !!this._root && !this._dying;
    }

    destroy() {
        if (!this._root)
            return;
        this._dying = true;
        this._clock?.destroy();
        this._clock = null;
        for (const [obj, id] of this._signals) {
            try {
                obj.disconnect(id);
            } catch {
                // the object is already gone with the actor tree
            }
        }
        this._signals = [];
        this._root.destroy();
        this._root = null;
    }
}

// ---------------------------------------------------------------- compact pill slots (mock .cmp)
// St 51's BinLayout centres a child that does not expand, whatever its x_align: slots set x_expand/y_expand.
// The root of a compact view is a BinLayout box the size of the whole pill (CORE sizes it, hover included),
// so slots anchored to the ends stay at the mock's insets at any size.

/** 32x32 box at the leading end (.L: left 12, top 12). */
export function leadSlot(root, styleClass = 'island-slot-lead', inset = 12, box = 32) {
    const s = binBox(styleClass, {x_align: Clutter.ActorAlign.START, y_align: Clutter.ActorAlign.START, x_expand: true, y_expand: true});
    s.set_size(box, box);
    margins(s, {left: inset, top: (56 - box) / 2});
    root.add_child(s);
    return s;
}

/** 32x32 box at the trailing end (.R: right 12, top 12). */
export function trailSlot(root, styleClass = 'island-slot-trail', inset = 12, box = 32) {
    const s = binBox(styleClass, {x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.START, x_expand: true, y_expand: true});
    s.set_size(box, box);
    margins(s, {right: inset, top: (56 - box) / 2});
    root.add_child(s);
    return s;
}

/** Text (or a row) at an end of the pill, vertically centred (.LT / .RT: 22 from the end). */
export function endText(root, actor, end, inset = 22) {
    actor.x_align = end === 'lead' ? Clutter.ActorAlign.START : Clutter.ActorAlign.END;
    actor.y_align = Clutter.ActorAlign.CENTER;
    actor.x_expand = true;   // St 51's BinLayout ignores START/END unless the child expands
    margins(actor, end === 'lead' ? {left: inset} : {right: inset});
    root.add_child(actor);
    return actor;
}

/** Glyph centred in a bubble (60 x 56). */
export function centred(root, actor) {
    actor.x_align = Clutter.ActorAlign.CENTER;
    actor.y_align = Clutter.ActorAlign.CENTER;
    root.add_child(actor);
    return actor;
}
