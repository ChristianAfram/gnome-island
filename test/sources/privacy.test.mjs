import { test } from 'node:test';
import { fresh, collector, world, assert, assertClean } from './support.mjs';
import { Emitter } from './fakes/world.mjs';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { getMixerControl, FakeStream } from 'resource:///org/gnome/shell/ui/status/volume.js';
import { PrivacySource, micInUse } from '../../extension/sources/privacy.js';

test('micInUse: the stock rule on plain data', () => {
	assert.equal(micInUse(true, false, [{ running: true }], ['org.mozilla.firefox']), true);
	assert.equal(micInUse(true, false, [{ running: true }], ['org.gnome.VolumeControl', 'org.PulseAudio.pavucontrol']), false);
	assert.equal(micInUse(true, false, [{ running: false }], ['x']), false);
	assert.equal(micInUse(true, true, [{ running: true }], ['x']), false, 'muted default source: no privacy concern');
	assert.equal(micInUse(true, null, [{ running: true }], ['x']), false);
	assert.equal(micInUse(false, false, [{ running: true }], ['x']), false);
});

test('camera on and off', () => {
	fresh();
	const col = collector();
	const src = new PrivacySource(col.emit);
	src.start();
	assert.equal(col.log.length, 0, 'all false: nothing to say at start');
	world.cameraMonitor.cameras_in_use = true;
	world.cameraMonitor.emit('notify::cameras-in-use');
	assert.deepEqual(col.last('privacy'), { camera: true, mic: false, screencast: false });
	world.cameraMonitor.emit('notify::cameras-in-use'); // unchanged: no second emit
	assert.equal(col.of('privacy').length, 1);
	world.cameraMonitor.cameras_in_use = false;
	world.cameraMonitor.emit('notify::cameras-in-use');
	assert.equal(col.last('privacy'), null);
	src.stop();
	assertClean();
});

test('microphone: a recording app turns it on, pavucontrol does not, muting turns it off, a new default source is watched', () => {
	fresh();
	const col = collector();
	const mixer = getMixerControl();
	const src = new PrivacySource(col.emit);
	src.start();
	mixer.sources = [new FakeStream({ state: 1 })];
	mixer.outputs = [new FakeStream({ app: 'org.PulseAudio.pavucontrol' })];
	mixer.emit('stream-added');
	assert.equal(col.of('privacy').length, 0);
	mixer.outputs = [new FakeStream({ app: 'org.mozilla.firefox' })];
	mixer.emit('stream-changed');
	assert.equal(col.last('privacy').mic, true);
	mixer.source.is_muted = true;
	mixer.source.emit('notify::is-muted');
	assert.equal(col.last('privacy'), null);
	mixer.source.is_muted = false;
	mixer.source.emit('notify::is-muted');
	assert.equal(col.last('privacy').mic, true);

	const second = new FakeStream({ is_muted: false });
	mixer.source = second;
	mixer.emit('default-source-changed');
	second.is_muted = true;
	second.emit('notify::is-muted');
	assert.equal(col.last('privacy'), null, 'the new default source is the one watched');
	mixer.state = 1; // connection lost
	mixer.emit('state-changed');
	assert.equal(col.last('privacy'), null);
	src.stop();
	assert.equal(mixer.handlerCount(), 0);
	assert.equal(second.handlerCount(), 0);
	assertClean();
});

test('screencast: the screenshot UI recorder and any remote-access handle (OBS, portals)', () => {
	fresh();
	const col = collector();
	const src = new PrivacySource(col.emit);
	src.start();
	Main.screenshotUI.screencast_in_progress = true;
	Main.screenshotUI.emit('notify::screencast-in-progress');
	assert.deepEqual(col.last('privacy'), { camera: false, mic: false, screencast: true });
	Main.screenshotUI.screencast_in_progress = false;
	Main.screenshotUI.emit('notify::screencast-in-progress');
	assert.equal(col.last('privacy'), null);

	const handle = new Emitter();
	global._controller.emit('new-handle', handle);
	assert.equal(col.last('privacy').screencast, true);
	const second = new Emitter();
	global._controller.emit('new-handle', second);
	handle.emit('stopped');
	assert.equal(col.last('privacy').screencast, true, 'one handle left');
	second.emit('stopped');
	assert.equal(col.last('privacy'), null);
	assert.equal(handle.handlerCount(), 0, 'handle signal disconnected after it stopped');

	const open = new Emitter();
	global._controller.emit('new-handle', open); // still running when we stop
	src.stop();
	assert.equal(open.handlerCount(), 0);
	assertClean();
});

test('50 start/stop cycles leave nothing', () => {
	fresh();
	for (let i = 0; i < 50; i++) {
		const src = new PrivacySource(() => {});
		src.start();
		src.stop();
	}
	assertClean();
});
