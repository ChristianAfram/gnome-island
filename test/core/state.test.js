// IslandState: alert queue, needs-you drop-in, blocking, expanded, swap. Pure (no gi imports).
import {test} from 'node:test';
import assert from 'node:assert/strict';

import {IslandState} from '../../extension/core/state.js';

const N = (id, title = `n${id}`) => ({id: String(id), title, ref: {id}});

test('state: idle shows the clock', () => {
	const s = new IslandState();
	s.setClock({hour: 3, minute: 42, format: '12h'});
	const l = s.layout();
	assert.equal(l.mainKind, 'idle');
	assert.equal(l.mainMode, 'idle');
	assert.deepEqual(l.mainData, {hour: 3, minute: 42, format: '12h'});
});

test('state: a notification drops in, holds 5 s, then the next one', () => {
	const s = new IslandState();
	s.setActivity('music', {title: 'x'}, 0);
	s.setActivity('notification', N(1), 0);
	s.setActivity('notification', N(2), 10);
	let l = s.layout();
	assert.equal(l.mainKind, 'notification');
	assert.equal(l.mainMode, 'drop');
	assert.equal(l.mainData.id, '1');
	assert.equal(l.bubble, null);
	assert.equal(s.nextDeadline(), 5000);
	s.tick(4999);
	assert.equal(s.layout().mainData.id, '1');
	s.tick(5000);
	l = s.layout();
	assert.equal(l.mainData.id, '2');
	s.tick(10000);
	l = s.layout();
	assert.equal(l.mainKind, 'music');
	assert.equal(l.mainMode, 'compact');
	assert.equal(s.nextDeadline(), null);
});

test('state: queue is capped at 10 and an update replaces its entry', () => {
	const s = new IslandState();
	for (let i = 0; i < 15; i++) {
		s.setActivity('notification', N(i), 0);
	}
	assert.equal(s.alert.data.id, '0');
	assert.equal(s.queue.length, 10);
	assert.equal(s.queue[0].data.id, '5');
	s.setActivity('notification', N(7, 'updated'), 1);
	assert.equal(s.queue.length, 10);
	assert.equal(s.queue.find(a => a.data.id === '7').data.title, 'updated');
	s.setActivity('notification', N(0, 'now'), 1);
	assert.equal(s.alert.data.title, 'now');
	s.setActivity('notification', null, 2);
	assert.equal(s.alert, null);
	assert.equal(s.queue.length, 0);
});

test('state: alerts wait while fullscreen, overview or expanded, and resume with a full hold', () => {
	const s = new IslandState();
	s.setBlocked('fullscreen', true, 0);
	s.setActivity('notification', N(1), 0);
	assert.equal(s.alert, null);
	assert.equal(s.layout().mainKind, 'idle');
	s.setBlocked('fullscreen', false, 3000);
	assert.equal(s.alert.data.id, '1');
	assert.equal(s.alert.until, 8000);
	s.setBlocked('overview', true, 4000);
	assert.equal(s.alert, null);
	assert.equal(s.queue.length, 1);
	s.setBlocked('overview', false, 6000);
	assert.equal(s.alert.until, 11000);
	s.setExpanded(true, 7000);
	assert.equal(s.alert, null);
	s.setExpanded(false, 8000);
	assert.equal(s.alert.data.id, '1');
});

test('state: claude-needs drops in for 4 s once per event, then stays compact; alerts wait behind it', () => {
	const s = new IslandState();
	const needs = {sessionId: 's1', message: 'Allow?', project: 'p', pid: 9, sinceMs: 100};
	s.setActivity('notification', N(1), 0);
	s.setActivity('claude-needs', needs, 1000);
	let l = s.layout();
	assert.equal(l.mainKind, 'claude-needs');
	assert.equal(l.mainMode, 'drop');
	assert.equal(s.alert, null, 'the notification went back to the queue');
	s.tick(5000);
	// After its 4 s card the waiting notification takes the island (owner rule 2026-12-06)...
	l = s.layout();
	assert.equal(l.mainKind, 'notification');
	assert.equal(l.mainMode, 'drop');
	assert.equal(l.mainData.id, '1');
	// ...and the orange pulse comes back after it.
	s.tick(10000);
	l = s.layout();
	assert.equal(l.mainKind, 'claude-needs');
	assert.equal(l.mainMode, 'compact');
	// Same event again: no second drop-in.
	s.setActivity('claude-needs', {...needs}, 11000);
	assert.equal(s.layout().mainMode, 'compact');
	// A new event (new sinceMs) drops in again, and a notification during that card waits for it.
	s.setActivity('claude-needs', {...needs, sinceMs: 200}, 12000);
	assert.equal(s.layout().mainMode, 'drop');
	s.setActivity('notification', N(2), 12500);
	assert.equal(s.layout().mainKind, 'claude-needs');
	assert.equal(s.alert, null);
	// Cleared: the queued notification shows now.
	s.setActivity('claude-needs', null, 13000);
	l = s.layout();
	assert.equal(l.mainKind, 'notification');
	assert.equal(l.mainData.id, '2');
});

test('state: while claude-needs is the compact pulse, notification drop-ins and the HUD show, then the pulse returns', () => {
	const s = new IslandState();
	s.setActivity('music', {title: 'x'}, 0);
	s.setActivity('claude-needs', {sessionId: 's', sinceMs: 1, pid: 1}, 0);
	s.tick(4000);
	assert.deepEqual([s.layout().mainKind, s.layout().mainMode], ['claude-needs', 'compact']);
	s.setActivity('notification', N(7), 5000);
	let l = s.layout();
	assert.deepEqual([l.mainKind, l.mainMode, l.bubble], ['notification', 'drop', null]);
	s.tick(10000);
	l = s.layout();
	assert.deepEqual([l.mainKind, l.mainMode, l.bubble], ['claude-needs', 'compact', 'music']);
	s.setActivity('hud', {kind: 'volume', level: 0.5}, 11000);
	assert.equal(s.layout().mainKind, 'hud');
	s.setActivity('hud', null, 12500);
	assert.equal(s.layout().mainKind, 'claude-needs');
	// During the drop-in card the HUD does not take over.
	s.setActivity('claude-needs', {sessionId: 's', sinceMs: 2, pid: 1}, 13000);
	s.setActivity('hud', {kind: 'volume', level: 0.6}, 13100);
	assert.deepEqual([s.layout().mainKind, s.layout().mainMode], ['claude-needs', 'drop']);
});

test('state: a needs-you card that waited for fullscreen blocks the notifications that waited with it', () => {
	const s = new IslandState();
	s.setBlocked('fullscreen', true, 0);
	s.setActivity('notification', N(1), 0);
	s.setActivity('claude-needs', {sessionId: 's', sinceMs: 1, pid: 1}, 0);
	s.setBlocked('fullscreen', false, 1000);
	assert.deepEqual([s.layout().mainKind, s.layout().mainMode], ['claude-needs', 'drop']);
	assert.equal(s.alert, null);
	s.tick(5000);
	assert.equal(s.layout().mainKind, 'notification');
});

test('state: claude-needs that arrives in fullscreen drops in after fullscreen ends', () => {
	const s = new IslandState();
	s.setBlocked('fullscreen', true, 0);
	s.setActivity('claude-needs', {sessionId: 's', sinceMs: 1, pid: 1}, 0);
	assert.equal(s.layout().mainMode, 'compact');
	s.setBlocked('fullscreen', false, 60000);
	assert.equal(s.layout().mainMode, 'drop');
	assert.equal(s.nextDeadline(), 64000);
});

test('state: greeting, usage-alert and timer-done are drop-ins with their hold; null for them is ignored', () => {
	const s = new IslandState();
	s.pushAlert('greeting', {text: 'hey Chris'}, 0);
	assert.equal(s.layout().mainKind, 'greeting');
	assert.equal(s.nextDeadline(), 1000);
	s.setActivity('usage-alert', {window: '5h', percent: 80}, 10);
	s.setActivity('timer-done', {id: 't', label: 'tea'}, 20);
	s.setActivity('usage-alert', null, 30);
	assert.equal(s.queue.length, 2);
	s.tick(1000);
	assert.equal(s.layout().mainKind, 'usage-alert');
	s.dismissAlert(1100);
	assert.equal(s.layout().mainKind, 'timer-done');
});

test('state: expanded kind is fixed when expanding; transients do not replace it', () => {
	const s = new IslandState();
	s.setExpanded(true, 0);
	assert.equal(s.layout().mainKind, 'control-centre');
	assert.equal(s.layout().mainMode, 'expanded');
	s.setActivity('hud', {level: 0.5}, 1);
	assert.equal(s.layout().mainKind, 'control-centre');
	s.setActivity('cc', {wifi: true}, 2);
	assert.deepEqual(s.layout().mainData.cc, {wifi: true});
	s.setExpanded(false, 3);
	s.setActivity('hud', null, 3);
	s.setActivity('music', {title: 't'}, 4);
	s.setExpanded(true, 5);
	assert.equal(s.layout().mainKind, 'music');
	assert.equal(s.layout().bubble, null);
	assert.equal(s.toggleExpanded(6), true);
	assert.equal(s.expanded, false);
});

test('state: bubble swap pins the order until one ends', () => {
	const s = new IslandState();
	s.setActivity('music', {}, 0);
	s.setActivity('claude', {running: 1}, 0);
	assert.deepEqual([s.layout().main, s.layout().bubble], ['music', 'claude']);
	assert.ok(s.swap());
	assert.deepEqual([s.layout().main, s.layout().bubble], ['claude', 'music']);
	assert.equal(s.layout().bubbleData !== undefined, true);
	s.setActivity('music', null, 1);
	assert.equal(s.layout().main, 'claude');
	assert.equal(s.pinned, null);
	assert.equal(s.swap(), false);
});

test('state: privacy is an overlay on whatever is main', () => {
	const s = new IslandState();
	s.setActivity('privacy', {camera: true}, 0);
	assert.equal(s.layout().mainKind, 'idle');
	assert.deepEqual(s.layout().overlay, {camera: true});
	assert.equal(s.setActivity('download', null, 0), false);
});

test('state: dismissById removes queued and current entries', () => {
	const s = new IslandState();
	s.setActivity('notification', N(1), 0);
	s.setActivity('notification', N(2), 0);
	assert.ok(s.dismissById('2', 1));
	assert.equal(s.queue.length, 0);
	assert.ok(s.dismissById('1', 1));
	assert.equal(s.alert, null);
	assert.equal(s.dismissById('9', 1), false);
});

test('state: toggleControlCentre opens the control centre from any state, switches from an open card, closes back to the activity', () => {
	const s = new IslandState();
	s.setClock({hour: 1, minute: 2, format: '24h'});
	s.setActivity('music', {title: 'x'}, 0);
	assert.equal(s.toggleControlCentre(0), true);
	assert.deepEqual([s.layout().mainKind, s.layout().mainMode], ['control-centre', 'expanded']);
	assert.deepEqual(s.layout().mainData, {hour: 1, minute: 2, format: '24h', cc: null});
	assert.equal(s.toggleControlCentre(0), true);
	assert.deepEqual([s.layout().mainKind, s.layout().mainMode], ['music', 'compact']);
	s.setExpanded(true, 0);
	assert.equal(s.layout().mainKind, 'music', 'a plain expand opens the activity');
	assert.equal(s.toggleControlCentre(0), true);
	assert.equal(s.layout().mainKind, 'control-centre', 'switched card to card');
	assert.equal(s.expanded, true);
	assert.equal(s.setExpanded(true, 0, 'control-centre'), false, 'already there: no change');
	s.toggleControlCentre(0);
	assert.equal(s.expanded, false);
});
