// Control source: state and actions for the control-centre view. Emits 'cc':
//   {wifi:{available,on,ssid}, bt:{available,on}, airplane:{available,on}, dnd, volume, muted, brightness|null,
//    workspaces:{count,active}}
// Airplane mode comes from the shell's own rfkill manager (ui/status/rfkill.js getRfkillManager(): GObject properties
// airplane-mode (rw), show-airplane-mode; notify:: signals), imported lazily so a shell without it only hides the tile
// (airplane.available false -> the view keeps the "more" button in that slot).
// Everything is read from the shell's own objects and watched live; nothing is polled except the one-time wait for the stock
// Bluetooth toggle (it is built async by the stock quick settings, docs/shell-internals.md section 2).
// Actions: cc.wifiToggle|btToggle|airplaneToggle|dndToggle|muteToggle|setVolume|setBrightness|lock|suspend|powerOff|logout|settings|moreSettings|workspace
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import NM from 'gi://NM';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {getMixerControl} from 'resource:///org/gnome/shell/ui/status/volume.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';

import {Tracker, clamp01, clip, logError, safeEmit} from './util.js';

const FLUSH_MS = 60;
const BT_RETRY_MS = 2000;
const BT_RETRIES = 15;
const NOTIFY_SCHEMA = 'org.gnome.desktop.notifications';
const SETTINGS_APP = 'org.gnome.Settings.desktop';
const RFKILL_MODULE = 'resource:///org/gnome/shell/ui/status/rfkill.js';

let _instance = null;

/** Pure: volume 0..1 -> raw pulse volume, with the stock rule that below 1 raw unit it means muted (ui/status/volume.js _sliderChanged). */
export function rawVolume(fraction, maxNorm) {
	const v = clamp01(fraction) * maxNorm;
	return v < 1 ? 0 : v;
}

export class ControlSource {
	constructor(emit, ctx = {}) {
		this._emit = safeEmit(emit);
		this._ctx = ctx ?? {};
		this._alive = false;
		this._tracker = null;
		this._flushId = 0;
		this._lastKey = null;

		this._dndSettings = null;
		this._control = null;
		this._sink = null;
		this._sinkIds = [];
		this._bright = null;
		this._brightScale = null;
		this._brightId = 0;
		this._nm = null;
		this._wifiDevices = new Map();
		this._bt = null;
		this._btIds = [];
		this._btTries = 0;
		this._rfkill = null;
		this._qsMenu = null;
		this._qsOpenedByUs = false;
	}

	start() {
		if (this._alive) {
			return;
		}
		this._alive = true;
		_instance = this;
		this._tracker = new Tracker();
		const step = (name, fn) => {
			try {
				fn();
			} catch (error) {
				logError(`control ${name}`, error);
			}
		};
		step('dnd', () => this._initDnd());
		step('volume', () => this._initVolume());
		step('brightness', () => this._initBrightness());
		step('workspaces', () => this._initWorkspaces());
		step('bluetooth', () => this._findBluetooth());
		step('wifi', () => this._initWifi());
		step('airplane', () => this._initAirplane());
		this._dirty();
	}

	stop() {
		this._alive = false;
		if (_instance === this) {
			_instance = null;
		}
		try {
			if (this._qsOpenedByUs && this._qsMenu?.isOpen) {
				this._qsMenu.close();
			}
		} catch {
			// ignore
		}
		this._qsMenu = null;
		this._qsOpenedByUs = false;
		this._tracker?.close();
		this._tracker = null;
		this._flushId = 0;
		this._lastKey = null;
		this._dndSettings = null;
		this._control = null;
		this._sink = null;
		this._sinkIds = [];
		this._bright = null;
		this._brightScale = null;
		this._nm = null;
		this._wifiDevices.clear();
		this._bt = null;
		this._btIds = [];
		this._rfkill = null;
	}

	// ---- state out

	_dirty() {
		if (!this._alive || this._flushId) {
			return;
		}
		this._flushId = this._tracker.timeout(FLUSH_MS, () => {
			this._flushId = 0;
			this._flush();
		});
	}

	_guard(fn) {
		return (...args) => {
			if (!this._alive) {
				return undefined;
			}
			try {
				return fn(...args);
			} catch (error) {
				logError('control', error);
				return undefined;
			}
		};
	}

	_state() {
		let volume = null;
		let muted = false;
		if (this._sink && this._control) {
			const max = this._control.get_vol_max_norm() || 1;
			volume = clamp01(this._sink.volume / max);
			muted = !!this._sink.is_muted;
		}
		const wm = global.workspace_manager;
		return {
			wifi: this._wifiState(),
			bt: {available: !!this._bt && this._bt.visible !== false, on: !!this._bt?.checked},
			airplane: this._airplaneState(),
			dnd: this._dndSettings ? !this._dndSettings.get_boolean('show-banners') : false,
			volume,
			muted,
			brightness: this._brightScale ? clamp01(this._brightScale.value) : null,
			workspaces: {count: wm ? wm.get_n_workspaces() : 1, active: wm ? wm.get_active_workspace_index() : 0},
		};
	}

	_flush() {
		if (!this._alive) {
			return;
		}
		const state = this._state();
		const key = JSON.stringify(state);
		if (key === this._lastKey) {
			return;
		}
		this._lastKey = key;
		this._emit('cc', state);
	}

	// ---- do not disturb

	_initDnd() {
		// new Gio.Settings() on a schema that is not installed aborts the shell: look it up first.
		if (!Gio.SettingsSchemaSource.get_default()?.lookup(NOTIFY_SCHEMA, true)) {
			console.error('[island]', `control: schema ${NOTIFY_SCHEMA} not installed, Do Not Disturb hidden`);
			return;
		}
		this._dndSettings = new Gio.Settings({schema_id: NOTIFY_SCHEMA});
		this._tracker.connect(this._dndSettings, 'changed::show-banners', this._guard(() => this._dirty()));
	}

	// ---- volume (Gvc through the shell's own mixer control)

	_initVolume() {
		this._control = getMixerControl();
		const t = this._tracker;
		const upd = this._guard(() => {
			this._watchSink();
			this._dirty();
		});
		t.connect(this._control, 'default-sink-changed', upd);
		t.connect(this._control, 'state-changed', upd);
		this._watchSink();
	}

	_watchSink() {
		if (this._sink) {
			for (const id of this._sinkIds) {
				this._tracker.disconnect(this._sink, id);
			}
		}
		this._sink = null;
		this._sinkIds = [];
		const sink = this._control?.get_default_sink?.();
		if (!sink) {
			return;
		}
		this._sink = sink;
		const cb = this._guard(() => this._dirty());
		this._sinkIds = [this._tracker.connect(sink, 'notify::volume', cb), this._tracker.connect(sink, 'notify::is-muted', cb)];
	}

	// ---- brightness (Main.brightnessManager)

	_initBrightness() {
		const mgr = Main.brightnessManager;
		if (!mgr) {
			return;
		}
		this._bright = mgr;
		this._tracker.connect(mgr, 'changed', this._guard(() => {
			this._watchBrightness();
			this._dirty();
		}));
		this._watchBrightness();
	}

	_watchBrightness() {
		if (this._brightScale && this._brightId) {
			this._tracker.disconnect(this._brightScale, this._brightId);
		}
		this._brightId = 0;
		this._brightScale = this._bright?.globalScale ?? null;
		if (this._brightScale) {
			this._brightId = this._tracker.connect(this._brightScale, 'notify::value', this._guard(() => this._dirty()));
		}
	}

	// ---- workspaces

	_initWorkspaces() {
		const wm = global.workspace_manager;
		if (!wm) {
			return;
		}
		const cb = this._guard(() => this._dirty());
		for (const name of ['active-workspace-changed', 'workspace-added', 'workspace-removed']) {
			this._tracker.connect(wm, name, cb);
		}
	}

	// ---- Wi-Fi (own NM.Client, created async)

	_initWifi() {
		NM.Client.new_async(this._tracker.cancellable, (_o, res) => {
			if (!this._alive) {
				return;
			}
			try {
				const client = NM.Client.new_finish(res);
				if (!this._alive) {
					return;
				}
				this._nm = client;
				const cb = this._guard(() => {
					this._syncWifiDevices();
					this._dirty();
				});
				for (const name of ['notify::wireless-enabled', 'notify::nm-running', 'device-added', 'device-removed',
					'notify::primary-connection']) {
					this._tracker.connect(client, name, cb);
				}
				this._syncWifiDevices();
				this._dirty();
			} catch (error) {
				logError('control NM', error);
			}
		});
	}

	_wifiList() {
		return (this._nm?.get_devices() ?? []).filter(d => d.get_device_type() === NM.DeviceType.WIFI);
	}

	_syncWifiDevices() {
		const now = new Set(this._wifiList());
		for (const [dev, ids] of [...this._wifiDevices]) {
			if (!now.has(dev)) {
				for (const id of ids) {
					this._tracker.disconnect(dev, id);
				}
				this._wifiDevices.delete(dev);
			}
		}
		const cb = this._guard(() => this._dirty());
		for (const dev of now) {
			if (!this._wifiDevices.has(dev)) {
				this._wifiDevices.set(dev, [this._tracker.connect(dev, 'notify::active-access-point', cb),
					this._tracker.connect(dev, 'notify::state', cb)]);
			}
		}
	}

	_wifiState() {
		if (!this._nm) {
			return {available: false, on: false, ssid: null};
		}
		const devs = this._wifiList();
		let ssid = null;
		for (const d of devs) {
			const bytes = d.get_active_access_point?.()?.get_ssid?.();
			if (bytes) {
				const text = NM.utils_ssid_to_utf8(bytes.get_data());
				if (text) {
					ssid = clip(text, 64);
					break;
				}
			}
		}
		return {available: devs.length > 0 && this._nm.nm_running !== false, on: !!this._nm.wireless_enabled, ssid};
	}

	// ---- airplane mode (the shell's rfkill manager, shared with the stock toggle; never constructed by us twice)

	_initAirplane() {
		const tracker = this._tracker;
		import(RFKILL_MODULE).then(mod => {
			if (!this._alive || this._tracker !== tracker) {
				return;
			}
			const mgr = typeof mod?.getRfkillManager === 'function' ? mod.getRfkillManager() : null;
			if (!mgr) {
				return;
			}
			this._rfkill = mgr;
			const cb = this._guard(() => this._dirty());
			this._tracker.connect(mgr, 'notify::airplane-mode', cb);
			this._tracker.connect(mgr, 'notify::show-airplane-mode', cb);
			this._dirty();
		}).catch(error => {
			if (this._alive) {
				logError('control rfkill', error);
			}
		});
	}

	_airplaneState() {
		const m = this._rfkill;
		if (!m) {
			return {available: false, on: false};
		}
		return {available: !!m.showAirplaneMode, on: !!m.airplaneMode};
	}

	// ---- Bluetooth (the stock toggle, if the stock quick settings have built it)

	_findBluetooth() {
		if (!this._alive || this._bt) {
			return;
		}
		const item = Main.panel?.statusArea?.quickSettings?._bluetooth?.quickSettingsItems?.[0] ?? null;
		if (!item) {
			if (this._btTries++ < BT_RETRIES) {
				this._tracker.timeout(BT_RETRY_MS, () => this._findBluetooth());
			}
			return;
		}
		this._bt = item;
		const cb = this._guard(() => this._dirty());
		this._btIds = [this._tracker.connect(item, 'notify::checked', cb), this._tracker.connect(item, 'notify::visible', cb),
			this._tracker.connect(item, 'destroy', this._guard(() => {
				this._bt = null;
				this._btIds = [];
				this._dirty();
			}))];
		this._dirty();
	}

	// ---- actions

	wifiToggle() {
		const c = this._nm;
		if (!c || c.wireless_hardware_enabled === false) {
			return;
		}
		const enabled = !c.wireless_enabled;
		c.dbus_set_property(NM.DBUS_PATH, NM.DBUS_INTERFACE, 'WirelessEnabled', new GLib.Variant('b', enabled), 2000,
			this._tracker.cancellable, (client, res) => {
				try {
					client.dbus_set_property_finish(res);
				} catch (error) {
					logError('control wifi toggle', error);
				}
			});
	}

	btToggle() {
		const item = this._bt ?? Main.panel?.statusArea?.quickSettings?._bluetooth?.quickSettingsItems?.[0];
		if (item && item.visible !== false) {
			item.emit('clicked', 0);
		}
	}

	airplaneToggle() {
		const m = this._rfkill;
		if (m && m.showAirplaneMode) {
			m.airplaneMode = !m.airplaneMode;
		}
	}

	dndToggle() {
		const s = this._dndSettings;
		if (s) {
			s.set_boolean('show-banners', !s.get_boolean('show-banners'));
		}
	}

	muteToggle() {
		const s = this._sink;
		if (!s) {
			return;
		}
		if (s.is_muted && s.volume === 0) {
			s.volume = 0.25 * this._control.get_vol_max_norm();
			s.push_volume();
		}
		s.change_is_muted(!s.is_muted);
	}

	setVolume(fraction) {
		const s = this._sink;
		if (!s || !this._control) {
			return;
		}
		const volume = rawVolume(Number(fraction), this._control.get_vol_max_norm());
		const prevMuted = s.is_muted;
		let changed;
		if (volume === 0) {
			changed = s.set_volume(0);
			if (!prevMuted) {
				s.change_is_muted(true);
			}
		} else {
			changed = s.set_volume(volume);
			if (prevMuted) {
				s.change_is_muted(false);
			}
		}
		if (changed) {
			s.push_volume();
		}
	}

	setBrightness(fraction) {
		if (this._brightScale) {
			this._brightScale.value = clamp01(Number(fraction));
		}
	}

	_system(name, canKey) {
		const sys = SystemActions.getDefault();
		if (canKey && sys[canKey] === false) {
			return;
		}
		sys[name]();
	}

	lock() {
		this._system('activateLockScreen', 'canLockScreen');
	}

	suspend() {
		this._system('activateSuspend', 'canSuspend');
	}

	powerOff() {
		this._system('activatePowerOff', 'canPowerOff');
	}

	logout() {
		this._system('activateLogout', 'canLogout');
	}

	settings() {
		const app = Shell.AppSystem.get_default().lookup_app(SETTINGS_APP);
		if (app) {
			app.activate();
			return;
		}
		Gio.DesktopAppInfo.new(SETTINGS_APP)?.launch([], null);
	}

	/**
	 * Opens the stock Quick Settings menu under the island. The menu is opened normally, then its box pointer is re-anchored to the
	 * island actor (ctx.getAnchor()). The menu's own sourceActor is left alone, so there is nothing to restore: the next stock open
	 * positions it at its panel button again (docs/shell-internals.md section 2, BoxPointer.setPosition).
	 */
	moreSettings() {
		const qs = Main.panel?.statusArea?.quickSettings;
		const menu = qs?.menu;
		if (!menu) {
			return;
		}
		if (menu.isOpen) {
			menu.close();
			return;
		}
		const anchor = typeof this._ctx.getAnchor === 'function' ? this._ctx.getAnchor() : (this._ctx.anchor ?? null);
		menu.open();
		if (anchor && menu._boxPointer?.setPosition) {
			menu._boxPointer.setPosition(anchor, 0.5);
		}
		this._qsMenu = menu;
		this._qsOpenedByUs = true;
		const id = this._tracker.connect(menu, 'open-state-changed', (_m, open) => {
			if (!open) {
				this._qsOpenedByUs = false;
				this._tracker?.disconnect(menu, id);
			}
		});
	}

	workspace(index) {
		const wm = global.workspace_manager;
		const i = Math.round(Number(index));
		if (!wm || !Number.isInteger(i) || i < 0 || i >= wm.get_n_workspaces()) {
			return;
		}
		wm.get_workspace_by_index(i)?.activate(global.get_current_time());
	}
}

const run = (name, ...args) => {
	const inst = _instance?._alive ? _instance : null;
	if (!inst) {
		return undefined;
	}
	try {
		return inst[name](...args);
	} catch (error) {
		logError(`cc ${name}`, error);
		return undefined;
	}
};
const first = a => (a && typeof a === 'object' ? (a.value ?? a.index ?? a.i) : a);

export const actions = {
	'cc.wifiToggle': () => run('wifiToggle'),
	'cc.btToggle': () => run('btToggle'),
	'cc.airplaneToggle': () => run('airplaneToggle'),
	'cc.dndToggle': () => run('dndToggle'),
	'cc.muteToggle': () => run('muteToggle'),
	'cc.setVolume': a => run('setVolume', first(a)),
	'cc.setBrightness': a => run('setBrightness', first(a)),
	'cc.lock': () => run('lock'),
	'cc.suspend': () => run('suspend'),
	'cc.powerOff': () => run('powerOff'),
	'cc.logout': () => run('logout'),
	'cc.settings': () => run('settings'),
	'cc.moreSettings': () => run('moreSettings'),
	'cc.workspace': a => run('workspace', first(a)),
};

export default ControlSource;
