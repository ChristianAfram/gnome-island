// Volume / brightness HUD (mock hudVol / hudBri): glyph at the leading end (speaker 26, sun 27), thin bar
// (.hbar: left 62, right 28, top 25, 6 tall, track white .22, white fill) whose width eases in 320 ms
// (cubic-bezier(.23,1,.32,1)). Data {kind, iconName, level 0..1, maxLevel, label}.

import St from 'gi://St';
import Clutter from 'gi://Clutter';

import {BaseView, animationsEnabled, binBox, drawingArea, glyphGicon, leadSlot, margins} from './common.js';
import {drawBar} from './draw.js';
import {GLYPH, HBAR, WINGS, BUBBLE_W} from './metrics.js';
import {clamp, cubicBezier, hudGlyph} from './model.js';

const EASE = cubicBezier(0.23, 1, 0.32, 1);
export const BAR_MS = 320;

export class HudView extends BaseView {
    constructor(kind, ctx) {
        super(kind, ctx, 'island-hud', {fixed: false});
        this._level = 0;
        this._shown = 0;
        this._from = 0;
        this._t = null;      // ms into the current bar transition, null when idle
        const slot = this.mode === 'bubble' ? null : leadSlot(this._root);
        this._icon = new St.Icon({style_class: 'island-glyph island-hud-icon', icon_size: GLYPH.speaker,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        if (slot) {
            slot.add_child(this._icon);
            this._bar = drawingArea('island-hud-bar', 1, HBAR.h, (cr, w, h) => drawBar(cr, w, h, this._shown, 0.22));
            const holder = binBox('island-hud-track', {x_expand: true, x_align: Clutter.ActorAlign.FILL,
                y_expand: true, y_align: Clutter.ActorAlign.START});
            holder.set_height(HBAR.h);
            margins(holder, {left: HBAR.left, right: HBAR.right, top: HBAR.top});
            this._bar.x_expand = true;
            this._bar.x_align = Clutter.ActorAlign.FILL;
            holder.add_child(this._bar);
            this._root.add_child(holder);
        } else {
            this._icon.x_expand = true;
            this._icon.y_expand = true;
            this._root.add_child(this._icon);
            this._bar = null;
        }
        this._animate(ms => this._frame(ms));
    }

    preferredSize(mode) {
        if (mode === 'bubble')
            return {w: BUBBLE_W, h: 56};
        if (mode === 'compact')
            return {...WINGS.hud};
        return null;
    }

    get level() {
        return this._level;
    }

    get shownLevel() {
        return this._shown;
    }

    update(data) {
        super.update(data);
        const g = hudGlyph(data);
        if (g) {
            const size = g === 'sun' ? GLYPH.sun : GLYPH.speaker;
            this._icon.icon_size = size;
            this._icon.gicon = glyphGicon(g);
            this._icon._glyphName = g;
        } else {
            this._icon.icon_size = GLYPH.speaker;
            this._icon.icon_name = String(data?.iconName || 'dialog-information-symbolic').slice(0, 120);
            this._icon._glyphName = null;
        }
        const level = clamp(Number.isFinite(data?.level) ? data.level : 0, 0, 1);
        if (level !== this._level) {
            this._level = level;
            this._from = this._shown;
            this._t0 = null;
            this._t = 0;
            if (this._visible > 0 && this._bar && animationsEnabled()) {
                this._syncAnimation();
            } else {
                this._shown = level;
                this._t = null;
                this._bar?.queue_repaint();
            }
        }
    }

    _wantsAnimation() {
        return this._t !== null;
    }

    _frame(ms) {
        if (this._t0 === null || this._t0 === undefined)
            this._t0 = ms;
        const u = Math.min(1, (ms - this._t0) / BAR_MS);
        this._shown = this._from + (this._level - this._from) * EASE(u);
        this._bar?.queue_repaint();
        if (u >= 1) {
            this._t = null;
            this._syncAnimation();
        }
    }

    setVisibleProgress(p) {
        super.setVisibleProgress(p);
        if (this._visible === 0 && this._t !== null) {
            // Hidden mid-transition: jump to the target so nothing waits on a stopped clock.
            this._shown = this._level;
            this._t = null;
            this._syncAnimation();
            this._bar?.queue_repaint();
        }
    }
}

