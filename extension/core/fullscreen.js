// True-fullscreen detection and the "push the pointer against the top edge" reveal.
//
// Why not monitor.inFullscreen: mutter counts any monitor-sized window as fullscreen, and our top bar reserves
// no space, so every maximized window is monitor-sized. Here only Meta.Window.is_fullscreen() counts: a window on
// the primary monitor, on the active workspace, not minimized, and on top (it has focus, or it is the topmost
// normal window there).
//
// While a true fullscreen window hides the island, a Meta.Barrier along the top edge of the primary monitor
// (directions POSITIVE_Y, as the hot corner and dash-to-dock do) feeds a PressureBarrier; its 'trigger' reveals
// the island. There is no reactive strip, so nothing eats clicks in games. The reveal ends about 600 ms after the
// pointer left both the island and a 4 px strip at the top edge, unless the island is expanded (Esc or a click
// outside closes it first; the 600 ms then start).
// The barrier exists only while a fullscreen window hides the island; it is destroyed when that ends, on
// disable, and rebuilt on monitors-changed.

import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {PressureBarrier} from 'resource:///org/gnome/shell/ui/layout.js';

export const REVEAL_PRESSURE = 60;       // px pushed against the edge (the hot corner uses 100)
export const REVEAL_PRESSURE_MS = 1000;
export const HIDE_DELAY_MS = 600;
export const EDGE_STRIP_PX = 4;
const WATCH_MS = 100;
const RECHECK_EVERY = 10;               // watch ticks between full window re-checks while fullscreen

// Window types that can cover a fullscreen window (everything else is a menu, dock, desktop, ...).
const COVERING = () => new Set([Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG, Meta.WindowType.UTILITY]);

const inRect = (px, py, r, pad = 0) => px >= r[0] - pad && px < r[0] + r[2] + pad && py >= r[1] - pad && py < r[1] + r[3] + pad;

// Pure: the parts of [x1, x2) not covered by the [a, b) ranges.
export function freeSegments(x1, x2, covered) {
    let segs = [[x1, x2]];
    for (const [a, b] of covered) {
        const next = [];
        for (const [s, e] of segs) {
            if (b <= s || a >= e) {
                next.push([s, e]);
                continue;
            }
            if (a > s)
                next.push([s, a]);
            if (b < e)
                next.push([b, e]);
        }
        segs = next;
    }
    return segs.filter(([s, e]) => e - s >= 1);
}

export class FullscreenReveal {
    /**
     * opts: {log, now(): ms, isExpanded(): bool, getRects(): [[x, y, w, h]] island pieces in stage coordinates,
     *        onChange({fullscreen, revealed}): called whenever either flag changes}
     */
    constructor(reg, {log = () => {}, now = () => 0, isExpanded = () => false, getRects = () => [], onChange = () => {}} = {}) {
        this._reg = reg;
        this._log = log;
        this._now = now;
        this._isExpanded = isExpanded;
        this._getRects = getRects;
        this._onChange = onChange;
        this.fullscreen = false;
        this.revealed = false;
        this._winSignals = new Map();   // Meta.Window -> [handles]
        this._barriers = [];
        this._pressure = null;
        this._triggerId = 0;
        this._watch = 0;
        this._ticks = 0;
        this._leftAt = null;
    }

    start() {
        const reg = this._reg;
        const d = global.display;
        const sync = () => this.sync();
        for (const s of ['in-fullscreen-changed', 'restacked', 'notify::focus-window', 'window-entered-monitor', 'window-left-monitor'])
            reg.connect(d, s, sync, `fs ${s}`);
        reg.connect(d, 'window-created', (_d, w) => {
            this._watchWindow(w);
            this.sync();
        }, 'fs window-created');
        const wsm = global.workspace_manager;
        for (const s of ['active-workspace-changed', 'workspace-switched'])
            reg.connect(wsm, s, sync, `fs ${s}`);
        reg.connect(Main.layoutManager, 'monitors-changed', () => {
            this._rebuildBarrier();
            this.sync();
        }, 'fs monitors-changed');
        for (const w of this._windows())
            this._watchWindow(w);
        reg.onDispose(() => this._teardown());
        this.sync();
    }

    _windows() {
        try {
            return global.display.list_all_windows?.() ?? [];
        } catch (e) {
            this._log('fullscreen: list windows failed:', e?.message);
            return [];
        }
    }

    _watchWindow(w) {
        if (!w || this._winSignals.has(w))
            return;
        const reg = this._reg;
        const hs = [];
        for (const s of ['notify::fullscreen', 'notify::minimized', 'workspace-changed'])
            hs.push(reg.connect(w, s, () => this.sync(), `fs window ${s}`));
        hs.push(reg.connect(w, 'unmanaged', () => {
            for (const h of this._winSignals.get(w) ?? [])
                reg.disconnect(h);
            this._winSignals.delete(w);
            this.sync();
        }, 'fs window unmanaged'));
        this._winSignals.set(w, hs);
    }

    // Is a true fullscreen window covering the island right now?
    compute() {
        const lm = Main.layoutManager;
        const mon = lm.primaryIndex;
        const ws = global.workspace_manager.get_active_workspace();
        const here = this._windows().filter(w => {
            try {
                return !w.minimized && w.get_monitor() === mon && w.located_on_workspace(ws);
            } catch {
                return false;
            }
        });
        const full = here.filter(w => {
            try {
                return w.is_fullscreen() === true;
            } catch {
                return false;
            }
        });
        if (!full.length)
            return false;
        const focus = global.display.focus_window ?? null;
        if (focus && full.includes(focus))
            return true;
        const covering = COVERING();
        const normal = here.filter(w => covering.has(w.get_window_type()));
        const sorted = global.display.sort_windows_by_stacking?.(normal) ?? normal;
        const top = sorted.at(-1) ?? null;
        return !!top && full.includes(top);
    }

    sync() {
        if (!this._reg.alive)
            return;
        const fs = this.compute();
        if (fs === this.fullscreen)
            return;
        this.fullscreen = fs;
        if (fs) {
            this._makeBarrier();
            this._startWatch();
        } else {
            this._destroyBarrier();
            this._stopWatch();
            this.revealed = false;
            this._leftAt = null;
        }
        this._onChange({fullscreen: this.fullscreen, revealed: this.revealed});
    }

    // ---- barrier --------------------------------------------------------------------------------------

    _makeBarrier() {
        this._destroyBarrier();
        const lm = Main.layoutManager;
        const m = lm.primaryMonitor;
        if (!m || !this._reg.alive)
            return;
        // A monitor right above part of the top edge must stay reachable there: no barrier on that part.
        const covered = (lm.monitors ?? [])
            .filter(o => o !== m && o.y + o.height === m.y)
            .map(o => [o.x, o.x + o.width]);
        const segs = freeSegments(m.x, m.x + m.width, covered);
        if (!segs.length)
            return;
        try {
            this._pressure = new PressureBarrier(REVEAL_PRESSURE, REVEAL_PRESSURE_MS, Shell.ActionMode.NORMAL);
            this._triggerId = this._pressure.connect('trigger', () => this._reveal());
            for (const [x1, x2] of segs) {
                const b = new Meta.Barrier({
                    backend: global.backend,
                    x1, x2, y1: m.y, y2: m.y,
                    directions: Meta.BarrierDirection.POSITIVE_Y,
                });
                this._pressure.addBarrier(b);
                this._barriers.push(b);
            }
        } catch (e) {
            this._log('fullscreen: barrier failed:', e?.message);
            this._destroyBarrier();
        }
    }

    _destroyBarrier() {
        const pb = this._pressure;
        const bs = this._barriers;
        this._pressure = null;
        this._barriers = [];
        for (const b of bs) {
            try {
                pb?.removeBarrier(b);
            } catch {}
            try {
                b.destroy();
            } catch (e) {
                this._log('fullscreen: barrier destroy failed:', e?.message);
            }
        }
        try {
            if (pb && this._triggerId)
                pb.disconnect(this._triggerId);
            pb?.destroy();
        } catch {}
        this._triggerId = 0;
    }

    _rebuildBarrier() {
        if (this.fullscreen)
            this._makeBarrier();
    }

    get barrierCount() {
        return this._barriers.length;
    }

    // ---- reveal ---------------------------------------------------------------------------------------

    _reveal() {
        if (!this.fullscreen || this.revealed || !this._reg.alive)
            return;
        this.revealed = true;
        this._leftAt = null;
        this._onChange({fullscreen: true, revealed: true});
    }

    _hide() {
        if (!this.revealed)
            return;
        this.revealed = false;
        this._leftAt = null;
        this._onChange({fullscreen: this.fullscreen, revealed: false});
    }

    _startWatch() {
        if (this._watch || !this._reg.alive)
            return;
        this._ticks = 0;
        this._watch = this._reg.interval(WATCH_MS, () => {
            this._tick();
            return this._watch !== 0;
        }, 'fullscreen watch');
    }

    _stopWatch() {
        this._watch = this._reg.clearTimer(this._watch);
    }

    _pointerNear() {
        const [px, py] = global.get_pointer();
        const m = Main.layoutManager.primaryMonitor;
        if (m && px >= m.x && px < m.x + m.width && py >= m.y && py < m.y + EDGE_STRIP_PX)
            return true;
        return this._getRects().some(r => inRect(px, py, r, 3));
    }

    _tick() {
        if (!this.fullscreen)
            return;
        if (++this._ticks % RECHECK_EVERY === 0) {
            this.sync();            // belt and braces: a missed window signal must not leave the island hidden
            if (!this.fullscreen)
                return;
        }
        if (!this.revealed)
            return;
        if (this._isExpanded() || this._pointerNear()) {
            this._leftAt = null;
            return;
        }
        const now = this._now();
        if (this._leftAt === null)
            this._leftAt = now;
        else if (now - this._leftAt >= HIDE_DELAY_MS)
            this._hide();
    }

    _teardown() {
        this._stopWatch();
        this._destroyBarrier();
        this._winSignals.clear();
        this.fullscreen = false;
        this.revealed = false;
    }
}
