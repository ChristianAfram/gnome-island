// Power source: UPower DisplayDevice on the system bus, async. Only when a battery exists (IsPresent) it emits 'charging'
// {percent, state} for 4 s after the charger is plugged in. A PC without a battery emits nothing at all.
import Gio from 'gi://Gio';

import {Tracker, logError, newProxy, unpackAll, safeEmit} from './util.js';

const BUS_NAME = 'org.freedesktop.UPower';
const PATH = '/org/freedesktop/UPower/devices/DisplayDevice';
const IFACE = 'org.freedesktop.UPower.Device';
export const CHARGING_SHOW_MS = 4000;

// UPower Device.State
const STATES = ['unknown', 'charging', 'discharging', 'empty', 'fully-charged', 'pending-charge', 'pending-discharge'];

export const stateName = n => STATES[n] ?? 'unknown';

/** Pure: did the charger just go in? prev is a state name ('' when not read yet), next the new one. */
export function isPlugIn(prev, next) {
	if (!prev || prev === 'unknown') {
		return false;
	}
	const wasOnBattery = prev === 'discharging' || prev === 'empty' || prev === 'pending-discharge';
	const nowOnMains = next === 'charging' || next === 'fully-charged' || next === 'pending-charge';
	return wasOnBattery && nowOnMains;
}

export class PowerSource {
	constructor(emit, ctx = {}) {
		this._emit = safeEmit(emit);
		this._ctx = ctx ?? {};
		this._alive = false;
		this._tracker = null;
		this._proxy = null;
		this._state = '';
		this._clearId = 0;
		this._shown = false;
	}

	start() {
		if (this._alive) {
			return;
		}
		this._alive = true;
		this._tracker = new Tracker();
		newProxy(Gio.DBus.system, null, BUS_NAME, PATH, IFACE, this._tracker.cancellable,
			Gio.DBusProxyFlags.DO_NOT_AUTO_START).then(proxy => {
			if (!this._alive) {
				return;
			}
			this._proxy = proxy;
			this._tracker.connect(proxy, 'g-properties-changed', () => this._sync());
			this._sync();
		}).catch(error => logError('power proxy', error));
	}

	stop() {
		this._alive = false;
		this._tracker?.close();
		this._tracker = null;
		this._proxy = null;
		this._clearId = 0;
		this._shown = false;
		this._state = '';
	}

	_sync() {
		if (!this._alive || !this._proxy) {
			return;
		}
		try {
			const get = k => unpackAll(this._proxy.get_cached_property(k));
			if (get('IsPresent') !== true) {
				this._state = '';
				return;
			}
			const state = stateName(Number(get('State')));
			const percent = Math.round(Math.min(100, Math.max(0, Number(get('Percentage')) || 0)));
			if (isPlugIn(this._state, state)) {
				this._emit('charging', {percent, state});
				this._shown = true;
				this._tracker.clear(this._clearId);
				this._clearId = this._tracker.timeout(CHARGING_SHOW_MS, () => {
					this._clearId = 0;
					if (this._shown) {
						this._shown = false;
						this._emit('charging', null);
					}
				});
			}
			this._state = state;
		} catch (error) {
			logError('power', error);
		}
	}
}

export default PowerSource;
