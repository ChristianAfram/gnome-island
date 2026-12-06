import { test } from 'node:test';
import { fresh, settle, advance, world, assert } from './support.mjs';
import { averageTint, artKind, TintLoader, TINT_LIMITS } from '../../extension/sources/tint.js';

const rgb = (...px) => new Uint8Array(px.flat());

test('averageTint: plain average, alpha skipped, dark colours lifted, nothing to average gives null', () => {
	assert.equal(averageTint(rgb([200, 100, 50], [200, 100, 50]), 2, 1, 6, 3, false), '#c86432');
	assert.equal(averageTint(rgb([255, 0, 0], [0, 0, 255]), 2, 1, 6, 3, false), '#800080'.replace('80', '80'), 'average of red and blue');
	assert.equal(averageTint(new Uint8Array([200, 0, 0, 255, 0, 200, 0, 0]), 2, 1, 8, 4, true), '#c80000', 'transparent pixel ignored');
	assert.equal(averageTint(new Uint8Array([200, 0, 0, 0]), 1, 1, 4, 4, true), null);
	assert.equal(averageTint(rgb([0, 0, 0]), 1, 1, 3, 3, false), null, 'pure black art has no colour');
	assert.equal(averageTint(rgb([10, 20, 100]), 1, 1, 3, 3, false), '#0b166e', 'lifted so the brightest channel is 110');
	assert.equal(averageTint(null, 1, 1, 3, 3, false), null);
	// rowstride larger than width*channels (padding bytes are skipped)
	assert.equal(averageTint(new Uint8Array([100, 100, 100, 9, 9, 9, 9, 9, 9, 9]), 1, 1, 10, 3, false), '#6e6e6e');
});

test('artKind only allows file and http(s)', () => {
	assert.equal(artKind('file:///a.png'), 'file');
	assert.equal(artKind('HTTPS://x/y'), 'http');
	for (const bad of ['data:image/png;base64,AA', 'ftp://x', '/etc/passwd', 'javascript:1', '', null, undefined, 'https://' + 'a'.repeat(3000)]) {
		assert.equal(artKind(bad), null, String(bad).slice(0, 30));
	}
});

test('TintLoader: concurrent requests share one load; a download that is too large or fails gives null; destroy cancels', async () => {
	fresh();
	const px = { pixels: rgb([200, 100, 50]), width: 1, height: 1, channels: 3 };
	world.httpArt.set('https://x/ok.jpg', { status: 200, length: 100, pixbuf: px });
	world.httpArt.set('https://x/big.jpg', { status: 200, length: 99 * 1024 * 1024, pixbuf: px });
	world.httpArt.set('https://x/404.jpg', { status: 404, length: 0, pixbuf: px });
	const l = new TintLoader();
	const [a, b] = [l.load('https://x/ok.jpg'), l.load('https://x/ok.jpg')];
	assert.equal(a, b, 'same promise');
	const rest = [l.load('https://x/big.jpg'), l.load('https://x/404.jpg'), l.load('https://x/missing.jpg')];
	await settle();
	assert.equal(await a, '#c86432');
	assert.deepEqual(await Promise.all(rest), [null, null, null]);
	assert.equal(l.peek('https://x/ok.jpg'), '#c86432');
	assert.equal(l.peek('https://x/nope'), undefined);
	// no cut-off timer is left behind by finished requests
	assert.equal(world.timers.size, 0);
	const pending = l.load('https://x/ok2.jpg');
	l.destroy();
	await settle();
	assert.equal(await pending, null);
	assert.equal(await l.load('https://x/ok.jpg'), null, 'destroyed loader refuses new work');
	assert.equal(world.timers.size, 0);
});

test('TintLoader: file:// only for regular files; size and bytes read are capped (also without Content-Length); cut after a timeout', async () => {
	fresh();
	const px = { pixels: rgb([200, 100, 50]), width: 1, height: 1, channels: 3 };
	world.uris.set('file:///ok.png', { pixbuf: px, size: 500 });
	world.uris.set('file:///fifo', { pixbuf: px, type: 4 });
	world.uris.set('file:///dir', { pixbuf: px, type: 2 });
	world.uris.set('file:///huge.png', { pixbuf: px, size: 99 * 1024 * 1024 });
	world.httpArt.set('https://x/endless.jpg', { status: 200, length: -1, pixbuf: px, bodySize: Infinity });
	world.httpArt.set('https://x/nolength.jpg', { status: 200, length: -1, pixbuf: px, bodySize: 300 });
	const l = new TintLoader();
	world.fileReads = 0;
	const r = [l.load('file:///ok.png'), l.load('file:///fifo'), l.load('file:///dir'), l.load('file:///huge.png')];
	await settle(5000);
	assert.deepEqual(await Promise.all(r), ['#c86432', null, null, null]);
	assert.equal(world.fileReads, 1, 'only the regular file was opened');
	world.bytesRead = 0;
	const e = l.load('https://x/endless.jpg');
	const n = l.load('https://x/nolength.jpg');
	await settle(5000);
	assert.equal(await e, null, 'endless body without Content-Length: stopped at the cap');
	assert.ok(world.bytesRead <= TINT_LIMITS.MAX_DOWNLOAD_BYTES + 64 * 1024 + 300, `${world.bytesRead} bytes read`);
	assert.equal(await n, '#c86432');
	assert.equal(world.timers.size, 0, 'no cut-off timer left');
	l.destroy();
});

test('TintLoader: a file read that never finishes is cancelled after the timeout', async () => {
	fresh();
	const l = new TintLoader();
	const p = l.load('file:///never.png');
	// The fake never runs the query callback until settle(); fire the cut-off timer first.
	assert.equal(world.timers.size, 1, 'a cut-off timer runs for file reads too');
	advance(TINT_LIMITS.REQUEST_TIMEOUT_MS);
	await settle();
	assert.equal(await p, null);
	assert.equal(world.timers.size, 0);
	l.destroy();
});
