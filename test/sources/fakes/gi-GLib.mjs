import { world, GError } from './world.mjs';

class Variant {
	constructor(type, value) {
		if (type.includes('o') && Array.isArray(value)) {
			// Real GLib refuses a malformed object path (critical + NULL): make that visible in tests.
			const i = [...type.replace(/[()]/g, '')].indexOf('o');
			if (i !== -1 && !Variant.is_object_path(value[i])) {
				throw new Error(`invalid object path ${value[i]}`);
			}
		}
		this.type = type;
		this.value = value;
	}
	deepUnpack() { return this.value; }
	recursiveUnpack() { return this.value; }
	unpack() { return this.value; }
	/** Like g_variant_is_object_path: '/' or '/'-separated [A-Za-z0-9_]+ elements, no trailing '/'. */
	static is_object_path(s) { return typeof s === 'string' && /^(\/|(\/[A-Za-z0-9_]+)+)$/.test(s); }
}

const GLib = {
	PRIORITY_DEFAULT: 0,
	SOURCE_CONTINUE: true,
	SOURCE_REMOVE: false,
	Variant,
	VariantType: { new: s => s },
	timeout_add(_prio, ms, fn) {
		const id = world.nextId++;
		world.timers.set(id, { ms, at: world.now + ms, fn });
		return id;
	},
	source_remove(id) {
		if (!world.timers.delete(id)) {
			throw new GError(`source_remove: no such source ${id}`);
		}
		world.removedTimers++;
		return true;
	},
	get_monotonic_time: () => world.now * 1000,
};
GLib.Source = { remove: id => GLib.source_remove(id) };
export default GLib;
