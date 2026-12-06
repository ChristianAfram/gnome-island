// `npm test`: every owner's node tests (with its fake shell when test/<owner>/fakes/register.mjs exists),
// every test/**/*.gjs.js under real gjs (helper service tests on a private bus with a private runtime dir),
// then the syntax check over extension/**. Prints one total at the end. Never touches the live session.
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const rel = p => path.relative(root, p);
const results = [];

function walk(dir, out = []) {
	if (!fs.existsSync(dir)) {
		return out;
	}
	for (const e of fs.readdirSync(dir, {withFileTypes: true})) {
		const p = path.join(dir, e.name);
		if (e.isDirectory() && e.name !== 'fakes' && e.name !== 'fixtures' && e.name !== 'node_modules') {
			walk(p, out);
		} else if (e.isFile()) {
			out.push(p);
		}
	}
	return out;
}

function run(label, cmd, args, opts = {}) {
	const r = spawnSync(cmd, args, {cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts});
	const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
	return {label, code: r.status ?? (r.error ? 127 : 1), out, error: r.error};
}

// 1. node tests per owner folder.
const testDir = path.join(root, 'test');
for (const owner of fs.existsSync(testDir) ? fs.readdirSync(testDir).sort() : []) {
	const dir = path.join(testDir, owner);
	if (!fs.statSync(dir).isDirectory()) {
		continue;
	}
	const files = fs.readdirSync(dir).filter(f => /\.test\.m?js$/.test(f)).sort().map(f => path.join('test', owner, f));
	if (!files.length) {
		continue;
	}
	const reg = path.join(dir, 'fakes', 'register.mjs');
	const args = [];
	if (fs.existsSync(reg)) {
		args.push('--import', `./test/${owner}/fakes/register.mjs`);
	}
	args.push('--test', '--test-reporter=tap', ...files);
	const r = run(`node ${owner}`, process.execPath, args);
	const pass = Number(/^# pass (\d+)/m.exec(r.out)?.[1] ?? 0);
	const fail = Number(/^# fail (\d+)/m.exec(r.out)?.[1] ?? (r.code ? 1 : 0));
	results.push({label: r.label, pass, fail: r.code && !fail ? 1 : fail, out: r.out});
}

// 2. gjs checks.
const gjsFiles = walk(testDir).filter(f => f.endsWith('.gjs.js')).sort();
let tmpBase = null;
for (const f of gjsFiles) {
	const head = fs.readFileSync(f, 'utf8').split('\n').slice(0, 15).join('\n');
	const needsBus = head.includes('dbus-run-session');
	let r;
	if (needsBus) {
		// Private session bus and a private 0700 runtime dir (never /run/user).
		tmpBase ??= fs.mkdtempSync(path.join(process.env.ISLAND_TEST_TMP || os.tmpdir(), 'island-tests-'));
		fs.chmodSync(tmpBase, 0o700);
		const rt = fs.mkdtempSync(path.join(tmpBase, 'rt-'));
		fs.chmodSync(rt, 0o700);
		const env = {...process.env, GIO_USE_VFS: 'local', XDG_RUNTIME_DIR: rt};
		delete env.DBUS_SESSION_BUS_ADDRESS;
		r = run(`gjs ${rel(f)}`, 'dbus-run-session', ['--', 'gjs', '-m', rel(f)], {env});
	} else {
		r = run(`gjs ${rel(f)}`, 'gjs', ['-m', rel(f)]);
	}
	results.push({label: r.label, pass: r.code === 0 ? 1 : 0, fail: r.code === 0 ? 0 : 1, out: r.out});
}
if (tmpBase) {
	fs.rmSync(tmpBase, {recursive: true, force: true});
}

// 3. syntax check.
{
	const r = run('syntax-check', process.execPath, ['tools/syntax-check.mjs']);
	const m = /syntax-check: (\d+) ok, (\d+) failed/.exec(r.out);
	results.push({label: r.label, pass: Number(m?.[1] ?? 0), fail: Number(m?.[2] ?? (r.code ? 1 : 0)), out: r.out});
}

let pass = 0;
let fail = 0;
for (const r of results) {
	pass += r.pass;
	fail += r.fail;
	console.log(`${r.fail ? 'FAIL' : 'ok  '} ${r.label}: ${r.pass} passed, ${r.fail} failed`);
	if (r.fail) {
		console.log(r.out.split('\n').filter(l => /not ok|FAIL|Error|error:|expected|actual/.test(l)).slice(0, 40).join('\n'));
	}
}
console.log(`\nTOTAL: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
