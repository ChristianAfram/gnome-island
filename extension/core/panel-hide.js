// Hides the stock top bar on the desktop and slides it in for the overview (docs/shell-internals.md s.1).
// Recipe (after review, 2026-12-06): panelBox is RE-TRACKED with {affectsStruts:false, trackFullscreen:true}
// instead of being left untracked. affectsStruts:false removes the strut (windows get the full height);
// trackFullscreen:true keeps the layout manager in charge of panelBox.visible, so it is hidden over a
// fullscreen window and shown again after it, in the overview and after an unlock that happened while a window
// was fullscreen (an untracked panel would keep the stale visible=false forever). The panel stays mapped on the
// desktop (menus and the toggle-quick-settings / toggle-message-tray shortcuts check `indicator.mapped`), and
// translation_y = -height moves it off screen. restore() re-tracks it with the stock params, so the layout
// manager sets `visible` again, and only touches what is still ours.
// Just Perfection's own settings are never touched; if it already moved the panel, we leave the panel alone.

import Clutter from 'gi://Clutter';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {PANEL_SLIDE_MS} from '../lib/geometry.js';

export const HIDDEN_TRACK = Object.freeze({affectsStruts: false, trackFullscreen: true});
export const STOCK_TRACK = Object.freeze({affectsStruts: true, trackFullscreen: true});

// untrack (harmless when not tracked) then track with fresh params: never "re-track existing chrome actor".
function retrack(lm, actor, params, log) {
    try {
        lm.untrackChrome(actor);
    } catch (e) {
        log('untrackChrome:', e?.message);
    }
    try {
        lm.trackChrome(actor, {...params});
        return true;
    } catch (e) {
        log('trackChrome:', e?.message);
        return false;
    }
}

export class PanelHide {
    constructor(registry, {onOverview = null, log = (...a) => console.error('[island]', ...a)} = {}) {
        this._reg = registry;
        this._onOverview = onOverview;
        this._log = log;
        this._hidden = false;
        this._saved = null;
        this._handles = [];
        this._inOverview = false;
    }

    get hidden() {
        return this._hidden;
    }

    hide() {
        if (this._hidden || !this._reg.alive)
            return false;
        const lm = Main.layoutManager;
        const pb = lm.panelBox;
        if (!pb || pb.get_parent() !== lm.uiGroup) {
            this._log('panelBox is not in uiGroup (another extension manages it); not hiding the top bar');
            return false;
        }
        this._saved = {translation_y: pb.translation_y, reactive: pb.reactive};
        this._hidden = true;
        retrack(lm, pb, HIDDEN_TRACK, this._log);
        this._inOverview = !!Main.overview.visible;
        pb.remove_all_transitions();
        pb.translation_y = this._target();
        pb.reactive = this._inOverview ? this._saved.reactive : false;

        const r = this._reg;
        this._handles.push(
            r.connect(Main.overview, 'showing', () => this._slide(true), 'overview showing'),
            r.connect(Main.overview, 'hiding', () => this._slide(false), 'overview hiding'),
            r.connect(pb, 'notify::height', () => this._reapply(), 'panel height'),
            r.connect(lm, 'monitors-changed', () => this._reapply(), 'monitors-changed'),
            r.connect(Main.sessionMode, 'updated', () => this._reapply(), 'session updated'));
        return true;
    }

    _target() {
        const pb = Main.layoutManager.panelBox;
        return this._inOverview ? 0 : -pb.height;
    }

    _reapply() {
        if (!this._hidden)
            return;
        const pb = Main.layoutManager.panelBox;
        pb.remove_all_transitions();
        pb.translation_y = this._target();
    }

    _slide(showing) {
        if (!this._hidden)
            return;
        this._inOverview = showing;
        const pb = Main.layoutManager.panelBox;
        pb.remove_all_transitions();
        pb.reactive = showing ? this._saved.reactive : false;
        pb.ease({
            translation_y: this._target(),
            duration: PANEL_SLIDE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
        this._onOverview?.(showing);
    }

    restore() {
        if (!this._hidden)
            return false;
        this._hidden = false;
        for (const h of this._handles)
            this._reg.disconnect(h);
        this._handles = [];
        const lm = Main.layoutManager;
        const pb = lm.panelBox;
        if (!pb)
            return false;
        pb.remove_all_transitions();
        if (pb.get_parent() !== lm.uiGroup) {
            this._log('panelBox moved by someone else while hidden; not restoring it');
            return false;
        }
        pb.translation_y = this._saved.translation_y;
        pb.reactive = this._saved.reactive;
        // Stock params back; the layout manager sets panelBox.visible from the fullscreen state on track.
        retrack(lm, pb, STOCK_TRACK, this._log);
        return true;
    }
}
