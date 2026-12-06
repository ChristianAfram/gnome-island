// Privacy dots overlay (mock .dots): 9 px dots, 5 px apart, left to right screencast red, mic orange,
// camera green. CORE sizes the overlay actor to the dots' width x 9 and places it (lib/geometry.js
// dotsPlace: pill end or card header row); the view lays the shown dots out from x = 0 to the box's right end.
// A dot that turns on pops in like the mock's dotIn: scale .2 -> 1 and opacity 0 -> 1 over 500 ms; one that
// turns off shrinks and fades out (300 ms); the others slide to their new places (420 ms, the mock's .42s),
// measured from the right end, which CORE keeps fixed while the box changes width.

import Clutter from 'gi://Clutter';

import {BaseView, animationsEnabled, fixedBox} from './common.js';
import {DOTS} from './metrics.js';

const ORDER = ['screencast', 'mic', 'camera'];
const DOT_IN_MS = 500;
const DOT_OUT_MS = 300;
const DOT_MOVE_MS = 420;
const width = n => (n ? n * DOTS.size + (n - 1) * DOTS.gap : 0);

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
        const oldW = width(this._count);
        const newW = width(on.length);
        this._count = on.length;
        const animate = this._visible > 0 && animationsEnabled() && typeof this._root.ease === 'function';
        let x = 0;
        for (const k of ORDER) {
            const d = this._dots[k];
            const show = on.includes(k);
            if (show) {
                if (!d._on) {
                    d.set_position(x, 0);
                    this._popIn(d, animate);
                } else {
                    // CORE keeps the box's right end fixed: keep the dot's place from that end this frame, then
                    // slide it to its new place
                    const keep = d.x - oldW + newW;
                    if (Math.abs(keep - x) > 0.01 && animate) {
                        d.remove_transition?.('x');
                        d.x = keep;
                        d.ease({x, duration: DOT_MOVE_MS, mode: Clutter.AnimationMode.EASE_OUT_QUINT});
                    } else if (d.x !== x) {
                        d.remove_transition?.('x');
                        d.set_position(x, 0);
                    }
                }
                x += DOTS.size + DOTS.gap;
            } else if (d._on) {
                d.x = d.x - oldW + newW;
                this._popOut(d, animate);
            }
            d._on = show;
        }
    }

    _popIn(d, animate) {
        d.remove_all_transitions?.();
        d.visible = true;
        if (!animate) {
            d.set_scale(1, 1);
            d.opacity = 255;
            return;
        }
        d.set_scale(0.2, 0.2);
        d.opacity = 0;
        d.ease({scale_x: 1, scale_y: 1, opacity: 255, duration: DOT_IN_MS, mode: Clutter.AnimationMode.EASE_OUT_QUINT});
    }

    _popOut(d, animate) {
        d.remove_all_transitions?.();
        if (!animate) {
            d.visible = false;
            return;
        }
        d.ease({scale_x: 0.2, scale_y: 0.2, opacity: 0, duration: DOT_OUT_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (!d._on)
                    d.visible = false;
            }});
    }
}
