// Node tests for island-hook.sh: sample hook JSON for every event, bad input, timing. Run: node --test test/helper/hook.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const hook = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../extension/helper/island-hook.sh');
const scratch = process.env.ISLAND_TEST_TMP || tmpdir();
const rt = mkdtempSync(path.join(scratch, 'island-hook-'));
const dir = path.join(rt, 'island/claude');
const run = (input, env = {}) => {
	const t0 = process.hrtime.bigint();
	const r = spawnSync('sh', [hook], { input, env: { PATH: process.env.PATH, XDG_RUNTIME_DIR: rt, ...env }, encoding: 'utf8' });
	return { ...r, ms: Number(process.hrtime.bigint() - t0) / 1e6 };
};
const event = id => JSON.parse(readFileSync(path.join(dir, `${id}.json`), 'utf8'));
const base = { session_id: 's-1', transcript_path: '/t.jsonl', cwd: '/home/u/proj', permission_mode: 'default' };

test('Notification permission_prompt writes a needs event', () => {
	const r = run(JSON.stringify({ ...base, hook_event_name: 'Notification', message: 'Claude needs your permission to use Bash', notification_type: 'permission_prompt' }));
	assert.equal(r.status, 0);
	assert.equal(r.stdout, '');
	const e = event('s-1');
	assert.equal(e.event, 'needs');
	assert.equal(e.sessionId, 's-1');
	assert.equal(e.message, 'Claude needs your permission to use Bash');
	assert.equal(e.cwd, '/home/u/proj');
	assert.ok(Number.isInteger(e.pid) && e.pid >= 0);
	assert.ok(Math.abs(e.ts - Date.now()) < 5000);
});
test('message with quotes, backslashes, unicode and newlines stays valid JSON', () => {
	const msg = 'say "hi" \\ path\\to\n é ✓ \u0001';
	run(JSON.stringify({ ...base, session_id: 's-2', hook_event_name: 'Notification', message: msg }));
	assert.equal(event('s-2').message, msg.replace('\u0001', '\u0001'));
});
test('long message is cut on an escape boundary and stays valid', () => {
	run(JSON.stringify({ ...base, session_id: 's-3', hook_event_name: 'Notification', message: '"'.repeat(1000) }));
	const e = event('s-3');
	assert.ok(e.message.length > 100 && e.message.length <= 400 * 2, `length ${e.message.length}`);
	assert.match(e.message, /^"+$/);
	run(JSON.stringify({ ...base, session_id: 's-3b', hook_event_name: 'Notification', message: 'é'.repeat(900) + '\\u00e9' }));
	assert.ok(event('s-3b').message.startsWith('é'));
});
test('idle_prompt, elicitation_dialog and a missing type count as needs; other types are ignored', () => {
	for (const [i, nt] of ['idle_prompt', 'elicitation_dialog', undefined].entries()) {
		run(JSON.stringify({ ...base, session_id: `n-${i}`, hook_event_name: 'Notification', message: 'm', notification_type: nt }));
		assert.equal(event(`n-${i}`).event, 'needs', String(nt));
	}
	run(JSON.stringify({ ...base, session_id: 'ign-1', hook_event_name: 'Notification', message: 'm', notification_type: 'auth_success' }));
	assert.equal(existsSync(path.join(dir, 'ign-1.json')), false);
});
test('clear events overwrite an existing file, for every clearing event name', () => {
	for (const ev of ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'SessionEnd']) {
		run(JSON.stringify({ ...base, hook_event_name: 'Notification', message: 'm', notification_type: 'permission_prompt' }));
		assert.equal(event('s-1').event, 'needs');
		const r = run(JSON.stringify({ ...base, hook_event_name: ev, tool_name: 'Bash', tool_input: { command: 'ls "x"' }, prompt: 'p' }));
		assert.equal(r.status, 0);
		assert.equal(r.stdout, '', `${ev} prints nothing`);
		assert.equal(event('s-1').event, 'clear', ev);
	}
});
test('clear events do not create files for sessions without one', () => {
	run(JSON.stringify({ ...base, session_id: 'fresh-1', hook_event_name: 'PostToolUse' }));
	assert.equal(existsSync(path.join(dir, 'fresh-1.json')), false);
});
test('unknown events, garbage, empty input, bad ids: exit 0 and nothing written', () => {
	const before = readdirSync(dir).sort();
	for (const input of ['', 'x', '{"session_id":"a/../b","hook_event_name":"Notification","message":"m"}', '{"session_id":"","hook_event_name":"Notification"}', '{"hook_event_name":"Notification","message":"m"}',
		JSON.stringify({ ...base, session_id: 'u-1', hook_event_name: 'SomethingElse' }), JSON.stringify({ ...base, session_id: 'x'.repeat(100), hook_event_name: 'Notification' }), '\0\0\0', '{"session_id":']) {
		const r = run(input);
		assert.equal(r.status, 0, input.slice(0, 30));
		assert.equal(r.stdout, '');
	}
	assert.deepEqual(readdirSync(dir).sort(), before);
	assert.equal(run('{}', { XDG_RUNTIME_DIR: '' }).status, 0, 'no runtime dir');
});
test('huge input is capped and no temp files are left', () => {
	const r = run(JSON.stringify({ ...base, session_id: 'big-1', hook_event_name: 'PreToolUse', tool_input: { content: 'x'.repeat(2_000_000) } }));
	assert.equal(r.status, 0);
	assert.equal(r.error, undefined, 'the rest of stdin is drained: the writer gets no EPIPE');
	assert.equal(readdirSync(dir).filter(f => f.endsWith('.tmp')).length, 0);
	const n = run(JSON.stringify({ session_id: 'big-2', hook_event_name: 'Notification', message: 'm', pad: 'y'.repeat(500_000) }), { XDG_RUNTIME_DIR: '' });
	assert.equal(n.status, 0);
	assert.equal(n.error, undefined, 'drained also when there is no runtime dir');
});
test('read-only runtime dir: still exit 0', () => {
	const ro = mkdtempSync(path.join(scratch, 'island-hook-ro-'));
	mkdirSync(path.join(ro, 'island'), { mode: 0o500 });
	const r = run(JSON.stringify({ ...base, session_id: 'ro-1', hook_event_name: 'Notification', message: 'm' }), { XDG_RUNTIME_DIR: ro });
	assert.equal(r.status, 0);
});
test('timing: under 50 ms per call (median of 20)', () => {
	const needs = JSON.stringify({ ...base, session_id: 'tm-1', hook_event_name: 'Notification', message: 'Claude needs your permission', notification_type: 'permission_prompt' });
	const post = JSON.stringify({ ...base, session_id: 'tm-none', hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } });
	const med = a => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
	const n = med(Array.from({ length: 20 }, () => run(needs).ms));
	const p = med(Array.from({ length: 20 }, () => run(post).ms));
	console.log(`hook median: needs ${n.toFixed(1)} ms, clear-without-file ${p.toFixed(1)} ms (includes node spawn)`);
	assert.ok(n < 50 && p < 50);
});
test('the pid is the claude process found by walking parents; 0 when there is none', () => {
	// a fake "claude" parent: a copy of sh named claude runs the hook
	const wrapper = path.join(rt, 'wrap.sh');
	writeFileSync(wrapper, `#!/bin/sh\nprintf '%s' '${JSON.stringify({ ...base, session_id: 'pid-1', hook_event_name: 'Notification', message: 'm' })}' | sh ${hook}\n`, { mode: 0o755 });
	// comm is the file name of the executable: run sh through a copy named claude
	const claudeSh = path.join(rt, 'claude');
	writeFileSync(claudeSh, readFileSync('/usr/bin/sh'), { mode: 0o755 });
	const r = spawnSync(claudeSh, [wrapper], { env: { PATH: process.env.PATH, XDG_RUNTIME_DIR: rt } });
	assert.equal(r.status, 0);
	const e = event('pid-1');
	assert.ok(e.pid > 1, `pid ${e.pid}`);
});
