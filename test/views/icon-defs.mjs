// The island's glyphs, ported 1:1 from docs/mock.html (ICO, claude(), the 24 grid) with colours baked in,
// because St renders SVG files through librsvg and has no currentColor. `node test/views/gen-icons.mjs`
// writes them to extension/views/icons/; icons.test.mjs checks the files match.

const WHITE = '#ffffff';
const DIM = '#ebebf5';          // rgba(235,235,245,.6) -> colour + opacity .6
const ORANGE = '#ff9f0a';
const CORAL = '#d97757';
const DARK = '#2c2c2e';         // .vs.lit svg

const svg = (inner, colour, opacity = 1) => {
    const body = inner.replace(/currentColor/g, colour);
    const g = opacity < 1 ? `<g opacity="${opacity}">${body}</g>` : body;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${colour}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${g}</svg>\n`;
};

// Inner markup exactly as in the mock's ICO table.
const ICO = {
    wifi: '<path d="M2.6 9.2a13.6 13.6 0 0 1 18.8 0M5.7 12.5a9.2 9.2 0 0 1 12.6 0M8.8 15.8a4.8 4.8 0 0 1 6.4 0" stroke-width="2.3"/><circle cx="12" cy="19.2" r="1.7" fill="currentColor" stroke="none"/>',
    bt: '<path d="M6.8 7.4 17 16.6l-5 4.4V3l5 4.4L6.8 16.6" stroke-width="2.1"/>',
    plane: '<path d="M21 15.6v-1.9l-7.6-4.8V3.8a1.4 1.4 0 0 0-2.8 0v5.1L3 13.7v1.9l7.6-2.4v5l-2 1.5V21l3.4-1 3.4 1v-1.3l-2-1.5v-5z" fill="currentColor" stroke="none"/>',
    moon: '<path d="M20 14.6A8.2 8.2 0 0 1 9.4 4 8.4 8.4 0 1 0 20 14.6z" fill="currentColor" stroke="none"/>',
    power: '<path d="M12 3.2v8.3" stroke-width="2.2"/><path d="M7.2 6.3a7.4 7.4 0 1 0 9.6 0" stroke-width="2.2"/>',
    lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.4" fill="currentColor" stroke="none"/><path d="M8.2 10.5V8a3.8 3.8 0 0 1 7.6 0v2.5" stroke-width="2.2"/>',
    suspend: '<path d="M14.5 3.6A8.6 8.6 0 1 0 20.4 15a7 7 0 0 1-5.9-11.4z" stroke-width="2.1"/><path d="M15.5 8.2h4l-4 4.6h4" stroke-width="1.8"/>',
    sun: '<circle cx="12" cy="12" r="4.2" fill="currentColor" stroke="none"/><path d="M12 2.6v2M12 19.4v2M2.6 12h2M19.4 12h2M5.4 5.4l1.4 1.4M17.2 17.2l1.4 1.4M5.4 18.6l1.4-1.4M17.2 6.8l1.4-1.4" stroke-width="2"/>',
    speaker: '<path d="M3.6 9.2h3.6L12 5.2v13.6l-4.8-4H3.6a.8.8 0 0 1-.8-.8V10a.8.8 0 0 1 .8-.8z" fill="currentColor" stroke="none"/><path d="M15.6 9a4.4 4.4 0 0 1 0 6M18.4 6.4a8 8 0 0 1 0 11.2" stroke-width="2"/>',
    // Not in the mock: the speaker body with a cross where the waves were (muted volume HUD).
    'speaker-muted': '<path d="M3.6 9.2h3.6L12 5.2v13.6l-4.8-4H3.6a.8.8 0 0 1-.8-.8V10a.8.8 0 0 1 .8-.8z" fill="currentColor" stroke="none"/><path d="M15.4 9.4l5.2 5.2M20.6 9.4l-5.2 5.2" stroke-width="2"/>',
    play: '<path d="M7.5 4.9v14.2a1.1 1.1 0 0 0 1.7.94l11.3-7.1a1.1 1.1 0 0 0 0-1.88L9.2 3.96a1.1 1.1 0 0 0-1.7.94z" fill="currentColor" stroke="none"/>',
    pause: '<rect x="5.6" y="4.4" width="4.6" height="15.2" rx="1.3" fill="currentColor" stroke="none"/><rect x="13.8" y="4.4" width="4.6" height="15.2" rx="1.3" fill="currentColor" stroke="none"/>',
    next: '<path d="M3 6.6v10.8a.8.8 0 0 0 1.25.66L11.6 13a1.2 1.2 0 0 0 0-2L4.25 5.94A.8.8 0 0 0 3 6.6zM12.2 6.6v10.8a.8.8 0 0 0 1.25.66L20.8 13a1.2 1.2 0 0 0 0-2l-7.35-5.06a.8.8 0 0 0-1.25.66z" fill="currentColor" stroke="none"/>',
    prev: '<path d="M21 6.6v10.8a.8.8 0 0 1-1.25.66L12.4 13a1.2 1.2 0 0 1 0-2l7.35-5.06A.8.8 0 0 1 21 6.6zM11.8 6.6v10.8a.8.8 0 0 1-1.25.66L3.2 13a1.2 1.2 0 0 1 0-2l7.35-5.06a.8.8 0 0 1 1.25.66z" fill="currentColor" stroke="none"/>',
    air: '<path d="M6.5 17H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-1.5" stroke-width="1.9"/><path d="M12 14.2l5 6.3H7z" fill="currentColor" stroke="none"/>',
    timer: '<circle cx="12" cy="13.4" r="7.6" stroke-width="2.2"/><path d="M12 13.4V9.2M9.8 2.8h4.4M18.4 6.4l1.4-1.4" stroke-width="2.2"/>',
    x: '<path d="M7 7l10 10M17 7 7 17" stroke-width="2.4"/>',
    msg: '<path d="M12 4.2c-5.1 0-9.2 3.3-9.2 7.4 0 2.4 1.4 4.5 3.6 5.8-.2 1.3-.9 2.5-2 3.3 2-.1 3.8-.9 5-2 .8.2 1.7.3 2.6.3 5.1 0 9.2-3.3 9.2-7.4S17.1 4.2 12 4.2z" fill="currentColor" stroke="none"/>',
    // Not in the mock: the control centre's "more" affordance (opens the stock Quick Settings).
    more: '<circle cx="5.5" cy="12" r="1.9" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.9" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.9" fill="currentColor" stroke="none"/>',
};

// claude(size, color) from the mock: twelve rays around the centre.
function claudeInner() {
    const L = [10, 8.2, 9.6, 7.8, 10.2, 8.5, 9.3, 8, 10, 8.7, 9.5, 8.3];
    let p = '';
    for (let i = 0; i < L.length; i++) {
        const a = (i / L.length) * Math.PI * 2 - Math.PI / 2 + 0.12;
        p += `M${(12 + Math.cos(a) * 1.6).toFixed(2)} ${(12 + Math.sin(a) * 1.6).toFixed(2)}L${(12 + Math.cos(a) * L[i]).toFixed(2)} ${(12 + Math.sin(a) * L[i]).toFixed(2)}`;
    }
    return `<path d="${p}" stroke-width="2.5"/>`;
}

export const ICONS = {};
for (const name of ['wifi', 'bt', 'plane', 'moon', 'power', 'lock', 'suspend', 'sun', 'speaker', 'speaker-muted',
    'play', 'pause', 'next', 'prev', 'x', 'msg', 'more'])
    ICONS[name] = svg(ICO[name], WHITE);
for (const name of ['sun', 'speaker', 'speaker-muted'])
    ICONS[`${name}-dark`] = svg(ICO[name], DARK);
ICONS['air-dim'] = svg(ICO.air, DIM, 0.6);
for (const name of ['timer', 'pause', 'play'])
    ICONS[`${name}-orange`] = svg(ICO[name], ORANGE);
ICONS['claude-coral'] = svg(claudeInner(), CORAL);
ICONS['claude-orange'] = svg(claudeInner(), ORANGE);
