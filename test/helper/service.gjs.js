// Integration test of the Rust helper (helper-rs/, release binary) on a PRIVATE session bus. Run:
//   GIO_USE_VFS=local XDG_RUNTIME_DIR=<scratch>/helper-rt dbus-run-session -- gjs -m test/helper/service.gjs.js
// ISLAND_HELPER_CMD overrides the binary (default helper-rs/target/release/island-helper; build it with cargo first).
// Never touches /run/user, the live bus, systemd, ~/.claude or the real ~/Downloads.
import System from 'system';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

Gio._promisify(Gio.Subprocess.prototype, 'wait_async', 'wait_finish');
const repo = GLib.path_get_dirname(GLib.path_get_dirname(GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0])));
const helperBin = GLib.getenv('ISLAND_HELPER_CMD') || `${repo}/helper-rs/target/release/island-helper`;
const hookSh = `${repo}/extension/helper/island-hook.sh`;
if (!GLib.file_test(helperBin, GLib.FileTest.IS_EXECUTABLE)) {
	printerr(`SKIP: ${helperBin} is missing; build it: cargo build --release --manifest-path helper-rs/Cargo.toml`);
	System.exit(0);
}
const rtBase = GLib.getenv('XDG_RUNTIME_DIR');
if (!rtBase || rtBase.startsWith('/run/user') || !GLib.getenv('DBUS_SESSION_BUS_ADDRESS')?.includes('/tmp') || GLib.getenv('GIO_USE_VFS') !== 'local') {
	printerr('refusing to run: need a private XDG_RUNTIME_DIR, a private bus (dbus-run-session) and GIO_USE_VFS=local');
	System.exit(2);
}
const rt = `${rtBase}/run-${GLib.random_int_range(0, 1e9)}`; // fresh runtime dir per run, so no state carries over
GLib.mkdir_with_parents(rt, 0o700);
const work = `${rt}/work-${GLib.random_int_range(0, 1e9)}`;
GLib.mkdir_with_parents(`${work}/dl`, 0o700);
GLib.mkdir_with_parents(`${work}/bin`, 0o700);
const usageFile = `${work}/usage.json`;
const procDir = `${work}/proc`; // the helper scans only this folder for sessions: links to our own fake processes
GLib.mkdir_with_parents(procDir, 0o700);
const linkProc = sub => Gio.File.new_for_path(`${procDir}/${sub.get_identifier()}`).make_symbolic_link(`/proc/${sub.get_identifier()}`, null);
const dlDir = `${work}/dl`;
const eventDir = `${rt}/island/claude`;

let pass = 0;
let fail = 0;
const ok = (cond, name, extra = '') => {
	if (cond) { pass++; print(`ok   ${name}${extra ? ` (${extra})` : ''}`); } else { fail++; print(`FAIL ${name} ${extra}`); }
};
const sleep = ms => new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => { r(); return GLib.SOURCE_REMOVE; }));
const nowMs = () => GLib.get_monotonic_time() / 1000;
async function waitFor(pred, timeoutMs, stepMs = 25) {
	const t0 = nowMs();
	while (nowMs() - t0 < timeoutMs) {
		if (await pred()) {
			return nowMs() - t0;
		}
		await sleep(stepMs);
	}
	return -1;
}
const write = (path, text) => GLib.file_set_contents(path, text);

const conn = Gio.bus_get_sync(Gio.BusType.SESSION, null);
const call = (method, args) => new Promise((resolve, reject) => conn.call('dev.island.Helper', '/dev/island/Helper', 'dev.island.Helper', method,
	args === null ? null : new GLib.Variant('(s)', [args]), new GLib.VariantType('(s)'), Gio.DBusCallFlags.NONE, 3000, null,
	(_o, res) => { try { resolve(conn.call_finish(res).deepUnpack()[0]); } catch (e) { reject(e); } }));
const view = async () => JSON.parse(await call('GetView', null));
const cmd = async obj => JSON.parse(await call('Command', typeof obj === 'string' ? obj : JSON.stringify(obj)));

const signals = [];
conn.signal_subscribe('dev.island.Helper', 'dev.island.Helper', 'ViewChanged', '/dev/island/Helper', null, Gio.DBusSignalFlags.NONE,
	(_c, _s, _p, _i, _n, params) => signals.push({ t: nowMs(), text: params.deepUnpack()[0] }));

function startHelper() {
	const l = new Gio.SubprocessLauncher({ flags: Gio.SubprocessFlags.NONE });
	l.setenv('XDG_RUNTIME_DIR', rt, true);
	l.setenv('ISLAND_USAGE_FILE', usageFile, true);
	l.setenv('ISLAND_DOWNLOADS_DIR', dlDir, true);
	l.setenv('ISLAND_TEST_MODE', '1', true);
	l.setenv('ISLAND_PROC_ROOT', procDir, true);
	return l.spawnv([helperBin]);
}
function runHook(json) {
	const p = new Gio.SubprocessLauncher({ flags: Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE });
	p.setenv('XDG_RUNTIME_DIR', rt, true);
	const proc = p.spawnv(['sh', hookSh]);
	const t0 = nowMs();
	return new Promise(resolve => proc.communicate_utf8_async(json, null, (_o, res) => {
		const [, out] = proc.communicate_utf8_finish(res);
		resolve({ ms: nowMs() - t0, out, status: proc.get_exit_status() });
	}));
}

// ---- fake claude session: a copy of sleep named "claude" (comm and argv[0] both claude)
GLib.spawn_command_line_sync(`cp /usr/bin/sleep ${work}/bin/claude`);
GLib.spawn_command_line_sync(`chmod +x ${work}/bin/claude`);

let helper = startHelper();
let up = await waitFor(async () => { try { await call('GetView', null); return true; } catch { return false; } }, 8000, 100);
ok(up >= 0, 'helper owns dev.island.Helper on the private bus', `${Math.round(up)} ms`);
let v = await view();
ok(v.v === 1 && v.claude && Array.isArray(v.claude.needs) && Array.isArray(v.timers) && 'downloads' in v, 'GetView has the contract shape');
ok(v.claude.usage5h === null && v.downloads === null && v.timers.length === 0 && v.claude.needs.length === 0, 'empty start: no usage, no download, no timers, no needs');
await sleep(500);
const baseRunning = (await view()).claude.running;

// second instance must not take the name
const second = startHelper();
await second.wait_async(null).catch(() => {});
await sleep(100);
ok(second.get_if_exited() && second.get_exit_status() === 1, 'a second helper exits with 1 (name already owned)');

// ---- running sessions (only our own fakes are visible: real claude processes on this machine cannot disturb the counts)
ok(baseRunning === 0, 'scan sees only the test folder of process links', `base ${baseRunning}`);
const fake = Gio.Subprocess.new([`${work}/bin/claude`, '300'], Gio.SubprocessFlags.NONE);
linkProc(fake);
const tRun = await waitFor(async () => (await view()).claude.running === 1, 6000, 100);
ok(tRun >= 0, 'fake claude process is counted within one scan', `${Math.round(tRun)} ms`);
const fake2 = Gio.Subprocess.new(['sh', '-c', `exec -a claude ${work}/bin/claude 300`], Gio.SubprocessFlags.NONE); // argv0 claude, comm claude too
const imposter = Gio.Subprocess.new(['sh', '-c', `exec -a ugrep ${work}/bin/claude 300`], Gio.SubprocessFlags.NONE); // comm claude, argv0 not
await sleep(100);
linkProc(fake2);
linkProc(imposter);
fake.force_exit();
const tGone = await waitFor(async () => (await view()).claude.running === 1, 6000, 100);
await sleep(3200); // one more scan: the count stays at exactly the one real-looking session
ok(tGone >= 0 && (await view()).claude.running === 1, 'process end is noticed; a comm-only imposter is not counted', `${(await view()).claude.running}`);
fake2.force_exit();
imposter.force_exit();

// ---- usage
write(usageFile, JSON.stringify({ at: Math.floor(Date.now() / 1000), five_hour_pct: 12.5, five_hour_resets_at: '1900000000', seven_day_pct: '47.0', seven_day_resets_at: '1900500000' }));
const tU = await waitFor(async () => (await view()).claude.usage5h === 12.5, 4000);
v = await view();
ok(tU >= 0 && v.claude.usageWeek === 47 && v.claude.resetAt5h === 1900000000000, 'usage file is read and shown', `${Math.round(tU)} ms`);
write(usageFile, 'not json');
ok(await waitFor(async () => (await view()).claude.usage5h === null, 4000) >= 0, 'broken usage file shows null');

// ---- downloads
write(`${dlDir}/movie.mkv.part`, 'x'.repeat(1000));
write(`${dlDir}/other.txt`, 'hi');
ok(await waitFor(async () => (await view()).downloads?.name === 'movie.mkv', 3000) >= 0, 'partial file is a download', JSON.stringify((await view()).downloads));
for (let i = 1; i <= 3; i++) {
	await sleep(1000);
	write(`${dlDir}/movie.mkv.part`, 'x'.repeat(1000 + i * 50000));
}
v = await view();
ok(v.downloads && v.downloads.bytes >= 100000 && v.downloads.rate > 10000 && v.downloads.active === 1, 'bytes grow and a rate is reported', JSON.stringify(v.downloads));
GLib.unlink(`${dlDir}/movie.mkv.part`);
ok(await waitFor(async () => (await view()).downloads === null, 3000) >= 0, 'finished download clears');

// ---- needs-you through the real hook script
const sid = 'test-session-1';
const needsJson = JSON.stringify({ session_id: sid, transcript_path: '/x/y.jsonl', cwd: '/home/u/Projects/demo', hook_event_name: 'Notification', message: 'Claude needs your permission to use Bash', notification_type: 'permission_prompt' });
signals.length = 0;
const tHook0 = nowMs();
const hr = await runHook(needsJson);
ok(hr.status === 0 && hr.out === '', 'hook exits 0 and prints nothing', `${Math.round(hr.ms)} ms`);
const tNeeds = await waitFor(async () => (await view()).claude.needs.length === 1, 3000, 10);
const latencyNeeds = nowMs() - tHook0;
v = await view();
const need = v.claude.needs[0];
ok(tNeeds >= 0 && latencyNeeds < 2000, 'needs-you surfaces in the view in under 2 s', `${Math.round(latencyNeeds)} ms from hook start`);
ok(need && need.sessionId === sid && need.project === 'demo' && need.message.includes('permission') && need.sinceMs > 1.7e12, 'needs entry has session, project, message, sinceMs');
await waitFor(() => signals.some(s => JSON.parse(s.text).claude.needs.length === 1), 2500, 5);
const sigNeeds = signals.find(s => JSON.parse(s.text).claude.needs.length === 1);
ok(sigNeeds && sigNeeds.t - tHook0 < 2000, 'ViewChanged signal carried the needs-you in under 2 s', sigNeeds ? `${Math.round(sigNeeds.t - tHook0)} ms from hook start` : 'no signal');

// clear through the hook
for (const [ev, extra] of [['PostToolUse', { tool_name: 'Bash' }], ['UserPromptSubmit', { prompt: 'go' }], ['Stop', {}], ['PreToolUse', { tool_name: 'Bash' }], ['SessionEnd', { reason: 'other' }]]) {
	await runHook(needsJson);
	await waitFor(async () => (await view()).claude.needs.length === 1, 2000, 10);
	const t0 = nowMs();
	await runHook(JSON.stringify({ session_id: sid, cwd: '/x', hook_event_name: ev, ...extra }));
	const t = await waitFor(async () => (await view()).claude.needs.length === 0, 2000, 10);
	ok(t >= 0, `${ev} hook clears needs-you`, `${Math.round(nowMs() - t0)} ms`);
}

// owner clear command
await runHook(needsJson);
await waitFor(async () => (await view()).claude.needs.length === 1, 2000, 10);
let r = await cmd({ cmd: 'claude.clear', sessionId: sid });
ok(r.ok && r.cleared === true && (await view()).claude.needs.length === 0, 'claude.clear removes the entry');
await sleep(3500); // a periodic rescan must not bring it back from the old file
ok((await view()).claude.needs.length === 0, 'cleared entry stays gone after a rescan');

// dead pid expires
const dead = Gio.Subprocess.new(['true'], Gio.SubprocessFlags.NONE);
const deadPid = Number(dead.get_identifier());
await dead.wait_async(null).catch(() => {});
write(`${eventDir}/dead-1.json`, JSON.stringify({ sessionId: 'dead-1', event: 'needs', message: 'm', cwd: '/a/b', pid: deadPid, ts: Date.now() }));
const tDead = await waitFor(async () => (await view()).claude.needs.length === 0 && !GLib.file_test(`${eventDir}/dead-1.json`, GLib.FileTest.EXISTS), 8000, 100);
ok(tDead >= 0, 'needs entry with a dead pid expires and its file is removed', `${Math.round(tDead)} ms`);
write(`${eventDir}/old-1.json`, JSON.stringify({ sessionId: 'old-1', event: 'needs', message: 'm', cwd: '/a/b', pid: 0, ts: Date.now() - 7 * 3600e3 }));
await sleep(3500);
ok((await view()).claude.needs.length === 0, 'needs entry older than 6 h expires');
write(`${eventDir}/liar.json`, JSON.stringify({ sessionId: 'someone-else', event: 'needs', message: 'm', cwd: '/a', pid: 0, ts: Date.now() }));
write(`${eventDir}/garbage.json`, '{{{{');
write(`${eventDir}/huge.json`, JSON.stringify({ sessionId: 'huge', event: 'needs', message: 'x'.repeat(100000), pid: 0, ts: Date.now() }));
await sleep(1000);
ok((await view()).claude.needs.length === 0, 'mismatched, garbage and oversized event files are ignored');
for (const f of ['liar', 'garbage', 'huge']) {
	GLib.unlink(`${eventDir}/${f}.json`);
}

// ---- Command validation
const bad = ['', 'x', '{"cmd":"rm"}', '{"cmd":"timer.start","ms":1}', '{"cmd":"timer.cancel","id":"../x"}', '{"cmd":"timer.cancel","id":"t999"}', 'x'.repeat(70000), '{"cmd":"claude.clear","sessionId":"a b"}'];
let allRefused = true;
for (const b of bad) {
	const res = await cmd(b);
	allRefused &&= res.ok === false;
}
ok(allRefused, 'bad, unknown and oversized commands are refused', `${bad.length} cases`);

// ---- timers
r = await cmd({ cmd: 'timer.start', ms: 2000, label: 'short' });
ok(r.ok && /^t\d+$/.test(r.id), 'timer.start returns an id', r.id);
const shortId = r.id;
v = await view();
ok(v.timers.length === 1 && v.timers[0].label === 'short' && v.timers[0].totalMs === 2000 && v.timers[0].endsAtMs > Date.now() && v.timers[0].done === false, 'timer is in the view');
const tDone = await waitFor(async () => (await view()).timers[0]?.done === true, 4000, 20);
ok(tDone >= 0 && tDone < 3000, 'timer turns done when it ends', `${Math.round(tDone)} ms`);
ok(await waitFor(async () => (await view()).timers.length === 0, 17000, 200) >= 0, 'done timer is dropped after 15 s');
r = await cmd({ cmd: 'timer.start', ms: 600000, label: 'tea' });
const teaId = r.id;
const r2 = await cmd({ cmd: 'timer.start', ms: 1200000, label: 'long' });
ok((await cmd({ cmd: 'timer.pause', id: teaId })).ok, 'pause');
v = await view();
ok(v.timers.find(t => t.id === teaId).pausedRemainingMs > 590000 && v.timers.find(t => t.id === teaId).endsAtMs === 0, 'paused timer reports remaining time');
ok((await cmd({ cmd: 'timer.resume', id: teaId })).ok && (await view()).timers.find(t => t.id === teaId).pausedRemainingMs === null, 'resume');
ok(!(await cmd({ cmd: 'timer.cancel', id: 't9999' })).ok, 'cancel of an unknown timer is refused');
await cmd({ cmd: 'timer.pause', id: r2.id });

// ---- signal rate: only on change, at most every 250 ms
signals.length = 0;
const burstIds = [];
for (let i = 0; i < 10; i++) {
	burstIds.push((await cmd({ cmd: 'timer.start', ms: 30000 + i, label: `burst ${i}` })).id);
	await sleep(90);
}
await sleep(800);
const gaps = signals.slice(1).map((s, i) => s.t - signals[i].t);
ok(signals.length >= 3 && Math.min(...gaps) >= 240, 'ViewChanged spacing is at least 250 ms', `${signals.length} signals, min gap ${Math.round(Math.min(...gaps))} ms`);
ok(signals.every((s, i) => i === 0 || s.text !== signals[i - 1].text), 'no repeated identical view');
ok(JSON.parse(signals.at(-1).text).timers.length === 12 && JSON.parse((await call('GetView', null))).timers.length === 12, 'last signal carries the final state');
for (const id of burstIds) {
	await cmd({ cmd: 'timer.cancel', id });
}
await sleep(400);
signals.length = 0;
await sleep(1500);
ok(signals.length === 0, 'no signal while nothing changes', `${signals.length} in 1.5 s`);

// ---- restart keeps timers
const before = (await view()).timers.map(t => ({ id: t.id, label: t.label, endsAtMs: t.endsAtMs, p: t.pausedRemainingMs }));
await sleep(300); // let the save finish
helper.send_signal(15);
await helper.wait_async(null).catch(() => {});
ok(helper.get_exit_status() === 0, 'SIGTERM exits cleanly');
ok(GLib.file_test(`${rt}/island/timers.json`, GLib.FileTest.EXISTS), 'timers.json persisted');
helper = startHelper();
await waitFor(async () => { try { await call('GetView', null); return true; } catch { return false; } }, 8000, 100);
await waitFor(async () => (await view()).timers.length === 2, 3000);
const after = (await view()).timers.map(t => ({ id: t.id, label: t.label, endsAtMs: t.endsAtMs, p: t.pausedRemainingMs }));
ok(JSON.stringify(before) === JSON.stringify(after) && after.length === 2, 'timers survive a helper restart', JSON.stringify(after.map(t => t.id)));
r = await cmd({ cmd: 'timer.start', ms: 5000, label: 'n' });
ok(Number(r.id.slice(1)) > Number(r2.id.slice(1)), 'ids keep counting after restart', r.id);

helper.send_signal(15);
await helper.wait_async(null).catch(() => {});
print(`\n${pass} passed, ${fail} failed`);
System.exit(fail ? 1 : 0);
