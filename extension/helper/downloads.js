// Downloads: watches a folder (default ~/Downloads) for *.part / *.crdownload, tracks bytes and rate.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import { listDir } from './io.js';
import { isPartial, stepDownloads } from './lib-downloads.js';

export class DownloadSource {
	constructor(dir, onChange) {
		this._dir = dir;
		this._onChange = onChange;
		this._alive = false;
		this._mon = null;
		this._monId = 0;
		this._timerId = 0;
		this._busy = false;
		this._state = { files: new Map() };
		this._download = null;
	}

	get download() { return this._download; }

	start() {
		this._alive = true;
		try {
			this._mon = Gio.File.new_for_path(this._dir).monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
			this._monId = this._mon.connect('changed', (_m, file, other) => {
				// a rename arrives as file = old name, other = new name
				if ([file, other].some(f => f && isPartial(f.get_basename() ?? ''))) {
					this._scan();
				}
			});
		} catch (e) {
			console.error('[island-helper] cannot watch downloads', e.message);
		}
		this._scan();
	}

	stop() {
		this._alive = false;
		if (this._mon) {
			this._mon.disconnect(this._monId);
			this._mon.cancel();
			this._mon = null;
		}
		this._stopTimer();
	}

	_stopTimer() {
		if (this._timerId) {
			GLib.source_remove(this._timerId);
			this._timerId = 0;
		}
	}

	_scan() {
		if (this._busy) {
			return;
		}
		this._busy = true;
		this._scanAsync().catch(e => console.error('[island-helper] downloads', e.message)).finally(() => {
			this._busy = false;
		});
	}

	async _scanAsync() {
		const entries = await listDir(this._dir);
		if (!this._alive) {
			return;
		}
		const files = entries.filter(e => isPartial(e.name)).map(e => ({ name: e.name, bytes: e.size, mtimeMs: e.mtimeMs }));
		const { state, download } = stepDownloads(this._state, files, Date.now());
		this._state = state;
		// while something is active, sample once a second; when idle, only the folder monitor wakes us
		if (download && !this._timerId) {
			this._timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
				this._scan();
				return GLib.SOURCE_CONTINUE;
			});
		} else if (!download) {
			this._stopTimer();
		}
		if (JSON.stringify(download) !== JSON.stringify(this._download)) {
			this._download = download;
			this._onChange();
		}
	}
}
