// GNOME Island helper service. Session bus name dev.island.Helper, object /dev/island/Helper.
// Reads: /proc, ~/.claude/usage/latest.json, ~/Downloads (names and sizes), $XDG_RUNTIME_DIR/island/.
// Writes only $XDG_RUNTIME_DIR/island/. No network, never kills anything.
import System from 'system';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GLibUnix from 'gi://GLibUnix';
import { ClaudeSource } from './claude.js';
import { UsageSource } from './usage.js';
import { DownloadSource } from './downloads.js';
import { TimerSource } from './timers.js';
import { ensureDir } from './io.js';
import { parseCommand } from './lib-command.js';
import { buildView, serializeView, throttleDecision } from './lib-view.js';

const BUS_NAME = 'dev.island.Helper';
const OBJ_PATH = '/dev/island/Helper';
const IFACE_XML = `
<node>
  <interface name="dev.island.Helper">
    <method name="GetView"><arg type="s" direction="out" name="view"/></method>
    <method name="Command"><arg type="s" direction="in" name="json"/><arg type="s" direction="out" name="result"/></method>
    <signal name="ViewChanged"><arg type="s" name="view"/></signal>
  </interface>
</node>`;

const env = k => GLib.getenv(k) || null;
const rtDir = `${GLib.get_user_runtime_dir()}/island`;
const home = GLib.get_home_dir();
const paths = {
	events: `${rtDir}/claude`,
	timers: `${rtDir}/timers.json`,
	usage: env('ISLAND_USAGE_FILE') || `${home}/.claude/usage/latest.json`,
	downloads: env('ISLAND_DOWNLOADS_DIR') || `${home}/Downloads`,
	// Test mode only (ISLAND_TEST_MODE=1): scan another folder than /proc for sessions, so a test sees only its own fakes.
	procScan: (env('ISLAND_TEST_MODE') === '1' && env('ISLAND_PROC_ROOT')) || '/proc',
};

class Service {
	constructor() {
		this._exported = null;
		this._ownerId = 0;
		this._emitId = 0;
		this._recomputeId = 0;
		this._lastEmitText = '';
		this._lastEmitMs = 0;
		this._text = '';
		const changed = () => this._scheduleRecompute();
		this.claude = new ClaudeSource(paths.events, changed, { scanRoot: paths.procScan });
		this.usage = new UsageSource(paths.usage, changed);
		this.downloads = new DownloadSource(paths.downloads, changed);
		this.timers = new TimerSource(paths.timers, changed);
		this._text = this._build();
	}

	_build() {
		return serializeView(buildView({
			running: this.claude.running,
			needs: this.claude.needs,
			usage: this.usage.view,
			timers: this.timers.view,
			download: this.downloads.download,
		}));
	}

	// ---- D-Bus methods
	GetView() {
		return this._text;
	}

	Command(json) {
		const cmd = parseCommand(json);
		if (!cmd.ok) {
			return JSON.stringify({ ok: false, error: cmd.error });
		}
		let res;
		if (cmd.cmd === 'claude.clear') {
			res = { ok: true, cleared: this.claude.clear(cmd.args.sessionId) };
		} else {
			res = this.timers.run(cmd.cmd, cmd.args);
		}
		this._text = this._build(); // the caller's next GetView must already show the change
		this._scheduleRecompute();
		return JSON.stringify(res);
	}

	// ---- change flow: sources -> recompute (coalesced 10 ms) -> throttle (250 ms) -> signal
	_scheduleRecompute() {
		if (this._recomputeId) {
			return;
		}
		this._recomputeId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => {
			this._recomputeId = 0;
			this._text = this._build();
			this._maybeEmit();
			return GLib.SOURCE_REMOVE;
		});
	}

	_maybeEmit() {
		const now = GLib.get_monotonic_time() / 1000;
		const d = throttleDecision(this._lastEmitText, this._text, this._lastEmitMs, now, 250);
		if (d.emit) {
			this._emit(now);
		} else if (d.waitMs > 0 && !this._emitId) {
			this._emitId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.ceil(d.waitMs), () => {
				this._emitId = 0;
				this._maybeEmit();
				return GLib.SOURCE_REMOVE;
			});
		}
	}

	_emit(nowMs) {
		this._lastEmitText = this._text;
		this._lastEmitMs = nowMs;
		try {
			this._exported?.emit_signal('ViewChanged', new GLib.Variant('(s)', [this._text]));
		} catch (e) {
			console.error('[island-helper] emit failed', e.message);
		}
	}

	// ---- lifecycle
	start(onLost) {
		ensureDir(rtDir);
		this._exported = Gio.DBusExportedObject.wrapJSObject(IFACE_XML, this);
		this._ownerId = Gio.bus_own_name(
			Gio.BusType.SESSION, BUS_NAME, Gio.BusNameOwnerFlags.DO_NOT_QUEUE,
			conn => {
				this._exported.export(conn, OBJ_PATH);
			},
			() => {
				this.claude.start();
				this.usage.start();
				this.downloads.start();
				this.timers.start();
				this._scheduleRecompute();
			},
			() => onLost());
	}

	stop() {
		for (const id of [this._emitId, this._recomputeId]) {
			if (id) {
				GLib.source_remove(id);
			}
		}
		this._emitId = this._recomputeId = 0;
		for (const s of [this.claude, this.usage, this.downloads, this.timers]) {
			s.stop();
		}
		if (this._exported) {
			this._exported.unexport();
			this._exported = null;
		}
		if (this._ownerId) {
			Gio.bus_unown_name(this._ownerId);
			this._ownerId = 0;
		}
	}
}

const loop = new GLib.MainLoop(null, false);
const svc = new Service();
let code = 0;
const quit = c => {
	code = c;
	svc.stop();
	loop.quit();
};
GLibUnix.signal_add(GLib.PRIORITY_HIGH, 15, () => { quit(0); return GLib.SOURCE_REMOVE; });
GLibUnix.signal_add(GLib.PRIORITY_HIGH, 2, () => { quit(0); return GLib.SOURCE_REMOVE; });
svc.start(() => {
	console.error('[island-helper] could not own', BUS_NAME, '(already running, or no session bus)');
	quit(1);
});
loop.run();
System.exit(code);
