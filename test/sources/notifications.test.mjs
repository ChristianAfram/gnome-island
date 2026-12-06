import { test } from 'node:test';
import { fresh, collector, assert, assertClean, world } from './support.mjs';
import Gio from './fakes/gi-Gio.mjs';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { NotificationsSource, actions, stripMarkup } from '../../extension/sources/notifications.js';

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const island = (values = {}) => {
	const s = new Gio.Settings({ schema_id: 'org.gnome.shell.extensions.island' });
	for (const [k, v] of Object.entries(values)) {
		s._s.values.set(k, v);
	}
	return s;
};
const note = (o = {}) => {
	const n = { title: 'Hi', body: 'There', source: { title: 'Chat', icon: { icon: true } }, gicon: null, urgency: 1, acknowledged: false, activated: 0, _destroyed: false, ...o };
	n.activate = () => { n.activated++; };
	return n;
};

test('stripMarkup removes tags and decodes the five entities', () => {
	assert.equal(stripMarkup('<b>Bold</b> &amp; <i>it</i> &lt;x&gt; &quot;q&quot; it&#39;s'), 'Bold & it <x> "q" it\'s');
	assert.equal(stripMarkup(null), '');
});

test('the patch hands the notification to the island and keeps it UNACKNOWLEDGED, the stock banner never shows', () => {
	fresh();
	const col = collector();
	const src = new NotificationsSource(col.emit, { settings: island({ 'notifications-in-island': true }) });
	src.start();
	const tray = Main.messageTray;
	const n = note({ body: '<b>bold</b> text', use_body_markup: true });
	tray._notificationQueue.push(n);
	let queueChanged = 0;
	const qid = tray.connect('queue-changed', () => queueChanged++);
	tray.updateState();
	assert.equal(tray.stockShown.length, 0);
	assert.equal(tray._notificationQueue.length, 0);
	assert.equal(queueChanged, 1);
	assert.equal(n.acknowledged, false, 'never acknowledged');
	assert.equal(tray.bannerBlocked, undefined, 'bannerBlocked never touched');
	const e = col.last('notification');
	assert.equal(e.appName, 'Chat');
	assert.equal(e.title, 'Hi');
	assert.equal(e.body, 'bold text');
	assert.equal(e.urgency, 1);
	assert.equal(e.ref, n);
	assert.deepEqual(e.gicon, { icon: true });
	tray.disconnect(qid);
	src.stop();
	assertClean();
});

test('every item waiting in the tray queue is handed over, ids differ, strings are bounded', () => {
	fresh();
	const col = collector();
	const src = new NotificationsSource(col.emit, {});
	src.start();
	Main.messageTray._notificationQueue.push(note({ title: 'a'.repeat(999) }), note({ title: 'b' }), note({ title: 'c', urgency: 3 }));
	Main.messageTray.updateState();
	const ids = col.of('notification').map(e => e.data.id);
	assert.equal(new Set(ids).size, 3);
	assert.equal(col.of('notification')[0].data.title.length, 120);
	assert.equal(col.of('notification')[2].data.urgency, 3);
	src.stop();
});

test('notifications-in-island=false does not patch; flipping the setting patches and unpatches live', () => {
	fresh();
	const col = collector();
	const s = island({ 'notifications-in-island': false });
	const src = new NotificationsSource(col.emit, { settings: s });
	src.start();
	assert.equal(src.patched, false);
	assert.ok(!own(Main.messageTray, '_showNotification'));
	Main.messageTray._notificationQueue.push(note());
	Main.messageTray.updateState();
	assert.equal(Main.messageTray.stockShown.length, 1, 'stock banner');
	assert.equal(col.log.length, 0);
	s.set_boolean('notifications-in-island', true);
	assert.equal(src.patched, true);
	s.set_boolean('notifications-in-island', false);
	assert.equal(src.patched, false);
	assert.ok(!own(Main.messageTray, '_showNotification'));
	src.stop();
	assertClean();
});

test('stop restores only what is still ours', () => {
	fresh();
	const tray = Main.messageTray;
	const proto = Object.getPrototypeOf(tray)._showNotification;
	let src = new NotificationsSource(() => {}, {});
	src.start();
	assert.ok(own(tray, '_showNotification'));
	src.stop();
	assert.ok(!own(tray, '_showNotification'));
	assert.equal(tray._showNotification, proto);

	src = new NotificationsSource(() => {}, {});
	src.start();
	const ours = tray._showNotification;
	const theirs = function () { return ours.call(this); };
	tray._showNotification = theirs;
	src.stop();
	assert.equal(tray._showNotification, theirs, 'a foreign patch on top stays');
	tray._notificationQueue.push(note());
	tray.updateState();
	assert.equal(tray.stockShown.length, 1, 'and our dead wrapper passes through to stock');
	delete tray._showNotification;

	const before = function () {};
	tray._showNotification = before;
	src = new NotificationsSource(() => {}, {});
	src.start();
	src.stop();
	assert.equal(tray._showNotification, before);
});

test('activate calls the notification and closes the calendar; dismiss only forgets the handle', () => {
	fresh();
	const col = collector();
	const src = new NotificationsSource(col.emit, {});
	src.start();
	const n = note();
	Main.messageTray._notificationQueue.push(n);
	Main.messageTray.updateState();
	const { id, ref } = col.last('notification');
	actions['notification.activate'](ref);
	assert.equal(n.activated, 1);
	assert.equal(Main.panel.closed, 1);
	actions['notification.activate']({ ref });
	actions['notification.activate'](String(id)); // validators turn ids into strings
	assert.equal(n.activated, 3);
	actions['notification.dismiss'](String(id));
	actions['notification.activate'](String(id));
	assert.equal(n.activated, 3, 'handle forgotten');
	assert.equal(n.acknowledged, false, 'dismiss does not acknowledge');
	n._destroyed = true;
	actions['notification.activate'](ref);
	assert.equal(n.activated, 3, 'a destroyed notification is not activated');
	src.stop();
	assert.doesNotThrow(() => actions['notification.activate'](ref));
});

test('a throwing emit or activate never reaches the shell', () => {
	fresh();
	const src = new NotificationsSource(() => { throw new Error('boom'); }, {});
	src.start();
	Main.messageTray._notificationQueue.push(note());
	assert.doesNotThrow(() => Main.messageTray.updateState());
	const bad = note();
	bad.activate = () => { throw new Error('app gone'); };
	assert.doesNotThrow(() => src.activate(bad));
	assert.equal(Main.panel.closed, 1);
	src.stop();
});

test('50 start/stop cycles leave no patch, signal or timer', () => {
	fresh();
	const s = island({ 'notifications-in-island': true });
	for (let i = 0; i < 50; i++) {
		const src = new NotificationsSource(() => {}, { settings: s });
		src.start();
		src.stop();
	}
	assert.ok(!own(Main.messageTray, '_showNotification'));
	assert.equal(s.handlerCount(), 0);
	assertClean();
});

test('a settings schema without the key (older schema) never reads the missing key: default is used', () => {
	fresh();
	const src = new NotificationsSource(() => {}, { settings: island({}) });
	src.start();
	assert.equal(src.patched, true, 'default is "in island"');
	src.stop();
	assert.equal(world.fatalSettingsReads, 0, 'a real GSettings would have aborted the shell on a missing key');
});

test('hand-over plays the sound (guarded); shown acknowledges; ended destroys only transient ones', () => {
	fresh();
	const col = collector();
	const src = new NotificationsSource(col.emit, {});
	src.start();
	const tray = Main.messageTray;
	const sounds = [];
	const destroyed = [];
	const mk = o => {
		const n = note(o);
		n.playSound = () => sounds.push(n.title);
		n.destroy = reason => { destroyed.push([n.title, reason]); n._destroyed = true; };
		return n;
	};
	const a = mk({ title: 'a', isTransient: true });
	const b = mk({ title: 'b' });
	const c = mk({ title: 'c' });
	c.playSound = () => { throw new Error('no sound theme'); };
	tray._notificationQueue.push(a, b, c);
	assert.doesNotThrow(() => tray.updateState());
	assert.deepEqual(sounds, ['a', 'b']);
	assert.equal(col.of('notification').length, 3, 'a throwing playSound does not stop the hand-over');
	assert.equal(a.acknowledged, false, 'not acknowledged before the island shows it');
	const ea = col.of('notification')[0].data;
	actions['notification.shown'](ea);
	assert.equal(a.acknowledged, true);
	actions['notification.ended'](ea);
	assert.deepEqual(destroyed, [['a', 1]], 'transient: destroyed with EXPIRED');
	actions['notification.ended'](col.of('notification')[1].data);
	assert.equal(destroyed.length, 1, 'a normal notification stays in the list');
	actions['notification.ended'](ea);
	assert.equal(destroyed.length, 1, 'never destroyed twice');
	src.stop();
});

test('an updated notification re-arrives through the tray queue and keeps its island id (no duplicate)', () => {
	fresh();
	const col = collector();
	const src = new NotificationsSource(col.emit, {});
	src.start();
	const tray = Main.messageTray;
	const n = note({ title: 'v1' });
	tray._notificationQueue.push(n);
	tray.updateState();
	const id1 = col.last('notification').id;
	actions['notification.shown'](col.last('notification'));
	// Stock: update() resets acknowledged -> notification-request-banner -> back in the tray queue.
	n.acknowledged = false;
	n.title = 'v2';
	tray._notificationQueue.push(n);
	tray.updateState();
	const e = col.last('notification');
	assert.equal(e.id, id1, 'same id: CORE replaces the entry');
	assert.equal(e.title, 'v2');
	const other = note({ title: 'other' });
	tray._notificationQueue.push(other);
	tray.updateState();
	assert.notEqual(col.last('notification').id, id1);
	src.stop();
});
