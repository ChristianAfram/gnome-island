// The island's background: a notch shape fused to the top edge of the screen,
// with concave "ears" at the top corners and rounded bottom corners.
import GObject from 'gi://GObject';
import St from 'gi://St';
import Cairo from 'cairo';

function parseHex(hex, fallback = [0, 0, 0]) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? '');
    if (!m)
        return fallback;
    const n = parseInt(m[1], 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export const IslandShape = GObject.registerClass(
class IslandShape extends St.DrawingArea {
    _init() {
        super._init({x_expand: true, y_expand: true});
        this._ear = 8;
        this._radius = 12;
        this._expandedness = 0; // 0 closed .. 1 expanded (drives gradient)
        this._tint = [0, 0, 0];
        this._floating = false;
        this.connect('repaint', () => this._paint());
    }

    setGeometry({ear, radius, expandedness}) {
        if (ear !== undefined)
            this._ear = ear;
        if (radius !== undefined)
            this._radius = radius;
        if (expandedness !== undefined)
            this._expandedness = expandedness;
        this.queue_repaint();
    }

    setTint(hex) {
        this._tint = hex ? parseHex(hex) : [0, 0, 0];
        this.queue_repaint();
    }

    setFloating(f) {
        this._floating = f;
        this.queue_repaint();
    }

    get ear() {
        return this._floating ? 0 : this._ear;
    }

    _path(cr, W, H) {
        const e = this.ear;
        const r = Math.min(this._radius, (H) / 2, (W - 2 * e) / 2);
        if (this._floating) {
            cr.newSubPath();
            cr.arc(W - r, r, r, -Math.PI / 2, 0);
            cr.arc(W - r, H - r, r, 0, Math.PI / 2);
            cr.arc(r, H - r, r, Math.PI / 2, Math.PI);
            cr.arc(r, r, r, Math.PI, 1.5 * Math.PI);
            cr.closePath();
            return;
        }
        cr.moveTo(0, 0);
        if (e > 0)
            cr.arc(0, e, e, -Math.PI / 2, 0);            // left ear (concave)
        cr.lineTo(e, H - r);
        cr.arcNegative(e + r, H - r, r, Math.PI, Math.PI / 2);
        cr.lineTo(W - e - r, H);
        cr.arcNegative(W - e - r, H - r, r, Math.PI / 2, 0);
        cr.lineTo(W - e, e);
        if (e > 0)
            cr.arc(W, e, e, Math.PI, 1.5 * Math.PI);     // right ear (concave)
        cr.lineTo(0, 0);
        cr.closePath();
    }

    _paint() {
        const cr = this.get_context();
        const [W, H] = this.get_surface_size();
        if (W < 2 || H < 2) {
            cr.$dispose();
            return;
        }
        const [tr, tg, tb] = this._tint;
        const k = this._expandedness;

        this._path(cr, W, H);
        // Black at the top (merges with bezel / panel), lifting to a soft
        // charcoal at the bottom when expanded.
        const g = new Cairo.LinearGradient(0, 0, 0, H);
        const lift = 0.09 * k;
        g.addColorStopRGBA(0, tr * 0.6, tg * 0.6, tb * 0.6, 1);
        g.addColorStopRGBA(Math.min(0.35, 32 / H), tr * 0.6, tg * 0.6, tb * 0.6, 1);
        g.addColorStopRGBA(1, tr * 0.85 + lift, tg * 0.85 + lift, tb * 0.85 + lift, 1);
        cr.setSource(g);
        cr.fillPreserve();

        // Hairline border, only visible once there's something to separate.
        if (k > 0.01) {
            cr.setLineWidth(1);
            cr.setSourceRGBA(1, 1, 1, 0.08 * k);
            cr.stroke();
        } else {
            cr.newPath();
        }
        cr.$dispose();
    }
});
