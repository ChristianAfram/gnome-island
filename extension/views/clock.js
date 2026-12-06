// Idle: the black pill with the clock (mock .clock: 22 px, 600, -0.01em, tabular, centred in 190 x 56).
// Data {hour, minute, format}; format follows org.gnome.desktop.interface clock-format ('12h' -> 3:42).

import Clutter from 'gi://Clutter';

import {formatClock} from '../lib/format.js';
import {BaseView, label, setText} from './common.js';

export class ClockView extends BaseView {
    constructor(kind, ctx) {
        super(kind, ctx, 'island-clock-view', {fixed: false});
        this._label = label('island-clock', {x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this._root.add_child(this._label);
    }

    preferredSize(mode) {
        return mode === 'bubble' ? {w: 60, h: 56} : {w: 190, h: 56};
    }

    update(data) {
        super.update(data);
        const fmt = data?.format === '24h' ? '24h' : '12h';
        setText(this._label, data ? formatClock(data, fmt) : '');
    }
}
