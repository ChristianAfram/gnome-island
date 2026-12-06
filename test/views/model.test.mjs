// Pure VIEWS modules: calendar model, text/time helpers, animation curves, metrics.
import test from 'node:test';
import assert from 'node:assert/strict';

import {monthGrid, daysInMonth, isLeapYear, weekdayOf} from '../../extension/views/calendar-model.js';
import * as M from '../../extension/views/model.js';
import {ccAreas, CC, WINGS} from '../../extension/views/metrics.js';

test('calendar: December 2026 starts on a Tuesday (Monday-first, as the mock)', () => {
    const g = monthGrid({year: 2026, month: 11, today: 6, weekStart: 1});
    assert.equal(weekdayOf(2026, 11, 1), 2);
    assert.equal(g.offset, 1);
    assert.equal(g.title, 'December 2026');
    assert.deepEqual(g.weekdays, ['M', 'T', 'W', 'T', 'F', 'S', 'S']);
    const days = g.cells.filter(c => c.day);
    assert.equal(days.length, 31);
    assert.deepEqual([days[0].col, days[0].row], [1, 0]);
    assert.equal(g.rows, 5);
    const sixth = days[5];
    assert.equal(sixth.today, true);
    assert.equal(sixth.weekend, true);          // 6 Dec 2026 is a Sunday
    assert.equal(sixth.col, 6);
    assert.equal(days.filter(c => c.today).length, 1);
    // weekend columns are 5 and 6 with Monday first (mock: col >= 5)
    assert.ok(days.every(c => c.weekend === (c.col >= 5)));
});

test('calendar: Sunday-first locale moves the columns and keeps Sat/Sun weekend', () => {
    const g = monthGrid({year: 2026, month: 11, weekStart: 0});
    assert.equal(g.offset, 2);
    assert.deepEqual(g.weekdays, ['S', 'M', 'T', 'W', 'T', 'F', 'S']);
    const days = g.cells.filter(c => c.day);
    assert.ok(days.every(c => c.weekend === (c.col === 0 || c.col === 6)));
    const sat = monthGrid({year: 2026, month: 11, weekStart: 6});
    assert.equal(sat.offset, 3);
    assert.equal(sat.weekdays[0], 'S');
});

test('calendar: leap years and month lengths', () => {
    assert.equal(isLeapYear(2024), true);
    assert.equal(isLeapYear(2026), false);
    assert.equal(isLeapYear(2000), true);
    assert.equal(isLeapYear(2100), false);
    assert.equal(daysInMonth(2024, 1), 29);
    assert.equal(daysInMonth(2026, 1), 28);
    assert.equal(daysInMonth(2100, 1), 28);
    assert.equal(daysInMonth(2000, 1), 29);
    assert.equal(monthGrid({year: 2028, month: 1}).cells.filter(c => c.day).length, 29);
    // February 2027 starts on a Monday and fits four rows exactly
    const feb = monthGrid({year: 2027, month: 1, weekStart: 1});
    assert.equal(feb.offset, 0);
    assert.equal(feb.rows, 4);
    // a six-row month: August 2026 (starts Saturday, 31 days)
    assert.equal(monthGrid({year: 2026, month: 7, weekStart: 1}).rows, 6);
});

test('calendar: weekdayOf agrees with Date for many dates', () => {
    for (let y = 1990; y <= 2040; y += 3) {
        for (let m = 0; m < 12; m++)
            assert.equal(weekdayOf(y, m, 17), new Date(y, m, 17).getDay(), `${y}-${m}`);
    }
});

test('calendar: localized names and bad input', () => {
    const de = monthGrid({year: 2026, month: 11, weekStart: 1,
        monthNames: ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'],
        weekdayLetters: ['S', 'M', 'D', 'M', 'D', 'F', 'S']});
    assert.equal(de.title, 'Dezember 2026');
    assert.deepEqual(de.weekdays, ['M', 'D', 'M', 'D', 'F', 'S', 'S']);
    const bad = monthGrid({year: 'x', month: 99, weekStart: 12, monthNames: [1]});
    assert.equal(bad.title.endsWith('2026'), true);
    assert.equal(bad.weekdays[0], 'M');
});

test('clean: control and separator characters become spaces, long text is cut', () => {
    const sep = String.fromCharCode(0x2028) + String.fromCharCode(0x2029) + String.fromCharCode(0x85);
    assert.equal(M.clean(`a${sep}b\nc\td`), 'a b c d');
    assert.equal(M.clean(null), '');
    assert.equal(M.clean(42), '42');
    const long = M.clean('x'.repeat(500), 10);
    assert.equal(long.length, 10);
    assert.ok(long.endsWith('…'));
});

test('time helpers: timer, music, relative time', () => {
    assert.equal(M.timerText({endsAtMs: 10_000 + 754_000, pausedRemainingMs: null}, 10_000), '12:34');
    assert.equal(M.timerText({endsAtMs: 0, pausedRemainingMs: 61_500}, 0), '1:02');
    assert.equal(M.timerPaused({pausedRemainingMs: 5}), true);
    assert.equal(M.timerText({endsAtMs: 5}, 10), '0:00');
    assert.equal(M.timerText(null, 0), '0:00');
    const m = {status: 'Playing', lengthUs: 255e6, positionUs: 84e6, positionAtMs: 1000};
    assert.deepEqual([M.musicTimes(m, 1000).elapsed, M.musicTimes(m, 1000).remaining], ['1:24', '-2:51']);
    assert.equal(M.musicTimes(m, 3000).elapsed, '1:26');
    assert.equal(M.musicTimes({...m, status: 'Paused'}, 9000).elapsed, '1:24');
    assert.equal(M.musicTimes({...m, positionUs: 999e6}, 1000).fraction, 1);
    assert.equal(M.musicTimes({}, 0).remaining, '--:--');
    assert.equal(M.relTime(0, 30_000), 'now');
    assert.equal(M.relTime(0, 5 * 60_000), '5m ago');
    assert.equal(M.relTime(0, 3 * 3600_000), '3h ago');
    assert.equal(M.resetsIn(0 + 130 * 60_000, 0), 'resets in 2h 10m');
    assert.equal(M.resetsIn(null, 0), '');
});

test('colours and art', () => {
    assert.equal(M.safeHex('#AABBCC'), '#aabbcc');
    assert.equal(M.safeHex('red'), null);
    assert.equal(M.lighten('#000000', 0.5), '#808080');
    assert.deepEqual(M.waveColours(null), M.WAVE_DEFAULT);
    assert.deepEqual(M.waveColours('#204080'), {top: M.lighten('#204080', 0.35), bottom: '#204080'});
    assert.equal(M.usageColour(79.9), '#d97757');
    assert.equal(M.usageColour(80), '#ff453a');
    assert.equal(M.safeArtUri('file:///home/u/.cache/art/abc.jpg'), 'file:///home/u/.cache/art/abc.jpg');
    assert.equal(M.safeArtUri('https://i.scdn.co/image/ab67'), 'https://i.scdn.co/image/ab67');
    for (const bad of ['ftp://x/y.jpg', 'file:///a"b', 'file:///a b', 'file:///a\\b', 'data:x', 'https:///x', 'file://host/x',
        'x'.repeat(3000), null, 5])
        assert.equal(M.safeArtUri(bad), null, String(bad));
    assert.equal(M.safeArtUri(`file:///a${String.fromCharCode(0x2028)}b`), null);
});

test('per-kind text', () => {
    assert.equal(M.hudGlyph({kind: 'brightness'}), 'sun');
    assert.equal(M.hudGlyph({kind: 'volume', iconName: 'audio-volume-muted-symbolic', level: 0.3}), 'speaker-muted');
    assert.equal(M.hudGlyph({kind: 'volume', iconName: 'audio-volume-high-symbolic', level: 0.3}), 'speaker');
    assert.equal(M.hudGlyph({kind: 'other'}), null);
    assert.deepEqual(M.usageAlertText({window: 'week', percent: 95}).title, 'Weekly limit at 95%');
    assert.deepEqual(M.usageAlertText({window: '5h', percent: 81.4}).title, '5-hour limit at 81%');
    assert.equal(M.claudeNeedsText({project: 'island', message: 'permission'}).body, 'island · permission');
    assert.equal(M.claudeSummary({running: 2}), '2 sessions running');
    assert.equal(M.claudeSummary({running: 1}), '1 session running');
    assert.equal(M.pct(null), '--');
    assert.equal(M.pct(42.4), '42%');
});

test('download wing grows with the byte text, within the limit', () => {
    assert.equal(M.downloadTrail('38%'), WINGS.download.trail);
    const t = M.downloadTrail('123.4 MB');
    assert.ok(t > WINGS.download.trail && t <= 160, String(t));
    assert.equal(M.downloadTrail('x'.repeat(80)), 160);
});

test('animation curves match the mock keyframes', () => {
    const ease = M.cubicBezier(0.42, 0, 0.58, 1);
    assert.equal(ease(0), 0);
    assert.equal(ease(1), 1);
    assert.ok(Math.abs(ease(0.5) - 0.5) < 1e-6);
    // bar 0: duration 620, delay 0 -> starts at .22, reaches 1 at 40 %
    assert.ok(Math.abs(M.waveScale(0, 0) - 0.22) < 1e-9);
    assert.ok(Math.abs(M.waveScale(0, 248) - 1) < 1e-6);
    assert.ok(Math.abs(M.waveScale(0, 434) - 0.5) < 1e-6);
    assert.ok(Math.abs(M.waveScale(0, 620) - 0.82) < 1e-6);
    // alternate: the second iteration runs backwards
    assert.ok(Math.abs(M.waveScale(0, 620 + 186) - 0.5) < 1e-6);
    // bar 1 starts 170 ms into its loop (negative delay)
    assert.ok(Math.abs(M.waveScale(1, 0) - M.waveScale(1, 2 * 470)) < 1e-9);
    assert.ok(Math.abs(M.waveScale(1, 0) - 0.9859) < 1e-3);    // 170 ms into its 470 ms loop
    for (let ms = 0; ms < 3000; ms += 37) {
        for (let i = 0; i < 5; i++) {
            const s = M.waveScale(i, ms);
            assert.ok(s >= 0.2 && s <= 1.0001, `${i} ${ms} ${s}`);
        }
    }
    const p0 = M.pulseState(0);
    assert.deepEqual([p0.scale, p0.pingScale, Math.round(p0.pingOpacity * 100)], [1, 1, 60]);
    assert.ok(Math.abs(M.pulseState(800).scale - 0.86) < 1e-6);
    assert.ok(M.pulseState(1599).pingScale > 2.6);
    assert.ok(M.pulseState(1599).pingOpacity < 0.02);
    assert.equal(M.spinAngle(0), 0);
    assert.ok(Math.abs(M.spinAngle(250) - Math.PI / 2) < 1e-9);
});

test('control centre grid matches the mock (557 x 290, padding 30, 150 60 60 197 / 150 70, gap 10)', () => {
    const a = ccAreas();
    assert.deepEqual(a.conn, {x: 30, y: 30, w: 150, h: 150});
    assert.deepEqual(a.bri, {x: 190, y: 30, w: 60, h: 150});
    assert.deepEqual(a.vol, {x: 260, y: 30, w: 60, h: 150});
    assert.deepEqual(a.cal, {x: 330, y: 30, w: 197, h: 230});
    assert.deepEqual(a.power, {x: 30, y: 190, w: 150, h: 70});
    assert.deepEqual(a.ws, {x: 190, y: 190, w: 130, h: 70});
    assert.equal(a.cal.x + a.cal.w + CC.pad, CC.w);
    assert.equal(a.power.y + a.power.h + CC.pad, CC.h);
});
