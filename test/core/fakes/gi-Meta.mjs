import {Emitter, world} from './world.mjs';

// Meta.Barrier: tracked in world.barriers until destroy() (a leak shows as a leftover barrier).
class Barrier extends Emitter {
	constructor(props = {}) {
		super();
		Object.assign(this, props);
		this.destroyed = false;
		world.barriers.add(this);
	}
	destroy() {
		this.destroyed = true;
		world.barriers.delete(this);
	}
}

// Meta.Window as the island code sees it (test helper: Meta.makeWindow).
class Window extends Emitter {
	constructor(props = {}) {
		super();
		this.fullscreen = false;
		this.minimized = false;
		this.monitor = 0;
		this.workspace = 0;
		this.type = 0;
		Object.assign(this, props);
	}
	is_fullscreen() { return this.fullscreen; }
	get_monitor() { return this.monitor; }
	get_window_type() { return this.type; }
	located_on_workspace(ws) { return ws === undefined || this.workspace === (ws?.index ?? ws); }
}

export default {
	KeyBindingFlags: {NONE: 0, IGNORE_AUTOREPEAT: 16},
	LaterType: {BEFORE_REDRAW: 4},
	KeyBindingAction: {NONE: 0},
	BarrierDirection: {POSITIVE_X: 1, POSITIVE_Y: 2, NEGATIVE_X: 4, NEGATIVE_Y: 8},
	WindowType: {NORMAL: 0, DESKTOP: 1, DOCK: 2, DIALOG: 3, MODAL_DIALOG: 4, TOOLBAR: 5, MENU: 6, UTILITY: 7, SPLASHSCREEN: 8},
	Barrier,
	Window,
};
