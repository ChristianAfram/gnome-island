// Every size, offset and motion number of the island lives here (source: docs/reference.md section 5).
// Pure: no gi://, no resource:// imports.

export const TOP_OFFSET = 15;
export const HOVER_SCALE = 1.06;
export const PRESS_SCALE = 0.965;       // mock render(): a pressed pill shrinks to 96.5 % (with the hover spring)

// Measured (docs/reference.md 6.5): stadium r = h/2 for idle, compact and minimal; expanded corners are
// circular with r = 67; pure #000, no shadow, no keyline.
export const IDLE = Object.freeze({w: 190, h: 56, r: 28});
export const WING = 82;                 // one short compact wing (icon or short text) beyond the idle pill
export const WING_MAX = 160;            // a wide chip
export const COMPACT = Object.freeze({w: IDLE.w + 2 * WING, h: 56, r: 28});
export const HUD = COMPACT;
export const BUBBLE = Object.freeze({w: 60, h: 56, r: 28});
export const BUBBLE_GAP = 12;
export const GREETING = Object.freeze({w: 240, h: 56, r: 28});

export const EXPANDED_RADIUS = 67;
export const EXPANDED_W = 557;
export const EXPANDED_MARGIN = 17;      // content inset at the sides of an expanded card
export const EXPANDED_MIN_H = 84;
export const EXPANDED_MAX_H = 240;
export const NOTIFICATION = Object.freeze({w: EXPANDED_W, h: 150, r: EXPANDED_RADIUS});
export const MUSIC_EXPANDED = Object.freeze({w: EXPANDED_W, h: 240, r: EXPANDED_RADIUS});
export const CONTROL_CENTRE = Object.freeze({w: EXPANDED_W, h: 320, r: EXPANDED_RADIUS});
export const CONTROL_CENTRE_MIN_H = 240;
export const CONTROL_CENTRE_MAX_H = 360;
export const EXPANDED_DEFAULT = NOTIFICATION;

// Height of the band the island can ever occupy (root actor height).
export const BAND_HEIGHT = TOP_OFFSET + CONTROL_CENTRE_MAX_H * HOVER_SCALE + 24;

// Springs, mass 1 (k = (2 pi / response)^2, c = 2 * damping * sqrt(k)); measured, reference 6.3 / 6.5.
export const SPRING_COMPACT = Object.freeze({stiffness: 66.1, damping: 8.27, mass: 1});    // idle -> compact
export const SPRING_EXPAND = Object.freeze({stiffness: 63.7, damping: 11.4, mass: 1});     // after the pinch
export const SPRING_COLLAPSE = Object.freeze({stiffness: 109.7, damping: 16.3, mass: 1});  // back to idle
export const SPRING_HOVER = Object.freeze({stiffness: 158, damping: 20.1, mass: 1});      // mock SPR.hover (not measured: no hover on a phone)
export const FULLSCREEN_HIDE_MS = 220;  // true fullscreen window: the island slides up and fades
export const FULLSCREEN_SHOW_MS = 320;  // pointer reveal at the top edge: it slides back in
export const PINCH_MS = 333;            // expand / content change: first contract toward idle, no overshoot
export const BULGE_PX = 6;              // height bulge while growing sideways (total, half up, half down)
export const BULGE_PEAK_S = 0.30;
export const BULGE_END_S = 0.47;
export const BULGE_DIP_S = 0.77;
export const BULGE_DIP_PX = -1;
export const BULGE_DONE_S = 1.0;

// Split into the bubble (reference 6.3 d): grows until 0.50 s, neck 0.50 -> 0.733 s, then the pieces
// settle without overshoot; the gap overshoots a little and settles.
export const SPLIT_GROW_S = 0.50;
export const SPLIT_BREAK_S = 0.733;
export const SPLIT_SETTLE_S = 1.0;
export const SPLIT_GAP_PEAK = 14;
export const SPLIT_NECK = Object.freeze([1, 0.91, 0.80, 0.69, 0.59, 0.52, 0.32]);
export const MERGE_S = 0.30;

// Content: old content out over 230 ms (blurring) from the start of motion; new content starts 230 ms
// after growth starts (after the pinch, if any) and fades in over 200 ms, scaling with the shape.
export const CONTENT_OUT_MS = 230;
export const CONTENT_IN_DELAY_MS = 230;
export const CONTENT_IN_FIRST_DELAY_MS = 60;   // mock: no old content, the first content comes in after 60 ms
export const CONTENT_IN_MS = 200;
export const CONTENT_OUT_BLUR = 10;     // px blur reached when old content is gone (mock: blur(10px))
export const CONTENT_IN_BLUR = 6;       // px blur new content starts from (mock: blur(6px))
export const CONTENT_IN_SCALE = 0.8;    // new content starts at this scale

// Timing owned by CORE.
export const RENDER_COALESCE_MS = 100;
export const LONG_PRESS_MS = 500;
export const NOTIFICATION_HOLD_MS = 5000;
export const NOTIFICATION_QUEUE_MAX = 10;
export const CLAUDE_DROP_MS = 4000;
export const USAGE_ALERT_HOLD_MS = 5000;
export const TIMER_DONE_HOLD_MS = 5000;
export const GREETING_MS = 1000;
export const OVERVIEW_FADE_MS = 250;      // the island fades with the overview (the shell's own overview animation is 250 ms)
export const PANEL_SLIDE_MS = 250;

// Expanded corners are circular on the device (smoothing 0). cornerPath still supports smoothing.
export const CORNER_SMOOTHING = 0;

// Drop-in kinds rendered as a card ('drop' mode).
export const DROP_KINDS = Object.freeze(['notification', 'usage-alert', 'timer-done', 'claude-needs', 'greeting']);

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const num = v => typeof v === 'number' && Number.isFinite(v);

// {w, h, r, lead, trail}: lead/trail are the parts left and right of the idle pill (which stays centred on
// the monitor). A stadium when the height is the limiting radius.
function shape(w, h, r, lead = (w - IDLE.w) / 2, trail = w - IDLE.w - lead) {
    return {w, h, r: Math.min(r, h / 2, w / 2), lead, trail};
}

/**
 * Target size for a mode and content kind.
 * mode: 'idle' | 'compact' | 'bubble' | 'expanded' | 'drop'
 * preferred: optional, from the view's preferredSize(mode): {lead, trail} wing widths for 'compact'
 * (content-driven, may be asymmetric), {w} (split evenly) or {h} for expanded/drop. Only used inside
 * the allowed range.
 */
export function sizeFor(mode, contentKind, preferred = null) {
    const pw = preferred && num(preferred.w) ? preferred.w : null;
    const ph = preferred && num(preferred.h) ? preferred.h : null;
    switch (mode) {
    case 'idle':
        return shape(IDLE.w, IDLE.h, IDLE.r);
    case 'bubble': {
        const w = pw === null ? BUBBLE.w : clamp(pw, BUBBLE.h, BUBBLE.w);
        return shape(w, BUBBLE.h, BUBBLE.r);
    }
    case 'compact': {
        if (contentKind === 'idle' || contentKind === 'clock')
            return shape(IDLE.w, IDLE.h, IDLE.r);
        let lead = WING;
        let trail = WING;
        if (preferred && (num(preferred.lead) || num(preferred.trail))) {
            lead = clamp(num(preferred.lead) ? preferred.lead : 0, 0, WING_MAX);
            trail = clamp(num(preferred.trail) ? preferred.trail : 0, 0, WING_MAX);
        } else if (pw !== null) {
            lead = trail = clamp((pw - IDLE.w) / 2, 0, WING_MAX);
        }
        return shape(IDLE.w + lead + trail, COMPACT.h, COMPACT.r, lead, trail);
    }
    case 'drop': {
        if (contentKind === 'greeting')
            return shape(GREETING.w, GREETING.h, GREETING.r);
        const h = ph === null ? NOTIFICATION.h : clamp(ph, EXPANDED_MIN_H, EXPANDED_MAX_H);
        return shape(EXPANDED_W, h, EXPANDED_RADIUS);
    }
    case 'expanded': {
        if (contentKind === 'control-centre' || contentKind === 'idle' || contentKind === 'clock') {
            const h = ph === null ? CONTROL_CENTRE.h : clamp(ph, CONTROL_CENTRE_MIN_H, CONTROL_CENTRE_MAX_H);
            return shape(EXPANDED_W, h, EXPANDED_RADIUS);
        }
        if (contentKind === 'music') {
            const h = ph === null ? MUSIC_EXPANDED.h : clamp(ph, EXPANDED_MIN_H, EXPANDED_MAX_H);
            return shape(EXPANDED_W, h, EXPANDED_RADIUS);
        }
        const h = ph === null ? EXPANDED_DEFAULT.h : clamp(ph, EXPANDED_MIN_H, EXPANDED_MAX_H);
        return shape(EXPANDED_W, h, EXPANDED_RADIUS);
    }
    default:
        return shape(IDLE.w, IDLE.h, IDLE.r);
    }
}

// Hover grows the pill a little (from the top, around the centre), keeping a stadium a stadium.
export function hoverSize(size) {
    return scaleSize(size, HOVER_SCALE);
}

// The pill scaled by f about the idle pill's centre line (mock: tL, tR and tH times f).
export function scaleSize(size, f) {
    const w = size.w * f;
    const h = size.h * f;
    const extra = (w - size.w) / 2;
    return shape(w, h, size.r * f, (size.lead ?? (size.w - IDLE.w) / 2) + extra,
        (size.trail ?? (size.w - IDLE.w) / 2) + extra);
}

// The idle pill is centred on the monitor; wings extend from it.
export function placeMain(monitorWidth, size) {
    const lead = size.lead ?? (size.w - IDLE.w) / 2;
    return {x: Math.round(monitorWidth / 2 - IDLE.w / 2 - lead), y: TOP_OFFSET};
}

export function placeBubble(monitorWidth, mainSize, offset = BUBBLE_GAP) {
    const main = placeMain(monitorWidth, mainSize);
    return {x: Math.round(main.x + mainSize.w + offset), y: TOP_OFFSET};
}

const smooth = t => t * t * (3 - 2 * t);

// Height bulge (px, total) at t seconds after a sideways grow starts; symmetric about the centre line.
export function bulgeAt(t) {
    if (!num(t) || t <= 0 || t >= BULGE_DONE_S)
        return 0;
    if (t <= BULGE_PEAK_S)
        return BULGE_PX * smooth(t / BULGE_PEAK_S);
    if (t <= BULGE_END_S)
        return BULGE_PX * (1 - smooth((t - BULGE_PEAK_S) / (BULGE_END_S - BULGE_PEAK_S)));
    if (t <= BULGE_DIP_S)
        return BULGE_DIP_PX * smooth((t - BULGE_END_S) / (BULGE_DIP_S - BULGE_END_S));
    return BULGE_DIP_PX * (1 - smooth((t - BULGE_DIP_S) / (BULGE_DONE_S - BULGE_DIP_S)));
}

/**
 * Bubble split timeline at t seconds: {dx, neck, done}.
 * dx: offset of the bubble's left edge from the pill's right edge (negative = still inside the pill).
 * neck: 0..1 thickness of the bridge between them (1 = fused), 0 once broken.
 */
export function splitAt(t, bubbleW = BUBBLE.w, gap = BUBBLE_GAP) {
    if (!num(t) || t <= 0)
        return {dx: -bubbleW, neck: 1, done: false};
    if (t < SPLIT_GROW_S) {
        const e = 1 - (1 - t / SPLIT_GROW_S) ** 3;
        return {dx: -bubbleW + bubbleW * e, neck: 1, done: false};
    }
    if (t < SPLIT_BREAK_S) {
        const u = (t - SPLIT_GROW_S) / (SPLIT_BREAK_S - SPLIT_GROW_S);
        const pos = u * (SPLIT_NECK.length - 1);
        const i = Math.floor(pos);
        const f = pos - i;
        const neck = SPLIT_NECK[i] + (SPLIT_NECK[Math.min(i + 1, SPLIT_NECK.length - 1)] - SPLIT_NECK[i]) * f;
        return {dx: SPLIT_GAP_PEAK * smooth(u), neck, done: false};
    }
    if (t < SPLIT_SETTLE_S) {
        const u = (t - SPLIT_BREAK_S) / (SPLIT_SETTLE_S - SPLIT_BREAK_S);
        return {dx: SPLIT_GAP_PEAK + (gap - SPLIT_GAP_PEAK) * smooth(u), neck: 0, done: false};
    }
    return {dx: gap, neck: 0, done: true};
}

// Bubble going back under the pill (not measured): ease in over MERGE_S.
export function mergeAt(t, fromDx, bubbleW = BUBBLE.w) {
    if (!num(t) || t <= 0)
        return {dx: fromDx, neck: 0, done: false};
    if (t >= MERGE_S)
        return {dx: -bubbleW, neck: 0, done: true};
    const u = t / MERGE_S;
    return {dx: fromDx + (-bubbleW - fromDx) * u * u, neck: 0, done: false};
}

/**
 * Path of a rounded rectangle with continuous corners (Figma-style corner smoothing).
 * Returns a list of commands: ['M', x, y], ['L', x, y], ['C', x1, y1, x2, y2, x, y],
 * ['A', cx, cy, r, a0, a1] (clockwise, radians, y down as in cairo), ['Z'].
 * With smoothing 0, or when the radius is limited by the size, it is a plain rounded rect / stadium.
 */
export function cornerPath(w, h, r, smoothing = CORNER_SMOOTHING) {
    if (!num(w) || !num(h) || w <= 0 || h <= 0)
        return [];
    const maxR = Math.min(w, h) / 2;
    r = clamp(num(r) ? r : 0, 0, maxR);
    if (r <= 0)
        return [['M', 0, 0], ['L', w, 0], ['L', w, h], ['L', 0, h], ['Z']];
    let s = clamp(num(smoothing) ? smoothing : 0, 0, 1);
    // The smoothed corner needs (1 + s) * r of edge; shrink s where the shape is too small.
    s = Math.max(0, Math.min(s, maxR / r - 1));
    const p = (1 + s) * r;
    const deg = Math.PI / 180;
    const arcMeasure = 90 * (1 - s);
    const arcSection = Math.sin(arcMeasure / 2 * deg) * r * Math.SQRT2;
    const alpha = (90 - arcMeasure) / 2;
    const p3p4 = r * Math.tan(alpha / 2 * deg);
    const beta = 45 * s;
    const c = p3p4 * Math.cos(beta * deg);
    const d = c * Math.tan(beta * deg);
    const b = (p - arcSection - c - d) / 3;
    const a = 2 * b;
    const half = arcMeasure / 2 * deg;

    const cmds = [];
    // Top edge, starting after the top-left corner.
    cmds.push(['M', p, 0]);
    cmds.push(['L', w - p, 0]);
    // Top-right corner.
    cmds.push(['C', w - p + a, 0, w - p + a + b, 0, w - p + a + b + c, d]);
    cmds.push(['A', w - r, r, r, -Math.PI / 4 - half, -Math.PI / 4 + half]);
    cmds.push(['C', w, p - a - b, w, p - a, w, p]);
    cmds.push(['L', w, h - p]);
    // Bottom-right corner.
    cmds.push(['C', w, h - p + a, w, h - p + a + b, w - d, h - p + a + b + c]);
    cmds.push(['A', w - r, h - r, r, Math.PI / 4 - half, Math.PI / 4 + half]);
    cmds.push(['C', w - p + a + b, h, w - p + a, h, w - p, h]);
    cmds.push(['L', p, h]);
    // Bottom-left corner.
    cmds.push(['C', p - a, h, p - a - b, h, p - a - b - c, h - d]);
    cmds.push(['A', r, h - r, r, 3 * Math.PI / 4 - half, 3 * Math.PI / 4 + half]);
    cmds.push(['C', 0, h - p + a + b, 0, h - p + a, 0, h - p]);
    cmds.push(['L', 0, p]);
    // Top-left corner.
    cmds.push(['C', 0, p - a, 0, p - a - b, d, p - a - b - c]);
    cmds.push(['A', r, r, r, -3 * Math.PI / 4 - half, -3 * Math.PI / 4 + half]);
    cmds.push(['C', p - a - b, 0, p - a, 0, p, 0]);
    cmds.push(['Z']);
    return cmds;
}

// ---------------------------------------------------------------- privacy dots (mock .dots and render())
// 9 px dots, 5 px apart (red screencast, orange mic, green camera). On a pill (idle, compact, greeting) the
// box sits 20 px from the shape's right end, centred 28 px down (+ the mock's --vo: half the height change,
// within +-6), and the pill widens by dotsW + 16 on the trailing side (both sides for the idle clock, so it
// stays centred) while the content keeps its place. On a card it sits in the header row: centre y and right
// inset per card kind (mock DEFS dots: [centreY, right]); the header's trailing item moves left by dotsW + 12.
// Moves between places with a 420 ms cubic-bezier(.23,1,.32,1) transition.
export const DOTS = Object.freeze({size: 9, gap: 5, pillRight: 20, pillCentreY: 28, vo: 6, pillPad: 16, headerGap: 12,
    moveMs: 420, ease: Object.freeze([0.23, 1, 0.32, 1])});
export const DOTS_CARD = Object.freeze({
    'control-centre': Object.freeze([65.5, 42]),
    idle: Object.freeze([65.5, 42]),
    clock: Object.freeze([65.5, 42]),
    music: Object.freeze([68, 30]),
    timer: Object.freeze([43, 30]),
    notification: Object.freeze([39.5, 30]),
    'claude-needs': Object.freeze([50.5, 30]),
});
// Cards the mock does not draw use the notification card's header row.
export const DOTS_CARD_DEFAULT = DOTS_CARD.notification;

export function dotsWidth(n) {
    const k = clamp(Math.round(num(n) ? n : 0), 0, 3);
    return k ? k * DOTS.size + (k - 1) * DOTS.gap : 0;
}

const isPillMode = (mode, kind) => mode === 'idle' || mode === 'compact' || (mode === 'drop' && kind === 'greeting');

/** Shape size with n privacy dots showing (pill modes widen; cards and bubbles do not). */
export function withPrivacy(size, mode, kind, n) {
    const w = dotsWidth(n);
    if (!w || !isPillMode(mode, kind) || mode === 'drop')
        return size;
    const extra = w + DOTS.pillPad;
    const lead = size.lead ?? (size.w - IDLE.w) / 2;
    const trail = size.trail ?? (size.w - IDLE.w) / 2;
    const sym = mode === 'idle' || kind === 'idle' || kind === 'clock';
    const nl = lead + (sym ? extra : 0);
    const nt = trail + extra;
    return shape(IDLE.w + nl + nt, size.h, size.r, nl, nt);
}

/** Header inset a card's trailing header item gets while n dots show (mock --dotsw). */
export function dotsHeaderInset(n) {
    const w = dotsWidth(n);
    return w ? w + DOTS.headerGap : 0;
}

/**
 * Target place of the dots box for the current shape: {right, cy} = inset of the box's right edge from the
 * shape's right edge, and the y of its centre from the shape's top. h = current shape height (pills).
 */
export function dotsPlace(mode, kind, h = IDLE.h) {
    if (isPillMode(mode, kind))
        return {right: DOTS.pillRight, cy: DOTS.pillCentreY + clamp(((num(h) ? h : IDLE.h) - IDLE.h) / 2, -DOTS.vo, DOTS.vo)};
    const d = DOTS_CARD[kind] ?? DOTS_CARD_DEFAULT;
    return {right: d[1], cy: d[0]};
}

/** CSS cubic-bezier(x1, y1, x2, y2) as a function of 0..1 (Newton + bisection on x). */
export function cubicBezier(x1, y1, x2, y2) {
    const bx = t => ((1 - 3 * x2 + 3 * x1) * t + (3 * x2 - 6 * x1)) * t * t + 3 * x1 * t;
    const by = t => ((1 - 3 * y2 + 3 * y1) * t + (3 * y2 - 6 * y1)) * t * t + 3 * y1 * t;
    const dx = t => 3 * (1 - 3 * x2 + 3 * x1) * t * t + 2 * (3 * x2 - 6 * x1) * t + 3 * x1;
    return u => {
        if (!num(u) || u <= 0)
            return 0;
        if (u >= 1)
            return 1;
        let t = u;
        for (let i = 0; i < 8; i++) {
            const e = bx(t) - u;
            const d = dx(t);
            if (Math.abs(e) < 1e-6)
                return by(t);
            if (Math.abs(d) < 1e-6)
                break;
            t -= e / d;
        }
        let lo = 0;
        let hi = 1;
        t = u;
        for (let i = 0; i < 40; i++) {
            const x = bx(t);
            if (Math.abs(x - u) < 1e-6)
                break;
            if (x < u)
                lo = t;
            else
                hi = t;
            t = (lo + hi) / 2;
        }
        return by(t);
    };
}
export const dotsEase = cubicBezier(...DOTS.ease);
