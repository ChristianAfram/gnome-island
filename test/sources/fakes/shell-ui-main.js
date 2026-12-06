import { world, Emitter } from './world.mjs';

// Fake of resource:///org/gnome/shell/ui/main.js. Tests call resetMain() for a fresh desktop.
export class OsdWindowManager {
	constructor() { this.shown = []; }
	_showOsdWindow(monitorIndex, icon, label, level, maxLevel) { this.shown.push({ monitorIndex, icon, label, level, maxLevel }); }
	show(icon, label, levels) { for (const [i, v] of Object.entries(levels)) { this._showOsdWindow(Number(i), icon, label, v.level, v.maxLevel); } }
	showOne(i, icon, label, level, maxLevel) { this.show(icon, label, { [i]: { level, maxLevel } }); }
	showAll(icon, label, level, maxLevel) { this._showOsdWindow(0, icon, label, level, maxLevel); }
}

export class MessageTray extends Emitter {
	constructor() {
		super();
		this._notificationQueue = [];
		this.stockShown = [];
	}
	_showNotification() { this.stockShown.push(this._notificationQueue.shift()); }
	/** What stock _updateState does when a banner is due. */
	updateState() { if (this._notificationQueue.length) { this._showNotification(); } }
}

export let osdWindowManager;
export let messageTray;
export let layoutManager;
export let panel;
export let screenshotUI;
export let brightnessManager;
export let overview;

export function setBrightnessManager(m) { brightnessManager = m; }

export function activateWindow(win) { world.activated.push(win); }

export function resetMain() {
	osdWindowManager = new OsdWindowManager();
	messageTray = new MessageTray();
	layoutManager = { primaryIndex: 0 };
	const qsMenu = Object.assign(new Emitter(), {
		isOpen: false,
		_boxPointer: { positions: [], setPosition(actor, align) { this.positions.push([actor, align]); } },
		open() { if (!this.isOpen) { this.isOpen = true; this.emit('open-state-changed', true); } },
		close() { if (this.isOpen) { this.isOpen = false; this.emit('open-state-changed', false); } },
	});
	panel = {
		closed: 0,
		closeCalendar() { this.closed++; },
		statusArea: { quickSettings: { menu: qsMenu, _bluetooth: undefined } },
	};
	screenshotUI = Object.assign(new Emitter(), { screencast_in_progress: false });
	brightnessManager = null;
	overview = {};
	world.main = { qsMenu };
}
resetMain();
