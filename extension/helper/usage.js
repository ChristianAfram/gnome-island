// Usage numbers from ~/.claude/usage/latest.json (read-only), polled every 5 s and on file change.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import { readSmall } from './io.js';
import { parseUsage, usageView, crossings } from './lib-usage.js';

const POLL_MS = 5000;

export class UsageSource {
	constructor(path, onChange) {
		this._path = path;
		this._onChange = onChange;
		this._alive = false;
		this._timerId = 0;
		this._mon = null;
		this._monId = 0;
		this._text = null;
		this._view = usageView(parseUsage('', 0));
		this._crossState = {};
		this._alerts = [];
	}

	get view() { return this._view; }
	/** Alerts since the last call (80 / 95 crossings), for a later consumer. Cleared on read. */
	takeAlerts() {
		const a = this._alerts;
		this._alerts = [];
		return a;
	}

	start() {
		this._alive = true;
		try {
			this._mon = Gio.File.new_for_path(this._path).monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, null);
			this._monId = this._mon.connect('changed', () => this._poll());
		} catch (e) {
			console.error('[island-helper] cannot watch usage file', e.message);
		}
		this._poll();
		this._timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POLL_MS, () => {
			this._poll();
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
	}

	_poll() {
		this._pollAsync().catch(e => console.error('[island-helper] usage', e.message));
	}

	async _pollAsync() {
		const text = (await readSmall(this._path, 16 * 1024)) ?? '';
		if (!this._alive) {
			return;
		}
		const u = parseUsage(text, Math.floor(Date.now() / 1000));
		const view = usageView(u);
		const { state, alerts } = crossings(this._crossState, u);
		this._crossState = state;
		this._alerts.push(...alerts);
		if (JSON.stringify(view) !== JSON.stringify(this._view)) {
			this._view = view;
			this._onChange();
		}
	}
}
