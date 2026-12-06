// Every VIEWS view in the fake shell: construction per mode, every data shape the sources emit,
// preferredSize through geometry.sizeFor against the mock's numbers, actions, animations and cleanup.
import test from 'node:test';
import assert from 'node:assert/strict';

import {world, resetWorld, runFrames, byClass, findAll} from './fakes/world.mjs';
import St from './fakes/gi-St.mjs';
import {createView, VIEW_KINDS} from '../../extension/views/index.js';
import {sizeFor} from '../../extension/lib/geometry.js';
import {validateActivity} from '../../extension/lib/view-model.js';

const now = () => Date.now();

// Data shapes exactly as the sources emit them (extension/sources/*.js), plus edge cases.
const SAMPLES = {
    idle: [{hour: 15, minute: 42, format: '12h'}, {hour: 15, minute: 42, format: '24h'}, {hour: 0, minute: 5}],
    greeting: [{text: 'hey Chris'}, {text: ''}, {text: 'x'.repeat(500)}],
    music: [
        {player: 'Spotify', title: 'Only You', artist: 'Intense', artUrl: 'file:///tmp/art/only-you.jpg', status: 'Playing',
            canNext: true, canPrev: true, canSeek: true, lengthUs: 255e6, positionUs: 84e6, positionAtMs: now(), tint: '#c13dd8'},
        {player: 'Firefox', title: '', artist: '', artUrl: 'https://i.example/x.jpg', status: 'Paused', canNext: false,
            canPrev: false, canSeek: false, lengthUs: 0, positionUs: 0, positionAtMs: now(), tint: null},
        {player: 'mpv', title: 'a'.repeat(300), artist: `b${String.fromCharCode(0x2028)}c`, artUrl: 'file:///x");evil', status: 'Playing',
            canNext: true, canPrev: true, canSeek: true, lengthUs: 1e6, positionUs: 5e6, positionAtMs: now() - 9e3, tint: 'not-a-colour'},
    ],
    hud: [
        {kind: 'volume', iconName: 'audio-volume-medium-symbolic', level: 0.56, maxLevel: 1, label: ''},
        {kind: 'brightness', iconName: 'display-brightness-symbolic', level: 0.72, maxLevel: 1, label: ''},
        {kind: 'volume', iconName: 'audio-volume-muted-symbolic', level: 0, maxLevel: 1.5, label: 'Speakers'},
        {kind: 'other', iconName: 'input-keyboard-symbolic', level: 1, maxLevel: 1, label: 'Caps Lock'},
    ],
    notification: [
        {id: 1, appName: 'Messages', title: 'Sam', body: 'Pushed the new hero shots to the shared folder. The arch one is unreal — want to look before the call at four?',
            gicon: null, urgency: 1, ref: {}},
        {id: 2, appName: 'Files', title: '', body: '', gicon: {to_string: () => 'org.gnome.Nautilus'}, urgency: 2, ref: {}},
    ],
    'usage-alert': [{window: '5h', percent: 85}, {window: 'week', percent: 95}],
    'timer-done': [{id: 't1', label: 'tea'}, {id: 't2', label: ''}],
    privacy: [{camera: true, mic: false, screencast: false}, {camera: true, mic: true, screencast: true}, {camera: false, mic: true, screencast: false}],
    charging: [{percent: 64, state: 'charging'}, {percent: 100, state: 'fully-charged'}, {percent: 3, state: 'pending-charge'}],
    'claude-needs': [{sessionId: 's1', message: 'permission', project: 'island', pid: 1234, sinceMs: now()},
        {sessionId: 's2', message: '', project: '', pid: 1, sinceMs: now() - 600_000}],
    claude: [{running: 2, usage5h: 42, usageWeek: 63, resetAt5h: now() + 7_800_000, resetAtWeek: now() + 3 * 86_400_000},
        {running: 1, usage5h: 85, usageWeek: null, resetAt5h: null, resetAtWeek: null},
        {running: 0, usage5h: null, usageWeek: null, resetAt5h: null, resetAtWeek: null}],
    timer: [{id: 't1', label: 'tea', endsAtMs: now() + 754_000, pausedRemainingMs: null, totalMs: 900_000},
        {id: 't2', label: '', endsAtMs: 0, pausedRemainingMs: 61_000, totalMs: 120_000}],
    download: [{name: 'fedora.iso', bytes: 123_456_789, rate: 1_200_000, active: 1},
        {name: 'a.part', bytes: 512, rate: 0, active: 3}],
    'control-centre': [
        {hour: 15, minute: 42, format: '12h', cc: {wifi: {available: true, on: true, ssid: 'home'}, bt: {available: true, on: false},
            airplane: {available: false, on: false}, dnd: false, volume: 0.56, muted: false, brightness: 0.72, workspaces: {count: 4, active: 1}}},
        {hour: 15, minute: 42, format: '12h', cc: {wifi: {available: false, on: false, ssid: null}, bt: {available: false, on: false},
            dnd: true, volume: null, muted: true, brightness: null, workspaces: {count: 12, active: 9}}},
        {hour: 15, minute: 42, format: '24h', cc: null},
        {hour: 15, minute: 42, format: '12h', cc: {wifi: {available: true, on: true, ssid: 'home'}, bt: {available: true, on: true},
            airplane: {available: true, on: true}, dnd: true, volume: 0.56, muted: false, brightness: 0.72,
            workspaces: {count: 4, active: 1}}},
    ],
};
SAMPLES.clock = SAMPLES.idle;

// Modes CORE asks for per kind (docs/CONTRACT.md "Core wiring (as built)").
const ACTIVITY_MODES = ['compact', 'bubble', 'expanded'];
const MODES = {
    idle: ['compact'], clock: ['compact'], greeting: ['drop'], 'control-centre': ['expanded'],
    notification: ['drop'], 'usage-alert': ['drop'], 'timer-done': ['drop'], privacy: ['overlay'],
    hud: ACTIVITY_MODES, music: ACTIVITY_MODES, claude: ACTIVITY_MODES, timer: ACTIVITY_MODES,
    download: ACTIVITY_MODES, charging: ACTIVITY_MODES, 'claude-needs': [...ACTIVITY_MODES, 'drop'],
};

function makeActions() {
    const calls = [];
    return {calls, run: (name, ...args) => calls.push([name, ...args])};
}

const ev = ({x = 0, y = 0, button = 1, dir = 0} = {}) => ({get_button: () => button, get_coords: () => [x, y],
    get_scroll_direction: () => dir});

function build(kind, mode, actions = makeActions()) {
    const v = createView(kind, {settings: null, actions, mode});
    assert.ok(v, `${kind} ${mode}`);
    assert.ok(v.actor instanceof St.Widget);
    return v;
}

function leftovers() {
    return {actors: world.actors.size, timelines: world.timelines.size, timers: world.timers.size,
        connections: world.connections.size};
}

test('createView covers every kind in the contract; unknown kinds give null', () => {
    for (const k of ['idle', 'control-centre', 'music', 'hud', 'timer', 'download', 'charging', 'claude', 'claude-needs',
        'notification', 'usage-alert', 'timer-done', 'greeting', 'privacy'])
        assert.ok(VIEW_KINDS.includes(k), k);
    assert.equal(createView('nope', {mode: 'compact'}), null);
    assert.equal(createView('__proto__', {mode: 'compact'}), null);
});

test('every view builds, takes every sample (raw and validated) and null, and leaves nothing behind', () => {
    for (const [kind, modes] of Object.entries(MODES)) {
        for (const mode of modes) {
            resetWorld();
            const before = leftovers();
            const v = build(kind, mode);
            for (const d of SAMPLES[kind]) {
                v.update(d);
                v.setVisibleProgress(0.5);
                v.tick?.(now());
                runFrames(100);
                const validated = validateActivity(kind, d);
                if (validated)
                    v.update(validated);
            }
            v.update(null);
            v.setVisibleProgress(1);
            runFrames(50);
            for (const a of findAll(v.actor, a => a instanceof St.DrawingArea))
                a.paintNow();
            for (const l of findAll(v.actor, a => a.isLabel)) {
                assert.equal(l.clutter_text.use_markup, false);
                assert.ok(l.text.length <= 320, `${kind} label too long`);
            }
            v.setVisibleProgress(0);
            v.destroy();
            v.destroy();   // twice is harmless
            assert.deepEqual(leftovers(), before, `${kind} ${mode} left something`);
        }
    }
});

test('preferredSize through geometry.sizeFor gives the mock sizes', () => {
    const size = (kind, mode, coreMode = mode) => {
        const v = build(kind, mode);
        v.update(SAMPLES[kind]?.[0] ?? null);
        const s = sizeFor(coreMode, kind, v.preferredSize(mode));
        v.destroy();
        return s;
    };
    // compact: 190 + lead + trail (mock DEFS)
    assert.equal(size('idle', 'compact', 'idle').w, 190);
    assert.deepEqual(['music', 'hud', 'claude'].map(k => size(k, 'compact').w), [354, 354, 354]);
    assert.equal(size('claude-needs', 'compact').w, 392);
    assert.equal(size('timer', 'compact').w, 362);
    assert.equal(size('charging', 'compact').w, 418);
    const charging = size('charging', 'compact');
    assert.deepEqual([charging.lead, charging.trail], [116, 112]);
    assert.ok(size('download', 'compact').trail > 90);       // '123.5 MB' is wider than '38%'
    for (const k of ['music', 'claude', 'timer', 'download', 'charging', 'claude-needs'])
        assert.deepEqual([size(k, 'bubble').w, size(k, 'bubble').h], [60, 56], k);
    // cards: 557 wide; heights from the mock
    assert.deepEqual([size('control-centre', 'expanded').w, size('control-centre', 'expanded').h], [557, 290]);
    assert.equal(size('music', 'expanded').h, 240);
    assert.equal(size('timer', 'expanded').h, 150);
    for (const k of ['notification', 'usage-alert', 'timer-done', 'claude-needs'])
        assert.deepEqual([size(k, 'drop').w, size(k, 'drop').h], [557, 150], k);
    assert.deepEqual([size('greeting', 'drop').w, size('greeting', 'drop').h], [240, 56]);
    for (const s of [size('control-centre', 'expanded'), size('music', 'expanded')])
        assert.equal(s.r, 67);
});

test('clock: 12 h and 24 h text', () => {
    const v = build('idle', 'compact');
    v.update(SAMPLES.idle[0]);
    assert.equal(byClass(v.actor, 'island-clock')[0].text, '3:42');
    v.update(SAMPLES.idle[1]);
    assert.equal(byClass(v.actor, 'island-clock')[0].text, '15:42');
    v.update({hour: 0, minute: 5, format: '12h'});
    assert.equal(byClass(v.actor, 'island-clock')[0].text, '12:05');
    v.destroy();
});

test('music: compact waveform runs only while visible and playing; expanded controls call actions', () => {
    resetWorld();
    const a = makeActions();
    const v = build('music', 'compact', a);
    v.update(SAMPLES.music[0]);
    const bars = byClass(v.actor, 'island-wave-bar');
    assert.equal(bars.length, 5);
    assert.ok(bars[0].style.includes('background-gradient-start') && bars[0].style.includes('#c13dd8'));
    const art = byClass(v.actor, 'island-art-icon')[0];
    assert.equal(art.visible, true);
    assert.equal(art.gicon.file.get_path(), '/tmp/art/only-you.jpg');
    assert.equal(art.icon_size, 32);
    const mask = byClass(v.actor, 'island-art-mask')[0].paintNow();
    assert.ok(mask.some(o => o[0] === 'setFillRule' && o[1] === 1));
    assert.equal(world.timelines.size, 1);
    const tl = [...world.timelines][0];
    assert.equal(tl.is_playing(), false);           // hidden: nothing runs
    v.setVisibleProgress(1);
    assert.equal(tl.is_playing(), true);
    const s0 = bars.map(b => b.scale_y).join();
    runFrames(200);
    assert.notEqual(bars.map(b => b.scale_y).join(), s0);
    v.setVisibleProgress(0);
    assert.equal(tl.is_playing(), false);
    v.setVisibleProgress(1);
    v.update({...SAMPLES.music[0], status: 'Paused'});
    assert.equal(tl.is_playing(), true, 'pause: the bars ease down to rest first (no freeze-cut)');
    runFrames(400);
    assert.equal(tl.is_playing(), false);
    assert.ok(bars.every(b => Math.abs(b.scale_y - 0.35) < 1e-9), 'bars at rest');
    v.update(SAMPLES.music[2]);                     // unsafe art url and bad tint
    assert.equal(art.visible, false);
    assert.ok(bars[0].style.includes('#ff9cc0'));
    v.destroy();

    const x = build('music', 'expanded', a);
    x.update(SAMPLES.music[0]);
    const labels = findAll(x.actor, l => l.isLabel).map(l => l.text);
    assert.ok(labels.includes('Only You') && labels.includes('Intense'));
    assert.ok(labels.includes('1:24') && labels.includes('-2:51'));
    const buttons = findAll(x.actor, b => b instanceof St.Button);
    assert.equal(buttons.length, 4);
    for (const b of buttons)
        b.click();
    assert.deepEqual(a.calls.map(c => c[0]), ['media.playPause', 'media.prev', 'media.next', 'cc.moreSettings']);
    a.calls.length = 0;
    const artX = byClass(x.actor, 'island-art-box')[0];
    artX.emit('button-press-event', ev());
    artX.emit('button-release-event', ev());
    assert.deepEqual(a.calls, [['media.raise']]);
    a.calls.length = 0;
    const hit = byClass(x.actor, 'island-mx-seek-hit')[0];
    hit.emit('button-press-event', ev({x: hit.x + hit.width / 2, y: hit.y + 5}));
    hit.emit('button-release-event', ev({x: hit.x + hit.width / 2, y: hit.y + 5}));
    assert.deepEqual(a.calls, [['media.seek', 127_500_000]]);
    // prev / next disabled when the player cannot
    x.update(SAMPLES.music[1]);
    const [, prev, next] = findAll(x.actor, b => b instanceof St.Button);
    assert.equal(prev.reactive, false);
    assert.equal(next.opacity < 255, true);
    // expanded geometry (mock .mx): art 72 at (30, 32); controls 44 at y 172; play centred
    assert.deepEqual([artX.x, artX.y, artX.width], [30, 32, 72]);
    const play = buttons[0];
    assert.deepEqual([play.x, play.y, play.width], [Math.round(557 / 2 - 22), 172, 44]);
    assert.equal(buttons[1].x, play.x - 48 - 44);
    x.destroy();
});

test('hud: glyph per kind, bar eases to the level in 320 ms and stops', () => {
    resetWorld();
    const v = build('hud', 'compact');
    v.setVisibleProgress(1);
    v.update(SAMPLES.hud[0]);
    const icon = findAll(v.actor, a => a instanceof St.Icon)[0];
    assert.equal(icon._glyphName, 'speaker');
    assert.equal(icon.icon_size, 26);
    const tl = [...world.timelines][0];
    assert.equal(tl.is_playing(), true);
    runFrames(160);
    assert.ok(v.shownLevel > 0.3 && v.shownLevel < 0.56);
    runFrames(200);
    assert.equal(v.shownLevel, 0.56);
    assert.equal(tl.is_playing(), false);
    v.update(SAMPLES.hud[1]);
    assert.equal(icon._glyphName, 'sun');
    assert.equal(icon.icon_size, 27);
    v.update(SAMPLES.hud[3]);
    assert.equal(icon.icon_name, 'input-keyboard-symbolic');
    v.setVisibleProgress(0);
    assert.equal(v.shownLevel, v.level);
    const track = byClass(v.actor, 'island-hud-track')[0];
    assert.deepEqual([track.margin_left, track.margin_right, track.margin_top, track.height], [62, 28, 25, 6]);
    v.destroy();
});

test('cards: notification, usage alert, timer done, claude needs you', () => {
    const texts = v => findAll(v.actor, l => l.isLabel).map(l => l.text);
    const n = build('notification', 'drop');
    n.update(SAMPLES.notification[0]);
    assert.ok(texts(n).includes('Messages') && texts(n).includes('Sam') && texts(n).includes('now'));
    const tile = byClass(n.actor, 'island-appicon')[0];
    assert.deepEqual([tile.x, tile.y, tile.width, tile.height], [30, 47, 56, 56]);
    assert.ok(tile.classes.has('island-appicon-msg'));
    n.update(SAMPLES.notification[1]);
    assert.ok(tile.classes.has('island-appicon-app'));
    const body = byClass(n.actor, 'island-card-body')[0];
    assert.equal(body.clutter_text.line_wrap, true);
    assert.equal(body.clutter_text.ellipsize, 3);
    assert.match(body.style, /^max-height: 40px;margin: [\d.]+px 0px 0px 0px;$/, 'max-height kept, margins as inline CSS (St 51 resets margin_*)');
    n.destroy();

    const u = build('usage-alert', 'drop');
    u.update(SAMPLES['usage-alert'][1]);
    assert.ok(texts(u).includes('Weekly limit at 95%'));
    assert.ok(byClass(u.actor, 'island-card-app')[0].classes.has('island-red'));
    u.destroy();

    const t = build('timer-done', 'drop');
    t.update(SAMPLES['timer-done'][0]);
    assert.ok(texts(t).includes('Timer done') && texts(t).includes('tea'));
    t.destroy();

    const c = build('claude-needs', 'drop');
    c.update(SAMPLES['claude-needs'][0]);
    assert.ok(texts(c).includes('Claude needs you') && texts(c).includes('island · permission'));
    c.update(SAMPLES['claude-needs'][1]);
    assert.ok(texts(c).includes('10m ago'));
    c.destroy();
});

test('claude: needs-you pulse animates while visible; rings red from 80 %', () => {
    resetWorld();
    const p = build('claude-needs', 'compact');
    p.update(SAMPLES['claude-needs'][0]);
    p.setVisibleProgress(1);
    const dot = byClass(p.actor, 'island-pulse').find(a => !a.classes.has('island-pulse-ping'));
    runFrames(800);
    assert.ok(dot.scale_x < 0.95);
    assert.ok(findAll(p.actor, l => l.isLabel).some(l => l.text === 'needs you' && l.classes.has('island-orange')));
    p.setVisibleProgress(0);
    assert.equal([...world.timelines][0].is_playing(), false);
    p.destroy();

    const r = build('claude', 'compact');
    r.update(SAMPLES.claude[1]);
    assert.deepEqual(r.usage, [85, null]);
    const rings = findAll(r.actor, a => a instanceof St.DrawingArea);
    assert.equal(rings.length, 2);
    const red = rings[0].paintNow().filter(o => o[0] === 'setSourceRGBA');
    assert.deepEqual(red.at(-1).slice(1, 3), [1, 0x45 / 255]);
    const track = rings[1].paintNow().filter(o => o[0] === 'arc');
    assert.equal(track.length, 1);                  // null: track only
    r.update(SAMPLES.claude[0]);
    const coral = rings[0].paintNow().filter(o => o[0] === 'setSourceRGBA');
    assert.equal(coral.at(-1)[1], 0xd9 / 255);
    const box = byClass(r.actor, 'island-rings')[0];
    assert.deepEqual([box.margin_right, box.margin_top], [14, 15]);
    r.destroy();

    const x = build('claude', 'expanded');
    x.update(SAMPLES.claude[0]);
    const t = findAll(x.actor, l => l.isLabel).map(l => l.text);
    assert.ok(t.includes('2 sessions running') && t.includes('42%') && t.includes('63%'));
    assert.ok(t.some(s => s.startsWith('5 h window resets in 2h')));
    x.destroy();
});

test('timer: countdown ticks, pause/resume/cancel actions, expanded layout', () => {
    const a = makeActions();
    const v = build('timer', 'compact', a);
    v.update({...SAMPLES.timer[0], endsAtMs: 10_000 + 754_000});
    v.tick(10_000);
    const t = byClass(v.actor, 'island-pill-num')[0];
    assert.equal(t.text, '12:34');
    v.tick(11_000);
    assert.equal(t.text, '12:33');
    assert.equal(t.margin_right, 22);
    v.destroy();

    const x = build('timer', 'expanded', a);
    x.update(SAMPLES.timer[0]);
    const [pause, cancel] = findAll(x.actor, b => b instanceof St.Button);
    assert.deepEqual([pause.x, pause.y, pause.width, cancel.x], [30, 43, 64, 108]);
    assert.equal(pause._icon._glyphName, 'pause-orange');
    pause.click();
    cancel.click();
    x.update(SAMPLES.timer[1]);
    assert.equal(pause._icon._glyphName, 'play-orange');
    pause.click();
    assert.deepEqual(a.calls, [['timer.pause', 't1'], ['timer.cancel', 't1'], ['timer.resume', 't2']]);
    assert.ok(findAll(x.actor, l => l.isLabel).some(l => l.text === '1:01'));
    assert.ok(findAll(x.actor, l => l.isLabel).some(l => l.text === 'tea' || l.text === 'Timer'));
    x.destroy();
});

test('download: ring spins while active and visible; bytes text', () => {
    resetWorld();
    const v = build('download', 'compact');
    v.update(SAMPLES.download[0]);
    v.setVisibleProgress(1);
    const ring = findAll(v.actor, a => a instanceof St.DrawingArea)[0];
    const r0 = ring.repaints;
    runFrames(100);
    assert.ok(ring.repaints > r0);
    assert.equal(byClass(v.actor, 'island-pill-num')[0].text, '123.5 MB');
    v.update({...SAMPLES.download[0], active: 0});
    assert.equal([...world.timelines][0].is_playing(), false);
    v.destroy();
    const x = build('download', 'expanded');
    x.update(SAMPLES.download[1]);
    const t = findAll(x.actor, l => l.isLabel).map(l => l.text);
    assert.ok(t.includes('a.part (+2)') && t.includes('512 B'));
    x.destroy();
});

test('charging: text and battery fill', () => {
    const v = build('charging', 'compact');
    v.update(SAMPLES.charging[0]);
    const t = findAll(v.actor, l => l.isLabel).map(l => l.text);
    assert.deepEqual(t, ['Charging', '64%']);
    const ops = findAll(v.actor, a => a instanceof St.DrawingArea)[0].paintNow();
    const fill = ops.filter(o => o[0] === 'arc').length;
    assert.ok(fill >= 12);                            // outline, nub, fill (4 arcs each)
    v.destroy();
});

test('privacy: dots in order red, orange, green from x 0 in CORE\'s dots-wide box (mock .dots flex, gap 5)', () => {
    const v = build('privacy', 'overlay');
    v.update({camera: true, mic: true, screencast: true});
    const vis = ['screencast', 'mic', 'camera'].map(k => byClass(v.actor, `island-dot-${k}`)[0]);
    assert.deepEqual(vis.map(d => d.x), [0, 14, 28]);
    assert.ok(vis.every(d => d.visible && d.width === 9 && d.y === 0));
    assert.deepEqual(v.preferredSize('overlay'), {w: 37, h: 9});
    v.update({camera: true, mic: false, screencast: false});
    assert.deepEqual(vis.map(d => d.visible), [false, false, true]);
    assert.equal(vis[2].x, 0);
    v.update({camera: true, mic: true, screencast: false});
    assert.deepEqual([vis[1].x, vis[2].x], [0, 14]);
    v.destroy();
});

test('control centre: tiles, toggles, sliders, calendar, workspaces, more', () => {
    resetWorld();
    const a = makeActions();
    const v = build('control-centre', 'expanded', a);
    v.update(SAMPLES['control-centre'][0]);
    const tiles = byClass(v.actor, 'island-cc-tile');
    assert.deepEqual(tiles.map(t => [t.x, t.y, t.width, t.height]),
        [[30, 30, 150, 150], [330, 30, 197, 230], [30, 190, 150, 70], [190, 190, 130, 70]]);
    const conn = byClass(v.actor, 'island-cc-btn').filter(b => b.visible);
    assert.deepEqual(conn.map(b => [b.x, b.y, b.width]), [[13, 13, 56], [81, 13, 56], [13, 81, 56], [81, 81, 56]]);
    assert.deepEqual(conn.map(b => b._icon._glyphName ?? b._icon.gicon.file.path.split('/').pop()),
        ['wifi.svg', 'bt.svg', 'moon.svg', 'more.svg']);
    assert.deepEqual(conn.map(b => b.classes.has('island-on')), [true, false, false, false]);
    for (const b of conn)
        b.click();
    assert.deepEqual(a.calls.map(c => c[0]), ['cc.wifiToggle', 'cc.btToggle', 'cc.dndToggle', 'cc.moreSettings']);
    a.calls.length = 0;

    // sliders: brightness 0.72 (icon dark: 0.72 * 150 > 44), volume 0.56
    assert.deepEqual(v.sliderValues, {bri: 0.72, vol: 0.56});
    const sliders = byClass(v.actor, 'island-cc-slider');
    assert.deepEqual(sliders.map(s => [s.x, s.y, s.width, s.height]), [[190, 30, 60, 150], [260, 30, 60, 150]]);
    const vol = sliders[1];
    const icon = findAll(vol, x => x instanceof St.Icon)[0];
    assert.equal(icon._glyphName, 'speaker-dark');
    assert.deepEqual([icon.x, icon.y], [18, 150 - 16 - 24]);
    vol.emit('button-press-event', ev({x: vol.x + 10, y: vol.y + 75}));
    vol.emit('motion-event', ev({x: vol.x + 10, y: vol.y + 120}));
    vol.emit('button-release-event', ev({x: vol.x + 10, y: vol.y + 135}));
    assert.deepEqual(a.calls[0], ['cc.setVolume', 0.5]);
    assert.equal(a.calls.at(-1)[0], 'cc.setVolume');
    assert.ok(Math.abs(a.calls.at(-1)[1] - 0.1) < 1e-9);
    assert.equal(icon._glyphName, 'speaker');          // 0.1 * 150 < 44: white glyph on the dark tile
    a.calls.length = 0;
    // incoming state right after a local change does not jump the slider back
    v.update(SAMPLES['control-centre'][0]);
    assert.ok(Math.abs(v.sliderValues.vol - 0.1) < 1e-9);
    vol.emit('scroll-event', ev({dir: 0}));
    assert.ok(Math.abs(a.calls[0][1] - 0.15) < 1e-9);
    vol.emit('scroll-event', {...ev({dir: 4}), get_scroll_delta: () => [0, 1]});
    assert.ok(Math.abs(a.calls[1][1] - 0.10) < 1e-9);
    a.calls.length = 0;

    // workspaces: 4 dots, current second (24 wide), label
    const dots = byClass(v.actor, 'island-ws-dot');
    assert.deepEqual(dots.map(d => d.width), [8, 24, 8, 8]);
    assert.ok(findAll(v.actor, l => l.isLabel).some(l => l.text === 'Workspace 2'));
    dots[3].emit('button-press-event', ev());
    dots[3].emit('button-release-event', ev());
    assert.deepEqual(a.calls, [['cc.workspace', 3]]);
    a.calls.length = 0;

    // power tile
    const round = byClass(v.actor, 'island-cc-round');
    assert.deepEqual(round.map(b => [b.x, b.y, b.width]), [[9, 17, 36], [57, 17, 36], [105, 17, 36]]);
    for (const b of round)
        b.click();
    assert.deepEqual(a.calls.map(c => c[0]), ['cc.lock', 'cc.suspend', 'cc.powerOff']);

    // no brightness: the volume slider spans both columns; unavailable wifi is dimmed and inert
    v.update(SAMPLES['control-centre'][1]);
    assert.equal(sliders[0].visible, false);
    assert.deepEqual([vol.x, vol.width], [190, 130]);
    assert.equal(conn[0].reactive, false);
    assert.equal(dots.length, 4);
    assert.equal(byClass(v.actor, 'island-ws-dot').length, 7);   // capped
    assert.ok(findAll(v.actor, l => l.isLabel).some(l => l.text === 'Workspace 10'));
    v.update(SAMPLES['control-centre'][2]);
    v.destroy();
});

test('control centre: airplane tile as in the mock (plane, wifi, bt, moon), no more button; gone again without rfkill', () => {
    resetWorld();
    const a = makeActions();
    const v = build('control-centre', 'expanded', a);
    v.update(SAMPLES['control-centre'][3]);
    const name = b => b._icon._glyphName ?? b._icon.gicon.file.path.split('/').pop();
    let conn = byClass(v.actor, 'island-cc-btn').filter(b => b.visible);
    assert.deepEqual(conn.map(name), ['plane.svg', 'wifi.svg', 'bt.svg', 'moon.svg']);
    assert.deepEqual(conn.map(b => [b.x, b.y]), [[13, 13], [81, 13], [13, 81], [81, 81]]);
    assert.deepEqual(conn.map(b => b.classes.has('island-on')), [true, true, true, true]);
    assert.equal(findAll(v.actor, x => x.visible !== false && /more/.test(x.style_class ?? '')).length, 0, 'no more button anywhere');
    conn[0].click();
    assert.deepEqual(a.calls.map(c => c[0]), ['cc.airplaneToggle']);
    v.update(SAMPLES['control-centre'][0]);       // airplane {available:false}: the more button returns to slot 4
    conn = byClass(v.actor, 'island-cc-btn').filter(b => b.visible);
    assert.deepEqual(conn.map(name), ['wifi.svg', 'bt.svg', 'moon.svg', 'more.svg']);
    v.destroy();
});

test('control centre calendar: December 2026, Monday and Sunday first, today circle', () => {
    for (const [weekStart, firstCol] of [[1, 1], [0, 2]]) {
        resetWorld();
        world.weekStart = weekStart;
        const v = build('control-centre', 'expanded');
        v.update(SAMPLES['control-centre'][0]);
        v._calKey = null;
        v._renderCalendar(new Date(2026, 11, 6));
        assert.equal(v.calendar.offset, firstCol);
        const head = byClass(v.actor, 'island-cal-head')[0];
        assert.equal(head.text, 'DECEMBER 2026');
        const cells = byClass(v.actor, 'island-cal-cell');
        assert.equal(cells.length, 7 + 31);
        const day1 = cells.find(c => c.get_first_child()?.text === '1');
        const cw = 173 / 7;
        assert.equal(day1.x, Math.round(12 + firstCol * cw));
        // 5 rows: block 20 + 6 + 18 + 5 x 27 = 179, centred in 230
        const top = (230 - 179) / 2;
        assert.equal(day1.y, Math.round(top + 44));
        const today = byClass(v.actor, 'island-cal-today')[0];
        assert.deepEqual([today.width, today.height], [23, 23]);
        assert.equal(today.get_first_child().text, '6');
        const weekend = byClass(v.actor, 'island-cal-weekend').map(l => l.text);
        assert.ok(weekend.includes('5') && !weekend.includes('6') && !weekend.includes('7'));
        v.destroy();
    }
});

test('press feedback: every mock :active button shrinks while pressed and springs back (ease 200 ms), nothing left behind', () => {
    resetWorld();
    const press = (b, down) => {
        b.pressed = down;
        b.emit('notify::pressed');
    };
    const cases = [
        ['control-centre', 'expanded', 'island-cc-btn', 0.92], ['control-centre', 'expanded', 'island-cc-round', 0.9],
        ['music', 'expanded', 'island-mx-btn', 0.88], ['timer', 'expanded', 'island-tx-btn', 0.9],
    ];
    for (const [kind, mode, cls, scale] of cases) {
        const v = build(kind, mode);
        const buttons = byClass(v.actor, cls);
        assert.ok(buttons.length >= 2, cls);
        for (const b of buttons) {
            assert.deepEqual(b.pivot, [0.5, 0.5], `${cls} shrinks around its centre`);
            press(b, true);
            assert.deepEqual([b.scale_x, b.scale_y], [scale, scale], cls);
            press(b, false);
            assert.deepEqual([b.scale_x, b.scale_y], [1, 1], cls);
        }
        // with the shell's ease(): one short ease per change, reversible mid-way
        const b = buttons[0];
        const eases = [];
        b.ease = p => eases.push(p);
        press(b, true);
        press(b, false);
        assert.deepEqual(eases.map(e => [e.scale_x, e.duration]), [[scale, 200], [1, 200]]);
        v.destroy();
        assert.equal(b.handlerCount(), 0, 'signals gone with the actor');
    }
    assert.equal(world.actors.size, 0);
});

test('privacy inset: card header items make room for the dots (mock --dotsw = dotsW + 12)', () => {
    resetWorld();
    const n = build('notification', 'drop');
    n.update(SAMPLES.notification[0]);
    const when = byClass(n.actor, 'island-card-when')[0];
    n.setPrivacyInset(49);
    assert.equal(when.margin_right, 49);
    n.setPrivacyInset(0);
    assert.equal(when.margin_right, 0);
    const c = build('claude-needs', 'drop');
    c.setPrivacyInset(21);
    assert.equal(byClass(c.actor, 'island-card-when')[0].margin_right, 21);
    const cc = build('claude-needs', 'compact');
    assert.doesNotThrow(() => cc.setPrivacyInset(21));
    const t = build('timer', 'expanded');
    const lbl = byClass(t.actor, 'island-tx-label')[0];
    const w0 = lbl.width;
    t.setPrivacyInset(35);
    assert.deepEqual([lbl.width, lbl.x + lbl.width], [w0 - 35, 557 - 30 - 35]);
    const m = build('music', 'expanded');
    const wave = byClass(m.actor, 'island-wave')[0];
    const title = byClass(m.actor, 'island-mx-title')[0];
    const [x0, tw0] = [wave.x, title.width];
    assert.equal(x0, 557 - 30 - 32);
    m.setPrivacyInset(21);
    assert.deepEqual([wave.x, title.width], [x0 - 21, tw0 - 21]);
    m.setPrivacyInset(0);
    assert.deepEqual([wave.x, title.width], [x0, tw0]);
    for (const v of [n, c, cc, t, m])
        v.destroy();
});

test('control centre: long press on a connectivity tile opens the stock menu, not the toggle', () => {
    resetWorld();
    const a = makeActions();
    const v = build('control-centre', 'expanded', a);
    v.update(SAMPLES['control-centre'][0]);
    v.setVisibleProgress(1);
    const wifi = byClass(v.actor, 'island-cc-btn').filter(b => b.visible)[0];
    const fireDue = () => { for (const [id, t] of [...world.timers]) if (t.due <= world.now) { world.timers.delete(id); t.fn(); } };
    const press = (ms) => {
        wifi.pressed = true; wifi.emit('notify::pressed');
        world.now += ms; fireDue();
        wifi.pressed = false; wifi.emit('notify::pressed');
        wifi.click();
    };
    press(600);
    assert.deepEqual(a.calls.map(c => c[0]), ['cc.moreSettings']);
    a.calls.length = 0;
    press(100);
    assert.deepEqual(a.calls.map(c => c[0]), ['cc.wifiToggle']);
    assert.equal(world.timers.size, 0, 'no timer left after release');
    v.destroy();
});
