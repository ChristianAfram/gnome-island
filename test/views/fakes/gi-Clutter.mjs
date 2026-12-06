import {world, Emitter} from './world.mjs';

class Timeline extends Emitter {
    constructor({actor = null, duration = 1000, repeat_count: rc = 0} = {}) {
        super();
        if (!actor)
            throw new Error('Timeline needs an actor (frame clock)');
        this.actor = actor;
        this.duration = duration;
        this.repeat_count = rc;
        this._playing = false;
        world.timelines.add(this);
    }

    start() {
        if (this.actor.destroyed)
            throw new Error('timeline on a destroyed actor');
        this._playing = true;
    }

    stop() { this._playing = false; }
    is_playing() { return this._playing; }
}

class LayoutManager {}
const Clutter = {
    Timeline,
    FixedLayout: class extends LayoutManager {},
    BinLayout: class extends LayoutManager {},
    BoxLayout: class extends LayoutManager {},
    EVENT_STOP: true,
    EVENT_PROPAGATE: false,
    ActorAlign: {FILL: 0, START: 1, CENTER: 2, END: 3},
    Orientation: {HORIZONTAL: 0, VERTICAL: 1},
    AnimationMode: {LINEAR: 1, EASE_OUT_QUAD: 3, EASE_OUT_CUBIC: 6, EASE_OUT_QUINT: 12},
    ScrollDirection: {UP: 0, DOWN: 1, LEFT: 2, RIGHT: 3, SMOOTH: 4},
};
export default Clutter;
