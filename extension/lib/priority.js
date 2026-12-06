// Decides what the island shows: the main pill, the split bubble, and the expanded card.
// Pure: no gi://, no resource:// imports.

// High first. 'privacy' is an overlay (a dot on whatever is main), never main or bubble.
export const PRIORITY = Object.freeze([
    'claude-needs', 'notification', 'hud', 'privacy', 'timer', 'download', 'charging', 'music', 'claude', 'idle',
]);
export const TRANSIENT = Object.freeze(['notification', 'hud']);
export const OVERLAY = Object.freeze(['privacy']);

const rank = kind => {
    const i = PRIORITY.indexOf(kind);
    return i === -1 ? PRIORITY.length : i;
};

function activeKinds(activities) {
    const entries = activities instanceof Map ? [...activities.entries()] : Object.entries(activities ?? {});
    return entries
        .filter(([k, v]) => v !== null && v !== undefined && PRIORITY.includes(k) && k !== 'idle')
        .map(([k]) => k)
        .sort((a, b) => rank(a) - rank(b));
}

function get(activities, kind) {
    return activities instanceof Map ? activities.get(kind) : activities?.[kind];
}

/**
 * @param activities map kind -> state (null/undefined = not active)
 * @param opts {expanded: bool, nowMs: number, pinned: {main, bubble}|null,
 *              needsDrop: bool (claude-needs is showing its drop-in card: it outranks the transient kinds)}
 * @returns {main, bubble, expanded, overlay, pinned}
 *   main: kind or 'idle'; bubble: kind or null; expanded: kind ('control-centre' when main is idle) or null;
 *   overlay: privacy state or null; pinned: the swap pin still in force (or null).
 */
export function pickLayout(activities, {expanded = false, pinned = null, needsDrop = false} = {}) {
    let active = activeKinds(activities);
    // Owner rule (2026-12-06): claude-needs blocks everything else only during its own 4 s drop-in card
    // (needsDrop). As the compact pulse afterwards, a notification drop-in or the HUD may take the island
    // for a moment; the pulse comes back when they end.
    if (!needsDrop && active.includes('claude-needs'))
        active = [...active.filter(k => TRANSIENT.includes(k)), ...active.filter(k => !TRANSIENT.includes(k))];
    const overlay = active.includes('privacy') ? get(activities, 'privacy') : null;
    const candidates = active.filter(k => !OVERLAY.includes(k));

    let main = candidates[0] ?? 'idle';
    let bubble = null;

    // A pin ends as soon as one of its two kinds ends.
    if (pinned && !(candidates.includes(pinned.main) && candidates.includes(pinned.bubble)))
        pinned = null;

    if (!TRANSIENT.includes(main)) {
        const pair = candidates.filter(k => !TRANSIENT.includes(k)).slice(0, 2);
        main = pair[0] ?? 'idle';
        bubble = pair[1] ?? null;
        if (pinned && bubble !== null &&
            new Set([main, bubble]).has(pinned.main) && new Set([main, bubble]).has(pinned.bubble)) {
            main = pinned.main;
            bubble = pinned.bubble;
        }
    }

    const exp = expanded ? (main === 'idle' ? 'control-centre' : main) : null;
    return {main, bubble, expanded: exp, overlay, pinned};
}

// A bubble click swaps the pair; the returned pin keeps that order until one of them ends.
export function swap(layout) {
    if (!layout || !layout.bubble || layout.main === 'idle')
        return layout?.pinned ?? null;
    return {main: layout.bubble, bubble: layout.main};
}

/**
 * What a click (or long press) on the main pill means for the shown kind.
 * Returns {action, args} for the action bus, or {expand: true}.
 */
export function clickIntent(kind, data, {longPress = false} = {}) {
    if (kind === 'claude-needs' && data && data.pid)
        return {action: 'claude.jump', args: [data.pid]};
    if (kind === 'notification' && data && data.ref)
        return {action: 'notification.activate', args: [data.ref], dismiss: true};
    if (!longPress)
        return {expand: true};
    switch (kind) {
    case 'idle':
        return {action: 'island.overview', args: []};
    case 'music':
        return {action: 'media.raise', args: []};
    case 'claude':
        return data && data.pid ? {action: 'claude.jump', args: [data.pid]} : {action: 'island.overview', args: []};
    default:
        return {expand: true};
    }
}
