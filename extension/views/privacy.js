// Privacy dots overlay (mock .dots): 9 px dots, 5 px apart, left to right screencast red, mic orange,
// camera green. CORE sizes the overlay actor to the dots' width x 9 and places it (lib/geometry.js
// dotsPlace: pill end or card header row); the view lays the shown dots out from x = 0. A dot that turns on
// pops in like the mock's dotIn: scale .2 -> 1 and opacity 0 -> 1 over 500 ms.

import Clutter from 'gi://Clutter';

import {BaseView, fixedBox} from './common.js';
import {DOTS} from './metrics.js';

const ORDER = ['screencast', 'mic', 'camera'];
const DOT_IN_MS = 500;

export class PrivacyView extends BaseView {
    constructor(kind, ctx) {
        super(kind, ctx, 'island-privacy', {fixed: true});
        this._dots = {};
        for (const k of ORDER) {
            const d = fixedBox(`island-dot island-dot-${k}`);
            d.set_size(DOTS.size, DOTS.size);
            d.set_pivot_point?.(0.5, 0.5);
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
        let x = 0;
        for (const k of ORDER) {
            const d = this._dots[k];
            const show = on.includes(k);
            if (show && !d.visible)
                this._popIn(d);
            d.visible = show;
            if (show) {
                d.set_position(x, 0);
                x += DOTS.size + DOTS.gap;
            }
        }
    }

    _popIn(d) {
        if (typeof d.ease !== 'function')
            return;
        d.remove_all_transitions?.();
        d.set_scale(0.2, 0.2);
        d.opacity = 0;
        d.ease({scale_x: 1, scale_y: 1, opacity: 255, duration: DOT_IN_MS, mode: Clutter.AnimationMode.EASE_OUT_QUINT});
    }
}
