// Fake Main: layoutManager (chrome tracking like ui/layout.js), overview, sessionMode, wm keybindings,
// panel, messageTray and osdWindowManager placeholders.
import {world, Emitter, FakeActor} from './world.mjs';

class LayoutManager extends Emitter {
	constructor() {
		super();
		this._reset();
	}
	_reset() {
		this._handlers = new Map();
		this.uiGroup = new FakeActor({_fixture: true, name: 'uiGroup'});
		this.overviewGroup = new FakeActor({_fixture: true, name: 'overviewGroup'});
		this.panelBox = new FakeActor({_fixture: true, name: 'panelBox', height: 32, width: 3440, reactive: true});
		this.uiGroup.add_child(this.panelBox);
		this.primaryMonitor = {x: 0, y: 0, width: 3440, height: 1440, index: 0, inFullscreen: false};
		this.monitors = [this.primaryMonitor];
		this.primaryIndex = 0;
		this._startingUp = false;
		this._inOverview = false;
		this._trackedActors = [{actor: this.panelBox, affectsStruts: true, trackFullscreen: true}];
	}
	// Like ui/layout.js _updateActorVisibility: a trackFullscreen actor is hidden while the window group is
	// visible (not in the overview) and its monitor is fullscreen.
	_updateActorVisibility(d) {
		if (!d.trackFullscreen) {
			return;
		}
		d.actor.visible = !(!this._inOverview && this.primaryMonitor.inFullscreen);
	}
	_updateVisibility() {
		this._trackedActors.forEach(d => this._updateActorVisibility(d));
	}
	_findActor(a) { return this._trackedActors.findIndex(d => d.actor === a); }
	_trackActor(actor, params = {}) {
		if (this._findActor(actor) !== -1) {
			throw new Error('trying to re-track existing chrome actor');
		}
		const d = {actor, affectsStruts: !!params.affectsStruts, trackFullscreen: !!params.trackFullscreen};
		this._trackedActors.push(d);
		this._updateActorVisibility(d);
	}
	_untrackActor(actor) {
		const i = this._findActor(actor);
		if (i !== -1) {
			this._trackedActors.splice(i, 1);
		}
	}
	addChrome(actor, params) { this.uiGroup.add_child(actor); this._trackActor(actor, params); }
	addTopChrome(actor, params) { this.uiGroup.add_child(actor); this._trackActor(actor, params); }
	trackChrome(actor, params = {}) { this._trackActor(actor, params); }
	untrackChrome(actor) { this._untrackActor(actor); }
	removeChrome(actor) { this.uiGroup.remove_child(actor); this._untrackActor(actor); }
	tracked(actor) { return this._trackedActors.find(d => d.actor === actor) ?? null; }
	findMonitorForActor() { return this.primaryMonitor; }
}

class Overview extends Emitter {
	constructor() { super(); this.visible = false; this.toggles = 0; this._mkSearch(); }
	// searchEntry sits in an St.Bin like in overviewControls.js (_searchEntryBin).
	_mkSearch() {
		this.searchEntry = new FakeActor({_fixture: true, name: 'searchEntry'});
		this.searchBin = new FakeActor({_fixture: true, name: 'searchEntryBin'});
		this.searchBin.add_child(this.searchEntry);
	}
	toggle() { this.toggles++; }
	show() {}
	hide() {}
}

class WM {
	constructor() { this.bindingInfo = new Map(); }
	addKeybinding(name, settings, flags, modes, handler) {
		if (world.keybindings.has(name)) {
			return 0;   // mutter refuses a second binding of the same name
		}
		settings.get_strv(name);   // throws when the key is missing, like mutter
		world.keybindings.set(name, handler);
		this.bindingInfo.set(name, {flags, modes});
		return 1;
	}
	removeKeybinding(name) { world.keybindings.delete(name); }
}

export const layoutManager = new LayoutManager();
export const overview = new Overview();
export const sessionMode = new Emitter();
sessionMode.isLocked = false;
sessionMode.hasWindows = true;
export const wm = new WM();
export const panel = {height: 32, statusArea: {}, closeCalendar() {}, closeQuickSettings() {}};
export const messageTray = new Emitter();
export const osdWindowManager = {};

world.resetters.push(() => {
	layoutManager._reset();
	overview._handlers = new Map();
	overview.visible = false;
	overview.toggles = 0;
	overview._mkSearch();
	sessionMode._handlers = new Map();
	messageTray._handlers = new Map();
	wm.bindingInfo = new Map();
});
