import {world, Emitter} from './world.mjs';
class Timeline extends Emitter {
	constructor({actor = null, duration = 1000, repeat_count: rc = 0} = {}) {
		super();
		this.actor = actor;
		this.duration = duration;
		this.repeat_count = rc;
		this._playing = false;
		this._delta = 0;
		world.timelines.add(this);
	}
	start() { this._playing = true; this._delta = 0; }
	stop() { this._playing = false; }
	is_playing() { return this._playing; }
	get_delta() { return this._delta; }
}
class LayoutManager {}
// Event factory for tests.
export function makeEvent({type, x = 0, y = 0, button = 1, key = 0}) {
	return {type: () => type, get_coords: () => [x, y], get_button: () => button, get_key_symbol: () => key, get_time: () => world.now};
}
const Clutter = {
	Timeline,
	FixedLayout: class extends LayoutManager {}, BinLayout: class extends LayoutManager {}, BoxLayout: class extends LayoutManager {},
	EVENT_STOP: true, EVENT_PROPAGATE: false,
	EventType: {NOTHING: 0, KEY_PRESS: 1, KEY_RELEASE: 2, MOTION: 3, ENTER: 4, LEAVE: 5, BUTTON_PRESS: 6, BUTTON_RELEASE: 7, SCROLL: 8, TOUCH_BEGIN: 9},
	KEY_Escape: 65307,
	AnimationMode: {LINEAR: 1, EASE_IN_QUAD: 2, EASE_OUT_QUAD: 3, EASE_OUT_CUBIC: 6, EASE_OUT_QUINT: 12},
	ScrollDirection: {UP: 0, DOWN: 1, LEFT: 2, RIGHT: 3, SMOOTH: 4},
	ActorAlign: {FILL: 0, START: 1, CENTER: 2, END: 3},
	Orientation: {HORIZONTAL: 0, VERTICAL: 1},
	makeEvent,
};
export default Clutter;
