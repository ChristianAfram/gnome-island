import { world, defer, Emitter, GError } from './world.mjs';
import GLib from './gi-GLib.mjs';

const { Variant } = GLib;

export class Cancellable {
	constructor() {
		this.cancelled = false;
		world.cancellables.push(this);
	}
	cancel() { this.cancelled = true; }
	is_cancelled() { return this.cancelled; }
}
const cancelledError = () => new GError('Operation was cancelled', 19);

/**
 * An input stream of `size` bytes that "contains" the picture `pixbuf` (spec for the GdkPixbuf fake). Counts what is
 * read so tests can check the cap. size = Infinity models an endless server body.
 */
export function fakeStream(pixbuf, size = 100) {
	const st = {
		pixbuf, size, readBytes: 0, closed: false,
		read_bytes_async(count, _prio, cancellable, cb) { defer(() => cb(st, { count, cancellable })); },
		read_bytes_finish(res) {
			if (res.cancellable?.cancelled) {
				throw cancelledError();
			}
			const n = Math.max(0, Math.min(res.count, st.size - st.readBytes));
			st.readBytes += n;
			world.bytesRead = (world.bytesRead ?? 0) + n;
			return { _pixbuf: st.pixbuf, get_size: () => n };
		},
		close_async(_p, _c, cb) { st.closed = true; cb?.(st, {}); },
		close_finish() { return true; },
	};
	return st;
}

class FakeBus {
	constructor(kind) { this.kind = kind; }
	signal_subscribe(sender, iface, member, path, arg0, flags, cb) {
		const id = world.nextSub++;
		world.subs.set(id, { conn: this, sender, iface, member, path, arg0, flags, cb });
		return id;
	}
	signal_unsubscribe(id) {
		if (!world.subs.delete(id)) {
			throw new GError(`signal_unsubscribe: unknown id ${id}`);
		}
	}
	call(name, path, iface, method, params, replyType, flags, timeout, cancellable, cb) {
		world.dbusCalls.push({ bus: this.kind, name, path, iface, method, params });
		defer(() => cb(this, { name, path, iface, method, params, cancellable }));
	}
	call_finish(res) {
		if (res.cancellable?.cancelled) {
			throw cancelledError();
		}
		if (!world.dbusHandler) {
			throw new GError(`no handler for ${res.method}`);
		}
		const out = world.dbusHandler({ bus: this.kind, ...res });
		return out instanceof Variant ? out : new Variant('', out);
	}
}
const session = new FakeBus('session');
const system = new FakeBus('system');

/** Test helper: deliver a bus signal to every matching subscription. */
export function emitBusSignal(member, params, { iface = 'org.freedesktop.DBus', path = '/org/freedesktop/DBus' } = {}) {
	for (const sub of [...world.subs.values()]) {
		if (sub.member === member) {
			sub.cb(sub.conn, 'sender', path, iface, member, new Variant('', params));
		}
	}
}

/** Test helper: a well-known name gets or loses an owner (watchers and NameOwnerChanged subscribers hear it). */
export function setOwner(name, owned) {
	const had = world.owners.has(name);
	if (owned === had) {
		return;
	}
	if (owned) {
		world.owners.add(name);
	} else {
		world.owners.delete(name);
	}
	for (const w of [...world.watches.values()]) {
		if (w.name === name) {
			(owned ? w.appeared : w.vanished)?.(session, name, ':1.5');
		}
	}
	emitBusSignal('NameOwnerChanged', owned ? [name, '', ':1.5'] : [name, ':1.5', '']);
}

export class FakeProxy extends Emitter {
	constructor(props = {}, onCall = null) {
		super();
		this.props = props;
		this.onCall = onCall;
		this.calls = [];
	}
	get_cached_property(key) {
		return key in this.props ? new Variant('', this.props[key]) : null;
	}
	/** Test helper: change cached properties and fire g-properties-changed. */
	setProps(changed) {
		Object.assign(this.props, changed);
		this.emit('g-properties-changed', new Variant('a{sv}', changed), []);
	}
	call(method, params, flags, timeout, cancellable, cb) {
		this.calls.push({ method, params });
		defer(() => cb(this, { method, params, cancellable }));
	}
	call_finish(res) {
		if (res.cancellable?.cancelled) {
			throw cancelledError();
		}
		const out = this.onCall ? this.onCall(res.method, res.params) : [];
		return out instanceof Variant ? out : new Variant('', out);
	}
}

const proxyKey = (name, path, iface) => `${name}|${path}|${iface}`;
export const registerProxy = (name, path, iface, make) => world.proxyMakers.set(proxyKey(name, path, iface), make);

class SettingsFake extends Emitter {
	constructor({ schema_id }) {
		super();
		this.schema_id = schema_id;
		if (!world.settings.has(schema_id)) {
			world.settings.set(schema_id, { values: new Map(), instances: new Set() });
		}
		this._s = world.settings.get(schema_id);
		this._s.instances.add(this);
	}
	get settings_schema() {
		return { has_key: key => this._s.values.has(key) };
	}
	get_boolean(key) {
		if (!this._s.values.has(key)) {
			// a real GSettings aborts the process here; count it so a test can prove it never happens
			world.fatalSettingsReads = (world.fatalSettingsReads ?? 0) + 1;
			throw new GError(`No such key '${key}'`);
		}
		return this._s.values.get(key);
	}
	set_boolean(key, v) {
		(world.settingWrites ??= []).push([this.schema_id, key, v]);
		this._s.values.set(key, v);
		for (const inst of this._s.instances) {
			inst.emit(`changed::${key}`, key);
		}
		return true;
	}
}

const Gio = {
	Cancellable,
	IOErrorEnum: { CANCELLED: 19 },
	BusType: { SESSION: 2, SYSTEM: 1 },
	BusNameWatcherFlags: { NONE: 0 },
	DBusCallFlags: { NONE: 0 },
	DBusSignalFlags: { NONE: 0, MATCH_ARG0_NAMESPACE: 2 },
	DBusProxyFlags: { NONE: 0, DO_NOT_LOAD_PROPERTIES: 1, DO_NOT_AUTO_START: 2, GET_INVALIDATED_PROPERTIES: 4 },
	DBus: { session, system },
	DBusProxy: {
		new(conn, flags, info, name, path, iface, cancellable, cb) {
			defer(() => cb(null, { key: proxyKey(name, path, iface), cancellable }));
		},
		new_finish(res) {
			if (res.cancellable?.cancelled) {
				throw cancelledError();
			}
			const make = world.proxyMakers.get(res.key);
			if (!make) {
				throw new GError(`no proxy for ${res.key}`);
			}
			return make();
		},
	},
	bus_watch_name(bus, name, flags, appeared, vanished) {
		const id = world.nextWatch++;
		world.watches.set(id, { name, appeared, vanished });
		if (world.owners.has(name)) {
			defer(() => world.watches.has(id) && appeared?.(session, name, ':1.5'));
		}
		return id;
	},
	bus_unwatch_name(id) {
		if (!world.watches.delete(id)) {
			throw new GError(`bus_unwatch_name: unknown id ${id}`);
		}
	},
	File: {
		new_for_path: path => ({
			path,
			load_contents_async(cancellable, cb) { defer(() => cb(this, { cancellable })); },
			load_contents_finish(res) {
				if (res.cancellable?.cancelled) {
					throw cancelledError();
				}
				if (!world.files.has(path)) {
					throw new GError(`No such file ${path}`);
				}
				return [true, new TextEncoder().encode(world.files.get(path)), ''];
			},
		}),
		new_for_uri: uri => ({
			uri,
			read_async(_prio, cancellable, cb) { defer(() => cb(this, { cancellable })); },
			read_finish(res) {
				if (res.cancellable?.cancelled) {
					throw cancelledError();
				}
				const art = world.uris.get(uri);
				if (!art) {
					throw new GError(`No such file ${uri}`);
				}
				world.fileReads = (world.fileReads ?? 0) + 1;
				return fakeStream(art.pixbuf, art.size ?? 100);
			},
			query_info_async(_attrs, _flags, _prio, cancellable, cb) { defer(() => cb(this, { cancellable })); },
			query_info_finish(res) {
				if (res.cancellable?.cancelled) {
					throw cancelledError();
				}
				const art = world.uris.get(uri);
				if (!art) {
					throw new GError(`No such file ${uri}`);
				}
				return { get_file_type: () => art.type ?? 1, get_size: () => (Number.isFinite(art.size) ? art.size : 0) };
			},
		}),
	},
	FileType: { UNKNOWN: 0, REGULAR: 1, DIRECTORY: 2, SYMBOLIC_LINK: 3, SPECIAL: 4 },
	FileQueryInfoFlags: { NONE: 0, NOFOLLOW_SYMLINKS: 1 },
	MemoryInputStream: {
		new: () => {
			const m = { pixbuf: null, size: 0, closed: false,
				add_bytes(b) { m.pixbuf ??= b._pixbuf; m.size += b.get_size(); },
				close_async(_p, _c, cb) { m.closed = true; cb?.(m, {}); },
				close_finish() { return true; } };
			return m;
		},
	},
	Settings: SettingsFake,
	SettingsSchemaSource: { get_default: () => ({ lookup: id => (world.missingSchemas?.has(id) ? null : { id }) }) },
	ThemedIcon: class { constructor({ name }) { this.name = name; } get_names() { return [this.name]; } },
	DesktopAppInfo: { new: id => (world.apps.has(id) ? { launch: () => { world.launched.push(id); return true; } } : null) },
};
export default Gio;
