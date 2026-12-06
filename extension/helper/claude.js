// Claude sessions: running count from /proc every 3 s, needs-you from hook event files (Gio.FileMonitor, must show within 2 s).
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import { listDir, readSmall, ensureDir } from './io.js';
import { parseEvent, applyEvent, expireNeeds, needsList, isClaudeProc, staleClearFiles, MAX_EVENT_BYTES } from './lib-claude.js';

const SCAN_MS = 3000;

export class ClaudeSource {
	/**
	 * @param {string} eventDir folder with <session_id>.json files @param {() => void} onChange
	 * @param {{procRoot?: string, scanRoot?: string}} opts procRoot: own uid (<root>/self) and pid liveness; scanRoot: the folder whose
	 *   numeric entries are scanned for sessions (tests point it at a folder of links to their own fake processes).
	 */
	constructor(eventDir, onChange, { procRoot = '/proc', scanRoot = procRoot } = {}) {
		this._dir = eventDir;
		this._onChange = onChange;
		this._proc = procRoot;
		this._scan = scanRoot;
		this._uid = -1; // own uid, read from <proc>/self at start
		this._needs = new Map();
		this._running = 0;
		this._alive = false;
		this._mon = null;
		this._monId = 0;
		this._timerId = 0;
		this._pending = new Map(); // file name -> GLib source id (debounce)
		this._dismissed = new Map(); // sessionId -> ts of a needs we dropped (owner clear, expiry): the same file must not bring it back
	}

	get running() { return this._running; }
	get needs() { return needsList(this._needs); }

	start() {
		this._alive = true;
		try {
			this._uid = Gio.File.new_for_path(`${this._proc}/self`).query_info('unix::uid', Gio.FileQueryInfoFlags.NONE, null).get_attribute_uint32('unix::uid');
		} catch { /* then every uid counts */ }
		ensureDir(this._dir);
		try {
			this._mon = Gio.File.new_for_path(this._dir).monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
			this._monId = this._mon.connect('changed', (_m, file, other) => {
				this._queue(file);
				if (other) {
					this._queue(other);
				}
			});
		} catch (e) {
			console.error('[island-helper] cannot watch', this._dir, e.message);
		}
		this._scanDir().catch(e => console.error('[island-helper] scan', e.message));
		this._tick();
		this._timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SCAN_MS, () => {
			this._tick();
			return GLib.SOURCE_CONTINUE;
		});
	}

	stop() {
		this._alive = false;
		if (this._mon) {
			this._mon.disconnect(this._monId);
			this._mon.cancel();
			this._mon = null;
		}
		if (this._timerId) {
			GLib.source_remove(this._timerId);
			this._timerId = 0;
		}
		for (const id of this._pending.values()) {
			GLib.source_remove(id);
		}
		this._pending.clear();
	}

	/** Owner command claude.clear: forget one session's needs-you now. */
	clear(sessionId) {
		const had = this._needs.get(sessionId);
		if (had) {
			this._dismissed.set(sessionId, had.ts);
			this._needs.delete(sessionId);
			this._onChange();
		}
		return Boolean(had);
	}

	_queue(file) {
		const name = file?.get_basename();
		if (!name || !name.endsWith('.json') || name.startsWith('.')) {
			return;
		}
		if (this._pending.has(name)) {
			return;
		}
		// 15 ms debounce: a rename arrives as several monitor events
		const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 15, () => {
			this._pending.delete(name);
			this._readEvent(name).catch(e => console.error('[island-helper] event', e.message));
			return GLib.SOURCE_REMOVE;
		});
		this._pending.set(name, id);
	}

	async _readEvent(name) {
		if (!this._alive) {
			return;
		}
		const sid = name.slice(0, -5);
		const path = `${this._dir}/${name}`;
		const text = await readSmall(path, MAX_EVENT_BYTES);
		if (!this._alive) {
			return;
		}
		if (text === null) {
			// file gone: the helper removed it itself, or the owner did; nothing to apply
			return;
		}
		const ev = parseEvent(text, sid, Date.now());
		if (ev?.event === 'needs' && (this._dismissed.get(sid) ?? 0) >= ev.ts) {
			return;
		}
		if (applyEvent(this._needs, ev)) {
			this._onChange();
		}
	}

	async _scanDir() {
		const files = await listDir(this._dir, 'standard::name,standard::size,standard::type,time::modified');
		for (const f of files) {
			if (f.name.endsWith('.json') && !f.name.startsWith('.')) {
				await this._readEvent(f.name);
			}
		}
	}

	_tick() {
		this._tickAsync().catch(e => console.error('[island-helper] tick', e.message));
	}

	async _tickAsync() {
		if (!this._alive) {
			return;
		}
		await this._scanDir(); // backup for a missed monitor event
		const now = Date.now();
		const before = new Map(this._needs);
		const gone = expireNeeds(this._needs, now, pid => GLib.file_test(`${this._proc}/${pid}`, GLib.FileTest.EXISTS));
		for (const id of gone) {
			this._dismissed.set(id, before.get(id).ts);
		}
		let changed = gone.length > 0;
		// our own runtime folder: drop clear files and expired files after a minute so it does not fill up
		const files = await listDir(this._dir);
		const stale = staleClearFiles(
			files.filter(f => f.name.endsWith('.json') && !f.name.startsWith('.')).map(f => ({ id: f.name.slice(0, -5), mtimeMs: f.mtimeMs, event: this._needs.has(f.name.slice(0, -5)) ? 'needs' : 'clear' })),
			now);
		for (const id of [...stale, ...gone]) {
			try {
				Gio.File.new_for_path(`${this._dir}/${id}.json`).delete_async(GLib.PRIORITY_LOW, null).catch(() => {});
			} catch { /* already gone */ }
		}
		const running = await this._countSessions();
		if (running !== this._running) {
			this._running = running;
			changed = true;
		}
		if (changed) {
			this._onChange();
		}
	}

	async _countSessions() {
		let names;
		try {
			const dir = Gio.File.new_for_path(this._scan);
			const en = await dir.enumerate_children_async('standard::name', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, null);
			names = [];
			for (;;) {
				const batch = await en.next_files_async(256, GLib.PRIORITY_LOW, null);
				if (batch.length === 0) {
					break;
				}
				for (const info of batch) {
					const n = info.get_name();
					if (/^\d+$/.test(n)) {
						names.push(n);
					}
				}
			}
			await en.close_async(GLib.PRIORITY_LOW, null);
		} catch {
			return this._running;
		}
		let count = 0;
		for (const n of names) {
			if (await this._isSession(n)) {
				count++;
			}
		}
		return count;
	}

	// procfs reads are memory-only and take microseconds: plain reads here cost a fraction of hundreds of async round trips
	async _isSession(pid) {
		try {
			const dec = new TextDecoder();
			const [okComm, comm] = GLib.file_get_contents(`${this._scan}/${pid}/comm`);
			if (!okComm || dec.decode(comm).trim() !== 'claude') {
				return false;
			}
			const [okCmd, cmd] = GLib.file_get_contents(`${this._scan}/${pid}/cmdline`);
			if (!okCmd || !isClaudeProc('claude', dec.decode(cmd))) {
				return false;
			}
			if (this._uid >= 0) {
				const info = await Gio.File.new_for_path(`${this._scan}/${pid}`).query_info_async('unix::uid', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, null);
				return info.get_attribute_uint32('unix::uid') === this._uid;
			}
			return true;
		} catch {
			return false; // the process ended while we looked, or it is not ours to read
		}
	}
}
