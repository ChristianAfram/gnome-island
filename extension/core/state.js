// The island's state machine: activities from sources, the drop-in alert queue, the Claude needs-you
// drop-in, expanded state and the swap pin. No gi:// imports: time comes in as nowMs, and the caller
// schedules a wake-up at nextDeadline(). Tested in node without fakes.

import {pickLayout, swap as swapPin, TRANSIENT} from '../lib/priority.js';
import {
    NOTIFICATION_HOLD_MS, NOTIFICATION_QUEUE_MAX, CLAUDE_DROP_MS, USAGE_ALERT_HOLD_MS, TIMER_DONE_HOLD_MS,
    GREETING_MS,
} from '../lib/geometry.js';

// Kinds that go through the drop-in queue instead of being a standing activity.
export const ALERT_HOLD = Object.freeze({
    notification: NOTIFICATION_HOLD_MS,
    'usage-alert': USAGE_ALERT_HOLD_MS,
    'timer-done': TIMER_DONE_HOLD_MS,
    greeting: GREETING_MS,
});
const SEEN_MAX = 64;

export class IslandState {
    constructor() {
        this.activities = new Map();       // kind -> data (standing activities)
        this.queue = [];                    // [{kind, data, holdMs}]
        this.alert = null;                  // {kind, data, holdMs, until}
        this.expanded = false;
        this.expandedKind = null;
        this.pinned = null;
        this.blocked = {fullscreen: false, overview: false};
        this.clock = null;                  // idle data ({hour, minute, format})
        this._needsSeen = [];
        this._needsDrop = null;             // {key, until}
        this._needsPending = null;          // key waiting for the island to be visible
        this.version = 0;                   // bumps on every change
    }

    // Drop-ins wait while the island is hidden (fullscreen, overview), expanded, or while the Claude needs-you
    // drop-in card shows (its 4 s only; owner rule 2026-12-06). After that, while needs-you is the compact
    // pulse, notification drop-ins show and the pulse comes back after them.
    get isBlocked() {
        return this.blocked.fullscreen || this.blocked.overview || this.expanded || this._needsDrop !== null;
    }

    _changed() {
        this.version++;
        return true;
    }

    setClock(data) {
        this.clock = data;
        return this._changed();
    }

    // Entry point for sources (data already validated; null clears).
    setActivity(kind, data, nowMs) {
        if (kind in ALERT_HOLD) {
            if (data === null || data === undefined) {
                if (kind === 'notification')
                    return this.clearAlerts('notification', nowMs);
                return false;
            }
            return this.pushAlert(kind, data, nowMs);
        }
        if (kind === 'claude-needs')
            this._needsChanged(data, nowMs);
        if (data === null || data === undefined) {
            if (!this.activities.has(kind))
                return false;
            this.activities.delete(kind);
        } else {
            this.activities.set(kind, data);
        }
        if (kind === 'claude-needs')
            this._onBlockChange(nowMs);
        return this._changed();
    }

    pushAlert(kind, data, nowMs) {
        const holdMs = ALERT_HOLD[kind] ?? NOTIFICATION_HOLD_MS;
        // An updated notification replaces its earlier entry instead of queueing twice.
        if (kind === 'notification' && data && data.id) {
            if (this.alert && this.alert.kind === kind && this.alert.data?.id === data.id) {
                this.alert.data = data;
                return this._changed();
            }
            const i = this.queue.findIndex(a => a.kind === kind && a.data?.id === data.id);
            if (i !== -1) {
                this.queue[i].data = data;
                return this._changed();
            }
        }
        this.queue.push({kind, data, holdMs});
        while (this.queue.length > NOTIFICATION_QUEUE_MAX)
            this.queue.shift();
        this._advance(nowMs);
        return this._changed();
    }

    clearAlerts(kind, nowMs) {
        this.queue = this.queue.filter(a => a.kind !== kind);
        if (this.alert && this.alert.kind === kind)
            this.alert = null;
        this._advance(nowMs);
        return this._changed();
    }

    dismissAlert(nowMs) {
        if (!this.alert)
            return false;
        this.alert = null;
        this._advance(nowMs);
        return this._changed();
    }

    // Remove one alert by notification id (current or queued).
    dismissById(id, nowMs) {
        const before = this.queue.length;
        this.queue = this.queue.filter(a => a.data?.id !== id);
        if (this.alert && this.alert.data?.id === id) {
            this.alert = null;
            this._advance(nowMs);
            return this._changed();
        }
        return before !== this.queue.length ? this._changed() : false;
    }

    _advance(nowMs) {
        if (this.isBlocked)
            return;
        if (!this.alert && this.queue.length) {
            const next = this.queue.shift();
            this.alert = {...next, until: nowMs + next.holdMs};
        }
    }

    _needsKey(d) {
        return `${d.sessionId}\u0001${d.sinceMs}`;
    }

    _needsChanged(data, nowMs) {
        if (!data) {
            this._needsDrop = null;
            this._needsPending = null;
            return;
        }
        const key = this._needsKey(data);
        if (this._needsSeen.includes(key))
            return;
        this._needsSeen.push(key);
        if (this._needsSeen.length > SEEN_MAX)
            this._needsSeen.shift();
        if (this.blocked.fullscreen || this.blocked.overview)
            this._needsPending = key;
        else
            this._needsDrop = {key, until: nowMs + CLAUDE_DROP_MS};
    }

    setBlocked(which, value, nowMs) {
        if (this.blocked[which] === !!value)
            return false;
        this.blocked[which] = !!value;
        this._onBlockChange(nowMs);
        return this._changed();
    }

    _onBlockChange(nowMs) {
        // A needs-you drop that waited for fullscreen/overview starts first, so it blocks drop-ins below.
        if (!this.blocked.fullscreen && !this.blocked.overview && this._needsPending) {
            this._needsDrop = {key: this._needsPending, until: nowMs + CLAUDE_DROP_MS};
            this._needsPending = null;
        }
        if (this.isBlocked) {
            // Pause: the current alert goes back to the front with its full hold.
            if (this.alert) {
                const {kind, data, holdMs} = this.alert;
                this.queue.unshift({kind, data, holdMs});
                this.alert = null;
            }
            if (this._needsDrop && (this.blocked.fullscreen || this.blocked.overview)) {
                this._needsPending = this._needsDrop.key;
                this._needsDrop = null;
            }
        } else {
            this._advance(nowMs);
        }
    }

    // kind: what to expand (default: the current activity, the control centre on idle or a transient).
    // Already expanded on another card + a kind: switch to it (the island morphs from card to card).
    setExpanded(value, nowMs, kind = null) {
        value = !!value;
        if (value && kind && this.expanded && this.expandedKind !== kind) {
            this.expandedKind = kind;
            this._onBlockChange(nowMs);
            return this._changed();
        }
        if (this.expanded === value)
            return false;
        if (value) {
            const {main} = this._pick(false);
            this.expandedKind = kind ?? (main === 'idle' || TRANSIENT.includes(main) ? 'control-centre' : main);
        } else {
            this.expandedKind = null;
        }
        this.expanded = value;
        this._onBlockChange(nowMs);
        return this._changed();
    }

    toggleExpanded(nowMs) {
        return this.setExpanded(!this.expanded, nowMs);
    }

    // Right-click and Ctrl+Alt+K: the control centre from any state; closes it when it is the open card.
    // Closing returns to whatever activity is showing (layout() picks it again).
    toggleControlCentre(nowMs) {
        if (this.expanded && this.expandedKind === 'control-centre')
            return this.setExpanded(false, nowMs);
        return this.setExpanded(true, nowMs, 'control-centre');
    }

    swap() {
        const l = this._pick(false);
        if (!l.bubble)
            return false;
        this.pinned = swapPin(l);
        return this._changed();
    }

    // Advance time: end alerts and the needs-you drop when their hold is over.
    tick(nowMs) {
        let changed = false;
        if (this.alert && nowMs >= this.alert.until) {
            this.alert = null;
            this._advance(nowMs);
            changed = true;
        }
        if (this._needsDrop && nowMs >= this._needsDrop.until) {
            this._needsDrop = null;
            this._advance(nowMs);      // queued drop-ins may show now; the pulse returns after them
            changed = true;
        }
        return changed ? this._changed() : false;
    }

    nextDeadline() {
        const t = [this.alert?.until, this._needsDrop?.until].filter(v => typeof v === 'number');
        return t.length ? Math.min(...t) : null;
    }

    _snapshot() {
        const acts = {};
        for (const [k, v] of this.activities)
            acts[k] = v;
        if (this.alert && !this.isBlocked)
            acts.notification = this.alert;
        else
            delete acts.notification;
        return acts;
    }

    _pick(expanded) {
        return pickLayout(this._snapshot(), {expanded, pinned: this.pinned, needsDrop: this._needsDrop !== null});
    }

    /**
     * Everything the island needs to draw:
     * {main, mainKind, mainMode, mainData, bubble, bubbleData, expanded, overlay, alert}
     *   mainKind is the view kind: an activity kind, 'idle', an alert kind, or the expanded kind.
     *   mainMode: 'idle' | 'compact' | 'drop' | 'expanded'.
     */
    layout() {
        const l = this._pick(this.expanded);
        this.pinned = l.pinned;
        const out = {
            main: l.main, mainKind: l.main, mainMode: 'compact', mainData: null,
            bubble: l.bubble, bubbleData: l.bubble ? this.activities.get(l.bubble) ?? null : null,
            expanded: null, overlay: l.overlay, alert: null,
        };
        if (this.expanded) {
            out.expanded = this.expandedKind ?? l.expanded;
            out.mainKind = out.expanded;
            out.mainMode = 'expanded';
            out.mainData = out.expanded === 'control-centre'
                ? {...this.clock ?? {}, cc: this.activities.get('cc') ?? null}
                : this.activities.get(out.expanded) ?? null;
            out.bubble = null;
            out.bubbleData = null;
        } else if (l.main === 'notification' && this.alert) {
            out.mainKind = this.alert.kind;
            out.mainMode = 'drop';
            out.mainData = this.alert.data;
            out.alert = this.alert;
        } else if (l.main === 'idle') {
            out.mainKind = 'idle';
            out.mainMode = 'idle';
            out.mainData = this.clock;
        } else {
            out.mainData = this.activities.get(l.main) ?? null;
            if (l.main === 'claude-needs' && this._needsDrop)
                out.mainMode = 'drop';
        }
        return out;
    }
}
