// Download (mock download, contract: indeterminate). Compact: ring 32 at the leading end (track white .2,
// blue arc spinning once a second, white arrow), bytes 22 px tabular at the trailing end (the wing grows
// with the text). Expanded: ring 56, file name, bytes and rate. Data {name, bytes, rate, active}.

import {BaseView, centred, drawingArea, endText, label, leadSlot, place, setText, textAt} from './common.js';
import {drawDownloadRing} from './draw.js';
import {BUBBLE_W, CARD_H, CARD_W, DL_RING, NOTE, WINGS} from './metrics.js';
import {clean, downloadText, downloadTrail, spinAngle} from './model.js';
import {formatRate} from '../lib/format.js';

export class DownloadView extends BaseView {
    constructor(kind, ctx) {
        super(kind, ctx, 'island-download');
        this._angle = 0;
        const ring = size => drawingArea('island-dl-ring', size, size, (cr, w, h) => drawDownloadRing(cr, w, h, this._angle,
            {arc: DL_RING.arc}));
        if (this.mode === 'bubble') {
            this._ring = centred(this._root, ring(DL_RING.size));
        } else if (this.mode === 'expanded' || this.mode === 'drop') {
            const h = CARD_H.download;
            this._ring = place(ring(NOTE.icon), NOTE.padX, (h - NOTE.icon) / 2, NOTE.icon, NOTE.icon);
            this._root.add_child(this._ring);
            const x = NOTE.padX + NOTE.icon + NOTE.gap;
            const w = CARD_W - x - NOTE.padX;
            this._name = textAt(label('island-card-title'), x, h / 2 - 24, w, 24, 19);
            this._bytes = textAt(label('island-card-body'), x, h / 2 + 2, w, 21, 16);
            this._root.add_child(this._name);
            this._root.add_child(this._bytes);
        } else {
            this._ring = ring(DL_RING.size);
            leadSlot(this._root).add_child(this._ring);
            this._bytes = endText(this._root, label('island-pill-text island-pill-num'), 'trail');
        }
        this._text = '0 B';
        this._animate(ms => {
            this._angle = spinAngle(ms);
            this._ring.queue_repaint();
        });
    }

    preferredSize(mode) {
        if (mode === 'compact')
            return {lead: WINGS.download.lead, trail: downloadTrail(this._text)};
        if (mode === 'bubble')
            return {w: BUBBLE_W, h: 56};
        return {w: CARD_W, h: CARD_H.download};
    }

    _wantsAnimation() {
        return !!this._data && (this._data.active ?? 1) > 0;
    }

    update(data) {
        super.update(data);
        this._text = downloadText(data);
        if (this._name) {
            const more = data?.active > 1 ? ` (+${data.active - 1})` : '';
            setText(this._name, `${clean(data?.name, 80) || 'Downloading'}${more}`);
            const rate = Number.isFinite(data?.rate) && data.rate > 0 ? ` · ${formatRate(data.rate)}` : '';
            setText(this._bytes, `${this._text}${rate}`);
        } else if (this._bytes) {
            setText(this._bytes, this._text);
        }
        this._syncAnimation();
    }
}
