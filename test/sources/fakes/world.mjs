// Shared state of the fake desktop. Tests build a world with reset(), run a source, then look at what it did.
// Strict on purpose: removing an unknown timer, disconnecting an unknown signal id or unsubscribing twice throws, so a
// double-undo in a source fails a test instead of passing silently.

export class GError extends Error {
	constructor(message, code = 'failed') {
		super(message);
		this.code = code;
	}
	matches(_domain, code) {
		return this.code === code;
	}
}

export const world = {};

export class Emitter {
	constructor() {
		this._handlers = new Map();
		this._nextId = 1;
	}
	connect(name, fn) {
		const id = world.nextSignalId++;
		this._handlers.set(id, { name, fn });
		world.liveSignals++;
		return id;
	}
	disconnect(id) {
		if (!this._handlers.delete(id)) {
			throw new Error(`disconnect: unknown signal id ${id}`);
		}
		world.liveSignals--;
	}
	emit(name, ...args) {
		for (const { name: n, fn } of [...this._handlers.values()]) {
			if (n === name) {
				fn(this, ...args);
			}
		}
	}
	handlerCount(name) {
		return [...this._handlers.values()].filter(h => !name || h.name === name).length;
	}
}

export function reset() {
	world.now = 0; // monotonic ms
	world.epoch = 1_800_000_000_000; // Date.now() stand-in used by tests via ctx.now
	world.nextId = 1;
	world.nextSignalId = 1;
	world.liveSignals = 0;
	world.timers = new Map();
	world.removedTimers = 0;
	world.pending = [];
	world.subs = new Map(); // id -> {conn, args}
	world.nextSub = 1;
	world.watches = new Map(); // id -> {name, appeared, vanished}
	world.nextWatch = 1;
	world.owners = new Set(); // well-known names that currently have an owner (session bus)
	world.proxyMakers = new Map(); // `${name}|${path}|${iface}` -> () => FakeProxy | throws
	world.dbusCalls = []; // {bus, name, path, iface, method, params}
	world.dbusHandler = null; // (call) => reply value | throws
	world.files = new Map(); // path -> string
	world.uris = new Map(); // uri -> {pixels...} for art
	world.httpArt = new Map(); // url -> {status, length, pixbuf}
	world.soupMissing = false;
	world.settings = new Map(); // schema -> FakeSettings
	world.fatalSettingsReads = 0;
	world.settingWrites = []; // [schema, key, value] of every set_boolean
	world.apps = new Map(); // desktop id -> {activate()}
	world.launched = [];
	world.activated = []; // windows passed to Main.activateWindow
	world.cancellables = [];
	world.logs = [];
	world.nmClient = null;
	world.mixer = null;
	world.systemCalls = [];
	world.streams = [];
	world.windows = [];
	world.rfkill = null;
	world.rfkillThrows = false;
}
reset();

export const defer = fn => world.pending.push(fn);

/** Runs every queued async callback, and the promise continuations they cause, until nothing is left. */
export async function settle(max = 400) {
	// A few idle rounds in a row: dynamic imports and promise chains need more than one turn of the event loop.
	let idle = 0;
	for (let i = 0; i < max; i++) {
		await new Promise(r => setTimeout(r, 0));
		if (world.pending.length === 0) {
			if (++idle >= 3) {
				return;
			}
			continue;
		}
		idle = 0;
		const batch = world.pending.splice(0);
		for (const fn of batch) {
			fn();
		}
	}
	throw new Error('settle: did not settle');
}

/** Moves the clock forward and fires due timers (a timer that returns true repeats). */
export async function advance(ms) {
	await settle();
	const end = world.now + ms;
	for (;;) {
		let next = null;
		for (const [id, t] of world.timers) {
			if (t.at <= end && (!next || t.at < next.t.at)) {
				next = { id, t };
			}
		}
		if (!next) {
			break;
		}
		world.now = Math.max(world.now, next.t.at);
		const keep = next.t.fn();
		if (keep === true && world.timers.has(next.id)) {
			next.t.at = world.now + next.t.ms;
		} else {
			world.timers.delete(next.id);
		}
		await settle();
	}
	world.now = end;
	await settle();
}

export const outstanding = () => ({
	timers: world.timers.size,
	signals: world.liveSignals,
	subs: world.subs.size,
	watches: world.watches.size,
});

export function installGlobal(extra = {}) {
	const wm = Object.assign(new Emitter(), {
		_n: 3, _active: 0, _spaces: [],
		get_n_workspaces() { return this._n; },
		get_active_workspace_index() { return this._active; },
		get_workspace_by_index(i) { return this._spaces[i] ?? (this._spaces[i] = { activate: t => { world.activatedWorkspace = [i, t]; this._active = i; } }); },
	});
	const controller = Object.assign(new Emitter(), {});
	globalThis.global = {
		workspace_manager: wm,
		backend: { get_remote_access_controller: () => controller },
		display: { get_tab_list: () => world.windows },
		get_window_actors: () => world.windows.map(w => ({ meta_window: w })),
		get_current_time: () => 4242,
		_controller: controller,
		...extra,
	};
	return globalThis.global;
}
