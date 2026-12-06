import {world} from './world.mjs';
const GLib = {
    PRIORITY_DEFAULT: 0, SOURCE_CONTINUE: true, SOURCE_REMOVE: false,
    timeout_add(_p, ms, fn) {
        const id = world.nextTimerId++;
        world.timers.set(id, {due: world.now + ms, fn});
        return id;
    },
    Source: {remove(id) {
        if (!world.timers.delete(id))
            throw new Error(`Source ID ${id} was not found`);
        return true;
    }},
    get_monotonic_time: () => Math.round(world.now * 1000),
};
export default GLib;
