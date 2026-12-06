// Privacy dots overlay (mock .dots): 9 px dots, 5 px apart, left to right screencast red, mic orange,
// camera green. CORE places an 8 x 8 actor at the pill's trailing end; the dots grow leftwards from
// its right edge, the last dot centred on CORE's 8 px box.

import {BaseView, fixedBox} from './common.js';
import {DOTS} from './metrics.js';

const ORDER = ['screencast', 'mic', 'camera'];

export class PrivacyView extends BaseView {
    constructor(kind, ctx) {
        super(kind, ctx, 'island-privacy', {fixed: true});
        this._dots = {};
        for (const k of ORDER) {
            const d = fixedBox(`island-dot island-dot-${k}`);
            d.set_size(DOTS.size, DOTS.size);
            d.visible = false;
            this._root.add_child(d);
            this._dots[k] = d;
        }
        this._count = 0;
    }

    get count() {
        return this._count;
    }

    preferredSize() {
        const n = Math.max(1, this._count);
        return {w: n * DOTS.size + (n - 1) * DOTS.gap, h: DOTS.size};
    }

    update(data) {
        super.update(data);
        const on = ORDER.filter(k => !!data?.[k]);
        this._count = on.length;
        // Right edge of the last dot at 8.5 (centre of CORE's 8 px box = 4).
        let x = 4 + DOTS.size / 2;
        for (const k of [...ORDER].reverse()) {
            const d = this._dots[k];
            d.visible = on.includes(k);
            if (d.visible) {
                x -= DOTS.size;
                d.set_position(x, 4 - DOTS.size / 2);
                x -= DOTS.gap;
            }
        }
    }
}
