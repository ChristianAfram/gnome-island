// Validation and clamping of everything that enters the shell: the helper's JSON view and source activities.
// Pure: no gi://, no resource:// imports.

export const MAX_VIEW_BYTES = 64 * 1024;
export const MAX_STRING = 200;
export const MAX_ARRAY = 20;
const MAX_MS = 8.64e15;             // the largest valid JS date
const MAX_COUNT = 9999;
const MAX_BYTES = 1e15;

// Strip control characters (they break labels and ids), bound the length.
export function cleanString(v, max = MAX_STRING) {
    if (typeof v !== 'string')
        return '';
    // eslint-disable-next-line no-control-regex
    let s = v.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/g, '').replace(/[\t\n]+/g, ' ');
    if (s.length > max)
        s = s.slice(0, max);
    return s;
}

const isNum = v => typeof v === 'number' && Number.isFinite(v);
export function clampNum(v, lo, hi, fallback = lo) {
    if (!isNum(v))
        return fallback;
    return Math.min(hi, Math.max(lo, v));
}
const clampInt = (v, lo, hi, fallback = lo) => Math.round(clampNum(v, lo, hi, fallback));
const orNull = (v, lo, hi) => (isNum(v) ? Math.min(hi, Math.max(lo, v)) : null);
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const arr = v => (Array.isArray(v) ? v.slice(0, MAX_ARRAY) : []);

function needsEntry(n) {
    if (!isObj(n))
        return null;
    const sessionId = cleanString(n.sessionId, 128);
    if (!sessionId)
        return null;
    return {
        sessionId,
        message: cleanString(n.message),
        project: cleanString(n.project),
        pid: clampInt(n.pid, 0, 4194304, 0),
        sinceMs: clampNum(n.sinceMs, 0, MAX_MS, 0),
    };
}

function timerEntry(t) {
    if (!isObj(t))
        return null;
    const id = cleanString(t.id, 64);
    if (!id)
        return null;
    return {
        id,
        label: cleanString(t.label),
        endsAtMs: clampNum(t.endsAtMs, 0, MAX_MS, 0),
        pausedRemainingMs: orNull(t.pausedRemainingMs, 0, MAX_MS),
        totalMs: clampNum(t.totalMs, 0, MAX_MS, 0),
        done: !!t.done,
    };
}

function downloadsEntry(d) {
    if (!isObj(d))
        return null;
    return {
        name: cleanString(d.name),
        bytes: clampNum(d.bytes, 0, MAX_BYTES, 0),
        rate: clampNum(d.rate, 0, MAX_BYTES, 0),
        active: clampInt(d.active, 0, MAX_COUNT, 0),
    };
}

/**
 * Parse and clamp the helper's JSON view. Returns a fresh, fully bounded object or null.
 * Shape: {v:1, claude:{running, needs:[...], usage5h, usageWeek, resetAt5h, resetAtWeek}, timers:[...], downloads|null}
 */
export function validateHelperView(jsonString) {
    if (typeof jsonString !== 'string' || jsonString.length === 0 || jsonString.length > MAX_VIEW_BYTES)
        return null;
    let raw;
    try {
        raw = JSON.parse(jsonString);
    } catch {
        return null;
    }
    if (!isObj(raw) || raw.v !== 1)
        return null;
    const c = isObj(raw.claude) ? raw.claude : {};
    return {
        v: 1,
        claude: {
            running: clampInt(c.running, 0, MAX_COUNT, 0),
            needs: arr(c.needs).map(needsEntry).filter(Boolean),
            usage5h: orNull(c.usage5h, 0, 100),
            usageWeek: orNull(c.usageWeek, 0, 100),
            resetAt5h: orNull(c.resetAt5h, 0, MAX_MS),
            resetAtWeek: orNull(c.resetAtWeek, 0, MAX_MS),
        },
        timers: arr(raw.timers).map(timerEntry).filter(Boolean),
        downloads: downloadsEntry(raw.downloads),
    };
}

const objRef = v => (v !== null && (typeof v === 'object' || typeof v === 'function') ? v : null);
const hex = v => (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : null);

const VALIDATORS = {
    music: d => ({
        player: cleanString(d.player),
        title: cleanString(d.title),
        artist: cleanString(d.artist),
        artUrl: cleanString(d.artUrl, 2048),
        status: d.status === 'Playing' ? 'Playing' : 'Paused',
        canNext: !!d.canNext,
        canPrev: !!d.canPrev,
        canSeek: !!d.canSeek,
        lengthUs: clampNum(d.lengthUs, 0, MAX_MS * 1000, 0),
        positionUs: clampNum(d.positionUs, 0, MAX_MS * 1000, 0),
        positionAtMs: clampNum(d.positionAtMs, 0, MAX_MS, 0),
        tint: hex(d.tint),
    }),
    hud: d => ({
        kind: ['volume', 'brightness', 'other'].includes(d.kind) ? d.kind : 'other',
        iconName: cleanString(d.iconName),
        level: clampNum(d.level, 0, 1, 0),
        maxLevel: clampNum(d.maxLevel, 1, 10, 1),
        label: cleanString(d.label),
    }),
    notification: d => ({
        id: typeof d.id === 'number' || typeof d.id === 'string' ? cleanString(String(d.id), 64) : '',
        appName: cleanString(d.appName),
        title: cleanString(d.title),
        body: cleanString(d.body),
        gicon: objRef(d.gicon),
        urgency: clampInt(d.urgency, 0, 3, 1),
        ref: objRef(d.ref),
    }),
    privacy: d => {
        const v = {camera: !!d.camera, mic: !!d.mic, screencast: !!d.screencast};
        return v.camera || v.mic || v.screencast ? v : null;
    },
    charging: d => ({
        percent: clampNum(d.percent, 0, 100, 0),
        state: cleanString(String(d.state ?? ''), 32),
    }),
    'claude-needs': d => needsEntry(d),
    claude: d => ({
        running: clampInt(d.running, 0, MAX_COUNT, 0),
        usage5h: orNull(d.usage5h, 0, 100),
        usageWeek: orNull(d.usageWeek, 0, 100),
        resetAt5h: orNull(d.resetAt5h, 0, MAX_MS),
        resetAtWeek: orNull(d.resetAtWeek, 0, MAX_MS),
    }),
    'usage-alert': d => (d.window === '5h' || d.window === 'week'
        ? {window: d.window, percent: clampNum(d.percent, 0, 100, 0)}
        : null),
    timer: d => timerEntry(d),
    'timer-done': d => ({id: cleanString(d.id, 64), label: cleanString(d.label)}),
    download: d => downloadsEntry(d),
    greeting: d => ({text: cleanString(d.text, 64)}),
    // Control-centre state from sources/control.js (not a display kind; passed to the control-centre view).
    // Built by the source from shell objects; kept as a shallow copy.
    cc: d => ({...d}),
};

export const ACTIVITY_KINDS = Object.freeze(Object.keys(VALIDATORS));

// Validate one source activity. Unknown kind, null or a non-object -> null (null clears the activity).
export function validateActivity(kind, data) {
    const fn = VALIDATORS[kind];
    if (!fn || !isObj(data))
        return null;
    try {
        return fn(data);
    } catch {
        return null;
    }
}
