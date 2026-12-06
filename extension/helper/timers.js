// Timers: in-memory state persisted to $XDG_RUNTIME_DIR/island/timers.json so a helper restart keeps them.
import GLib from 'gi://GLib';
import { readSmall, writeAtomic } from './io.js';
import * as T from './lib-timers.js';

export class TimerSource {
	constructor(path, onChange) {
		this._path = path;
		this._onChange = onChange;
		this._alive = false;
		this._state = T.emptyState();
		this._wakeId = 0;
		this._saving = false;
		this._saveAgain = false;
	}

	get view() { return T.timersView(this._state); }

	start() {
		this._alive = true;
		readSmall(this._path, 64 * 1024).then(text => {
			if (!this._alive) {
				return;
			}
			if (text) {
				this._state = T.restore(text, Date.now());
			}
			this._changed(false);
		}).catch(e => console.error('[island-helper] timers load', e.message));
	}

	stop() {
		this._alive = false;
		if (this._wakeId) {
			GLib.source_remove(this._wakeId);
			this._wakeId = 0;
		}
	}

	/** Runs one validated command (see lib-command.js). Returns {ok, id?, error?}. */
	run(cmd, args) {
		const now = Date.now();
		let res;
		switch (cmd) {
			case 'timer.start': res = T.start(this._state, args, now); break;
			case 'timer.pause': res = T.pause(this._state, args.id, now); break;
			case 'timer.resume': res = T.resume(this._state, args.id, now); break;
			case 'timer.cancel': res = T.cancel(this._state, args.id); break;
			default: res = { ok: false, error: 'unknown command' };
		}
		if (res.ok) {
			this._changed(true);
		}
		return res;
	}

	_changed(save) {
		T.tick(this._state, Date.now());
		if (this._wakeId) {
			GLib.source_remove(this._wakeId);
			this._wakeId = 0;
		}
		const wait = T.nextWake(this._state, Date.now());
		if (this._alive && wait !== null) {
			this._wakeId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.min(Math.max(wait, 20), 2 ** 30), () => {
				this._wakeId = 0;
				this._changed(true);
				return GLib.SOURCE_REMOVE;
			});
		}
		this._onChange();
		if (save) {
			this._save();
		}
	}

	_save() {
		if (this._saving) {
			this._saveAgain = true;
			return;
		}
		this._saving = true;
		writeAtomic(this._path, T.serialize(this._state)).finally(() => {
			this._saving = false;
			if (this._saveAgain) {
				this._saveAgain = false;
				this._save();
			}
		});
	}
}
