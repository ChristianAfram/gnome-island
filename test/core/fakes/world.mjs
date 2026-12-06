// Shared state of the fake desktop: timers, signal connections, actors, keybindings, settings, time.
// Tests read it to check what the extension did and what it left behind.

export const world = {
	now: 0,                     // monotonic ms
	timers: new Map(),          // id -> {due, ms, fn}
	nextTimerId: 1,
	connections: new Set(),     // live {emitter, id, name}
	actors: new Set(),          // live non-fixture actors
	timelines: new Set(),
	keybindings: new Map(),     // name -> handler
	settings: new Map(),        // schema_id -> Map(key -> value)
	settingsObjects: new Set(),
	clock: {hour: 15, minute: 42, second: 10, microsecond: 0},
	logs: [],
	barriers: new Set(),        // live Meta.Barrier fakes
	pointer: {x: 0, y: 500},
	resetters: [],
};

export class Emitter {
	constructor() {
		this._handlers = new Map();
		this._nextHandlerId = 1;
	}

	connect(name, fn) {
		const id = this._nextHandlerId++;
		const entry = {emitter: this, id, name, fn};
		this._handlers.set(id, entry);
		world.connections.add(entry);
		return id;
	}

	disconnect(id) {
		const entry = this._handlers.get(id);
		if (!entry) {
			throw new Error(`no handler ${id} on ${this.constructor.name}`);
		}
		this._handlers.delete(id);
		world.connections.delete(entry);
	}

	connectObject(...args) {
		const owner = args.length % 2 === 1 ? args.pop() : null;
		for (let i = 0; i < args.length; i += 2) {
			const id = this.connect(args[i], args[i + 1]);
			this._handlers.get(id).owner = owner;
		}
	}

	disconnectObject(owner) {
		for (const [id, e] of [...this._handlers]) {
			if (e.owner === owner) {
				this.disconnect(id);
			}
		}
	}

	emit(name, ...args) {
		let ret;
		for (const e of [...this._handlers.values()]) {
			if (e.name === name && this._handlers.has(e.id)) {
				ret = e.fn(this, ...args);
				if (ret === true && /-event$/.test(name)) {
					return ret;     // EVENT_STOP
				}
			}
		}
		return ret;
	}

	handlerCount(name) {
		return [...this._handlers.values()].filter(e => name === undefined || e.name === name).length;
	}
}

export class FakeActor extends Emitter {
	constructor(props = {}) {
		super();
		this.children = [];
		this.parent = null;
		this.destroyed = false;
		this.visible = true;
		this.opacity = 255;
		this.x = 0;
		this.y = 0;
		this.width = 0;
		this.height = 0;
		this.translation_y = 0;
		this.reactive = false;
		this.track_hover = false;
		this.hover = false;
		this.text = '';
		this.classes = new Set();
		this.transitions = 0;
		this.repaints = 0;
		const {style_class: sc, ...rest} = props;
		Object.assign(this, rest);
		for (const c of String(sc ?? '').split(' ').filter(Boolean)) {
			this.classes.add(c);
		}
		if (!props._fixture) {
			world.actors.add(this);
		}
	}

	add_child(c) {
		if (c.parent) {
			throw new Error('actor already has a parent');
		}
		this.children.push(c);
		c.parent = this;
	}

	insert_child_at_index(c, i) {
		if (c.parent) {
			throw new Error('actor already has a parent');
		}
		this.children.splice(i, 0, c);
		c.parent = this;
	}

	remove_child(c) {
		const i = this.children.indexOf(c);
		if (i === -1) {
			throw new Error('not a child');
		}
		this.children.splice(i, 1);
		c.parent = null;
	}

	get_parent() {
		return this.parent;
	}

	contains(a) {
		for (let p = a; p; p = p.parent) {
			if (p === this) {
				return true;
			}
		}
		return false;
	}

	set_child_below_sibling() {}

	destroy() {
		if (this.destroyed) {
			return;
		}
		for (const c of [...this.children]) {
			c.destroy();
		}
		this.emit('destroy');
		this.destroyed = true;
		if (this.parent) {
			this.parent.remove_child(this);
		}
		world.actors.delete(this);
		for (const id of [...this._handlers.keys()]) {
			this.disconnect(id);
		}
	}

	destroy_all_children() {
		for (const c of [...this.children]) {
			c.destroy();
		}
	}

	get mapped() {
		if (this.destroyed || !this.visible) {
			return false;
		}
		return this.parent ? this.parent.mapped || this.parent._fixture === true : !!this._fixture;
	}

	show() { this.visible = true; }
	hide() { this.visible = false; }
	set_position(x, y) { this.x = x; this.y = y; }
	set_size(w, h) { this.width = w; this.height = h; }
	get_transformed_position() {
		let x = this.x, y = this.y + this.translation_y;
		for (let p = this.parent; p; p = p.parent) {
			x += p.x;
			y += p.y + p.translation_y;
		}
		return [x, y];
	}
	get_transformed_size() { return [this.width, this.height]; }
	ease(props) {
		this.transitions++;
		const {duration: _d, mode: _m, onComplete, ...vals} = props;
		Object.assign(this, vals);
		onComplete?.();
	}
	remove_all_transitions() {}
	queue_repaint() { this.repaints++; }
	add_style_class_name(n) { this.classes.add(n); }
	remove_style_class_name(n) { this.classes.delete(n); }
	has_style_class_name(n) { return this.classes.has(n); }
	set_pivot_point(x, y) { this.pivot = [x, y]; }
	set_scale(x, y) { this.scale_x = x; this.scale_y = y; }
	add_effect_with_name(name, fx) { (this.effects ??= new Map()).set(name, fx); fx.actor = this; }
	get_effect(name) { return this.effects?.get(name) ?? null; }
	remove_effect(fx) { for (const [n, f] of this.effects ?? []) { if (f === fx) { this.effects.delete(n); } } }
	set_text(t) { this.text = String(t); }
	get_text() { return this.text; }
	set_style() {}
}

// Global stage / display / compositor (the shell's `global`).
class FakeStage extends FakeActor {}
class FakeDisplay extends Emitter {
	constructor() {
		super();
		this.windows = [];          // bottom to top
		this.focus_window = null;
	}
	get_current_time() { return Math.round(world.now); }
	list_all_windows() { return [...this.windows]; }
	sort_windows_by_stacking(list) { return this.windows.filter(w => list.includes(w)); }
}
class FakeWorkspaceManager extends Emitter {
	constructor() {
		super();
		this.active = 0;
	}
	get_active_workspace() { return {index: this.active}; }
}

export const fakeGlobal = {
	stage: new FakeStage({_fixture: true}),
	display: new FakeDisplay(),
	workspace_manager: new FakeWorkspaceManager(),
	get_pointer: () => [world.pointer.x, world.pointer.y, 0],
	compositor: {get_laters: () => ({add: () => 1, remove: () => {}})},
	get_current_time: () => Math.round(world.now),
};

export function fireDueTimers() {
	let fired = 0;
	for (;;) {
		const due = [...world.timers.entries()].filter(([, t]) => t.due <= world.now).sort((a, b) => a[1].due - b[1].due || a[0] - b[0]);
		if (!due.length) {
			return fired;
		}
		const [id, t] = due[0];
		fired++;
		const keep = t.fn();
		if (!world.timers.has(id)) {
			continue;       // removed itself (Source.remove) while running
		}
		if (keep === true) {
			t.due = world.now + Math.max(1, t.ms);
		} else {
			world.timers.delete(id);
		}
		if (fired > 10000) {
			throw new Error('timer storm');
		}
	}
}

// Advance monotonic time, firing timers in due order at their due time (and frames when frameMs is given).
export function advance(ms, {frameMs = 0} = {}) {
	const end = world.now + ms;
	let nextFrame = frameMs > 0 ? world.now + frameMs : Infinity;
	fireDueTimers();
	for (let guard = 0; guard < 1e6; guard++) {
		const nextTimer = Math.min(...[...world.timers.values()].map(t => t.due), Infinity);
		const next = Math.min(nextTimer, nextFrame, end);
		if (next > end || (next === end && nextTimer > end && nextFrame > end)) {
			world.now = end;
			fireDueTimers();
			return;
		}
		world.now = Math.max(world.now, next);
		if (next === nextFrame) {
			frame(frameMs);
			nextFrame += frameMs;
		}
		fireDueTimers();
		if (world.now >= end && nextTimer > end) {
			return;
		}
	}
	throw new Error('advance: too many steps');
}

// One frame on every playing timeline.
export function frame(dtMs = 1000 / 60) {
	for (const tl of [...world.timelines]) {
		if (tl._playing) {
			tl._delta = dtMs;
			tl.emit('new-frame', dtMs);
		}
	}
}

export function setSetting(schema, key, value) {
	if (!world.settings.has(schema)) {
		world.settings.set(schema, new Map());
	}
	world.settings.get(schema).set(key, value);
	for (const s of world.settingsObjects) {
		if (s.schema_id === schema) {
			s.emit(`changed::${key}`, key);
		}
	}
}

export function defaultSettings() {
	world.settings = new Map([
		['org.gnome.shell.extensions.island', new Map([
			['hide-top-bar', true], ['replace-osd', true], ['notifications-in-island', true], ['agent-approvals', true],
			['greeting-enabled', true], ['greeting-text', 'hey Chris'],
			['toggle-shortcut', ['<Control><Alt>k']], ['close-shortcut', ['Escape']],
		])],
		['org.gnome.desktop.interface', new Map([['clock-format', '12h']])],
		['org.gnome.desktop.notifications', new Map([['show-banners', true]])],
	]);
}

export function reset() {
	world.now = 1000000;
	world.timers = new Map();
	world.nextTimerId = 1;
	world.connections = new Set();
	world.actors = new Set();
	world.timelines = new Set();
	world.barriers = new Set();
	world.pointer = {x: 0, y: 500};
	fakeGlobal.display.windows = [];
	fakeGlobal.display.focus_window = null;
	fakeGlobal.workspace_manager.active = 0;
	world.keybindings = new Map();
	world.settingsObjects = new Set();
	world.clock = {hour: 15, minute: 42, second: 10, microsecond: 0};
	world.logs = [];
	defaultSettings();
	// stage/display keep their identity; drop their handlers
	for (const em of [fakeGlobal.stage, fakeGlobal.display, fakeGlobal.workspace_manager]) {
		em._handlers = new Map();
	}
	for (const r of world.resetters) {
		r();
	}
}

// Live state left behind by the code under test (fixture handlers excluded).
export function leftovers() {
	return {
		timers: world.timers.size,
		connections: world.connections.size,
		actors: world.actors.size,
		playingTimelines: [...world.timelines].filter(t => t._playing).length,
		timelineHandlers: [...world.timelines].reduce((n, t) => n + t.handlerCount(), 0),
		keybindings: world.keybindings.size,
	};
}

defaultSettings();
