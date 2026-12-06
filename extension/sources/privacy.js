// Privacy source: camera, microphone and screen recording / sharing in use. Emits 'privacy' {camera, mic, screencast}, null when all false.
// camera: Shell.CameraMonitor 'cameras-in-use' (ui/status/camera.js). mic: the exact rule of InputIndicator in ui/status/volume.js
// (a running source plus a source output that is not the sound settings or pavucontrol, and not a muted default source).
// screencast: Main.screenshotUI 'screencast-in-progress' plus every handle of the remote access controller (OBS, portals, remote desktop).
import Gvc from 'gi://Gvc';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {getMixerControl} from 'resource:///org/gnome/shell/ui/status/volume.js';

import {Tracker, logError, safeEmit} from './util.js';

const IDLE_KEY = JSON.stringify({camera: false, mic: false, screencast: false});
const SKIPPED_APPS = ['org.gnome.VolumeControl', 'org.PulseAudio.pavucontrol'];

/** Pure: the mic rule on plain data. sources = [{running}], outputs = [appId], defaultMuted = bool|null (null: no default source). */
export function micInUse(ready, defaultMuted, sources, outputs) {
	if (!ready || defaultMuted === null || defaultMuted === true) {
		return false;
	}
	return sources.some(s => s.running) && outputs.some(id => !SKIPPED_APPS.includes(id));
}

export class PrivacySource {
	constructor(emit, ctx = {}) {
		this._emit = safeEmit(emit);
		this._ctx = ctx ?? {};
		this._alive = false;
		this._tracker = null;
		this._camera = null;
		this._control = null;
		this._srcStream = null;
		this._srcStreamId = 0;
		this._handles = new Map();
		this._lastKey = IDLE_KEY; // nothing in use is the starting state: say nothing until that changes
	}

	start() {
		if (this._alive) {
			return;
		}
		this._alive = true;
		this._tracker = new Tracker();
		const t = this._tracker;
		const guard = fn => () => {
			if (this._alive) {
				try {
					fn();
				} catch (error) {
					logError('privacy', error);
				}
			}
		};
		const update = guard(() => this._update());

		try {
			this._camera = new Shell.CameraMonitor();
			t.connect(this._camera, 'notify::cameras-in-use', update);
		} catch (error) {
			logError('privacy camera', error);
			this._camera = null;
		}

		try {
			this._control = getMixerControl();
			for (const name of ['stream-added', 'stream-removed', 'stream-changed', 'state-changed']) {
				t.connect(this._control, name, update);
			}
			t.connect(this._control, 'default-source-changed', guard(() => {
				this._watchDefaultSource();
				this._update();
			}));
			this._watchDefaultSource();
		} catch (error) {
			logError('privacy mic', error);
			this._control = null;
		}

		try {
			t.connect(Main.screenshotUI, 'notify::screencast-in-progress', update);
		} catch (error) {
			logError('privacy screencast', error);
		}
		try {
			const controller = global.backend.get_remote_access_controller();
			if (controller) {
				t.connect(controller, 'new-handle', (_c, handle) => {
					if (this._alive) {
						this._onHandle(handle);
					}
				});
			}
		} catch (error) {
			logError('privacy remote access', error);
		}
		this._update();
	}

	stop() {
		this._alive = false;
		this._tracker?.close();
		this._tracker = null;
		this._camera = null;
		this._control = null;
		this._srcStream = null;
		this._handles.clear();
		this._lastKey = IDLE_KEY;
	}

	_watchDefaultSource() {
		if (this._srcStream && this._srcStreamId) {
			this._tracker.disconnect(this._srcStream, this._srcStreamId);
		}
		this._srcStream = null;
		this._srcStreamId = 0;
		const src = this._control?.get_default_source?.();
		if (src) {
			this._srcStream = src;
			this._srcStreamId = this._tracker.connect(src, 'notify::is-muted', () => {
				if (this._alive) {
					this._update();
				}
			});
		}
	}

	_onHandle(handle) {
		if (!handle || this._handles.has(handle)) {
			return;
		}
		const id = this._tracker.connect(handle, 'stopped', () => {
			if (!this._alive) {
				return;
			}
			this._tracker.disconnect(handle, id);
			this._handles.delete(handle);
			this._update();
		});
		this._handles.set(handle, id);
		this._update();
	}

	_mic() {
		const c = this._control;
		if (!c) {
			return false;
		}
		const ready = c.get_state() === Gvc.MixerControlState.READY;
		if (!ready) {
			return false;
		}
		const src = c.get_default_source();
		return micInUse(true, src ? !!src.is_muted : null,
			c.get_sources().map(s => ({running: s.state === Gvc.MixerStreamState.RUNNING})),
			c.get_source_outputs().map(o => o.get_application_id()));
	}

	_update() {
		if (!this._alive) {
			return;
		}
		const state = {
			camera: !!this._camera?.cameras_in_use,
			mic: this._mic(),
			screencast: !!Main.screenshotUI?.screencast_in_progress || this._handles.size > 0,
		};
		const key = JSON.stringify(state);
		if (key === this._lastKey) {
			return;
		}
		this._lastKey = key;
		this._emit('privacy', state.camera || state.mic || state.screencast ? state : null);
	}
}

export default PrivacySource;
