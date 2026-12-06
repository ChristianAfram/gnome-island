// GNOME Island: a Dynamic Island for GNOME Shell 51.
//
// Core wiring (as built; also in docs/CONTRACT.md "Core wiring (as built)"):
// - enable(): Guard (lib/safety.js) -> Registry (core/registry.js: timers, signals, patches, actors, steps)
//   -> Actions bus (core/actions.js) -> IslandState (core/state.js) -> Island actors (core/island.js)
//   -> Input (core/input.js) -> PanelHide (core/panel-hide.js) -> keybinding, clock, overview/fullscreen.
//   After Main.layoutManager 'startup-complete' (or at once if already complete): hide the top bar, load the
//   sources, greet once per shell lifetime.
// - Sources: each module in SOURCE_MODULES is imported lazily (dynamic import inside try). Its default export
//   (or else every exported class with start() and stop()) is built as `new Cls(emit, ctx)` with
//   ctx = {settings, now, getAnchor}; then start(). A module-level `actions` export (name -> fn) and an
//   instance `actions` object are registered on the bus (fn called with the instance as `this`, args
//   positional). A missing or throwing module/constructor/start() disables only that source and logs once.
// - emit(kind, data): validated with lib/view-model.js validateActivity (unknown kind -> logged once,
//   ignored), then IslandState.setActivity. Alert kinds (notification, usage-alert, timer-done, greeting) go
//   to the drop-in queue (max 10, notification 5 s); 'claude-needs' drops in 4 s once per (sessionId,
//   sinceMs) then stays a compact activity; 'cc' is data for the control-centre view only.
// - Render: data changes are coalesced (at most one layout pass per RENDER_COALESCE_MS); user input renders
//   at once; the morph runs on its own frame ticker.
// - Views: extension/views/index.js `createView(kind, ctx)` loaded lazily; ctx = {settings, actions, mode};
//   one instance per (kind, mode). Missing module / null view -> core/fallback-view.js. A view with an
//   optional tick(nowMs) gets one call per second while it is shown (nowMs = Date.now()).
// - Disable: sources stopped in reverse, action bus cleared, registry disposed (timers, signals, keybindings,
//   panel restore, actors) — synchronous, nothing left behind.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {makeGuard} from './lib/safety.js';
import {validateActivity, ACTIVITY_KINDS} from './lib/view-model.js';
import {clickIntent} from './lib/priority.js';
import {RENDER_COALESCE_MS} from './lib/geometry.js';
import {Registry} from './core/registry.js';
import {Actions} from './core/actions.js';
import {IslandState} from './core/state.js';
import {Island} from './core/island.js';
import {Input} from './core/input.js';
import {PanelHide} from './core/panel-hide.js';
import {FullscreenReveal} from './core/fullscreen.js';

// Module-level: the greeting shows once per shell lifetime (lock/unlock re-enables do not greet again).
let greetedThisShell = false;
export function _resetGreetingForTests() {
    greetedThisShell = false;
}

const log = (...a) => console.error('[island]', ...a);

export default class IslandExtension extends Extension {
    // Overridable by tests: module specifiers resolved relative to this file.
    static SOURCE_MODULES = [
        './sources/mpris.js', './sources/osd.js', './sources/notifications.js', './sources/privacy.js',
        './sources/power.js', './sources/helper-client.js', './sources/control.js',
    ];

    static VIEWS_MODULE = './views/index.js';

    // Every key this file reads. A missing key in a real Gio.Settings aborts the shell (g_error), so each one is
    // checked with settings_schema.has_key() first; a missing key falls back to its default (logged once).
    static SETTING_DEFAULTS = {
        'hide-top-bar': true,
        'greeting-enabled': true,
        'greeting-text': 'hey Chris',
        'toggle-shortcut': null,    // keybinding: skipped when missing
        'close-shortcut': null,
    };

    enable() {
        try {
            this._enable();
        } catch (e) {
            log('enable failed, cleaning up:', e?.message);
            try {
                this.disable();
            } catch (e2) {
                log('disable after failed enable:', e2?.message);
            }
            throw e;
        }
    }

    _hasKey(key) {
        if (this._keyOk.has(key))
            return this._keyOk.get(key);
        let ok = false;
        try {
            const schema = this._settings?.settings_schema;
            ok = !!schema && typeof schema.has_key === 'function' && schema.has_key(key);
        } catch {
            ok = false;
        }
        this._keyOk.set(key, ok);
        if (!ok)
            log(`settings key ${key} is missing (schema not compiled or old); using the default`);
        return ok;
    }

    _bool(key) {
        return this._hasKey(key) ? this._settings.get_boolean(key) : !!IslandExtension.SETTING_DEFAULTS[key];
    }

    _str(key) {
        return this._hasKey(key) ? this._settings.get_string(key) : String(IslandExtension.SETTING_DEFAULTS[key] ?? '');
    }

    _enable() {
        this._keyOk = new Map();
        const guard = makeGuard({onTrip: () => this._quiet()});
        this._guard = guard;
        const reg = new Registry({wrap: guard, log});
        this._reg = reg;
        this._actions = new Actions({wrap: guard, log});
        this._state = new IslandState();
        this._settings = this.getSettings();
        this._sources = [];
        this._renderTimer = 0;
        this._deadlineTimer = 0;
        this._clockTimer = 0;
        this._viewTick = 0;
        this._lastRender = -Infinity;
        this._unknownKinds = new Set();
        this._viewsModule = null;
        this._fsStarted = false;

        this._island = new Island(reg, {
            viewFactory: null,
            ctx: {settings: this._settings, actions: this._actions},
            wrap: guard,
            log,
        }).build();

        this._input = new Input(reg, {
            pill: this._island.pill,
            bubble: this._island.bubble,
            stage: global.stage,
            escBinding: this._hasKey('close-shortcut') ? {
                add: fn => Main.wm.addKeybinding('close-shortcut', this._settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
                    Shell.ActionMode.NORMAL, guard(fn, 'close-shortcut')),
                remove: () => Main.wm.removeKeybinding('close-shortcut'),
            } : null,
            onHover: h => this._island.setHover(h),
            onPressChange: p => this._island.setPressed(p),
            onClick: () => this._onClick(),
            onLongPress: () => this._actions.run('island.openApp'),
            onBubbleClick: () => this._onBubbleClick(),
            onSecondaryClick: () => this._toggleControlCentre(),
            onClose: () => this._setExpanded(false),
        });
        this._input.attach();
        reg.onDispose(() => this._input?.destroy());

        this._panel = new PanelHide(reg, {log});
        reg.onDispose(() => this._panel?.restore());
        if (this._hasKey('hide-top-bar'))
            reg.connect(this._settings, 'changed::hide-top-bar', () => this._syncPanel(), 'hide-top-bar');

        this._registerCoreActions();

        // Normal mode only, and ignored while the overview is visible (the island is hidden there).
        if (this._hasKey('toggle-shortcut')) {
            reg.onDispose(() => Main.wm.removeKeybinding('toggle-shortcut'));
            Main.wm.addKeybinding('toggle-shortcut', this._settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
                Shell.ActionMode.NORMAL, guard(() => {
                    if (Main.overview.visible || this._fsHidden)
                        return;
                    this._toggleControlCentre();
                }, 'toggle-shortcut'));
        }

        // Clock (idle content), following org.gnome.desktop.interface clock-format.
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        reg.connect(this._interface, 'changed::clock-format', () => this._tickClock(), 'clock-format');
        this._tickClock();

        // Overview: island fades out, stock panel slides in (PanelHide); alerts wait.
        reg.connect(Main.overview, 'showing', () => this._onOverview(true), 'overview showing');
        reg.connect(Main.overview, 'hiding', () => this._onOverview(false), 'overview hiding');
        // TRUE fullscreen (Meta.Window.is_fullscreen, not mutter's monitor-sized "inFullscreen", which every
        // maximized window is): the island hides and alerts wait; the top-edge barrier reveals it (core/fullscreen.js).
        this._fsHidden = false;
        this._fs = new FullscreenReveal(reg, {
            log,
            now: () => this._now(),
            isExpanded: () => !!this._state?.expanded,
            getRects: () => this._island?.hitRects() ?? [],
            onChange: s => this._onFullscreen(s),
        });
        this._fs.start();
        this._fsStarted = true;     // from here on, hide and reveal animate

        if (Main.layoutManager._startingUp) {
            const h = reg.connect(Main.layoutManager, 'startup-complete', () => {
                reg.disconnect(h);
                this._afterStartup(reg);
            }, 'startup-complete');
        } else {
            this._afterStartup(reg);
        }

        this._viewsLoading = this._loadViews(reg);
        this._renderNow();
    }

    disable() {
        const reg = this._reg;
        if (!reg)
            return;
        for (const s of [...this._sources ?? []].reverse()) {
            try {
                s.stop();
            } catch (e) {
                log('source stop failed:', e?.message);
            }
        }
        this._sources = [];
        this._actions?.clear();
        reg.dispose();
        this._reg = null;
        this._island = null;
        this._input = null;
        this._panel = null;
        this._state = null;
        this._actions = null;
        this._settings = null;
        this._interface = null;
        this._viewsModule = null;
        this._guard = null;
        this._fs = null;
        this._fsHidden = false;
        this._fsStarted = false;
        this._spec = null;
        this._shownAlert = null;
        this._sourcesLoading = null;
        this._viewsLoading = null;
    }

    // ---- start-up ---------------------------------------------------------------------------------------

    _afterStartup(reg) {
        if (!reg.alive)
            return;
        this._syncPanel();
        if (!greetedThisShell && this._bool('greeting-enabled')) {
            greetedThisShell = true;
            const text = this._str('greeting-text');
            this._state.pushAlert('greeting', validateActivity('greeting', {text}), this._now());
            this._requestRender();
        }
        this._sourcesLoading = this._loadSources(reg);
    }

    _syncPanel() {
        if (!this._panel)
            return;
        if (this._bool('hide-top-bar') && !Main.layoutManager._startingUp && !this._guard?.tripped)
            this._panel.hide();
        else
            this._panel.restore();
    }

    async _loadViews(reg) {
        const spec = IslandExtension.VIEWS_MODULE;
        if (!spec)
            return;
        let mod;
        try {
            mod = await import(spec);
        } catch (e) {
            log(`views not loaded (${e?.message}); using the built-in fallback view`);
            return;
        }
        if (!reg.alive || typeof mod?.createView !== 'function')
            return;
        this._viewsModule = mod;
        this._island.setViewFactory((kind, ctx) => mod.createView(kind, ctx));
    }

    async _loadSources(reg) {
        const list = IslandExtension.SOURCE_MODULES;
        await Promise.all(list.map(spec => this._loadSource(reg, spec)));
    }

    async _loadSource(reg, spec) {
        let mod;
        try {
            mod = await import(spec);
        } catch (e) {
            log(`source ${spec} not loaded: ${e?.message}`);
            return;
        }
        if (!reg.alive)
            return;
        const isSource = v => typeof v === 'function' && v.prototype &&
            typeof v.prototype.start === 'function' && typeof v.prototype.stop === 'function';
        const classes = isSource(mod.default) ? [mod.default] : [...new Set(Object.values(mod).filter(isSource))];
        let first = null;
        for (const Cls of classes) {
            let inst = null;
            try {
                inst = new Cls(this._emitFor(reg, spec), {
                    settings: this._settings,
                    now: () => Date.now(),
                    getAnchor: () => this._island?.pill ?? null,
                });
                if (inst.actions && typeof inst.actions === 'object')
                    this._actions.registerAll(inst.actions, inst);
                if (!first && mod.actions && typeof mod.actions === 'object')
                    this._actions.registerAll(mod.actions, inst);
                first ??= inst;
                this._sources.push(inst);
                const r = inst.start();
                if (r && typeof r.catch === 'function')
                    r.catch(e => this._dropSource(inst, spec, e));
            } catch (e) {
                this._dropSource(inst, spec, e);
            }
        }
    }

    _dropSource(inst, spec, e) {
        log(`source ${spec} disabled: ${e?.message}`);
        if (!inst || !this._sources)
            return;
        const i = this._sources.indexOf(inst);
        if (i !== -1)
            this._sources.splice(i, 1);
        try {
            inst.stop();
        } catch {}
    }

    _emitFor(reg, spec) {
        return this._guard((kind, data) => {
            if (!reg.alive || !this._state)
                return;
            if (!ACTIVITY_KINDS.includes(kind)) {
                if (!this._unknownKinds.has(kind)) {
                    this._unknownKinds.add(kind);
                    log(`source ${spec} emitted unknown kind ${kind}; ignored`);
                }
                return;
            }
            const v = data === null || data === undefined ? null : validateActivity(kind, data);
            if (this._state.setActivity(kind, v, this._now()))
                this._requestRender();
        }, `emit ${spec}`);
    }

    // ---- time and rendering -----------------------------------------------------------------------------

    _now() {
        return GLib.get_monotonic_time() / 1000;
    }

    _tickClock() {
        if (!this._reg?.alive)
            return;
        const dt = GLib.DateTime.new_now_local();
        const format = this._interface.get_string('clock-format') === '24h' ? '24h' : '12h';
        this._state.setClock({hour: dt.get_hour(), minute: dt.get_minute(), format});
        this._requestRender();
        this._reg.clearTimer(this._clockTimer);
        const ms = (60 - dt.get_second()) * 1000 - Math.floor(dt.get_microsecond() / 1000) + 50;
        this._clockTimer = this._reg.timeout(Math.max(1000, ms), () => {
            this._clockTimer = 0;
            this._tickClock();
        }, 'clock');
    }

    _requestRender() {
        if (!this._reg?.alive || this._renderTimer)
            return;
        const wait = Math.max(0, RENDER_COALESCE_MS - (this._now() - this._lastRender));
        this._renderTimer = this._reg.timeout(wait, () => {
            this._renderTimer = 0;
            this._renderNow();
        }, 'render');
    }

    _renderNow() {
        if (!this._reg?.alive || !this._guard || this._guard.tripped)
            return;
        try {
            this._renderBody();
        } catch (e) {
            this._guard.report(e, 'render');
        }
    }

    _renderBody() {
        const now = this._now();
        this._state.tick(now);
        const spec = this._state.layout();
        this._spec = spec;
        this._island.render(spec);
        this._input.setExpanded(this._state.expanded);
        this._lastRender = now;
        this._scheduleDeadline();
        this._syncViewTick();
        this._syncAlertLifecycle();
    }

    // Tells the notifications source when a notification drop-in was really shown (it acknowledges it, like the
    // stock banner) and when it ended for good (transient notifications are destroyed). An alert that only went
    // back to the queue (fullscreen, overview, expanded, needs-you card) has not ended.
    _syncAlertLifecycle() {
        const st = this._state;
        const cur = st.alert && !st.isBlocked ? st.alert : null;
        const prev = this._shownAlert ?? null;
        if (prev === cur)
            return;
        this._shownAlert = cur;
        const same = (a, b) => a.kind === b.kind && a.data?.id === b.data?.id;
        if (prev?.kind === 'notification' && !(cur && same(prev, cur)) && !st.queue.some(a => same(a, prev)))
            this._actions.run('notification.ended', prev.data);
        if (cur?.kind === 'notification')
            this._actions.run('notification.shown', cur.data);
    }

    // A 1 s tick for views that count (timer, music position), only while such a view is shown.
    _syncViewTick() {
        const want = this._island.wantsTick;
        if (want && !this._viewTick) {
            this._viewTick = this._reg.interval(1000, () => {
                if (!this._island?.wantsTick) {
                    this._viewTick = 0;
                    return false;
                }
                this._island.tickViews(Date.now());
                return true;
            }, 'view tick');
        } else if (!want && this._viewTick) {
            this._viewTick = this._reg.clearTimer(this._viewTick);
        }
    }

    _scheduleDeadline() {
        this._deadlineTimer = this._reg.clearTimer(this._deadlineTimer);
        const d = this._state.nextDeadline();
        if (d === null)
            return;
        this._deadlineTimer = this._reg.timeout(Math.max(0, d - this._now()), () => {
            this._deadlineTimer = 0;
            this._state.tick(this._now());
            this._renderNow();
        }, 'alert deadline');
    }

    // ---- interaction ------------------------------------------------------------------------------------

    _setExpanded(value) {
        if (this._state?.setExpanded(value, this._now()))
            this._renderNow();
    }

    _toggleExpanded() {
        this._setExpanded(!this._state.expanded);
    }

    // Right-click on the island and Ctrl+Alt+K: the control centre from any state, morphing from what shows;
    // again while it is open closes it and the island returns to the activity.
    _toggleControlCentre() {
        if (this._state?.toggleControlCentre(this._now()))
            this._renderNow();
    }

    _onClick() {
        const spec = this._spec ?? this._state.layout();
        if (this._state.expanded)
            return;     // the expanded card's own buttons handle clicks
        const intent = clickIntent(spec.mainKind, spec.mainData);
        if (intent.action) {
            this._actions.run(intent.action, ...intent.args);
            if (intent.dismiss && this._state.dismissAlert(this._now()))
                this._renderNow();
            return;
        }
        if (spec.mainMode === 'drop' && spec.alert) {
            // usage-alert, timer-done, greeting: a click just dismisses the drop-in.
            if (this._state.dismissAlert(this._now()))
                this._renderNow();
            return;
        }
        this._setExpanded(true);
    }

    _onBubbleClick() {
        if (this._state.swap())
            this._renderNow();
    }

    _registerCoreActions() {
        const a = this._actions;
        a.register('island.close', () => this._setExpanded(false));
        a.register('island.expand', () => this._setExpanded(true));
        a.register('island.toggle', () => this._toggleExpanded());
        a.register('island.controlCentre', () => this._toggleControlCentre());
        a.register('island.dismiss', () => {
            if (this._state.dismissAlert(this._now()))
                this._renderNow();
        });
        a.register('island.overview', () => {
            this._setExpanded(false);
            Main.overview.toggle();
        });
        a.register('island.openApp', () => {
            const spec = this._spec ?? this._state.layout();
            const kind = spec.mainMode === 'expanded' ? spec.main : spec.mainKind;
            const data = spec.mainMode === 'expanded' ? this._state.activities.get(spec.main) : spec.mainData;
            const intent = clickIntent(kind, data, {longPress: true});
            if (intent.action) {
                this._actions.run(intent.action, ...intent.args);
                if (intent.dismiss && this._state.dismissAlert(this._now()))
                    this._renderNow();
            } else if (intent.expand) {
                this._setExpanded(true);
            }
        });
    }

    _onOverview(showing) {
        if (!this._state)
            return;
        if (showing)
            this._state.setExpanded(false, this._now());
        this._island.setOverviewHidden(showing);
        this._state.setBlocked('overview', showing, this._now());
        this._renderNow();
    }

    // fullscreen: a true fullscreen window covers the primary monitor (alerts wait: state.blocked.fullscreen).
    // revealed: the pointer pushed against the top edge, so the island is visible although fullscreen goes on.
    _onFullscreen({fullscreen, revealed}) {
        if (!this._state || !this._island)
            return;
        const changed = this._state.setBlocked('fullscreen', fullscreen, this._now());
        const hidden = fullscreen && !revealed;
        const was = this._fsHidden;
        this._fsHidden = hidden;
        this._island.setFullscreenHidden(hidden, !this._fsStarted);
        if (changed || was !== hidden)
            this._renderNow();
    }

    // Guard tripped: stop sources, give the top bar back, hide the island. disable() still cleans up.
    _quiet() {
        log('quiet state: sources stopped, top bar restored');
        for (const s of [...this._sources ?? []].reverse()) {
            try {
                s.stop();
            } catch {}
        }
        this._sources = [];
        try {
            this._input?.setExpanded(false);
        } catch {}
        try {
            this._panel?.restore();
        } catch {}
        try {
            this._island?.setQuiet();
        } catch {}
    }
}
