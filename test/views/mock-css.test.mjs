// Numbers check: the VIEWS stylesheet section and views/metrics.js against the approved mock's CSS
// (docs/mock.html). em letter-spacing is converted to px with the rule's font size.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import * as MX from '../../extension/views/metrics.js';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const mockCss = fs.readFileSync(path.join(root, 'docs/mock.html'), 'utf8').match(/<style>([\s\S]*?)<\/style>/)[1];
const sheet = fs.readFileSync(path.join(root, 'extension/stylesheet.css'), 'utf8');
const views = sheet.slice(sheet.indexOf('/* VIEWS BEGIN */'), sheet.indexOf('/* VIEWS END */'));

function parse(css) {
    const rules = new Map();
    const clean = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@[a-z-]+[^{]*\{(?:[^{}]*\{[^}]*\})*[^}]*\}/g, '');
    for (const m of clean.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
        const decls = {};
        for (const d of m[2].split(';')) {
            const i = d.indexOf(':');
            if (i > 0)
                decls[d.slice(0, i).trim()] = d.slice(i + 1).trim();
        }
        for (const sel of m[1].split(',').map(s => s.trim().replace(/\s+/g, ' ')).filter(Boolean))
            rules.set(sel, {...rules.get(sel) ?? {}, ...decls});
    }
    return rules;
}

const mock = parse(mockCss);
const ours = parse(views);
const vars = mock.get(':root');
const val = v => String(v ?? '').replace(/var\((--[a-z0-9]+)\)/g, (_m, n) => vars[n]);
const norm = v => val(v).toLowerCase().replace(/\s+/g, '').replace(/([(,])\./g, '$10.')
    .replace(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/, '#$1$1$2$2$3$3');
const px = v => Number(String(val(v)).replace(/px$/, ''));

function mockGet(sel, prop) {
    const r = mock.get(sel);
    assert.ok(r, `mock rule ${sel}`);
    assert.ok(prop in r, `mock ${sel} { ${prop} }`);
    return r[prop];
}

function oursGet(sel, prop) {
    const r = ours.get(sel);
    assert.ok(r, `our rule ${sel}`);
    assert.ok(prop in r, `our ${sel} { ${prop} }`);
    return r[prop];
}

// [mock selector, our selector, properties compared as-is]
const SAME = [
    ['.clock', '.island-clock', ['font-size', 'font-weight']],
    ['.cmp .LT', '.island-pill-text', ['font-size', 'font-weight']],
    ['.cmp .RT.num', '.island-pill-num', ['font-size']],
    ['.cal-h', '.island-cal-head', ['font-size', 'font-weight', 'color']],
    ['.cal-g .wd', '.island-cal-wd', ['font-size', 'font-weight', 'color']],
    ['.cal-g .dy', '.island-cal-day', ['font-size', 'font-weight']],
    ['.cal-g .we', '.island-cal-weekend', ['color']],
    ['.tile', '.island-cc-tile', ['border-radius']],
    ['.wsd b', '.island-ws-dot', ['border-radius']],
    ['.ws .lb', '.island-ws-label', ['font-size', 'color']],
    ['.mx-meta .t', '.island-mx-title', ['font-size', 'font-weight']],
    ['.mx-meta .s', '.island-mx-artist', ['font-size', 'color']],
    ['.mx-seek', '.island-mx-time', ['font-size', 'font-weight', 'color']],
    ['.nt-top', '.island-card-app', ['font-size', 'font-weight', 'color']],
    ['.nt-t', '.island-card-title', ['font-size', 'font-weight']],
    ['.nt-x', '.island-card-body', ['font-size', 'color']],
    ['.appicon', '.island-appicon', ['border-radius']],
    ['.tx .lbl', '.island-tx-label', ['font-size', 'font-weight', 'color']],
    ['.tx .big', '.island-tx-big', ['font-size', 'font-weight', 'color']],
    ['.wave i', '.island-wave-bar', ['border-radius']],
];

test('fonts, colours and radii in the stylesheet equal the mock', () => {
    for (const [m, o, props] of SAME) {
        for (const p of props)
            assert.equal(norm(oursGet(o, p)), norm(mockGet(m, p)), `${o} ${p} vs mock ${m}`);
    }
});

test('backgrounds equal the mock', () => {
    const pairs = [
        ['.tile', 'background', '.island-cc-tile', 'background-color'],
        ['.cbtn', 'background', '.island-cc-btn', 'background-color'],
        ['.cbtn.on', 'background', '.island-cc-btn.island-on', 'background-color'],
        ['.rbtn', 'background', '.island-cc-round', 'background-color'],
        ['.rbtn:hover', 'background', '.island-cc-round:hover', 'background-color'],
        ['.wsd b', 'background', '.island-ws-dot', 'background-color'],
        ['.wsd b.cur', 'background', '.island-ws-dot.island-ws-cur', 'background-color'],
        ['.cal-g .td span', 'background', '.island-cal-today', 'background-color'],
        ['.rb.pz', 'background', '.island-tx-pause', 'background-color'],
        ['.rb.cx', 'background', '.island-tx-cancel', 'background-color'],
        ['.cb:hover', 'background', '.island-mx-btn:hover', 'background-color'],
        ['.pulse', 'background', '.island-pulse', 'background-color'],
        ['.dots .d-rec', 'background', '.island-dot-screencast', 'background-color'],
        ['.dots .d-mic', 'background', '.island-dot-mic', 'background-color'],
        ['.dots .d-cam', 'background', '.island-dot-camera', 'background-color'],
    ];
    for (const [m, mp, o, op] of pairs)
        assert.equal(norm(oursGet(o, op)), norm(mockGet(m, mp)), `${o} vs mock ${m}`);
});

test('letter-spacing: mock em x font size = our px', () => {
    const pairs = [['.clock', '.island-clock'], ['.cmp .LT', '.island-pill-text'], ['.cal-h', '.island-cal-head'],
        ['.mx-meta .t', '.island-mx-title'], ['.nt-t', '.island-card-title']];
    for (const [m, o] of pairs) {
        const em = Number(mockGet(m, 'letter-spacing').replace(/em$/, ''));
        const size = px(mockGet(m, 'font-size'));
        assert.ok(Math.abs(px(oursGet(o, 'letter-spacing')) - em * size) < 1e-6, `${o} letter-spacing`);
    }
});

// St applies letter-spacing as (int)(value + 0.5) px (libst _st_set_text_from_style: -1.2px became 0 and the big timer
// digits came out about 7 px wider than the mock). So the timer's value is chosen by what St applies, not as written.
const stApplied = v => Math.trunc(px(v) + 0.5);

test('big timer digits: tabular figures, and the letter-spacing St really applies matches the mock width', () => {
    assert.match(mockGet('.num', 'font-feature-settings'), /"tnum"/);
    assert.match(oursGet('.island-tx-big', 'font-feature-settings'), /"tnum"/);
    assert.match(oursGet('.island-pill-num', 'font-feature-settings'), /"tnum"/);
    assert.ok(/\bnum\b/.test(fs.readFileSync(path.join(root, 'docs/mock.html'), 'utf8').match(/class="big num"/)?.[0] ?? ''), 'mock .big is a .num');
    const mockPx = Number(mockGet('.tx .big', 'letter-spacing').replace(/em$/, '')) * px(mockGet('.tx .big', 'font-size'));
    const applied = stApplied(oursGet('.island-tx-big', 'letter-spacing'));
    assert.ok(applied < 0, 'St must really apply a negative spacing (an untruncated -1.2px became 0)');
    assert.ok(mockPx < 0);
    // Measured in a real headless gnome-shell 51.1 (2026-12-06), ink width of the expanded timer's "12:31" against the
    // mock still (153 px): applied -2 px gave 150 px, applied -1 px gives 154 px. The gjs/PangoCairo advance model
    // (172 + 4 x applied) had picked -2, so the real render wins.
    assert.equal(applied, -1, 'St must apply -1 px (real shell: within 1 px of the mock)');
    for (const k of ['font-size', 'font-weight'])
        assert.equal(norm(oursGet('.island-tx-big', k)), norm(mockGet('.tx .big', k)));
});

test('round shapes: our radius = half the mock size', () => {
    assert.equal(px(oursGet('.island-cc-btn', 'border-radius')), px(mockGet('.cbtn', 'width')) / 2);
    assert.equal(px(oursGet('.island-cc-round', 'border-radius')), px(mockGet('.rbtn', 'width')) / 2);
    assert.equal(px(oursGet('.island-mx-btn', 'border-radius')), px(mockGet('.cb', 'width')) / 2);
    assert.equal(px(oursGet('.island-tx-btn', 'border-radius')), px(mockGet('.rb', 'width')) / 2);
    assert.equal(px(oursGet('.island-pulse', 'border-radius')), px(mockGet('.pulse', 'width')) / 2);
    assert.equal(px(oursGet('.island-cal-today', 'border-radius')), px(mockGet('.cal-g .td span', 'width')) / 2);
    assert.equal(px(oursGet('.island-dot', 'border-radius')), px(mockGet('.dots i', 'width')) / 2);
});

test('layout numbers in metrics.js equal the mock', () => {
    const m = (s, p) => px(mockGet(s, p));
    assert.equal(MX.ICON_BOX, m('.cmp .L', 'width'));
    assert.equal(MX.ICON_INSET, m('.cmp .L', 'left'));
    assert.equal(MX.ICON_INSET, m('.cmp .L', 'top'));
    assert.equal(MX.TEXT_INSET, m('.cmp .LT', 'left'));
    assert.deepEqual([MX.HBAR.left, MX.HBAR.top, MX.HBAR.h], [m('.hbar', 'left'), m('.hbar', 'top'), m('.hbar', 'height')]);
    assert.equal(MX.HBAR.right, Number(/calc\((\d+)px/.exec(mockGet('.hbar', 'right'))[1]));
    assert.deepEqual([MX.RINGS.top, MX.RINGS.gap], [m('.rings', 'top'), m('.rings', 'gap')]);
    assert.equal(MX.RINGS.right, Number(/calc\((\d+)px/.exec(mockGet('.rings', 'right'))[1]));
    assert.equal(MX.RINGS.stroke, m('.ring circle', 'stroke-width'));
    assert.deepEqual([MX.WAVE.box, MX.WAVE.barW, MX.WAVE.barH, MX.WAVE.gap],
        [m('.wave', 'width'), m('.wave i', 'width'), m('.wave i', 'height'), m('.wave', 'gap')]);
    assert.equal(MX.GLYPH.pulse, m('.pulse', 'width'));
    assert.deepEqual([MX.DOTS.size, MX.DOTS.gap], [m('.dots i', 'width'), m('.dots', 'gap')]);
    // control centre
    assert.equal(MX.CC.w, m('.cc', 'width'));
    assert.equal(MX.CC.h, m('.cc', 'height'));
    assert.equal(MX.CC.pad, m('.cc', 'padding'));
    assert.equal(MX.CC.gap, m('.cc', 'gap'));
    assert.deepEqual(MX.CC.cols, mockGet('.cc', 'grid-template-columns').split(' ').map(px));
    assert.deepEqual(MX.CC.rows, mockGet('.cc', 'grid-template-rows').split(' ').map(px));
    assert.equal(MX.CC.conn.btn, m('.cbtn', 'width'));
    assert.equal(MX.CC.conn.gap, m('.conn', 'gap'));
    assert.equal(MX.CC.conn.icon, m('.cbtn svg', 'width'));
    assert.equal(MX.CC.slider.icon, m('.vs svg', 'width'));
    assert.equal(MX.CC.slider.iconBottom, m('.vs svg', 'bottom'));
    assert.equal(MX.CC.cal.headH, m('.cal-h', 'height'));
    assert.equal(MX.CC.cal.headGap, m('.cal-g', 'margin-top'));
    assert.equal(MX.CC.cal.wdH, m('.cal-g .wd', 'height'));
    assert.equal(MX.CC.cal.dayH, m('.cal-g .dy', 'height'));
    assert.equal(MX.CC.cal.today, m('.cal-g .td span', 'width'));
    assert.equal(MX.CC.cal.padX, Number(mockGet('.cal', 'padding').split(' ')[1].replace('px', '')));
    assert.equal(MX.CC.cal.headPadL, m('.cal-h', 'padding-left'));
    assert.deepEqual([MX.CC.power.btn, MX.CC.power.gap, MX.CC.power.icon], [m('.rbtn', 'width'), m('.pw', 'gap'), m('.rbtn svg', 'width')]);
    assert.deepEqual([MX.CC.ws.dot, MX.CC.ws.cur, MX.CC.ws.gap, MX.CC.ws.rowH, MX.CC.ws.rowGap],
        [m('.wsd b', 'width'), m('.wsd b.cur', 'width'), m('.wsd', 'gap'), m('.wsd', 'height'), m('.ws', 'gap')]);
    // music expanded
    assert.equal(mockGet('.mx', 'padding'), `${MX.MUSIC_X.padTop}px ${MX.MUSIC_X.padX}px ${MX.MUSIC_X.padBottom}px`);
    assert.equal(MX.MUSIC_X.topH, m('.mx-top', 'height'));
    assert.equal(MX.MUSIC_X.artGap, m('.mx-top', 'gap'));
    assert.equal(MX.MUSIC_X.seekSpan, m('.mx-seek span', 'width'));
    assert.equal(MX.MUSIC_X.seekGap, m('.mx-seek', 'gap'));
    assert.equal(MX.MUSIC_X.seekBarH, m('.sbar', 'height'));
    assert.deepEqual([MX.MUSIC_X.ctlH, MX.MUSIC_X.btnGap, MX.MUSIC_X.btn], [m('.mx-ctl', 'height'), m('.mx-ctl', 'gap'), m('.cb', 'width')]);
    assert.deepEqual([MX.MUSIC_X.icon, MX.MUSIC_X.bigIcon, MX.MUSIC_X.sideIcon],
        [m('.cb svg', 'width'), m('.cb.big svg', 'width'), m('.cb.side svg', 'width')]);
    // cards
    assert.equal(mockGet('.nt', 'padding'), `0 ${MX.NOTE.padX}px`);
    assert.deepEqual([MX.NOTE.icon, MX.NOTE.iconRadius, MX.NOTE.gap], [m('.appicon', 'width'), m('.appicon', 'border-radius'), m('.nt', 'gap')]);
    assert.deepEqual([MX.NOTE.topH, MX.NOTE.titleGap, MX.NOTE.titleH, MX.NOTE.bodyGap, MX.NOTE.bodyLineH],
        [m('.nt-top', 'height'), m('.nt-t', 'margin-top'), m('.nt-t', 'line-height'), m('.nt-x', 'margin-top'), m('.nt-x', 'line-height')]);
    assert.deepEqual([MX.TIMER_X.btn, MX.TIMER_X.icon, MX.TIMER_X.gap, MX.TIMER_X.lblH, MX.TIMER_X.bigH],
        [m('.rb', 'width'), m('.rb svg', 'width'), m('.tx .btns', 'gap'), m('.tx .lbl', 'line-height'), m('.tx .big', 'line-height')]);
});
