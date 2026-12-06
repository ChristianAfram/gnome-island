import { test } from 'node:test';
import { fresh, collector, settle, advance, world, assert, assertClean, nowFn } from './support.mjs';
import { FakeProxy, registerProxy, setOwner, emitBusSignal } from './fakes/gi-Gio.mjs';
import GLib from './fakes/gi-GLib.mjs';
import { MprisSource, actions, parseMetadata, isEligible, pickPlayer } from '../../extension/sources/mpris.js';

const PATH = '/org/mpris/MediaPlayer2';
const PLAYER = 'org.mpris.MediaPlayer2.Player';
const ROOT = 'org.mpris.MediaPlayer2';
const SPOTIFY = 'org.mpris.MediaPlayer2.spotify';
const CHROMIUM = 'org.mpris.MediaPlayer2.chromium.instance42';

const meta = (o = {}) => ({ 'xesam:title': 'Song', 'xesam:artist': ['Ann', 'Bob'], 'mpris:length': 200_000_000, 'mpris:trackid': '/org/spotify/1', ...o });

function addPlayer(name, props, { identity = 'Spotify', desktop = 'spotify' } = {}) {
	const player = new FakeProxy({ PlaybackStatus: 'Playing', Metadata: meta(), CanGoNext: true, CanGoPrevious: true, CanSeek: true, ...props },
		() => []);
	const root = new FakeProxy({ Identity: identity, DesktopEntry: desktop }, () => []);
	registerProxy(name, PATH, PLAYER, () => player);
	registerProxy(name, PATH, ROOT, () => root);
	setOwner(name, true);
	return { player, root };
}

function setup() {
	fresh();
	world.positions = {};
	world.dbusHandler = c => {
		if (c.method === 'ListNames') {
			return [[...world.owners, ':1.1']];
		}
		if (c.method === 'Get') {
			return [world.positions[c.name] ?? 0];
		}
		throw new Error(`unexpected ${c.method}`);
	};
	const col = collector();
	const src = new MprisSource(col.emit, { now: nowFn });
	return { col, src };
}

test('parseMetadata bounds and joins; eligibility filters Chromium "No active media"', () => {
	const m = parseMetadata({ 'xesam:title': 'T'.repeat(500), 'xesam:artist': ['A', 'B', 3], 'mpris:artUrl': 'javascript:alert(1)', 'mpris:length': -5 });
	assert.equal(m.title.length, 200);
	assert.equal(m.artist, 'A, B');
	assert.equal(m.artUrl, '');
	assert.equal(m.lengthUs, 0);
	assert.equal(isEligible({ status: 'Paused', title: 'No active media' }), false);
	assert.equal(isEligible({ status: 'Paused', title: '' }), false);
	assert.equal(isEligible({ status: 'Stopped', title: 'x' }), false);
	assert.equal(isEligible({ status: 'Playing', title: 'x' }), true);
});

test('pickPlayer: Playing beats Paused, then the one that changed last', () => {
	const a = { name: 'a', status: 'Paused', title: 'a', changedAt: 9 };
	const b = { name: 'b', status: 'Playing', title: 'b', changedAt: 1 };
	const c = { name: 'c', status: 'Playing', title: 'c', changedAt: 5 };
	assert.equal(pickPlayer([a, b, c]).name, 'c');
	assert.equal(pickPlayer([a]).name, 'a');
	assert.equal(pickPlayer([]), null);
});

test('a running player is emitted with metadata, flags, name and position', async () => {
	const { col, src } = setup();
	world.positions[SPOTIFY] = 61_000_000;
	addPlayer(SPOTIFY);
	src.start();
	await settle();
	const m = col.last('music');
	assert.equal(m.title, 'Song');
	assert.equal(m.artist, 'Ann, Bob');
	assert.equal(m.player, 'Spotify');
	assert.equal(m.status, 'Playing');
	assert.deepEqual([m.canNext, m.canPrev, m.canSeek, m.lengthUs], [true, true, true, 200_000_000]);
	assert.equal(m.positionUs, 61_000_000);
	assert.equal(m.positionAtMs, nowFn());
	assert.equal(m.tint, null);
	src.stop();
	assertClean();
});

test('Chromium without media is ignored, a second player that plays wins, and it falls back when that one stops', async () => {
	const { col, src } = setup();
	const chromium = addPlayer(CHROMIUM, { PlaybackStatus: 'Paused', Metadata: meta({ 'xesam:title': 'No active media' }) }, { identity: 'Chromium' });
	src.start();
	await settle();
	assert.equal(col.of('music').length, 0, 'nothing worth showing yet');
	const spot = addPlayer(SPOTIFY, { PlaybackStatus: 'Paused' });
	await settle();
	// the second player appeared through NameOwnerChanged
	assert.equal(col.last('music').player, 'Spotify');
	assert.equal(col.last('music').status, 'Paused');
	chromium.player.setProps({ PlaybackStatus: 'Playing', Metadata: meta({ 'xesam:title': 'Video' }) });
	await settle();
	assert.equal(col.last('music').title, 'Video', 'Playing beats Paused');
	chromium.player.setProps({ PlaybackStatus: 'Paused' });
	await settle();
	assert.equal(col.last('music').title, 'Video', 'both paused: the latest change stays');
	spot.player.setProps({ PlaybackStatus: 'Playing' });
	await settle();
	assert.equal(col.last('music').title, 'Song');
	setOwner(SPOTIFY, false);
	await settle();
	assert.equal(col.last('music').title, 'Video');
	setOwner(CHROMIUM, false);
	await settle();
	assert.equal(col.last('music'), null);
	src.stop();
	assertClean();
});

test('pausing freezes the position, playing again restarts the clock; Seeked sets it', async () => {
	const { col, src } = setup();
	world.positions[SPOTIFY] = 10_000_000;
	const { player } = addPlayer(SPOTIFY);
	src.start();
	await settle();
	await advance(5000);
	world.positions[SPOTIFY] = 15_000_000; // the player really is at 15 s
	player.setProps({ PlaybackStatus: 'Paused' });
	await settle();
	let m = col.last('music');
	assert.equal(m.status, 'Paused');
	assert.equal(m.positionUs, 15_000_000);
	const frozenAt = m.positionAtMs;
	await advance(8000);
	player.setProps({ PlaybackStatus: 'Playing' });
	await settle();
	m = col.last('music');
	assert.equal(m.positionUs, 15_000_000);
	assert.ok(m.positionAtMs > frozenAt, 'the clock restarted');
	player.emit('g-signal', 'sender', 'Seeked', new GLib.Variant('(x)', [120_000_000]));
	await settle();
	m = col.last('music');
	assert.equal(m.positionUs, 120_000_000);
	src.stop();
	assertClean();
});

test('actions: playPause, next, prev, seek (SetPosition with trackid, Seek offset without), raise via desktop file or D-Bus', async () => {
	const { col, src } = setup();
	const { player, root } = addPlayer(SPOTIFY);
	src.start();
	await settle();
	actions['media.playPause']();
	actions['media.next']();
	actions['media.prev']();
	await settle();
	assert.deepEqual(player.calls.map(c => c.method), ['PlayPause', 'Next', 'Previous']);
	actions['media.seek'](30_000_000);
	await settle();
	let c = player.calls.at(-1);
	assert.equal(c.method, 'SetPosition');
	assert.deepEqual(c.params.value, ['/org/spotify/1', 30_000_000]);
	assert.equal(col.last('music').positionUs, 30_000_000);
	actions['media.seek']({ us: 999_999_999_999 }); // clamped to the length
	await settle();
	assert.equal(player.calls.at(-1).params.value[1], 200_000_000);

	// no usable track id -> relative Seek
	player.setProps({ Metadata: meta({ 'mpris:trackid': '/org/mpris/MediaPlayer2/TrackList/NoTrack' }) });
	await settle();
	world.positions[SPOTIFY] = 20_000_000;
	await advance(15000); // resync
	player.calls.length = 0;
	actions['media.seek'](25_000_000);
	await settle();
	c = player.calls.at(-1);
	assert.equal(c.method, 'Seek');
	assert.equal(typeof c.params.value[0], 'number');

	// a malformed track id ('/' prefix but not a valid object path) never reaches an '(ox)' Variant: relative Seek
	for (const bad of ['/spotify/track:1', '/a//b', '/trailing/']) {
		player.setProps({ Metadata: meta({ 'mpris:trackid': bad }) });
		await settle();
		player.calls.length = 0;
		assert.doesNotThrow(() => actions['media.seek'](26_000_000));
		await settle();
		assert.equal(player.calls.at(-1)?.method, 'Seek', bad);
	}

	// raise: desktop file first
	let activated = 0;
	world.apps.set('spotify.desktop', { activate: () => activated++ });
	actions['media.raise']();
	await settle();
	assert.equal(activated, 1);
	assert.equal(root.calls.length, 0);
	world.apps.clear();
	actions['media.raise']();
	await settle();
	assert.deepEqual(root.calls.map(x => x.method), ['Raise']);
	src.stop();
	// after stop the actions do nothing and do not throw
	assert.doesNotThrow(() => actions['media.playPause']());
	assertClean();
});

test('seek is refused when the player cannot seek', async () => {
	const { src } = setup();
	const { player } = addPlayer(SPOTIFY, { CanSeek: false });
	src.start();
	await settle();
	actions['media.seek'](1_000_000);
	await settle();
	assert.equal(player.calls.length, 0);
	src.stop();
});

test('cover tint: file art is averaged async, cached by URL, dark art is lifted; http art needs Soup', async () => {
	const { col, src } = setup();
	const px = (r, g, b) => new Uint8Array([r, g, b, r, g, b, r, g, b, r, g, b]);
	world.uris.set('file:///art/red.png', { pixbuf: { pixels: px(200, 20, 20), width: 2, height: 2, channels: 3 } });
	world.httpArt.set('https://img.example/c.jpg', { status: 200, length: 1000, pixbuf: { pixels: px(10, 20, 100), width: 2, height: 2, channels: 3 } });
	const { player } = addPlayer(SPOTIFY, { Metadata: meta({ 'mpris:artUrl': 'file:///art/red.png' }) });
	src.start();
	await settle();
	assert.equal(col.last('music').tint, '#c81414');
	const reads = world.cancellables.length;
	player.setProps({ Metadata: meta({ 'xesam:title': 'Two', 'mpris:artUrl': 'file:///art/red.png' }) });
	await settle();
	assert.equal(col.last('music').title, 'Two');
	assert.equal(col.last('music').tint, '#c81414', 'cache hit, no new read');
	assert.equal(world.cancellables.length, reads + 0, 'no new request object for a cached URL');

	player.setProps({ Metadata: meta({ 'xesam:title': 'Three', 'mpris:artUrl': 'https://img.example/c.jpg' }) });
	await settle();
	const t = col.last('music').tint;
	assert.match(t, /^#[0-9a-f]{6}$/);
	assert.ok(parseInt(t.slice(5, 7), 16) >= 110, `dark cover lifted: ${t}`);
	assert.ok(world.soupSession, 'a Soup session was used');
	src.stop();
	assert.equal(world.soupSession.aborted, true);
	assertClean();
});

test('without Soup an http cover gives tint null, and a broken image does not throw', async () => {
	const { col, src } = setup();
	world.soupMissing = true;
	const { player } = addPlayer(SPOTIFY, { Metadata: meta({ 'mpris:artUrl': 'https://img.example/c.jpg' }) });
	src.start();
	await settle();
	assert.equal(col.last('music').tint, null);
	player.setProps({ Metadata: meta({ 'xesam:title': 'Broken', 'mpris:artUrl': 'file:///nope.png' }) });
	await settle();
	assert.equal(col.last('music').title, 'Broken');
	assert.equal(col.last('music').tint, null);
	src.stop();
	assertClean();
});

test('a callback that arrives after stop() changes nothing', async () => {
	const { col, src } = setup();
	addPlayer(SPOTIFY);
	src.start();
	src.stop(); // the proxies are still being created
	await settle();
	assert.equal(col.of('music').length, 0);
	assertClean();
});

test('NameOwnerChanged for unrelated names and the playerctld proxy are ignored', async () => {
	const { col, src } = setup();
	src.start();
	await settle();
	emitBusSignal('NameOwnerChanged', ['org.example.Other', '', ':1.9']);
	emitBusSignal('NameOwnerChanged', ['org.mpris.MediaPlayer2.playerctld', '', ':1.9']);
	await settle();
	assert.equal(col.of('music').length, 0);
	src.stop();
});
