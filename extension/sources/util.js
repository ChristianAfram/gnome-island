// Small shared helpers for the sources. Everything a source connects, schedules or watches goes through a Tracker, so stop()
// has exactly one thing to call and a test can count what is left over.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

/** True when an async error only says "we cancelled it ourselves". */
export function isCancelled(error) {
	if (!error) {
		return false;
	}
	try {
		if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
			return true;
		}
	} catch {
		// not a GError
	}
	return error.code === 'cancelled' || /cancell?ed/i.test(String(error.message ?? ''));
}

export function logError(scope, error) {
	if (!isCancelled(error)) {
		console.error('[island]', scope, String(error?.message ?? error));
	}
}

/** emit() that can never throw into our own callbacks (the consumer is CORE, which guards too; this keeps async paths clean). */
export function safeEmit(emit) {
	return (kind, data) => {
		try {
			emit(kind, data);
		} catch (error) {
			logError(`emit ${kind}`, error);
		}
	};
}

/** Bounded plain text: strings only, control characters removed, cut to max. */
export function clip(value, max = 200) {
	if (typeof value !== 'string') {
		return '';
	}
	// eslint-disable-next-line no-control-regex
	return value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').slice(0, max);
}

export const clamp01 = n => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

/** Unpacks a GLib.Variant all the way down; plain values pass through. */
export function unpackAll(v) {
	if (v === null || v === undefined) {
		return v;
	}
	if (typeof v.recursiveUnpack === 'function') {
		return v.recursiveUnpack();
	}
	if (typeof v.deepUnpack === 'function') {
		return v.deepUnpack();
	}
	return v;
}

export class Tracker {
	constructor() {
		this._signals = [];
		this._timers = new Set();
		this._subs = [];
		this._watches = [];
		this.cancellable = new Gio.Cancellable();
		this._closed = false;
	}

	get closed() {
		return this._closed;
	}

	/** obj.connect(name, fn), remembered. Returns the id. */
	connect(obj, name, fn) {
		const id = obj.connect(name, fn);
		this._signals.push([obj, id]);
		return id;
	}

	disconnect(obj, id) {
		const i = this._signals.findIndex(([o, x]) => o === obj && x === id);
		if (i < 0) {
			return;
		}
		this._signals.splice(i, 1);
		try {
			obj.disconnect(id);
		} catch {
			// object already gone
		}
	}

	/** One-shot timer. Returns an id for clear(). */
	timeout(ms, fn) {
		const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(0, Math.round(ms)), () => {
			this._timers.delete(id);
			if (!this._closed) {
				fn();
			}
			return GLib.SOURCE_REMOVE;
		});
		this._timers.add(id);
		return id;
	}

	/** Repeating timer. fn returns nothing; stop it with clear(). */
	interval(ms, fn) {
		const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(1, Math.round(ms)), () => {
			if (this._closed) {
				return GLib.SOURCE_REMOVE;
			}
			fn();
			return GLib.SOURCE_CONTINUE;
		});
		this._timers.add(id);
		return id;
	}

	clear(id) {
		if (!id || !this._timers.delete(id)) {
			return;
		}
		try {
			GLib.source_remove(id);
		} catch {
			// already gone
		}
	}

	/** D-Bus signal subscription; undone with the tracker. */
	subscribe(connection, ...args) {
		const id = connection.signal_subscribe(...args);
		this._subs.push([connection, id]);
		return id;
	}

	watchName(...args) {
		const id = Gio.bus_watch_name(...args);
		this._watches.push(id);
		return id;
	}

	unwatchName(id) {
		const i = this._watches.indexOf(id);
		if (i >= 0) {
			this._watches.splice(i, 1);
			Gio.bus_unwatch_name(id);
		}
	}

	/** Everything undone, in reverse. Safe to call twice. */
	close() {
		if (this._closed) {
			return;
		}
		this._closed = true;
		try {
			this.cancellable.cancel();
		} catch {
			// ignore
		}
		for (const id of this._watches.splice(0).reverse()) {
			try {
				Gio.bus_unwatch_name(id);
			} catch {
				// ignore
			}
		}
		for (const [conn, id] of this._subs.splice(0).reverse()) {
			try {
				conn.signal_unsubscribe(id);
			} catch {
				// ignore
			}
		}
		for (const id of [...this._timers]) {
			try {
				GLib.source_remove(id);
			} catch {
				// ignore
			}
		}
		this._timers.clear();
		for (const [obj, id] of this._signals.splice(0).reverse()) {
			try {
				obj.disconnect(id);
			} catch {
				// object already gone
			}
		}
	}
}

/** Promise-free async helper: a D-Bus call with a callback. Resolves to the reply variant or rejects. */
export function dbusCall(connection, args, cancellable) {
	const [name, path, iface, method, params, replyType, timeoutMs = 2000] = args;
	return new Promise((resolve, reject) => {
		connection.call(name, path, iface, method, params ?? null, replyType ?? null,
			Gio.DBusCallFlags.NONE, timeoutMs, cancellable ?? null, (conn, res) => {
				try {
					resolve(conn.call_finish(res));
				} catch (error) {
					reject(error);
				}
			});
	});
}

/** Promise form of Gio.DBusProxy.new. */
export function newProxy(connection, info, name, path, iface, cancellable, flags = Gio.DBusProxyFlags.NONE) {
	return new Promise((resolve, reject) => {
		Gio.DBusProxy.new(connection, flags, info ?? null, name, path, iface, cancellable ?? null, (_o, res) => {
			try {
				resolve(Gio.DBusProxy.new_finish(res));
			} catch (error) {
				reject(error);
			}
		});
	});
}

/** Proxy method call (proxy.call) as a promise. */
export function proxyCall(proxy, method, params, cancellable, timeoutMs = 2000) {
	return new Promise((resolve, reject) => {
		proxy.call(method, params ?? null, Gio.DBusCallFlags.NONE, timeoutMs, cancellable ?? null, (p, res) => {
			try {
				resolve(p.call_finish(res));
			} catch (error) {
				reject(error);
			}
		});
	});
}

/** Reads a small file without blocking. Resolves to a string (UTF-8, lossy). */
export function readTextAsync(path, cancellable, maxBytes = 4096) {
	return new Promise((resolve, reject) => {
		Gio.File.new_for_path(path).load_contents_async(cancellable ?? null, (file, res) => {
			try {
				const [, bytes] = file.load_contents_finish(res);
				resolve(new TextDecoder().decode(bytes.length > maxBytes ? bytes.subarray(0, maxBytes) : bytes));
			} catch (error) {
				reject(error);
			}
		});
	});
}

/**
 * Boolean setting with a fallback. A missing key in a real Gio.Settings is not an exception, it aborts the whole shell
 * (g_settings_get_value -> g_error), so the key is looked up in the schema first.
 */
export function readSetting(settings, key, fallback) {
	try {
		if (!settings) {
			return fallback;
		}
		const schema = settings.settings_schema;
		if (schema && typeof schema.has_key === 'function' && !schema.has_key(key)) {
			return fallback;
		}
		const v = settings.get_boolean(key);
		return typeof v === 'boolean' ? v : fallback;
	} catch {
		return fallback;
	}
}
