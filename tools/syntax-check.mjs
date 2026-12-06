// Syntax check for every extension file without a shell: each .js is copied to a temp .mjs and run through
// `node --check` (imports are not resolved, so gi:// and resource:/// lines are fine). Also parses
// metadata.json and dry-run compiles the GSettings schema (writes nothing).
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const ext = path.join(root, 'extension');

function walk(dir, out = []) {
	for (const e of fs.readdirSync(dir, {withFileTypes: true})) {
		const p = path.join(dir, e.name);
		if (e.isDirectory()) {
			walk(p, out);
		} else if (e.isFile() && (p.endsWith('.js') || p.endsWith('.mjs'))) {
			out.push(p);
		}
	}
	return out;
}

const tmp = fs.mkdtempSync(path.join(process.env.ISLAND_TEST_TMP || os.tmpdir(), 'island-syntax-'));
let bad = 0;
let ok = 0;
try {
	for (const [i, f] of walk(ext).sort().entries()) {
		const copy = path.join(tmp, `${i}-${path.basename(f)}.mjs`);
		fs.copyFileSync(f, copy);
		try {
			execFileSync(process.execPath, ['--check', copy], {stdio: 'pipe'});
			ok++;
		} catch (e) {
			bad++;
			console.log(`FAIL ${path.relative(root, f)}\n${e.stderr}`);
		}
	}
	for (const f of ['extension/metadata.json']) {
		try {
			const m = JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));
			if (!m.uuid || !Array.isArray(m['shell-version'])) {
				throw new Error('uuid or shell-version missing');
			}
			ok++;
		} catch (e) {
			bad++;
			console.log(`FAIL ${f}: ${e.message}`);
		}
	}
	try {
		execFileSync('glib-compile-schemas', ['--strict', '--dry-run', path.join(ext, 'schemas')], {stdio: 'pipe'});
		ok++;
	} catch (e) {
		bad++;
		console.log(`FAIL schema: ${e.stderr || e.message}`);
	}
} finally {
	fs.rmSync(tmp, {recursive: true, force: true});
}
console.log(`syntax-check: ${ok} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
