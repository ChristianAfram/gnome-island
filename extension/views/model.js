// Pure helpers for the content views: text, time, colours and the animation curves ported from the mock.
// Pure: no gi://, no resource:// imports. Tested in node.

import {formatDuration, formatBytes} from '../lib/format.js';
import {DL_RING, WINGS, WING_MAX} from './metrics.js';

const isNum = v => typeof v === 'number' && Number.isFinite(v);
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// ---------------------------------------------------------------- text

// Control characters, line and paragraph separators (written as escapes on purpose) become spaces.
// Built from code points so the source never holds a separator character.
const CONTROL_RANGES = [[0x00, 0x1f], [0x7f, 0x9f], [0xa0, 0xa0], [0xad, 0xad], [0x200b, 0x200f], [0x2028, 0x202e],
    [0x2066, 0x2069], [0xfeff, 0xfeff]];
const u4 = n => `\\u${n.toString(16).padStart(4, '0')}`;
const CONTROL = new RegExp(`[${CONTROL_RANGES.map(([a, b]) => (a === b ? u4(a) : `${u4(a)}-${u4(b)}`)).join('')}]+`, 'g');
const CONTROL_ONE = new RegExp(CONTROL.source);

/** Plain single-line text, at most `max` characters (an ellipsis marks a cut). */
export function clean(value, max = 120) {
    if (value === null || value === undefined)
        return '';
    let s = String(value).slice(0, Math.max(max * 4, 64)).replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
    if (s.length > max)
        s = `${s.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
    return s;
}

/** 'now', '5m ago', '2h ago', 'earlier' (for the card's time slot). */
export function relTime(sinceMs, nowMs) {
    if (!isNum(sinceMs) || !isNum(nowMs))
        return 'now';
    const s = Math.max(0, (nowMs - sinceMs) / 1000);
    if (s < 60)
        return 'now';
    if (s < 3600)
        return `${Math.floor(s / 60)}m ago`;
    if (s < 86400)
        return `${Math.floor(s / 3600)}h ago`;
    return 'earlier';
}

// Rough advance widths of Inter Display semibold, per px of font size (used only to size wings before layout).
const WIDE = /[MWmw@%]/;
const NARROW = /[.,:;'!|il1 ]/;
export function estimateTextWidth(text, px) {
    let w = 0;
    for (const ch of String(text ?? ''))
        w += WIDE.test(ch) ? 0.86 : NARROW.test(ch) ? 0.32 : /[0-9]/.test(ch) ? 0.62 : 0.6;
    return w * px;
}

// ---------------------------------------------------------------- timer

/** Remaining ms of a timer shape {endsAtMs, pausedRemainingMs}. */
export function timerRemaining(t, nowMs) {
    if (!t)
        return 0;
    if (isNum(t.pausedRemainingMs))
        return Math.max(0, t.pausedRemainingMs);
    if (!isNum(t.endsAtMs) || t.endsAtMs <= 0)
        return 0;
    return Math.max(0, t.endsAtMs - nowMs);
}

export const timerPaused = t => !!t && isNum(t.pausedRemainingMs);

export function timerText(t, nowMs) {
    return formatDuration(timerRemaining(t, nowMs), {ceil: true});
}

// ---------------------------------------------------------------- music

const mmss = secs => {
    const s = Math.max(0, Math.floor(secs));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** {posUs, lengthUs, fraction, elapsed:'1:24', remaining:'-2:51'} from the music shape at nowMs. */
export function musicTimes(m, nowMs) {
    const len = m && isNum(m.lengthUs) && m.lengthUs > 0 ? m.lengthUs : 0;
    let pos = m && isNum(m.positionUs) ? m.positionUs : 0;
    if (m && m.status === 'Playing' && isNum(m.positionAtMs) && isNum(nowMs))
        pos += Math.max(0, nowMs - m.positionAtMs) * 1000;
    pos = len ? clamp(pos, 0, len) : Math.max(0, pos);
    const elapsedS = Math.floor(pos / 1e6);
    const remS = len ? Math.max(0, Math.round(len / 1e6) - elapsedS) : 0;
    return {posUs: pos, lengthUs: len, fraction: len ? pos / len : 0, elapsed: mmss(elapsedS),
        remaining: len ? `-${mmss(remS)}` : '--:--'};
}

// ---------------------------------------------------------------- colours

export function safeHex(c) {
    return typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c) ? c.toLowerCase() : null;
}

/** Mix a #rrggbb colour with white by `amount` (0..1). */
export function lighten(hex, amount) {
    const h = safeHex(hex);
    if (!h)
        return null;
    const a = clamp(amount, 0, 1);
    const ch = i => {
        const v = parseInt(h.slice(1 + 2 * i, 3 + 2 * i), 16);
        return Math.round(v + (255 - v) * a).toString(16).padStart(2, '0');
    };
    return `#${ch(0)}${ch(1)}${ch(2)}`;
}

/** [r, g, b, a] in 0..1 from '#rrggbb'. */
export function rgba(hex, alpha = 1) {
    const h = safeHex(hex) ?? '#ffffff';
    return [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255, alpha];
}

// Waveform without a tint: the mock's pink gradient (#ff9cc0 -> #ff4f8b -> #c74bff), as top/bottom.
export const WAVE_DEFAULT = Object.freeze({top: '#ff9cc0', bottom: '#ff4f8b'});

/** Waveform bar colours from the art tint: a lighter top and the tint at the bottom. */
export function waveColours(tint) {
    const t = safeHex(tint);
    if (!t)
        return WAVE_DEFAULT;
    return {top: lighten(t, 0.35), bottom: t};
}

export const USAGE_RED_AT = 80;
export const usageColour = p => (isNum(p) && p >= USAGE_RED_AT ? '#ff453a' : '#d97757');

// ---------------------------------------------------------------- art

/**
 * Cover-art URI for a Gio.FileIcon, the way the shell's own media player shows MPRIS art (St loads it
 * asynchronously): file:///, http:// or https://, bounded, without whitespace or control characters. Else null.
 */
export function safeArtUri(url) {
    if (typeof url !== 'string' || url.length > 2048 || !/^(file:\/\/\/|https?:\/\/[^/])/i.test(url))
        return null;
    if (/[\s"\\<>]/.test(url) || CONTROL_ONE.test(url))
        return null;
    return url;
}

// ---------------------------------------------------------------- per-kind text

export function hudGlyph(d) {
    if (!d)
        return 'speaker';
    const name = String(d.iconName ?? '');
    if (d.kind === 'brightness')
        return 'sun';
    if (d.kind === 'volume')
        return /muted/.test(name) || d.level === 0 ? 'speaker-muted' : 'speaker';
    return null;
}

export function usageAlertText(a) {
    const week = a && a.window === 'week';
    const p = Math.round(clamp(isNum(a?.percent) ? a.percent : 0, 0, 100));
    return {
        app: 'Claude usage',
        title: `${week ? 'Weekly' : '5-hour'} limit at ${p}%`,
        body: p >= 95 ? `Almost used up · ${week ? 'week' : '5 h'} window` : `${week ? 'Week' : '5 h'} window · ${100 - p}% left`,
    };
}

export function claudeNeedsText(n) {
    const project = clean(n?.project, 60);
    const message = clean(n?.message, 160);
    return {app: 'Claude Code', title: 'Claude needs you', body: [project, message].filter(Boolean).join(' · ')};
}

export function claudeSummary(c) {
    const n = isNum(c?.running) ? Math.max(0, Math.round(c.running)) : 0;
    return n === 1 ? '1 session running' : n ? `${n} sessions running` : 'No sessions running';
}

/** Ring label '42%' or '--'. */
export const pct = p => (isNum(p) ? `${Math.round(clamp(p, 0, 100))}%` : '--');

/** 'in 2h 10m' from an absolute reset time. */
export function resetsIn(atMs, nowMs) {
    if (!isNum(atMs) || !isNum(nowMs) || atMs <= nowMs)
        return '';
    const m = Math.round((atMs - nowMs) / 60000);
    if (m < 60)
        return `resets in ${m}m`;
    const h = Math.floor(m / 60);
    if (h < 48)
        return `resets in ${h}h ${m % 60}m`;
    return `resets in ${Math.round(h / 24)}d`;
}

export function downloadText(d) {
    return formatBytes(isNum(d?.bytes) ? d.bytes : 0);
}

/** Trailing wing for the download pill: the mock's 90 holds '38%'; longer byte text widens it. */
export function downloadTrail(text) {
    const base = WINGS.download.trail;
    const extra = estimateTextWidth(text, 22) - estimateTextWidth('38%', 22);
    return Math.round(clamp(base + Math.max(0, extra), base, WING_MAX));
}

// ---------------------------------------------------------------- animation curves (mock keyframes)

/** CSS cubic-bezier(x1, y1, x2, y2) as a function of t in 0..1. */
export function cubicBezier(x1, y1, x2, y2) {
    const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
    const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
    const sx = t => ((ax * t + bx) * t + cx) * t;
    const sy = t => ((ay * t + by) * t + cy) * t;
    const dx = t => (3 * ax * t + 2 * bx) * t + cx;
    return x => {
        if (x <= 0)
            return 0;
        if (x >= 1)
            return 1;
        let t = x;
        for (let i = 0; i < 8; i++) {
            const e = sx(t) - x;
            if (Math.abs(e) < 1e-6)
                return sy(t);
            const d = dx(t);
            if (Math.abs(d) < 1e-6)
                break;
            t -= e / d;
        }
        let lo = 0, hi = 1;
        t = x;
        for (let i = 0; i < 30; i++) {
            if (sx(t) < x)
                lo = t;
            else
                hi = t;
            t = (lo + hi) / 2;
        }
        return sy(t);
    };
}

export const EASE_IN_OUT = cubicBezier(0.42, 0, 0.58, 1);
export const PING_EASE = cubicBezier(0.2, 0.6, 0.3, 1);

// Keyframes as [offset, value]; eased per segment.
function keyframes(frames, p, ease) {
    for (let i = 1; i < frames.length; i++) {
        const [o1, v1] = frames[i];
        const [o0, v0] = frames[i - 1];
        if (p <= o1) {
            const u = o1 > o0 ? (p - o0) / (o1 - o0) : 1;
            return v0 + (v1 - v0) * ease(u);
        }
    }
    return frames[frames.length - 1][1];
}

// .wave i: keyframes wv {0 .22, 40% 1, 70% .5, 100% .82}, ease-in-out, alternate, durations and negative delays
// from the mock's wave() builder.
export const WAVE_FRAMES = Object.freeze([[0, 0.22], [0.4, 1], [0.7, 0.5], [1, 0.82]]);
export const WAVE_BARS = Object.freeze([0.62, 0.47, 0.71, 0.53, 0.66].map((d, i) => ({durMs: d * 1000, delayMs: -i * 170})));

/** scaleY of wave bar i at ms since the animation started. */
export function waveScale(i, ms) {
    const bar = WAVE_BARS[i % WAVE_BARS.length];
    const t = Math.max(0, ms - bar.delayMs);
    const iter = Math.floor(t / bar.durMs);
    let p = (t - iter * bar.durMs) / bar.durMs;
    if (iter % 2 === 1)
        p = 1 - p;
    return keyframes(WAVE_FRAMES, p, EASE_IN_OUT);
}

// .pulse: breathe 1.6 s (1 -> .86 -> 1, ease-in-out) and a ping ring (scale 1 -> 2.7, opacity .6 -> 0).
export const PULSE_MS = 1600;
export function pulseState(ms) {
    const p = (Math.max(0, ms) % PULSE_MS) / PULSE_MS;
    const scale = keyframes([[0, 1], [0.5, 0.86], [1, 1]], p, EASE_IN_OUT);
    const e = PING_EASE(p);
    return {scale, pingScale: 1 + 1.7 * e, pingOpacity: 0.6 * (1 - e)};
}

/** Start angle (radians, 0 = 12 o'clock) of the spinning download arc. */
export function spinAngle(ms) {
    return ((Math.max(0, ms) % DL_RING.periodMs) / DL_RING.periodMs) * 2 * Math.PI;
}
