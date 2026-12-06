// Every layout number of the content views, ported from the approved mock (docs/mock.html CSS).
// Pure: no gi://, no resource:// imports. Colours, fonts and radii live in stylesheet.css (VIEWS section).
// Comments name the mock rule each number comes from.

// Compact pill (.cmp): 56 tall; icon boxes 32x32 at 12 from the ends (.L/.R); text 22 from the ends (.LT/.RT).
export const PILL_H = 56;
export const ICON_BOX = 32;
export const ICON_INSET = 12;
export const TEXT_INSET = 22;

// Wings beyond the 190 px idle pill (mock DEFS, L / R).
export const WINGS = Object.freeze({
    music: {lead: 82, trail: 82},
    hud: {lead: 82, trail: 82},
    'claude-needs': {lead: 82, trail: 120},
    claude: {lead: 82, trail: 82},
    timer: {lead: 82, trail: 90},
    download: {lead: 82, trail: 90},
    charging: {lead: 116, trail: 112},
});
export const WING_MAX = 160;

// Detached minimal bubble (mock BUB_W).
export const BUBBLE_W = 60;

// Expanded / drop cards (all 557 wide).
export const CARD_W = 557;
export const CARD_H = Object.freeze({
    notification: 150, 'usage-alert': 150, 'timer-done': 150, 'claude-needs': 150,
    music: 240, timer: 150, claude: 150, download: 150, charging: 150, hud: 150,
    'control-centre': 290,
});
export const GREETING = Object.freeze({w: 240, h: 56});

// Glyph sizes (mock CONTENT builders).
export const GLYPH = Object.freeze({speaker: 26, sun: 27, timer: 27, claude: 26, art: 32, artRadius: 8,
    bubbleArt: 30, pulse: 12, ring: 26, dlRing: 32});

// HUD bar (.hbar): left 62, right 28, top 25, 6 tall.
export const HBAR = Object.freeze({left: 62, right: 28, top: 25, h: 6});

// Usage rings (.rings): right 14, top 15, gap 8; ring 26, r 10, stroke 3.4.
export const RINGS = Object.freeze({right: 14, top: 15, gap: 8, size: 26, r: 10, stroke: 3.4});
// Download ring (dlRing): 32, r 12.5, stroke 3.
export const DL_RING = Object.freeze({size: 32, r: 12.5, stroke: 3, arc: 0.28, periodMs: 1000});

// Waveform (.wave): 32 box, 5 bars 3.5 x 24, radius 2, gap 3.
export const WAVE = Object.freeze({box: 32, barW: 3.5, barH: 24, gap: 3});
// Charging battery (battery()): 34 x 18.
export const BATTERY = Object.freeze({w: 34, h: 18});

// Notification card (.nt): padding 0 30, icon 56, gap 16; text rows 18 / +3 / 24 / +1 / 2 x 21.
export const NOTE = Object.freeze({padX: 30, icon: 56, iconRadius: 13, gap: 16, topH: 18, titleGap: 3, titleH: 24,
    bodyGap: 1, bodyLineH: 21, bodyLines: 2, glyph: 32});

// Music expanded (.mx): padding 32 30 24, top row 72 (art 72 r14, gap 16), seek row (spans 40, gap 12),
// controls row 44 (buttons 44, gap 48, icons 30 / 36).
export const MUSIC_X = Object.freeze({padTop: 32, padX: 30, padBottom: 24, topH: 72, art: 72, artRadius: 14, artGap: 16,
    seekSpan: 40, seekGap: 12, seekBarH: 6, seekRowH: 16, ctlH: 44, btn: 44, btnGap: 48, icon: 30, bigIcon: 36,
    sideIcon: 24, sideOffset: -10});

// Timer expanded (.tx): padding 0 30; buttons 64 (icons 26), gap 14; label 16/20 line; big 60/64 line.
export const TIMER_X = Object.freeze({padX: 30, btn: 64, icon: 26, gap: 14, lblH: 20, bigH: 64});

// Control centre (.cc): 557 x 290, padding 30, columns 150 60 60 197, rows 150 70, gap 10.
export const CC = Object.freeze({w: 557, h: 290, pad: 30, cols: [150, 60, 60, 197], rows: [150, 70], gap: 10,
    tileRadius: 22,
    conn: {btn: 56, gap: 12, icon: 25},
    slider: {icon: 24, iconBottom: 16, litAt: 44},
    cal: {padX: 12, headH: 20, headPadL: 4, headGap: 6, wdH: 18, dayH: 27, today: 23},
    power: {btn: 36, gap: 12, icon: 18},
    ws: {dot: 8, cur: 24, gap: 8, rowH: 12, rowGap: 9, labelH: 15}});

// Press-shrink of buttons (:active transform scale): .cbtn .92, .rbtn .9, .cb .88, .rb .9.
export const PRESS = Object.freeze({cbtn: 0.92, rbtn: 0.9, cb: 0.88, rb: 0.9});

// Privacy dots (.dots): 9 px, gap 5; order left to right: screencast, mic, camera.
export const DOTS = Object.freeze({size: 9, gap: 5});

// Grid cell rectangles of the control centre: {x, y, w, h} per area (a..f of the mock's grid).
export function ccAreas() {
    const {pad, cols, rows, gap} = CC;
    const x = [pad];
    for (let i = 1; i < cols.length; i++)
        x.push(x[i - 1] + cols[i - 1] + gap);
    const y = [pad, pad + rows[0] + gap];
    return {
        conn: {x: x[0], y: y[0], w: cols[0], h: rows[0]},
        bri: {x: x[1], y: y[0], w: cols[1], h: rows[0]},
        vol: {x: x[2], y: y[0], w: cols[2], h: rows[0]},
        cal: {x: x[3], y: y[0], w: cols[3], h: rows[0] + gap + rows[1]},
        power: {x: x[0], y: y[1], w: cols[0], h: rows[1]},
        ws: {x: x[1], y: y[1], w: cols[1] + gap + cols[2], h: rows[1]},
    };
}
