// Charging (mock charging): 'Charging' at the leading end (20/600), percent (20/600, tabular) and a green
// battery 34 x 18 with the bolt at the trailing end, 8 apart. Data {percent 0..100, state}.

import St from 'gi://St';
import Clutter from 'gi://Clutter';

import {BaseView, centred, drawingArea, endText, label, place, setText, textAt} from './common.js';
import {drawBattery} from './draw.js';
import {BATTERY, BUBBLE_W, CARD_H, CARD_W, NOTE, WINGS} from './metrics.js';
import {clamp} from './model.js';

export class ChargingView extends BaseView {
    constructor(kind, ctx) {
        super(kind, ctx, 'island-charging');
        this._fraction = 0;
        const battery = (w, h) => drawingArea('island-battery', w, h, (cr, sw, sh) => drawBattery(cr, sw, sh, this._fraction,
            this._data?.state !== 'discharging'));
        if (this.mode === 'bubble') {
            this._battery = centred(this._root, battery(BATTERY.w, BATTERY.h));
        } else if (this.mode === 'expanded' || this.mode === 'drop') {
            const h = CARD_H.charging;
            this._battery = place(battery(68, 36), NOTE.padX, (h - 36) / 2, 68, 36);
            this._root.add_child(this._battery);
            const x = NOTE.padX + 68 + NOTE.gap;
            this._title = textAt(label('island-card-title island-green'), x, h / 2 - 26, CARD_W - x - NOTE.padX, 24, 19);
            this._pct = textAt(label('island-charging-pct island-green'), x, h / 2 - 2, 260, 40, 34);
            this._root.add_child(this._title);
            this._root.add_child(this._pct);
            setText(this._title, 'Charging');
        } else {
            endText(this._root, label('island-pill-text', {text: 'Charging'}), 'lead');
            const row = new St.BoxLayout({style_class: 'island-charging-row', y_align: Clutter.ActorAlign.CENTER});
            this._pct = label('island-pill-text island-pill-num-20 island-green');
            this._battery = battery(BATTERY.w, BATTERY.h);
            this._battery.y_align = Clutter.ActorAlign.CENTER;
            row.add_child(this._pct);
            row.add_child(this._battery);
            endText(this._root, row, 'trail');
        }
    }

    preferredSize(mode) {
        if (mode === 'compact')
            return {...WINGS.charging};
        if (mode === 'bubble')
            return {w: BUBBLE_W, h: 56};
        return {w: CARD_W, h: CARD_H.charging};
    }

    update(data) {
        super.update(data);
        const p = clamp(Number.isFinite(data?.percent) ? data.percent : 0, 0, 100);
        this._fraction = p / 100;
        if (this._pct)
            setText(this._pct, `${Math.round(p)}%`);
        this._battery?.queue_repaint();
    }
}
