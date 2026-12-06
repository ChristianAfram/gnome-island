// Media source: plain Gio D-Bus proxies for every org.mpris.MediaPlayer2.* player.
// Why not the shell's Mpris.MprisSource: it has no position, no length, no seek and no CanSeek (verified in
// ui/mpris.js, shell 51). It also never touches the listening history of any other extension.
// Emits 'music' (see CONTRACT "Activity shapes"). Actions: media.playPause, media.next, media.prev, media.seek, media.raise.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import {Tracker, clip, dbusCall, logError, newProxy, proxyCall, unpackAll, safeEmit} from './util.js';
import {TintLoader, artKind} from './tint.js';

// A player that quits between a position poll and its reply is normal, not an error (a real shell logged it as CRITICAL).
const positionError = error => /ServiceUnknown|NameHasNoOwner/.test(String(error?.message ?? error)) || logError('mpris position', error);

const PREFIX = 'org.mpris.MediaPlayer2.';
const PATH = '/org/mpris/MediaPlayer2';
const PLAYER_IFACE = 'org.mpris.MediaPlayer2.Player';
const ROOT_IFACE = 'org.mpris.MediaPlayer2';
const PROPS_IFACE = 'org.freedesktop.DBus.Properties';
const NO_TRACK = '/org/mpris/MediaPlayer2/TrackList/NoTrack';
const MAX_PLAYERS = 12;
const POSITION_RESYNC_MS = 15000;
const POSITION_DRIFT_US = 1500 * 1000;
const PROXY_FLAGS = Gio.DBusProxyFlags.GET_INVALIDATED_PROPERTIES | Gio.DBusProxyFlags.DO_NOT_AUTO_START;

let _instance = null;

const num = v => {
	const n = Number(v);
	return Number.isFinite(n) ? n : 0;
};

/** Pure: raw MPRIS metadata -> {title, artist, artUrl, lengthUs, trackId}. */
export function parseMetadata(meta) {
	const m = meta && typeof meta === 'object' ? meta : {};
	const artists = m['xesam:artist'];
	const artist = Array.isArray(artists) ? artists.filter(a => typeof a === 'string').join(', ') : (typeof artists === 'string' ? artists : '');
	const art = typeof m['mpris:artUrl'] === 'string' && artKind(m['mpris:artUrl']) ? m['mpris:artUrl'] : '';
	const trackId = typeof m['mpris:trackid'] === 'string' ? m['mpris:trackid'] : '';
	return {
		title: clip(typeof m['xesam:title'] === 'string' ? m['xesam:title'] : '', 200).trim(),
		artist: clip(artist, 200).trim(),
		artUrl: art,
		lengthUs: Math.max(0, num(m['mpris:length'])),
		trackId,
	};
}

/** Pure: is this player worth showing? Chromium keeps a player named "No active media" with an empty title around. */
export function isEligible(p) {
	if (!p || (p.status !== 'Playing' && p.status !== 'Paused')) {
		return false;
	}
	return p.title !== '' && p.title.toLowerCase() !== 'no active media';
}

/** Pure: Playing beats Paused, then the one that changed last. Returns a player or null. */
export function pickPlayer(players) {
	let best = null;
	for (const p of players) {
		if (!isEligible(p)) {
			continue;
		}
		const rank = p.status === 'Playing' ? 2 : 1;
		if (!best || rank > best._rank || (rank === best._rank && p.changedAt > best.changedAt)) {
			best = p;
			best._rank = rank;
		}
	}
	return best;
}

export class MprisSource {
	constructor(emit, ctx = {}) {
		this._emit = safeEmit(emit);
		this._ctx = ctx ?? {};
		this._now = this._ctx.now ?? (() => Date.now());
		this._alive = false;
		this._tracker = null;
		this._players = new Map();
		this._pending = new Set();
		this._tint = null;
		this._counter = 0;
		this._lastKey = 'none';
		this._current = null;
	}

	start() {
		if (this._alive) {
			return;
		}
		this._alive = true;
		_instance = this;
		this._tracker = new Tracker();
		this._tint = new TintLoader();
		const bus = Gio.DBus.session;
		this._bus = bus;
		this._tracker.subscribe(bus, 'org.freedesktop.DBus', 'org.freedesktop.DBus', 'NameOwnerChanged',
			'/org/freedesktop/DBus', PREFIX.slice(0, -1), Gio.DBusSignalFlags.MATCH_ARG0_NAMESPACE, (_c, _s, _p, _i, _n, params) => {
				if (!this._alive) {
					return;
				}
				try {
					const [name, oldOwner, newOwner] = params.deepUnpack();
					this._onOwner(name, oldOwner, newOwner);
				} catch (error) {
					logError('mpris owner', error);
				}
			});
		dbusCall(bus, ['org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'ListNames', null, null, 2000],
			this._tracker.cancellable).then(reply => {
			if (!this._alive) {
				return;
			}
			const [names] = reply.deepUnpack();
			for (const name of names) {
				if (name.startsWith(PREFIX)) {
					this._add(name).catch(error => logError('mpris add', error));
				}
			}
		}).catch(error => logError('mpris list', error));
		this._tracker.interval(POSITION_RESYNC_MS, () => {
			const p = this._current;
			if (p && p.status === 'Playing') {
				this._fetchPosition(p).catch(positionError);
			}
		});
	}

	stop() {
		this._alive = false;
		if (_instance === this) {
			_instance = null;
		}
		this._tracker?.close();
		this._tracker = null;
		this._tint?.destroy();
		this._tint = null;
		this._players.clear();
		this._pending.clear();
		this._current = null;
		this._lastKey = 'none';
	}

	// ---- players ----

	_onOwner(name, oldOwner, newOwner) {
		if (typeof name !== 'string' || !name.startsWith(PREFIX)) {
			return;
		}
		if (oldOwner) {
			this._remove(name);
		}
		if (newOwner) {
			this._add(name).catch(error => logError('mpris add', error));
		}
	}

	async _add(name) {
		if (name.endsWith('.playerctld') || this._players.has(name) || this._pending.has(name) ||
			this._players.size + this._pending.size >= MAX_PLAYERS) {
			return;
		}
		this._pending.add(name);
		let proxy = null;
		try {
			proxy = await newProxy(this._bus, null, name, PATH, PLAYER_IFACE, this._tracker?.cancellable, PROXY_FLAGS);
		} catch (error) {
			this._pending.delete(name);
			logError(`mpris proxy ${name}`, error);
			return;
		}
		this._pending.delete(name);
		if (!this._alive) {
			return;
		}
		const p = {
			name, proxy, root: null, ids: [], identity: '', desktopEntry: '',
			status: 'Stopped', title: '', artist: '', artUrl: '', lengthUs: 0, trackId: '',
			canNext: false, canPrev: false, canSeek: false,
			changedAt: ++this._counter, posUs: 0, posAtMs: this._now(), _rank: 0,
		};
		this._players.set(name, p);
		p.ids.push(this._tracker.connect(proxy, 'g-properties-changed', () => this._onProps(p)));
		p.ids.push(this._tracker.connect(proxy, 'g-signal', (_pr, _sender, signal, params) => {
			if (signal === 'Seeked' && this._alive) {
				try {
					p.posUs = num(params.deepUnpack()[0]);
					p.posAtMs = this._now();
					this._refresh(p === this._current);
				} catch (error) {
					logError('mpris seeked', error);
				}
			}
		}));
		this._read(p, false);
		this._loadRoot(p).catch(error => logError('mpris root', error));
		this._refresh(false);
		this._fetchPosition(p).catch(positionError);
	}

	async _loadRoot(p) {
		try {
			const root = await newProxy(this._bus, null, p.name, PATH, ROOT_IFACE, this._tracker?.cancellable, PROXY_FLAGS);
			if (!this._alive || this._players.get(p.name) !== p) {
				return;
			}
			p.root = root;
			p.identity = clip(unpackAll(root.get_cached_property('Identity')) ?? '', 80);
			p.desktopEntry = clip(unpackAll(root.get_cached_property('DesktopEntry')) ?? '', 120);
			this._refresh(false);
		} catch (error) {
			logError(`mpris root ${p.name}`, error);
		}
	}

	_remove(name) {
		const p = this._players.get(name);
		this._pending.delete(name);
		if (!p) {
			return;
		}
		this._players.delete(name);
		for (const id of p.ids) {
			this._tracker?.disconnect(p.proxy, id);
		}
		p.ids = [];
		if (p === this._current) {
			this._current = null;
		}
		this._refresh(false);
	}

	/** Reads the cached properties into the record. Returns true when something we show changed. */
	_read(p, markChange = true) {
		const get = key => unpackAll(p.proxy.get_cached_property(key));
		const oldStatus = p.status;
		const status = get('PlaybackStatus');
		p.status = status === 'Playing' || status === 'Paused' ? status : 'Stopped';
		const meta = parseMetadata(get('Metadata'));
		const trackChanged = meta.title !== p.title || meta.trackId !== p.trackId || meta.artUrl !== p.artUrl;
		Object.assign(p, meta);
		p.canNext = get('CanGoNext') === true;
		p.canPrev = get('CanGoPrevious') === true;
		p.canSeek = get('CanSeek') === true;
		const now = this._now();
		if (oldStatus !== p.status) {
			// While paused the position does not move: freeze it, and restart the clock when playing resumes.
			if (oldStatus === 'Playing') {
				p.posUs += Math.max(0, (now - p.posAtMs) * 1000);
			}
			p.posAtMs = now;
		}
		if (trackChanged && markChange) {
			p.posUs = 0;
			p.posAtMs = now;
		}
		if (markChange && (oldStatus !== p.status || trackChanged)) {
			p.changedAt = ++this._counter;
			return true;
		}
		return false;
	}

	_onProps(p) {
		if (!this._alive || this._players.get(p.name) !== p) {
			return;
		}
		try {
			const changed = this._read(p, true);
			this._refresh(changed);
			if (changed) {
				this._fetchPosition(p).catch(positionError);
			}
		} catch (error) {
			logError('mpris props', error);
		}
	}

	async _fetchPosition(p) {
		if (!this._alive || this._players.get(p.name) !== p) {
			return;
		}
		try {
			const reply = await dbusCall(this._bus, [p.name, PATH, PROPS_IFACE, 'Get',
				new GLib.Variant('(ss)', [PLAYER_IFACE, 'Position']), null, 1500], this._tracker?.cancellable);
			if (!this._alive || this._players.get(p.name) !== p) {
				return;
			}
			const raw = unpackAll(reply);
			const inner = Array.isArray(raw) ? raw[0] : raw;
			const pos = num(typeof inner?.unpack === 'function' ? inner.unpack() : inner);
			const now = this._now();
			const shown = p.status === 'Playing' ? p.posUs + (now - p.posAtMs) * 1000 : p.posUs;
			p.posUs = Math.max(0, pos);
			p.posAtMs = now;
			if (p === this._current && Math.abs(shown - p.posUs) > POSITION_DRIFT_US) {
				this._refresh(true);
			}
		} catch (error) {
			logError('mpris position', error);
		}
	}

	// ---- output ----

	_refresh(force) {
		if (!this._alive) {
			return;
		}
		const best = pickPlayer([...this._players.values()]);
		const switched = best !== this._current;
		this._current = best;
		if (!best) {
			if (this._lastKey !== 'none') {
				this._lastKey = 'none';
				this._emit('music', null);
			}
			return;
		}
		let tint = null;
		if (best.artUrl) {
			const cached = this._tint.peek(best.artUrl);
			if (cached === undefined) {
				const url = best.artUrl;
				this._tint.load(url).then(() => {
					if (this._alive && this._current && this._current.artUrl === url) {
						this._refresh(true);
					}
				});
			} else {
				tint = cached;
			}
		}
		const data = {
			player: best.identity || best.name.slice(PREFIX.length).replace(/\.instance\d+$/, ''),
			title: best.title,
			artist: best.artist,
			artUrl: best.artUrl,
			status: best.status,
			canNext: best.canNext,
			canPrev: best.canPrev,
			canSeek: best.canSeek,
			lengthUs: best.lengthUs,
			positionUs: Math.round(best.posUs),
			positionAtMs: best.posAtMs,
			tint,
		};
		const {positionAtMs: _a, positionUs: _b, ...stable} = data;
		const key = JSON.stringify([best.name, stable]);
		if (!switched && !force && key === this._lastKey) {
			return;
		}
		this._lastKey = key;
		this._emit('music', data);
	}

	// ---- actions ----

	get current() {
		return this._current;
	}

	async _call(method, params) {
		const p = this._current;
		if (!this._alive || !p) {
			return;
		}
		try {
			await proxyCall(p.proxy, method, params ?? null, this._tracker?.cancellable);
		} catch (error) {
			logError(`mpris ${method}`, error);
		}
	}

	playPause() {
		return this._call('PlayPause');
	}

	next() {
		return this._call('Next');
	}

	previous() {
		return this._call('Previous');
	}

	async seek(us) {
		const p = this._current;
		const target = Math.round(num(us));
		if (!this._alive || !p || !p.canSeek) {
			return;
		}
		const clamped = Math.max(0, p.lengthUs > 0 ? Math.min(target, p.lengthUs) : target);
		const now = this._now();
		const shown = p.status === 'Playing' ? p.posUs + (now - p.posAtMs) * 1000 : p.posUs;
		// A malformed path would make the '(ox)' Variant fail inside the shell: check it with GLib first.
		if (p.trackId && p.trackId !== NO_TRACK && GLib.Variant.is_object_path(p.trackId)) {
			await this._call('SetPosition', new GLib.Variant('(ox)', [p.trackId, clamped]));
		} else {
			await this._call('Seek', new GLib.Variant('(x)', [Math.round(clamped - shown)]));
		}
		if (this._alive && this._players.get(p.name) === p) {
			p.posUs = clamped;
			p.posAtMs = this._now();
			this._refresh(true);
		}
	}

	/** Brings the player's window up: the desktop file first (the shell's own way), the D-Bus Raise call as fallback. */
	async raise() {
		const p = this._current;
		if (!this._alive || !p) {
			return;
		}
		try {
			if (p.desktopEntry) {
				const id = p.desktopEntry.endsWith('.desktop') ? p.desktopEntry : `${p.desktopEntry}.desktop`;
				const app = Shell.AppSystem.get_default().lookup_app(id);
				if (app) {
					app.activate();
					return;
				}
			}
			if (p.root) {
				await proxyCall(p.root, 'Raise', null, this._tracker?.cancellable);
			}
		} catch (error) {
			logError('mpris raise', error);
		}
	}
}

const live = () => (_instance?._alive ? _instance : null);
const seekArg = a => (a && typeof a === 'object' ? (a.us ?? a.positionUs ?? a.position) : a);

export const actions = {
	'media.playPause': () => live()?.playPause(),
	'media.next': () => live()?.next(),
	'media.prev': () => live()?.previous(),
	'media.seek': args => live()?.seek(seekArg(args)),
	'media.raise': () => live()?.raise(),
};

export default MprisSource;
