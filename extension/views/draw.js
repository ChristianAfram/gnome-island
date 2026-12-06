// Cairo drawings of the views (rings, battery, download ring, sliders). They only take a cairo context:
// no imports at all, so they are tested with a recording fake context.

const RED = [1, 0x45 / 255, 0x3a / 255, 1];
const CORAL = [0xd9 / 255, 0x77 / 255, 0x57 / 255, 1];
const BLUE = [0x0a / 255, 0x84 / 255, 0xff / 255, 1];
const GREEN = [0x30 / 255, 0xd1 / 255, 0x58 / 255, 1];
const WHITE = [1, 1, 1, 1];
const TILE = [0x1c / 255, 0x1c / 255, 0x1e / 255, 1];
const LINE_CAP_ROUND = 1;   // cairo.LineCap.ROUND
const LINE_JOIN_ROUND = 1;  // cairo.LineJoin.ROUND

export const COLOURS = Object.freeze({RED, CORAL, BLUE, GREEN, WHITE, TILE});

const set = (cr, c, a = 1) => cr.setSourceRGBA(c[0], c[1], c[2], c[3] * a);

function clear(cr) {
    cr.save();
    cr.setOperator(0);  // CLEAR
    cr.paint();
    cr.restore();
}

function rr(cr, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 1.5 * Math.PI);
    cr.closePath();
}

/**
 * Usage ring (mock ring(): viewBox 26, r 10, stroke 3.4, track white .18, progress coral, red from 80 %).
 * percent 0..100 or null (track only). Drawn scaled to the surface.
 */
export function drawUsageRing(cr, w, h, percent, {r = 10, stroke = 3.4, box = 26} = {}) {
    clear(cr);
    const s = Math.min(w, h) / box;
    const cx = w / 2, cy = h / 2;
    cr.setLineWidth(stroke * s);
    cr.setLineCap(LINE_CAP_ROUND);
    set(cr, WHITE, 0.18);
    cr.newSubPath();
    cr.arc(cx, cy, r * s, 0, 2 * Math.PI);
    cr.stroke();
    if (typeof percent !== 'number' || !Number.isFinite(percent) || percent <= 0)
        return;
    const p = Math.min(100, percent) / 100;
    set(cr, percent >= 80 ? RED : CORAL);
    cr.newSubPath();
    cr.arc(cx, cy, r * s, -Math.PI / 2, -Math.PI / 2 + p * 2 * Math.PI);
    cr.stroke();
}

/**
 * Download ring (mock dlRing(): viewBox 32, r 12.5, stroke 3, track white .2, blue arc, arrow glyph).
 * Indeterminate: an arc of `arc` (fraction) starting at `angle` (radians from 12 o'clock).
 */
export function drawDownloadRing(cr, w, h, angle, {arc = 0.28, box = 32, r = 12.5, stroke = 3} = {}) {
    clear(cr);
    const s = Math.min(w, h) / box;
    const ox = (w - box * s) / 2, oy = (h - box * s) / 2;
    const cx = w / 2, cy = h / 2;
    cr.setLineWidth(stroke * s);
    cr.setLineCap(LINE_CAP_ROUND);
    set(cr, WHITE, 0.2);
    cr.newSubPath();
    cr.arc(cx, cy, r * s, 0, 2 * Math.PI);
    cr.stroke();
    set(cr, BLUE);
    cr.newSubPath();
    const a0 = -Math.PI / 2 + angle;
    cr.arc(cx, cy, r * s, a0, a0 + arc * 2 * Math.PI);
    cr.stroke();
    // Arrow: M16 10v10 M12 16.2l4 4 4-4, stroke 2.2.
    set(cr, WHITE);
    cr.setLineWidth(2.2 * s);
    cr.setLineJoin(LINE_JOIN_ROUND);
    const P = (x, y) => [ox + x * s, oy + y * s];
    cr.moveTo(...P(16, 10));
    cr.lineTo(...P(16, 20));
    cr.moveTo(...P(12, 16.2));
    cr.lineTo(...P(16, 20.2));
    cr.lineTo(...P(20, 16.2));
    cr.stroke();
}

/**
 * Battery (mock battery(): viewBox 30 x 16 drawn into 34 x 18, green, with the bolt when charging).
 * fraction 0..1.
 */
export function drawBattery(cr, w, h, fraction, bolt = true) {
    clear(cr);
    const s = Math.min(w / 30, h / 16);
    const ox = (w - 30 * s) / 2, oy = (h - 16 * s) / 2;
    cr.save();
    cr.translate(ox, oy);
    cr.scale(s, s);
    set(cr, GREEN, 0.45);
    cr.setLineWidth(1.5);
    rr(cr, 1, 1, 25, 14, 4);
    cr.stroke();
    rr(cr, 27.4, 5.4, 1.8, 5.2, 0.9);
    cr.fill();
    const f = Math.min(1, Math.max(0, Number.isFinite(fraction) ? fraction : 0));
    if (f > 0) {
        set(cr, GREEN);
        rr(cr, 3.2, 3.2, 20.6 * f, 9.6, 2.2);
        cr.fill();
    }
    if (bolt) {
        // M14.6 2.6 10.4 8.6h3.4l-1.2 4.8 4.4-6.2h-3.4z, black fill + .6 stroke.
        cr.setSourceRGBA(0, 0, 0, 1);
        cr.moveTo(14.6, 2.6);
        cr.lineTo(10.4, 8.6);
        cr.lineTo(13.8, 8.6);
        cr.lineTo(12.6, 13.4);
        cr.lineTo(17.0, 7.2);
        cr.lineTo(13.6, 7.2);
        cr.closePath();
        cr.fillPreserve();
        cr.setLineWidth(0.6);
        cr.setLineJoin(LINE_JOIN_ROUND);
        cr.stroke();
    }
    cr.restore();
}

/** Vertical slider tile (mock .vs): tile #1c1c1e radius 22, white fill from the bottom. value 0..1. */
export function drawSlider(cr, w, h, value, radius = 22) {
    clear(cr);
    rr(cr, 0, 0, w, h, radius);
    cr.clip();
    set(cr, TILE);
    cr.paint();
    const v = Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
    if (v > 0) {
        set(cr, WHITE);
        cr.rectangle(0, h - v * h, w, v * h);
        cr.fill();
    }
    cr.resetClip();
}

/** Thin bar (mock .hbar and .sbar): track white at `trackAlpha`, white fill, radius h/2. value 0..1. */
export function drawBar(cr, w, h, value, trackAlpha = 0.22) {
    clear(cr);
    const r = h / 2;
    rr(cr, 0, 0, w, h, r);
    cr.clip();
    set(cr, WHITE, trackAlpha);
    cr.paint();
    const v = Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
    if (v > 0) {
        set(cr, WHITE);
        rr(cr, 0, 0, v * w, h, r);
        cr.fill();
    }
    cr.resetClip();
}

/**
 * Cover-art corners (mock .art: radius 8 / 14, inset .5 px hairline white .14). The art is a square
 * St.Icon; the island behind it is pure #000, so painting black outside the rounded square rounds it.
 */
export function drawArtMask(cr, w, h, r) {
    clear(cr);
    cr.setSourceRGBA(0, 0, 0, 1);
    cr.setFillRule(1);  // EVEN_ODD
    cr.rectangle(0, 0, w, h);
    rr(cr, 0, 0, w, h, r);
    cr.fill();
    set(cr, WHITE, 0.14);
    cr.setLineWidth(0.5);
    rr(cr, 0.25, 0.25, w - 0.5, h - 0.5, Math.max(0, r - 0.25));
    cr.stroke();
}
