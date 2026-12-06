// Timer (mock timer / timerX). Compact: orange timer glyph 27 at the leading end, countdown 22 px tabular
// at the trailing end. Expanded 557 x 150: pause/resume (64, orange .22) and cancel (64, white .16) at the
// left, label 16/600 and the 60 px light countdown right-aligned. Data {id, label, endsAtMs,
// pausedRemainingMs|null, totalMs}. tick(nowMs) once a second.


import {BaseView, centred, easeTo, endText, glyph, label, leadSlot, place, roundButton, setGlyph, setText, textAt} from './common.js';
import {BUBBLE_W, CARD_H, CARD_W, GLYPH, PRESS, TIMER_X, WINGS} from './metrics.js';
import {clean, timerPaused, timerText} from './model.js';

export class TimerView extends BaseView {
    constructor(kind, ctx) {
        super(kind, ctx, 'island-timer');
        if (this.mode === 'expanded' || this.mode === 'drop')
            this._buildCard();
        else if (this.mode === 'bubble')
            centred(this._root, glyph('timer-orange', GLYPH.timer));
        else
            this._buildCompact();
    }

    _buildCompact() {
        leadSlot(this._root).add_child(glyph('timer-orange', GLYPH.timer));
        this._time = endText(this._root, label('island-pill-text island-pill-num island-orange'), 'trail');
    }

    _buildCard() {
        const h = CARD_H.timer;
        const y = (h - TIMER_X.btn) / 2;
        this._pause = roundButton('island-tx-btn island-tx-pause', 'pause-orange', TIMER_X.btn, TIMER_X.icon,
            () => this._togglePause(), PRESS.rb);
        this._cancel = roundButton('island-tx-btn island-tx-cancel', 'x', TIMER_X.btn, TIMER_X.icon,
            () => this._data?.id && this.run('timer.cancel', this._data.id), PRESS.rb);
        place(this._pause, TIMER_X.padX, y);
        place(this._cancel, TIMER_X.padX + TIMER_X.btn + TIMER_X.gap, y);
        this._root.add_child(this._pause);
        this._root.add_child(this._cancel);
        // Right block (.tm): label line 20, big line 64, centred vertically, right-aligned at 30 from the edge.
        const blockTop = (h - TIMER_X.lblH - TIMER_X.bigH) / 2;
        const w = 300;
        const x = CARD_W - TIMER_X.padX - w;
        this._label = textAt(label('island-tx-label'), x, blockTop, w, TIMER_X.lblH, 16);
        this._labelW = w;
        this._time = textAt(label('island-tx-big'), x, blockTop + TIMER_X.lblH, w, TIMER_X.bigH, 60);
        this._root.add_child(this._label);
        this._root.add_child(this._time);
    }

    // Privacy dots in the header row: the right-aligned label ends px further left (mock .tx .lbl margin-right).
    setPrivacyInset(px) {
        if (this._label)
            easeTo(this._label, {width: Math.max(0, this._labelW - px)});
    }

    _togglePause() {
        const d = this._data;
        if (!d?.id)
            return;
        this.run(timerPaused(d) ? 'timer.resume' : 'timer.pause', d.id);
    }

    preferredSize(mode) {
        if (mode === 'compact')
            return {...WINGS.timer};
        if (mode === 'bubble')
            return {w: BUBBLE_W, h: 56};
        return {w: CARD_W, h: CARD_H.timer};
    }

    update(data) {
        super.update(data);
        if (this._pause)
            setGlyph(this._pause._icon, timerPaused(data) ? 'play-orange' : 'pause-orange');
        if (this._label)
            setText(this._label, clean(data?.label, 40) || 'Timer');
        this.tick(Date.now());
    }

    tick(nowMs) {
        if (this._time)
            setText(this._time, this._data ? timerText(this._data, nowMs) : '0:00');
    }
}

