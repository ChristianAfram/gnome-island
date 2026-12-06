// Claude views.
// claude-needs (mock claudeDrop / claudeNeed): drop card (orange Claude tile, 'Claude Code' in orange,
// 'Claude needs you', project · message), then compact: orange 12 px pulse at the leading end (breathe
// 1.6 s + ping ring) and 'needs you' in orange at the trailing end. Data {sessionId, message, project, pid, sinceMs}.
// claude (mock claudeRun): coral Claude glyph 26 at the leading end, two usage rings 26 (5 h, week) at the
// trailing end, red from 80 %. Data {running, usage5h, usageWeek, resetAt5h, resetAtWeek} (0..100 or null).

import St from 'gi://St';
import Clutter from 'gi://Clutter';

import {BaseView, animationsEnabled, binBox, centred, drawingArea, endText, fadeSwap, glyph, label, leadSlot, margins, place, setText,
    textAt} from './common.js';
import {Card} from './notification.js';
import {drawUsageRing} from './draw.js';
import {BUBBLE_W, CARD_H, CARD_W, GLYPH, NOTE, RINGS, WINGS} from './metrics.js';
import {claudeNeedsText, claudeSummary, cubicBezier, pct, pulseState, relTime, resetsIn} from './model.js';

// Usage rings move to a new value like the mock's .ring .pr (stroke-dashoffset .6s cubic-bezier(.23,1,.32,1)).
export const RING_MS = 600;
const RING_EASE = cubicBezier(0.23, 1, 0.32, 1);

// ---------------------------------------------------------------- needs you

export class ClaudeNeedsView extends BaseView {
    constructor(kind, ctx) {
        super(kind, ctx, 'island-claude-needs');
        if (this.mode === 'drop' || this.mode === 'expanded') {
            this._card = new Card(this._root, CARD_H['claude-needs'], () => this._visible > 0, () => this.alive);
            return;
        }
        this._card = null;
        const host = this.mode === 'bubble' ? null : leadSlot(this._root);
        const pulse = binBox('island-pulse-box', {x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        pulse.set_size(GLYPH.pulse, GLYPH.pulse);
        this._ping = new St.Widget({style_class: 'island-pulse island-pulse-ping'});
        this._dot = new St.Widget({style_class: 'island-pulse'});
        for (const a of [this._ping, this._dot]) {
            a.set_size(GLYPH.pulse, GLYPH.pulse);
            a.set_pivot_point(0.5, 0.5);
            pulse.add_child(a);
        }
        if (host)
            host.add_child(pulse);
        else
            centred(this._root, pulse);
        if (this.mode === 'compact')
            endText(this._root, label('island-pill-text island-orange', {text: 'needs you'}), 'trail');
        this._animate(ms => this._pulse(ms));
        this._pulse(0);
    }

    _pulse(ms) {
        const s = pulseState(ms);
        this._dot.set_scale(s.scale, s.scale);
        this._ping.set_scale(s.pingScale, s.pingScale);
        this._ping.opacity = Math.round(255 * s.pingOpacity);
    }

    preferredSize(mode) {
        if (mode === 'compact')
            return {...WINGS['claude-needs']};
        if (mode === 'bubble')
            return {w: BUBBLE_W, h: 56};
        return {w: CARD_W, h: CARD_H['claude-needs']};
    }

    update(data) {
        super.update(data);
        if (this._card)
            this.tick(Date.now());
    }

    tick(nowMs) {
        if (!this._card)
            return;
        const t = claudeNeedsText(this._data);
        this._card.fill({tile: 'claude', app: t.app, appClass: 'island-orange', when: relTime(this._data?.sinceMs, nowMs),
            title: t.title, body: t.body});
    }
}

// ---------------------------------------------------------------- running + usage rings

function ring(size, getValue, opts) {
    return drawingArea('island-usage-ring', size, size, (cr, w, h) => drawUsageRing(cr, w, h, getValue(), opts));
}

ClaudeNeedsView.prototype.setPrivacyInset = function (px) {
    this._card?.setInset(px);
};

export class ClaudeView extends BaseView {
    constructor(kind, ctx) {
        super(kind, ctx, 'island-claude');
        this._u5 = null;
        this._uw = null;
        this._shown = [null, null];   // ring values drawn now (they ease to _u5 / _uw)
        this._tween = null;
        if (this.mode === 'bubble') {
            centred(this._root, glyph('claude-coral', GLYPH.claude));
        } else if (this.mode === 'expanded' || this.mode === 'drop') {
            this._buildCard();
        } else {
            leadSlot(this._root).add_child(glyph('claude-coral', GLYPH.claude));
            const box = new St.BoxLayout({style_class: 'island-rings', x_align: Clutter.ActorAlign.END,
                y_align: Clutter.ActorAlign.START, x_expand: true, y_expand: true});
            margins(box, {right: RINGS.right, top: RINGS.top});
            this._rings = [ring(RINGS.size, () => this._shown[0]), ring(RINGS.size, () => this._shown[1])];
            for (const r of this._rings)
                box.add_child(r);
            this._root.add_child(box);
        }
    }

    // Not in the mock: a card in the style of the others: tile with the coral glyph, 'Claude Code',
    // sessions running, reset times; two 52 px rings with their percentages at the right.
    _buildCard() {
        const h = CARD_H.claude;
        const tile = binBox('island-appicon island-appicon-claude-coral');
        place(tile, NOTE.padX, (h - NOTE.icon) / 2, NOTE.icon, NOTE.icon);
        tile.add_child(glyph('claude-coral', NOTE.glyph));
        this._root.add_child(tile);
        const x = NOTE.padX + NOTE.icon + NOTE.gap;
        const ringsW = 2 * 52 + 20;
        const w = CARD_W - NOTE.padX - ringsW - 16 - x;
        const top = (h - (18 + 3 + 24 + 1 + 21)) / 2;
        this._app = textAt(label('island-card-app island-coral', {text: 'Claude Code'}), x, top, w, 18, 14);
        this._title = textAt(label('island-card-title'), x, top + 21, w, 24, 19);
        this._body = textAt(label('island-card-body'), x, top + 46, w, 21, 16);
        for (const l of [this._app, this._title, this._body])
            this._root.add_child(l);
        this._rings = [];
        this._ringLabels = [];
        ['5h', 'week'].forEach((name, i) => {
            const rx = CARD_W - NOTE.padX - ringsW + i * (52 + 20);
            const r = ring(52, () => this._shown[i], {r: 10, stroke: 2.6, box: 26});
            place(r, rx, (h - 52) / 2 - 8, 52, 52);
            const l = textAt(label('island-ring-label'), rx - 10, (h - 52) / 2 + 48, 72, 16, 12);
            l.set_text(name === '5h' ? '5 h' : 'Week');
            const v = textAt(label('island-ring-value'), rx, (h - 52) / 2 - 8 + 16, 52, 20, 14);
            this._root.add_child(r);
            this._root.add_child(l);
            this._root.add_child(v);
            this._rings.push(r);
            this._ringLabels.push(v);
        });
    }

    preferredSize(mode) {
        if (mode === 'compact')
            return {...WINGS.claude};
        if (mode === 'bubble')
            return {w: BUBBLE_W, h: 56};
        return {w: CARD_W, h: CARD_H.claude};
    }

    get usage() {
        return [this._u5, this._uw];
    }

    update(data) {
        super.update(data);
        const v = x => (typeof x === 'number' && Number.isFinite(x) ? Math.min(100, Math.max(0, x)) : null);
        this._u5 = v(data?.usage5h);
        this._uw = v(data?.usageWeek);
        if (this._rings)
            this._ringsTo([this._u5, this._uw]);
        if (this._title)
            this.tick(Date.now());
    }

    _ringsTo(to) {
        if (to[0] === this._shown[0] && to[1] === this._shown[1] && !this._tween)
            return;
        if (this._visible > 0 && animationsEnabled()) {
            if (!this._clock)
                this._animate(ms => this._ringFrame(ms));
            this._tween = {from: this._shown.map((s, i) => (to[i] === null ? null : s ?? 0)), to, t0: null};
            this._syncAnimation();
        } else {
            this._tween = null;
            this._shown = [...to];
            this._syncAnimation();
            for (const r of this._rings)
                r.queue_repaint();
        }
    }

    _ringFrame(ms) {
        const tw = this._tween;
        if (!tw) {
            this._syncAnimation();
            return;
        }
        if (tw.t0 === null)
            tw.t0 = ms;
        const u = Math.min(1, (ms - tw.t0) / RING_MS);
        const k = RING_EASE(u);
        this._shown = tw.to.map((t, i) => (t === null ? null : tw.from[i] + (t - tw.from[i]) * k));
        for (const r of this._rings)
            r.queue_repaint();
        if (u >= 1) {
            this._tween = null;
            this._shown = [...tw.to];
            this._syncAnimation();
        }
    }

    _wantsAnimation() {
        return !!this._tween;
    }

    setVisibleProgress(p) {
        super.setVisibleProgress(p);
        if (this._visible === 0 && this._tween) {
            // hidden mid-move: jump to the value so nothing waits on a stopped clock
            this._shown = [...this._tween.to];
            this._tween = null;
            this._syncAnimation();
            for (const r of this._rings ?? [])
                r.queue_repaint();
        }
    }

    tick(nowMs) {
        if (!this._title)
            return;
        const d = this._data ?? {};
        const title = claudeSummary(d);
        // the sessions count changes: the line fades to the new text instead of a cut
        if (title !== this._titleWant) {
            const first = this._titleWant === undefined;
            this._titleWant = title;
            const apply = () => setText(this._title, this._titleWant);
            if (first)
                apply();
            else
                fadeSwap([this._title], apply, {visible: this._visible > 0, alive: () => this.alive});
        }
        const r5 = resetsIn(d.resetAt5h, nowMs);
        setText(this._body, r5 ? `5 h window ${r5}` : `Week ${pct(this._uw)} used`);
        setText(this._ringLabels[0], pct(this._u5));
        setText(this._ringLabels[1], pct(this._uw));
        this._ringLabels[0].remove_style_class_name('island-red');
        this._ringLabels[1].remove_style_class_name('island-red');
        if (this._u5 !== null && this._u5 >= 80)
            this._ringLabels[0].add_style_class_name('island-red');
        if (this._uw !== null && this._uw >= 80)
            this._ringLabels[1].add_style_class_name('island-red');
    }
}
