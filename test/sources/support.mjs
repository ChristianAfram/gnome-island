// Shared helpers for the sources tests.
import assert from 'node:assert/strict';
import { reset, installGlobal, settle, advance, outstanding, world } from './fakes/world.mjs';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// the sources load Soup lazily with a dynamic import; load it once here so tests do not race the module loader
await import('gi://Soup?version=3.0');

export { settle, advance, outstanding, world, assert };

/** A fresh fake desktop. */
export function fresh() {
	reset();
	Main.resetMain();
	return installGlobal();
}

/** emit() that records. */
export function collector() {
	const log = [];
	const emit = (kind, data) => log.push({ kind, data });
	return {
		log, emit,
		of: kind => log.filter(e => e.kind === kind),
		last: kind => log.filter(e => e.kind === kind).at(-1)?.data,
		clear: () => log.splice(0),
	};
}

export const nowFn = () => world.epoch + world.now;

export function assertClean(label = '') {
	assert.deepEqual(outstanding(), { timers: 0, signals: 0, subs: 0, watches: 0 }, `leftovers ${label}`);
}
