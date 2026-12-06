// The one table both halves of the source <-> view cross-check read (docs/CONTRACT.md "Activity shapes",
// "Helper (as built)", "Integration (as built)"):
//   test/sources/contract-crosscheck.test.mjs runs the real sources and checks every emitted object has
//     exactly these fields with these units, and that every action in ACTIONS is registered;
//   test/views/contract-crosscheck.test.mjs feeds every view these samples through a recording proxy and checks
//     it reads no field outside this table, and calls no action outside ACTIONS.
// Pure: no gi://, no resource://.

const EPOCH_MIN = 1e12;                        // epoch ms (2001+); monotonic or seconds would fail this
const epochMs = v => typeof v === 'number' && v >= EPOCH_MIN;
const epochOrNull = v => v === null || epochMs(v);
const unit = v => typeof v === 'number' && v >= 0 && v <= 1;
const unitOrNull = v => v === null || unit(v);
const pct = v => typeof v === 'number' && v >= 0 && v <= 100;
const pctOrNull = v => v === null || pct(v);
const int = (lo = 0, hi = Infinity) => v => Number.isInteger(v) && v >= lo && v <= hi;
const num = (lo = 0) => v => typeof v === 'number' && Number.isFinite(v) && v >= lo;
const str = v => typeof v === 'string';
const strOrNull = v => v === null || str(v);
const bool = v => typeof v === 'boolean';
const objOrNull = v => v === null || typeof v === 'object';
const oneOf = (...xs) => v => xs.includes(v);
const nested = fields => v => v !== null && typeof v === 'object' &&
    Object.keys(v).sort().join() === Object.keys(fields).sort().join() &&
    Object.entries(fields).every(([k, f]) => f(v[k]));

export const CHECKS = {epochMs, unit, pct, nested};

const NOW = 1_800_000_000_000;

/**
 * kind -> {from, fields: {name: check}, sample}. `from`: the module that emits it ('core' = built by CORE for a view).
 * Nested objects list their sub-fields in `sub` (dotted read paths are checked against them).
 */
export const SHAPES = {
    music: {
        from: 'mpris',
        fields: {player: str, title: str, artist: str, artUrl: str, status: oneOf('Playing', 'Paused'), canNext: bool,
            canPrev: bool, canSeek: bool, lengthUs: num(), positionUs: num(), positionAtMs: epochMs,
            tint: v => v === null || /^#[0-9a-f]{6}$/i.test(v)},
        sample: {player: 'Spotify', title: 'Only You', artist: 'Intense', artUrl: 'file:///tmp/a.png', status: 'Playing',
            canNext: true, canPrev: true, canSeek: true, lengthUs: 255e6, positionUs: 84e6, positionAtMs: NOW, tint: '#c13dd8'},
    },
    hud: {
        from: 'osd',
        fields: {kind: oneOf('volume', 'brightness', 'other'), iconName: str, level: unit, maxLevel: num(1), label: str},
        sample: {kind: 'volume', iconName: 'audio-volume-medium-symbolic', level: 0.56, maxLevel: 1, label: ''},
    },
    notification: {
        from: 'notifications',
        fields: {id: v => str(v) || typeof v === 'number', appName: str, title: str, body: str, gicon: objOrNull,
            urgency: int(0, 3), ref: objOrNull},
        sample: {id: '1', appName: 'Messages', title: 'Sam', body: 'Hi', gicon: null, urgency: 1, ref: {}},
    },
    privacy: {
        from: 'privacy',
        fields: {camera: bool, mic: bool, screencast: bool},
        sample: {camera: true, mic: true, screencast: true},
    },
    charging: {
        from: 'power',
        fields: {percent: pct, state: str},
        sample: {percent: 64, state: 'charging'},
    },
    'claude-needs': {
        from: 'helper-client',
        fields: {sessionId: str, message: str, project: str, pid: int(0), sinceMs: epochMs},
        sample: {sessionId: 's1', message: 'permission', project: 'island', pid: 1234, sinceMs: NOW},
    },
    claude: {
        from: 'helper-client',
        fields: {running: int(0), usage5h: pctOrNull, usageWeek: pctOrNull, resetAt5h: epochOrNull, resetAtWeek: epochOrNull},
        sample: {running: 2, usage5h: 42, usageWeek: 63, resetAt5h: NOW + 7_800_000, resetAtWeek: NOW + 3 * 86_400_000},
    },
    'usage-alert': {
        from: 'helper-client',
        fields: {window: oneOf('5h', 'week'), percent: pct},
        sample: {window: '5h', percent: 85},
    },
    timer: {
        from: 'helper-client',
        // running: endsAtMs epoch ms; paused: endsAtMs 0 + pausedRemainingMs
        fields: {id: str, label: str, endsAtMs: v => v === 0 || epochMs(v), pausedRemainingMs: v => v === null || num()(v),
            totalMs: num(), done: bool},
        sample: {id: 't1', label: 'tea', endsAtMs: NOW + 754_000, pausedRemainingMs: null, totalMs: 900_000, done: false},
    },
    'timer-done': {
        from: 'helper-client',
        fields: {id: str, label: str},
        sample: {id: 't1', label: 'tea'},
    },
    download: {
        from: 'helper-client',
        fields: {name: str, bytes: num(), rate: num(), active: int(1)},
        sample: {name: 'fedora.iso', bytes: 123_456_789, rate: 1_200_000, active: 1},
    },
    cc: {
        from: 'control',
        fields: {
            wifi: nested({available: bool, on: bool, ssid: strOrNull}),
            bt: nested({available: bool, on: bool}),
            airplane: nested({available: bool, on: bool}),
            dnd: bool, volume: unitOrNull, muted: bool, brightness: unitOrNull,
            workspaces: nested({count: int(1), active: int(0)}),
        },
        sub: {wifi: ['available', 'on', 'ssid'], bt: ['available', 'on'], airplane: ['available', 'on'],
            workspaces: ['count', 'active']},
        sample: {wifi: {available: true, on: true, ssid: 'home'}, bt: {available: true, on: false},
            airplane: {available: true, on: false}, dnd: false, volume: 0.56, muted: false, brightness: 0.72,
            workspaces: {count: 4, active: 1}},
    },
    // Built by CORE for its own view kinds.
    idle: {from: 'core', fields: {hour: int(0, 23), minute: int(0, 59), format: oneOf('12h', '24h')},
        sample: {hour: 15, minute: 42, format: '12h'}},
    greeting: {from: 'core', fields: {text: str}, sample: {text: 'hey Chris'}},
};
SHAPES['control-centre'] = {from: 'core',
    fields: {...SHAPES.idle.fields, cc: v => v === null || Object.entries(SHAPES.cc.fields).every(([k, f]) => f(v[k]))},
    sub: {cc: Object.keys(SHAPES.cc.fields)},
    sample: {...SHAPES.idle.sample, cc: SHAPES.cc.sample}};
SHAPES.clock = SHAPES.idle;

/** Allowed read paths of a kind: top-level fields, plus 'a.b' for nested objects (and 'cc.a.b' for the control centre). */
export function allowedPaths(kind) {
    const s = SHAPES[kind];
    const out = new Set(Object.keys(s.fields));
    for (const [k, subs] of Object.entries(s.sub ?? {})) {
        for (const sub of subs) {
            out.add(`${k}.${sub}`);
            for (const sub2 of SHAPES.cc.sub?.[sub] ?? []) {
                if (kind === 'control-centre')
                    out.add(`${k}.${sub}.${sub2}`);
            }
        }
    }
    return out;
}

/** Every action name a view may call; each must be registered by a source module or by CORE. */
export const ACTIONS = [
    'media.playPause', 'media.next', 'media.prev', 'media.seek', 'media.raise',
    'notification.activate', 'notification.dismiss',
    'claude.jump', 'timer.start', 'timer.pause', 'timer.resume', 'timer.cancel',
    'cc.wifiToggle', 'cc.btToggle', 'cc.airplaneToggle', 'cc.dndToggle', 'cc.muteToggle', 'cc.setVolume', 'cc.setBrightness',
    'cc.lock', 'cc.suspend', 'cc.powerOff', 'cc.logout', 'cc.settings', 'cc.moreSettings', 'cc.workspace',
    'island.close', 'island.expand', 'island.toggle', 'island.controlCentre', 'island.dismiss', 'island.overview',
    'island.openApp',
];
