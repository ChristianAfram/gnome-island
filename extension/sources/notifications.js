// Notification source: the island shows banners instead of the stock banner.
// Patches ONE method on the Main.messageTray instance: _showNotification() (docs/shell-internals.md section 4). The shell calls it from
// _updateState() when a banner is due, so every gate of the stock tray (urgency, DND, fullscreen, busy) has already been applied.
// The patch takes the item off the tray's queue and hands it to the island, and does what stock does around a banner
// (messageTray.js, GNOME 51):
// - hand-over: n.playSound() (guarded), like stock _updateShowingNotification;
// - once CORE has actually shown the drop-in (action notification.shown): n.acknowledged = true, like
//   _updateShowingNotification. Until then it stays unseen in the calendar list and the unread dot;
// - when the drop-in ends (action notification.ended): a transient notification (n.isTransient) is destroyed with
//   reason EXPIRED, like _hideNotificationCompleted;
// - updates: an update resets acknowledged to false, Source re-emits notification-request-banner, the tray queues the
//   item again and our patch hands it over again. The same Notification keeps the same island id, so CORE replaces
//   the queued or showing entry instead of adding a second one.
// bannerBlocked is never touched.
// Emits 'notification'. Actions: notification.activate, notification.dismiss, notification.shown, notification.ended.
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Tracker, clip, logError, readSetting, safeEmit} from './util.js';

const PATCHED = '_showNotification';
const SETTING = 'notifications-in-island';
const MAX_REFS = 40;
const EXPIRED = 1;   // MessageTray.NotificationDestroyedReason.EXPIRED (messageTray.js, GNOME 51)

let _instance = null;

const ENTITIES = {'&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': '\'', '&#39;': '\''};

/** Pure: notification body markup -> plain text (the view sets text with set_text, never markup). */
export function stripMarkup(text) {
	if (typeof text !== 'string') {
		return '';
	}
	return text.replace(/<[^>]*>/g, '').replace(/&(?:amp|lt|gt|quot|apos|#39);/g, m => ENTITIES[m]);
}

export class NotificationsSource {
	constructor(emit, ctx = {}) {
		this._emit = safeEmit(emit);
		this._ctx = ctx ?? {};
		this._alive = false;
		this._tracker = null;
		this._tray = null;
		this._patch = null;
		this._orig = null;
		this._hadOwn = false;
		this._prevOwn = null;
		this._nextId = 1;
		this._refs = new Map();     // island id -> Notification
		this._ids = new Map();      // Notification -> island id (updates keep their id)
	}

	start() {
		if (this._alive) {
			return;
		}
		this._alive = true;
		_instance = this;
		this._tracker = new Tracker();
		const settings = this._ctx.settings;
		if (settings?.connect) {
			try {
				this._tracker.connect(settings, `changed::${SETTING}`, () => this._apply());
			} catch (error) {
				logError('notifications settings', error);
			}
		}
		this._apply();
	}

	stop() {
		this._alive = false;
		if (_instance === this) {
			_instance = null;
		}
		this._unpatch();
		this._tracker?.close();
		this._tracker = null;
		this._refs.clear();
		this._ids.clear();
	}

	get patched() {
		return !!this._patch && this._tray?.[PATCHED] === this._patch;
	}

	_apply() {
		if (!this._alive) {
			return;
		}
		if (readSetting(this._ctx.settings, SETTING, true)) {
			this._patchTray();
		} else {
			this._unpatch();
		}
	}

	_patchTray() {
		if (this._patch) {
			return;
		}
		const tray = Main.messageTray;
		if (!tray || typeof tray[PATCHED] !== 'function') {
			console.error('[island]', 'notifications: messageTray._showNotification not found, stock banners stay');
			return;
		}
		this._tray = tray;
		this._hadOwn = Object.prototype.hasOwnProperty.call(tray, PATCHED);
		this._prevOwn = this._hadOwn ? tray[PATCHED] : null;
		this._orig = tray[PATCHED];
		const self = this;
		this._patch = function () {
			return self._onShow(this);
		};
		tray[PATCHED] = this._patch;
	}

	_unpatch() {
		const tray = this._tray;
		if (tray && this._patch && tray[PATCHED] === this._patch) {
			if (this._hadOwn) {
				tray[PATCHED] = this._prevOwn;
			} else {
				delete tray[PATCHED];
			}
		}
		// A foreign patch on top of ours keeps our wrapper in its chain; with _patch cleared it passes through to the original.
		this._patch = null;
		this._tray = null;
	}

	_onShow(tray) {
		const orig = this._orig;
		if (!this._alive || !this._patch) {
			return orig?.call(tray);
		}
		try {
			// Take every waiting item: stock would show them one after the other, the island queues them itself (CORE, max 10).
			let guard = 0;
			while (tray._notificationQueue?.length && guard++ < 20) {
				const n = tray._notificationQueue.shift();
				tray.emit('queue-changed');
				if (n) {
					this._handOver(n);
				}
			}
		} catch (error) {
			logError('notifications', error);
		}
		return undefined;
	}

	_idFor(n) {
		let id = this._ids.get(n);
		if (id === undefined) {
			id = this._nextId++;
			this._ids.set(n, id);
			if (this._ids.size > MAX_REFS) {
				this._ids.delete(this._ids.keys().next().value);
			}
		}
		this._refs.delete(id);
		this._refs.set(id, n);
		if (this._refs.size > MAX_REFS) {
			this._refs.delete(this._refs.keys().next().value);
		}
		return id;
	}

	_handOver(n) {
		if (n._destroyed) {
			return;
		}
		const id = this._idFor(n);
		try {
			n.playSound?.();
		} catch (error) {
			logError('notification sound', error);
		}
		const source = n.source;
		const markup = n.use_body_markup ?? n.useBodyMarkup ?? false;
		const body = typeof n.body === 'string' ? n.body : '';
		this._emit('notification', {
			id,
			appName: clip(String(source?.title ?? ''), 80),
			title: clip(typeof n.title === 'string' ? n.title : '', 120),
			body: clip(markup ? stripMarkup(body) : body, 300),
			gicon: n.gicon ?? source?.icon ?? null,
			urgency: Number.isInteger(n.urgency) ? n.urgency : 1,
			ref: n,
		});
	}

	_find(arg) {
		if (arg && typeof arg === 'object') {
			if (typeof arg.activate === 'function') {
				return arg;
			}
			if (arg.ref && typeof arg.ref.activate === 'function') {
				return arg.ref;
			}
			return arg.id !== undefined ? this._refs.get(Number(arg.id)) ?? null : null;
		}
		return this._refs.get(Number(arg)) ?? null;
	}

	activate(arg) {
		const n = this._find(arg);
		if (!n || n._destroyed) {
			return;
		}
		try {
			n.activate();
		} catch (error) {
			logError('notification activate', error);
		}
		try {
			Main.panel.closeCalendar();
		} catch (error) {
			logError('notification closeCalendar', error);
		}
	}

	/** CORE showed the drop-in: acknowledge it, as stock does when its banner shows. */
	shown(arg) {
		const n = this._find(arg);
		if (!n || n._destroyed) {
			return;
		}
		try {
			n.acknowledged = true;
		} catch (error) {
			logError('notification acknowledge', error);
		}
	}

	/** The drop-in ended (expired or dismissed): a transient notification goes away, as stock does after its banner. */
	ended(arg) {
		const n = this._find(arg);
		if (!n || n._destroyed || !n.isTransient) {
			return;
		}
		try {
			n.destroy(EXPIRED);
		} catch (error) {
			logError('notification destroy', error);
		}
	}

	/** Forgets the island's handle. The notification itself stays in the calendar list, unacknowledged. */
	dismiss(arg) {
		const id = arg && typeof arg === 'object' ? Number(arg.id) : Number(arg);
		this._refs.delete(id);
	}
}

const live = () => (_instance?._alive ? _instance : null);

export const actions = {
	'notification.activate': arg => live()?.activate(arg),
	'notification.dismiss': arg => live()?.dismiss(arg),
	'notification.shown': arg => live()?.shown(arg),
	'notification.ended': arg => live()?.ended(arg),
};

export default NotificationsSource;
