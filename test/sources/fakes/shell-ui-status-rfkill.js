// Fake of resource:///org/gnome/shell/ui/status/rfkill.js (GNOME 51): getRfkillManager() returns one shared
// GObject with airplane-mode (rw) and show-airplane-mode, notifying through notify::<prop>.
import { world, Emitter } from './world.mjs';

export class FakeRfkill extends Emitter {
	constructor() {
		super();
		this._on = false;
		this._show = true;
		this.writes = [];
	}
	get airplaneMode() { return this._on; }
	set airplaneMode(v) { this.writes.push(v); this._on = !!v; this.emit('notify::airplane-mode'); }
	get showAirplaneMode() { return this._show; }
	setShow(v) { this._show = !!v; this.emit('notify::show-airplane-mode'); }
}

export function getRfkillManager() {
	if (world.rfkillThrows) {
		throw new Error('no rfkill');
	}
	if (!world.rfkill) {
		world.rfkill = new FakeRfkill();
	}
	return world.rfkill;
}
