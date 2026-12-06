// tools/install.sh (stage 1 only) run into a temp dir: copies extension/, compiles the schema, enables nothing.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const script = path.join(root, 'tools', 'install.sh');

function sandbox() {
	const base = fs.mkdtempSync(path.join(process.env.ISLAND_TEST_TMP || os.tmpdir(), 'island-install-'));
	const bin = path.join(base, 'bin');
	fs.mkdirSync(bin);
	// Shims that record any attempt to touch the live session.
	for (const tool of ['gsettings', 'gnome-extensions', 'dconf', 'busctl', 'gdbus']) {
		fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\necho "${tool} $*" >> "${base}/live-calls"\n`, {mode: 0o755});
	}
	const env = {
		PATH: `${bin}:/usr/bin:/bin`,
		HOME: path.join(base, 'home'),     // defaults would land here, never in the real home
		ISLAND_INSTALL_DIR: path.join(base, 'ext', 'island@christianafram.github.io'),
		ISLAND_BACKUP_DIR: path.join(base, 'backups'),
		ISLAND_BIN_DIR: path.join(base, 'bin-out'),           // the Rust helper binary lands here, not in ~/.local/bin
		ISLAND_UNIT_DIR: path.join(base, 'units'),            // and its unit file here, not in ~/.config/systemd/user
		ISLAND_SKIP_BUILD: '1',                               // no cargo in this test: a stub binary stands in
		ISLAND_HELPER_BIN: path.join(base, 'stub-island-helper'),
	};
	fs.writeFileSync(env.ISLAND_HELPER_BIN, '#!/bin/sh\nexit 0\n', {mode: 0o755});
	return {base, env, run: () => spawnSync('bash', [script], {env, encoding: 'utf8'})};
}

test('install.sh: copies extension/ into the override dir and compiles the schema', () => {
	const sb = sandbox();
	try {
		const r = sb.run();
		assert.equal(r.status, 0, r.stderr);
		const dest = sb.env.ISLAND_INSTALL_DIR;
		for (const f of ['metadata.json', 'extension.js', 'stylesheet.css', 'core/panel-hide.js', 'helper/island-hook.sh',
			'schemas/org.gnome.shell.extensions.island.gschema.xml', 'schemas/gschemas.compiled'])
			assert.ok(fs.existsSync(path.join(dest, f)), f);
		// Rust helper: the (stub) binary and the unit file are copied to the override dirs, nothing is enabled or started
		assert.ok(fs.existsSync(path.join(sb.env.ISLAND_BIN_DIR, 'island-helper')), 'helper binary installed');
		const unit = fs.readFileSync(path.join(sb.env.ISLAND_UNIT_DIR, 'island-helper.service'), 'utf8');
		assert.match(unit, /ExecStart=%h\/\.local\/bin\/island-helper/);
		assert.match(unit, /MemoryMax=64M/);
		assert.equal(fs.existsSync(path.join(sb.env.ISLAND_UNIT_DIR, 'default.target.wants')), false, 'unit not enabled');
		assert.equal(fs.existsSync(path.join(sb.base, 'live-calls')), false, 'no gsettings/gnome-extensions/dconf call');
		assert.equal(fs.existsSync(path.join(sb.base, 'home')), false, 'nothing written to the default location');
		// Second run backs up the old copy outside the extensions folder.
		const r2 = sb.run();
		assert.equal(r2.status, 0, r2.stderr);
		const backups = fs.readdirSync(sb.env.ISLAND_BACKUP_DIR);
		assert.equal(backups.length, 1);
		assert.ok(fs.existsSync(path.join(sb.env.ISLAND_BACKUP_DIR, backups[0], 'metadata.json')));
	} finally {
		fs.rmSync(sb.base, {recursive: true, force: true});
	}
});

test('install.sh: stage 1 only (no enable command in the script)', () => {
	const text = fs.readFileSync(script, 'utf8').split('\n').filter(l => !l.trim().startsWith('#') && !/^\s*echo /.test(l)).join('\n');
	assert.doesNotMatch(text, /gnome-extensions|gsettings|dconf|enabled-extensions/);
	assert.match(text, /ISLAND_INSTALL_DIR/);
});
