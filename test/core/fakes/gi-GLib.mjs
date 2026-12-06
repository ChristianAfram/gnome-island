import {world} from './world.mjs';
const GLib = {
	PRIORITY_DEFAULT: 0, PRIORITY_LOW: 300, SOURCE_CONTINUE: true, SOURCE_REMOVE: false,
	timeout_add(_prio, ms, fn) {
		const id = world.nextTimerId++;
		world.timers.set(id, {due: world.now + ms, ms, fn});
		return id;
	},
	timeout_add_seconds(prio, secs, fn) { return GLib.timeout_add(prio, secs * 1000, fn); },
	idle_add(prio, fn) { return GLib.timeout_add(prio, 0, fn); },
	Source: {remove(id) {
		if (!world.timers.delete(id)) {
			throw new Error(`Source ID ${id} was not found`);
		}
		return true;
	}},
	get_monotonic_time: () => Math.round(world.now * 1000),
	get_real_time: () => Math.round(world.now * 1000),
	DateTime: {new_now_local: () => {
		const c = {...world.clock};
		return {get_hour: () => c.hour, get_minute: () => c.minute, get_second: () => c.second, get_microsecond: () => c.microsecond};
	}},
	build_filenamev: parts => parts.join('/'),
	get_user_runtime_dir: () => '/tmp/fake-runtime',
	get_home_dir: () => '/tmp/fake-home',
};
export default GLib;
