import {world, Emitter} from './world.mjs';
class Settings extends Emitter {
	constructor({schema_id: schemaId} = {}) {
		super();
		this.schema_id = schemaId;
		world.settingsObjects.add(this);
	}
	_get(key) {
		const m = world.settings.get(this.schema_id);
		if (!m || !m.has(key)) {
			throw new Error(`no key ${key} in ${this.schema_id}`);
		}
		return m.get(key);
	}
	get settings_schema() {
		return {has_key: k => !!world.settings.get(this.schema_id)?.has(k)};
	}
	get_boolean(k) { return !!this._get(k); }
	get_string(k) { return String(this._get(k)); }
	get_strv(k) { return [...this._get(k)]; }
	get_int(k) { return Number(this._get(k)); }
	set_boolean(k, v) { world.settings.get(this.schema_id).set(k, !!v); this.emit(`changed::${k}`, k); }
}
// A path-only file (views look up their icons next to their own module).
function fakeFile(p) {
	return {path: p, get_path: () => p, get_parent: () => fakeFile(p.replace(/\/[^/]*$/, '')),
		get_child: n => fakeFile(`${p}/${n}`)};
}
class Cancellable { constructor() { this.cancelled = false; } cancel() { this.cancelled = true; } is_cancelled() { return this.cancelled; } }
export default {
	Settings, Cancellable,
	ThemedIcon: class { constructor({name}) { this.name = name; } get_names() { return [this.name]; } },
	Icon: {new_for_string: s => ({to_string: () => s})},
	IOErrorEnum: {CANCELLED: 19},
	DBusProxyFlags: {NONE: 0},
	DBus: {session: {}, system: {}},
	File: {
		new_for_path: p => fakeFile(p),
		new_for_uri: uri => fakeFile(new URL(uri).pathname),
	},
	FileIcon: class { constructor({file}) { this.file = file; } to_string() { return this.file.get_path(); } },
};
