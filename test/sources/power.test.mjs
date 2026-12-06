import { test } from 'node:test';
import { fresh, collector, settle, advance, world, assert, assertClean } from './support.mjs';
import { FakeProxy, registerProxy } from './fakes/gi-Gio.mjs';
import { PowerSource, isPlugIn, stateName, CHARGING_SHOW_MS } from '../../extension/sources/power.js';

const UPOWER = ['org.freedesktop.UPower', '/org/freedesktop/UPower/devices/DisplayDevice', 'org.freedesktop.UPower.Device'];

test('plug-in detection: only a move from battery to mains counts, never the first reading', () => {
	assert.equal(isPlugIn('discharging', 'charging'), true);
	assert.equal(isPlugIn('discharging', 'fully-charged'), true);
	assert.equal(isPlugIn('', 'charging'), false);
	assert.equal(isPlugIn('charging', 'fully-charged'), false);
	assert.equal(isPlugIn('charging', 'discharging'), false);
	assert.equal(stateName(2), 'discharging');
	assert.equal(stateName(99), 'unknown');
});

test('this PC: no battery (IsPresent false) emits nothing, even when the state flips', async () => {
	fresh();
	const col = collector();
	const proxy = new FakeProxy({ IsPresent: false, State: 0, Percentage: 0 });
	registerProxy(...UPOWER, () => proxy);
	const src = new PowerSource(col.emit);
	src.start();
	await settle();
	proxy.setProps({ State: 1 });
	proxy.setProps({ State: 2 });
	proxy.setProps({ State: 1 });
	await advance(5000);
	assert.equal(col.log.length, 0);
	src.stop();
	assertClean();
});

test('a laptop: plugging in shows "charging" for 4 s, once; unplugging shows nothing', async () => {
	fresh();
	const col = collector();
	const proxy = new FakeProxy({ IsPresent: true, State: 2, Percentage: 41.6 });
	registerProxy(...UPOWER, () => proxy);
	const src = new PowerSource(col.emit);
	src.start();
	await settle();
	assert.equal(col.log.length, 0, 'startup is not a plug-in');
	proxy.setProps({ State: 1 });
	assert.deepEqual(col.last('charging'), { percent: 42, state: 'charging' });
	await advance(CHARGING_SHOW_MS - 1);
	assert.notEqual(col.last('charging'), null);
	await advance(1);
	assert.equal(col.last('charging'), null);
	proxy.setProps({ Percentage: 50 });
	assert.equal(col.of('charging').length, 2, 'a percentage change alone says nothing');
	proxy.setProps({ State: 2 });
	assert.equal(col.of('charging').length, 2);
	proxy.setProps({ State: 1 });
	assert.equal(col.of('charging').length, 3);
	src.stop();
	assertClean();
});

test('no UPower on the bus: harmless', async () => {
	fresh();
	const col = collector();
	const src = new PowerSource(col.emit);
	src.start();
	await settle();
	assert.equal(col.log.length, 0);
	src.stop();
	assertClean();
	void world;
});

test('stop before the proxy arrives: the late callback does nothing', async () => {
	fresh();
	const col = collector();
	const proxy = new FakeProxy({ IsPresent: true, State: 2, Percentage: 10 });
	registerProxy(...UPOWER, () => proxy);
	const src = new PowerSource(col.emit);
	src.start();
	src.stop();
	await settle();
	assert.equal(proxy.handlerCount(), 0);
	assertClean();
});
