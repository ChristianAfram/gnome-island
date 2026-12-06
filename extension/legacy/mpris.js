// MPRIS media player tracking: picks the most relevant player and exposes
// metadata, playback status, position and controls.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

const PLAYER_IFACE = `
<node>
  <interface name="org.mpris.MediaPlayer2.Player">
    <method name="PlayPause"/>
    <method name="Play"/>
    <method name="Pause"/>
    <method name="Next"/>
    <method name="Previous"/>
    <method name="Seek"><arg direction="in" type="x" name="Offset"/></method>
    <method name="SetPosition">
      <arg direction="in" type="o" name="TrackId"/>
      <arg direction="in" type="x" name="Position"/>
    </method>
    <property name="PlaybackStatus" type="s" access="read"/>
    <property name="Metadata" type="a{sv}" access="read"/>
    <property name="Position" type="x" access="read"/>
    <property name="Rate" type="d" access="read"/>
    <property name="Shuffle" type="b" access="readwrite"/>
    <property name="LoopStatus" type="s" access="readwrite"/>
    <property name="CanGoNext" type="b" access="read"/>
    <property name="CanGoPrevious" type="b" access="read"/>
    <property name="CanSeek" type="b" access="read"/>
    <signal name="Seeked"><arg type="x" name="Position"/></signal>
  </interface>
</node>`;

const ROOT_IFACE = `
<node>
  <interface name="org.mpris.MediaPlayer2">
    <method name="Raise"/>
    <property name="Identity" type="s" access="read"/>
    <property name="DesktopEntry" type="s" access="read"/>
  </interface>
</node>`;

const PlayerProxy = Gio.DBusProxy.makeProxyWrapper(PLAYER_IFACE);
const RootProxy = Gio.DBusProxy.makeProxyWrapper(ROOT_IFACE);
const PREFIX = 'org.mpris.MediaPlayer2.';

function unpack(v) {
    return v?.deepUnpack?.() ?? v;
}

class Player {
    constructor(busName, onChange) {
        this.busName = busName;
        this._onChange = onChange;
        this.lastActive = 0;
        this._positionBase = 0;
        this._positionAt = 0;
        this.ready = Promise.all([
            new Promise((res, rej) => {
                this.player = new PlayerProxy(Gio.DBus.session, busName,
                    '/org/mpris/MediaPlayer2', (p, e) => (e ? rej(e) : res()),
                    null, Gio.DBusProxyFlags.NONE);
            }),
            new Promise(res => {
                this.root = new RootProxy(Gio.DBus.session, busName,
                    '/org/mpris/MediaPlayer2', () => res(), null,
                    Gio.DBusProxyFlags.NONE);
            }),
        ]).then(() => {
            this._propsId = this.player.connect('g-properties-changed', (_p, changed) => {
                const c = changed.deepUnpack();
                if ('PlaybackStatus' in c && this.status === 'Playing')
                    this.lastActive = Date.now();
                if ('Metadata' in c || 'PlaybackStatus' in c)
                    this.refreshPosition();
                this._onChange(this);
            });
            this._seekId = this.player.connectSignal('Seeked', (_p, _s, [pos]) => {
                this._setPosition(pos);
                this._onChange(this);
            });
            if (this.status === 'Playing')
                this.lastActive = Date.now();
            this.refreshPosition();
        });
    }

    get identity() {
        return this.root?.Identity ?? this.busName.slice(PREFIX.length);
    }

    get desktopEntry() {
        return this.root?.DesktopEntry ?? '';
    }

    get status() {
        return this.player?.PlaybackStatus ?? 'Stopped';
    }

    get playing() {
        return this.status === 'Playing';
    }

    get metadata() {
        const md = this.player?.Metadata;
        if (!md)
            return {};
        const out = {};
        for (const [k, v] of Object.entries(md))
            out[k] = unpack(v);
        return out;
    }

    get title() {
        return this.metadata['xesam:title'] ?? '';
    }

    get artist() {
        const a = this.metadata['xesam:artist'];
        return Array.isArray(a) ? a.join(', ') : (a ?? '');
    }

    get album() {
        return this.metadata['xesam:album'] ?? '';
    }

    get artUrl() {
        return this.metadata['mpris:artUrl'] ?? '';
    }

    get trackId() {
        return this.metadata['mpris:trackid'] ?? '/org/mpris/MediaPlayer2/TrackList/NoTrack';
    }

    /** length in microseconds */
    get length() {
        return Number(this.metadata['mpris:length'] ?? 0);
    }

    get canSeek() {
        return !!this.player?.CanSeek;
    }

    get shuffle() {
        return !!this.player?.Shuffle;
    }

    get loopStatus() {
        return this.player?.LoopStatus ?? 'None';
    }

    _setPosition(us) {
        this._positionBase = Number(us);
        this._positionAt = GLib.get_monotonic_time();
    }

    /** Current position (µs), interpolated between D-Bus reads. */
    get position() {
        if (!this.playing)
            return this._positionBase;
        const rate = this.player?.Rate ?? 1;
        const p = this._positionBase + (GLib.get_monotonic_time() - this._positionAt) * rate;
        return this.length ? Math.min(p, this.length) : p;
    }

    refreshPosition() {
        // Position is never cached by the proxy, so fetch it explicitly.
        Gio.DBus.session.call(this.busName, '/org/mpris/MediaPlayer2',
            'org.freedesktop.DBus.Properties', 'Get',
            new GLib.Variant('(ss)', ['org.mpris.MediaPlayer2.Player', 'Position']),
            null, Gio.DBusCallFlags.NONE, 1000, null, (conn, res) => {
                try {
                    const [v] = conn.call_finish(res).deepUnpack();
                    this._setPosition(v.deepUnpack());
                    this._onChange(this);
                } catch {}
            });
    }

    playPause() {
        this.player?.PlayPauseAsync().catch(() => {});
    }

    next() {
        this.player?.NextAsync().catch(() => {});
    }

    previous() {
        this.player?.PreviousAsync().catch(() => {});
    }

    seekTo(us) {
        this.player?.SetPositionAsync(this.trackId, Math.round(us)).catch(() => {});
        this._setPosition(us);
    }

    setShuffle(b) {
        if (this.player)
            this.player.Shuffle = b;
    }

    setLoop(s) {
        if (this.player)
            this.player.LoopStatus = s;
    }

    raise() {
        this.root?.RaiseAsync().catch(() => {});
    }

    destroy() {
        if (this._propsId)
            this.player.disconnect(this._propsId);
        if (this._seekId)
            this.player.disconnectSignal(this._seekId);
    }
}

export const MediaService = GObject.registerClass({
    Signals: {
        'changed': {},
    },
}, class MediaService extends GObject.Object {
    _init() {
        super._init();
        this._players = new Map();
        this._dbusId = Gio.DBus.session.signal_subscribe('org.freedesktop.DBus',
            'org.freedesktop.DBus', 'NameOwnerChanged', '/org/freedesktop/DBus',
            null, Gio.DBusSignalFlags.NONE, (_c, _s, _p, _i, _sig, params) => {
                const [name, oldOwner, newOwner] = params.deepUnpack();
                if (!name.startsWith(PREFIX))
                    return;
                if (newOwner && !oldOwner)
                    this._add(name);
                else if (oldOwner && !newOwner)
                    this._remove(name);
            });
        Gio.DBus.session.call('org.freedesktop.DBus', '/org/freedesktop/DBus',
            'org.freedesktop.DBus', 'ListNames', null, null,
            Gio.DBusCallFlags.NONE, -1, null, (conn, res) => {
                try {
                    const [names] = conn.call_finish(res).deepUnpack();
                    names.filter(n => n.startsWith(PREFIX)).forEach(n => this._add(n));
                } catch (e) {
                    logError(e);
                }
            });
    }

    _add(name) {
        if (this._players.has(name))
            return;
        const p = new Player(name, () => this.emit('changed'));
        this._players.set(name, p);
        p.ready.then(() => this.emit('changed')).catch(() => this._remove(name));
    }

    _remove(name) {
        const p = this._players.get(name);
        if (!p)
            return;
        p.destroy();
        this._players.delete(name);
        this.emit('changed');
    }

    get players() {
        return [...this._players.values()].filter(p => p.player && p.title);
    }

    /** The player that matters: playing > most recently active. */
    get current() {
        const ps = this.players;
        if (!ps.length)
            return null;
        const playing = ps.filter(p => p.playing);
        const pool = playing.length ? playing : ps;
        return pool.sort((a, b) => b.lastActive - a.lastActive)[0];
    }

    destroy() {
        Gio.DBus.session.signal_unsubscribe(this._dbusId);
        for (const p of this._players.values())
            p.destroy();
        this._players.clear();
    }
});
