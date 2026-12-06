// Helper client: the thin shell-side end of the helper service (dev.island.Helper on the session bus).
// Async proxy, name watch, harmless when the helper is absent. Every view goes through lib/view-model.js validateHelperView first.
// Emits claude-needs, claude, usage-alert, timer, timer-done, download. Actions: timer.start|pause|resume|cancel, claude.jump.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {validateHelperView} from '../lib/view-model.js';
import {crossings} from '../helper/lib-usage.js'; // the helper's own pure 80 / 95 % crossing detector
import {Tracker, logError, newProxy, proxyCall, readTextAsync, safeEmit} from './util.js';

export const BUS_NAME = 'dev.island.Helper';
export const OBJECT_PATH = '/dev/island/Helper';
export const IFACE = 'dev.island.Helper';
const MAX_VIEW_CHARS = 64 * 1024;
const COALESCE_MS = 100;
const RETRY_MS = 1000;
const TIMER_DONE_FRESH_MS = 20000;
const MAX_PARENT_DEPTH = 40;

let _instance = null;

// ---------------------------------------------------------------- pure helpers

/** Pure: "pid (comm) S ppid ..." -> ppid or 0. comm may contain spaces and brackets, so cut after the LAST ')'. */
export function parsePpid(text) {
	if (typeof text !== 'string') {
		return 0;
	}
	const end = text.lastIndexOf(')');
	if (end < 0) {
		return 0;
	}
	const parts = text.slice(end + 1).trim().split(/\s+/);
	const ppid = Number(parts[1]);
	return Number.isInteger(ppid) && ppid > 0 ? ppid : 0;
}

/** The pid, then its parent, grandparent ... Stops at pid 1, a loop, a read error or MAX_PARENT_DEPTH. readStat(pid) -> Promise<string>. */
export async function walkParents(pid, readStat) {
	const chain = [];
	const seen = new Set();
	let cur = Number(pid);
	while (Number.isInteger(cur) && cur > 1 && !seen.has(cur) && chain.length < MAX_PARENT_DEPTH) {
		seen.add(cur);
		chain.push(cur);
		let text;
		try {
			text = await readStat(cur);
		} catch {
			break;
		}
		cur = parsePpid(text);
	}
	return chain;
}

/**
 * Pure. candidates = [{pid, title, order}] (order 0 = most recently used). chain = pid and its parents, nearest first.
 * A window matches when its pid is in the chain. Title with the project name beats everything, then the nearest
 * pid in the chain, then the most recently used window. With no pid (chain empty) only the title can match.
 */
export function pickWindow(candidates, chain, project) {
	const name = typeof project === 'string' && project.length >= 2 ? project.toLowerCase() : '';
	let best = null;
	let bestScore = null;
	for (const c of candidates) {
		const idx = chain.indexOf(c.pid);
		const titleHit = name !== '' && String(c.title ?? '').toLowerCase().includes(name);
		if (idx < 0 && !(chain.length === 0 && titleHit)) {
			continue;
		}
		const score = [titleHit ? 0 : 1, idx < 0 ? 0 : idx, c.order];
		if (!bestScore || score[0] < bestScore[0] ||
			(score[0] === bestScore[0] && (score[1] < bestScore[1] || (score[1] === bestScore[1] && score[2] < bestScore[2])))) {
			best = c;
			bestScore = score;
		}
	}
	return best;
}

/** Pure: timers from the view -> {active: timer|null (running by end, else paused by remaining), done: [timer]}. */
export function splitTimers(timers, nowMs) {
	const running = [];
	const paused = [];
	const done = [];
	for (const t of timers ?? []) {
		if (t.pausedRemainingMs !== null && t.pausedRemainingMs !== undefined) {
			paused.push(t);
		} else if (t.endsAtMs > 0 && t.endsAtMs <= nowMs) {
			done.push(t);
		} else {
			running.push(t);
		}
	}
	running.sort((a, b) => a.endsAtMs - b.endsAtMs);
	paused.sort((a, b) => a.pausedRemainingMs - b.pausedRemainingMs);
	return {active: running[0] ?? paused[0] ?? null, done};
}

// ---------------------------------------------------------------- the source

export class HelperClient {
	constructor(emit, ctx = {}) {
		this._emit = safeEmit(emit);
		this._ctx = ctx ?? {};
		this._now = this._ctx.now ?? (() => Date.now());
		this._alive = false;
		this._tracker = null;
		this._watchId = 0;
		this._proxy = null;
		this._proxySig = 0;
		this._connecting = false;
		this._pendingJson = null;
		this._pendingId = 0;
		this._retryId = 0;
		this._last = new Map();
		this._crossState = {};
		this._doneSeen = new Set();
		this._needs = [];
	}

	start() {
		if (this._alive) {
			return;
		}
		this._alive = true;
		_instance = this;
		this._tracker = new Tracker();
		this._watchId = this._tracker.watchName(Gio.BusType.SESSION, BUS_NAME, Gio.BusNameWatcherFlags.NONE,
			() => this._onAppeared().catch(error => logError('helper appeared', error)), () => this._onVanished());
	}

	stop() {
		this._alive = false;
		if (_instance === this) {
			_instance = null;
		}
		this._tracker?.close();
		this._tracker = null;
		this._proxy = null;
		this._pendingId = 0;
		this._retryId = 0;
		this._pendingJson = null;
		this._last.clear();
		this._doneSeen.clear();
		this._crossState = {};
		this._needs = [];
	}

	// ---- connection

	async _onAppeared() {
		if (!this._alive || this._proxy || this._connecting) {
			return;
		}
		this._connecting = true;
		try {
			const proxy = await newProxy(Gio.DBus.session, null, BUS_NAME, OBJECT_PATH, IFACE, this._tracker?.cancellable,
				Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES | Gio.DBusProxyFlags.DO_NOT_AUTO_START);
			if (!this._alive) {
				return;
			}
			this._proxy = proxy;
			this._proxySig = this._tracker.connect(proxy, 'g-signal', (_p, _sender, signal, params) => {
				if (signal === 'ViewChanged' && this._alive) {
					try {
						this._queue(String(params.deepUnpack()[0]));
					} catch (error) {
						logError('helper signal', error);
					}
				}
			});
			await this._getView(true);
		} catch (error) {
			logError('helper proxy', error);
			this._retry();
		} finally {
			this._connecting = false;
		}
	}

	_onVanished() {
		if (!this._alive) {
			return;
		}
		if (this._proxy && this._proxySig) {
			this._tracker.disconnect(this._proxy, this._proxySig);
		}
		this._proxySig = 0;
		this._proxy = null;
		this._tracker.clear(this._pendingId);
		this._pendingId = 0;
		this._pendingJson = null;
		this._clearAll();
	}

	_retry() {
		if (!this._alive || this._retryId) {
			return;
		}
		// A new service can own its name a moment before the interface is exported: try once more.
		this._retryId = this._tracker.timeout(RETRY_MS, () => {
			this._retryId = 0;
			if (this._proxy) {
				this._getView(true).catch(error => logError('helper retry', error));
			} else {
				this._onAppeared().catch(error => logError('helper retry', error));
			}
		});
	}

	async _getView(retry) {
		if (!this._proxy) {
			return;
		}
		try {
			const reply = await proxyCall(this._proxy, 'GetView', null, this._tracker?.cancellable, 2000);
			if (this._alive) {
				this._apply(String(reply.deepUnpack()[0]));
			}
		} catch (error) {
			logError('helper GetView', error);
			if (retry) {
				this._retry();
			}
		}
	}

	_queue(json) {
		if (typeof json !== 'string' || json.length > MAX_VIEW_CHARS) {
			return;
		}
		this._pendingJson = json;
		if (!this._pendingId) {
			this._pendingId = this._tracker.timeout(COALESCE_MS, () => {
				this._pendingId = 0;
				const j = this._pendingJson;
				this._pendingJson = null;
				if (j !== null) {
					this._apply(j);
				}
			});
		}
	}

	// ---- view -> activities

	_set(kind, data) {
		const key = data === null ? 'null' : JSON.stringify(data);
		if (this._last.get(kind) === key) {
			return;
		}
		this._last.set(kind, key);
		this._emit(kind, data);
	}

	_clearAll() {
		for (const [kind, key] of [...this._last]) {
			if (key !== 'null') {
				this._set(kind, null);
			}
		}
		this._needs = [];
	}

	_apply(json) {
		if (!this._alive) {
			return;
		}
		const view = validateHelperView(json);
		if (!view) {
			return;
		}
		const now = this._now();
		const c = view.claude ?? {};
		this._needs = c.needs ?? [];

		// the session that needs you most recently first: the newest event is the news
		const needs = [...this._needs].sort((a, b) => b.sinceMs - a.sinceMs)[0] ?? null;
		this._set('claude-needs', needs ? {sessionId: needs.sessionId, message: needs.message, project: needs.project,
			pid: needs.pid, sinceMs: needs.sinceMs} : null);

		const hasClaude = (c.running ?? 0) > 0 || c.usage5h != null || c.usageWeek != null;
		this._set('claude', hasClaude ? {running: c.running ?? 0, usage5h: c.usage5h ?? null, usageWeek: c.usageWeek ?? null,
			resetAt5h: c.resetAt5h ?? null, resetAtWeek: c.resetAtWeek ?? null} : null);

		// 80 / 95 % crossings: computed here from the usage in the view, with the helper's own pure crossings().
		// A stale file arrives as nulls (no usage): the state is kept and nothing is decided.
		if (c.usage5h != null || c.usageWeek != null) {
			const res = crossings(this._crossState, {ok: true, stale: false, five: c.usage5h ?? null, week: c.usageWeek ?? null,
				resetFiveMs: c.resetAt5h ?? null, resetWeekMs: c.resetAtWeek ?? null});
			this._crossState = res.state;
			for (const a of res.alerts) {
				this._emit('usage-alert', {window: a.window, percent: Math.round(a.percent)});
			}
		}

		const {active, done} = splitTimers(view.timers, now);
		this._set('timer', active);
		const ids = new Set(view.timers.map(t => t.id));
		for (const id of [...this._doneSeen]) {
			if (!ids.has(id)) {
				this._doneSeen.delete(id);
			}
		}
		for (const t of done) {
			if (!this._doneSeen.has(t.id) && now - t.endsAtMs <= TIMER_DONE_FRESH_MS) {
				this._doneSeen.add(t.id);
				this._emit('timer-done', {id: t.id, label: t.label});
			} else {
				this._doneSeen.add(t.id);
			}
		}

		const d = view.downloads;
		this._set('download', d && d.active > 0 ? d : null);
	}

	// ---- actions

	async command(cmd, args) {
		if (!this._alive || !this._proxy) {
			return null;
		}
		try {
			const body = JSON.stringify({cmd, ...args});
			const reply = await proxyCall(this._proxy, 'Command', new GLib.Variant('(s)', [body]), this._tracker?.cancellable, 3000);
			const text = String(reply.deepUnpack()[0]);
			try {
				const res = JSON.parse(text);
				if (res && res.ok === false) {
					console.error('[island]', `helper ${cmd} refused:`, String(res.error ?? '').slice(0, 100));
				}
				return res;
			} catch {
				return null;
			}
		} catch (error) {
			logError(`helper ${cmd}`, error);
			return null;
		}
	}

	_windows() {
		let list = [];
		try {
			list = global.display.get_tab_list(Meta.TabList.NORMAL, null) ?? [];
		} catch {
			list = [];
		}
		if (!list.length) {
			try {
				list = global.get_window_actors().map(a => a.meta_window);
			} catch {
				list = [];
			}
		}
		return list;
	}

	async jump(arg) {
		const obj = arg && typeof arg === 'object' ? arg : {};
		const pid = Number(typeof arg === 'object' && arg !== null ? arg.pid : arg);
		const known = this._needs.find(n => n.pid === pid);
		const project = typeof obj.project === 'string' ? obj.project : (known?.project ?? '');
		const chain = Number.isInteger(pid) && pid > 1
			? await walkParents(pid, p => readTextAsync(`/proc/${p}/stat`, this._tracker?.cancellable, 2048))
			: [];
		if (!this._alive) {
			return false;
		}
		try {
			const cands = this._windows().map((w, order) => ({win: w, pid: w.get_pid(), title: w.get_title?.() ?? '', order}));
			const hit = pickWindow(cands, chain, project);
			if (!hit) {
				return false;
			}
			Main.activateWindow(hit.win);
			return true;
		} catch (error) {
			logError('helper jump', error);
			return false;
		}
	}
}

const live = () => (_instance?._alive ? _instance : null);
const pick = (a, key) => (a && typeof a === 'object' ? a[key] : a);

export const actions = {
	'timer.start': (a, b) => live()?.command('timer.start', {ms: Number(pick(a, 'ms')), label: String((a && typeof a === 'object' ? a.label : b) ?? '')}),
	'timer.pause': a => live()?.command('timer.pause', {id: String(pick(a, 'id'))}),
	'timer.resume': a => live()?.command('timer.resume', {id: String(pick(a, 'id'))}),
	'timer.cancel': a => live()?.command('timer.cancel', {id: String(pick(a, 'id'))}),
	'claude.jump': a => live()?.jump(a),
};

export default HelperClient;
