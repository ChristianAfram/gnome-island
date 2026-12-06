// HUD source: takes over the stock volume / brightness OSD.
// Patches ONE method on the Main.osdWindowManager instance, _showOsdWindow(monitorIndex, icon, label, level, maxLevel). Every public
// path (show, showOne, showAll, the D-Bus ShowOSD call, the volume sliders, BrightnessManager) ends there (shell 51, ui/osdWindow.js).
// Just Perfection replaces show/showOne/showAll on the instance when its "osd" option is off; we never touch those, and on stop we
// delete only our own property, and only if it is still ours (docs/shell-internals.md section 3).
// When the island cannot be seen (primary monitor fullscreen, overview visible, island faded out or in its quiet/error
// state) the call passes through to the original, so the stock OSD shows instead of nothing.
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Tracker, clamp01, clip, logError, readSetting, safeEmit} from './util.js';

export const HUD_CLEAR_MS = 1500;
const PATCHED = '_showOsdWindow';

/** Pure: the first themed name of an icon, or its string form, or ''. */
export function iconNameOf(icon) {
	try {
		const names = icon?.get_names?.();
		if (names && names.length) {
			return clip(String(names[0]), 120);
		}
		const s = icon?.to_string?.();
		return typeof s === 'string' ? clip(s, 200) : '';
	} catch {
		return '';
	}
}

/** Pure: what kind of HUD is this? */
export function hudKind(iconName) {
	const n = String(iconName ?? '').toLowerCase();
	if (/brightness|backlight/.test(n)) {
		return 'brightness';
	}
	if (/volume|audio|microphone|sound/.test(n)) {
		return 'volume';
	}
	return 'other';
}

/** Pure. level is relative to maxLevel (amplified volume gives level up to maxLevel): the bar value is level / maxLevel. */
export function hudData(icon, label, level, maxLevel) {
	const iconName = iconNameOf(icon);
	const max = Number.isFinite(maxLevel) && maxLevel > 0 ? Math.max(1, maxLevel) : 1;
	const lv = Number.isFinite(level) ? level : 0;
	return {kind: hudKind(iconName), iconName, level: clamp01(lv / max), maxLevel: max, label: clip(typeof label === 'string' ? label : '', 120)};
}

export class OsdSource {
	constructor(emit, ctx = {}) {
		this._emit = safeEmit(emit);
		this._ctx = ctx ?? {};
		this._alive = false;
		this._tracker = null;
		this._mgr = null;
		this._patch = null;
		this._orig = null;
		this._hadOwn = false;
		this._prevOwn = null;
		this._clearId = 0;
		this._shown = false;
	}

	start() {
		if (this._alive) {
			return;
		}
		this._alive = true;
		this._tracker = new Tracker();
		const mgr = Main.osdWindowManager;
		if (!mgr || typeof mgr[PATCHED] !== 'function') {
			console.error('[island]', 'osd: osdWindowManager._showOsdWindow not found, stock OSD stays');
			return;
		}
		this._mgr = mgr;
		this._hadOwn = Object.prototype.hasOwnProperty.call(mgr, PATCHED);
		this._prevOwn = this._hadOwn ? mgr[PATCHED] : null;
		this._orig = mgr[PATCHED];
		const self = this;
		this._patch = function (monitorIndex, icon, label, level, maxLevel) {
			return self._onShow(this, monitorIndex, icon, label, level, maxLevel);
		};
		mgr[PATCHED] = this._patch;
	}

	stop() {
		this._alive = false;
		const mgr = this._mgr;
		if (mgr && this._patch && mgr[PATCHED] === this._patch) {
			if (this._hadOwn) {
				mgr[PATCHED] = this._prevOwn;
			} else {
				delete mgr[PATCHED];
			}
		}
		// If someone patched on top of us, our wrapper stays in their chain and passes straight through (_alive is false).
		this._mgr = null;
		this._clearId = 0;
		this._tracker?.close();
		this._tracker = null;
		this._shown = false;
	}

	/** Can the user see the island right now? (getAnchor() is the pill; any faded ancestor means it is hidden.) */
	_islandVisible() {
		if (Main.overview?.visible) {
			return false;
		}
		if (Main.layoutManager?.primaryMonitor?.inFullscreen) {
			return false;
		}
		const anchor = typeof this._ctx.getAnchor === 'function' ? this._ctx.getAnchor() : undefined;
		if (anchor === undefined) {
			return true;    // no island to ask (stand-alone use): trust the setting
		}
		if (!anchor || anchor.mapped === false) {
			return false;
		}
		for (let a = anchor, i = 0; a && i < 32; a = a.get_parent?.() ?? null, i++) {
			if (a.opacity === 0 || a.visible === false) {
				return false;
			}
		}
		return true;
	}

	_onShow(self, monitorIndex, icon, label, level, maxLevel) {
		const orig = this._orig;
		const passThrough = () => orig?.call(self, monitorIndex, icon, label, level, maxLevel);
		try {
			if (!this._alive || !readSetting(this._ctx.settings, 'replace-osd', true) ||
				monitorIndex !== Main.layoutManager.primaryIndex || !this._islandVisible()) {
				return passThrough();
			}
			this._emit('hud', hudData(icon, label, level, maxLevel));
			this._shown = true;
			this._tracker.clear(this._clearId);
			this._clearId = this._tracker.timeout(HUD_CLEAR_MS, () => {
				this._clearId = 0;
				if (this._shown) {
					this._shown = false;
					this._emit('hud', null);
				}
			});
			return undefined; // stock OSD suppressed on the primary monitor
		} catch (error) {
			logError('osd', error);
			try {
				return passThrough();
			} catch (e2) {
				logError('osd fallback', e2);
				return undefined;
			}
		}
	}
}

export default OsdSource;
