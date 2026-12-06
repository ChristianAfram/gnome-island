// Shared state of the fake shell for VIEWS tests: time, timers, live actors, timelines, connections.
export const world = {
    now: 1000,                  // monotonic ms
    timers: new Map(),
    nextTimerId: 1,
    actors: new Set(),          // live (not destroyed) actors
    timelines: new Set(),       // live timelines
    connections: new Set(),
    weekStart: 1,               // what Shell.util_get_week_start() returns
};

export function resetWorld() {
    world.now = 1000;
    world.timers.clear();
    world.actors.clear();
    world.timelines.clear();
    world.connections.clear();
    world.weekStart = 1;
}

export class Emitter {
    constructor() {
        this._handlers = new Map();
        this._nextId = 1;
    }

    connect(name, fn) {
        const id = this._nextId++;
        const e = {emitter: this, id, name, fn};
        this._handlers.set(id, e);
        world.connections.add(e);
        return id;
    }

    disconnect(id) {
        const e = this._handlers.get(id);
        if (!e)
            throw new Error(`no handler ${id}`);
        this._handlers.delete(id);
        world.connections.delete(e);
    }

    _dropHandlers() {
        for (const e of this._handlers.values())
            world.connections.delete(e);
        this._handlers.clear();
    }

    emit(name, ...args) {
        let ret;
        for (const e of [...this._handlers.values()]) {
            if (e.name === name && this._handlers.has(e.id)) {
                ret = e.fn(this, ...args);
                if (ret === true && /-event$/.test(name))
                    return ret;
            }
        }
        return ret;
    }

    handlerCount(name) {
        return [...this._handlers.values()].filter(e => name === undefined || e.name === name).length;
    }
}

/** Run every playing timeline for `ms` in frames of 16 ms. */
export function runFrames(ms, step = 16) {
    const end = world.now + ms;
    while (world.now < end) {
        world.now = Math.min(end, world.now + step);
        for (const t of [...world.timelines]) {
            if (t._playing)
                t.emit('new-frame', 0);
        }
    }
}

/** Depth-first walk of an actor tree. */
export function* walk(actor) {
    yield actor;
    for (const c of actor.children ?? [])
        yield* walk(c);
}

export const findAll = (root, pred) => [...walk(root)].filter(pred);
export const byClass = (root, cls) => findAll(root, a => a.classes?.has(cls));
export const texts = root => findAll(root, a => typeof a.text === 'string' && a.text && a.isLabel).map(a => a.text);
