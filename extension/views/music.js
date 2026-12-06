// Music (mock music / musicX).
// Compact: cover art 32 (radius 8) at the leading end, waveform 32 at the trailing end: 5 bars 3.5 x 24,
// 3 apart, radius 2, tinted by the art (lighter top, tint bottom), each on its own keyframe loop (mock wv).
// Bubble: art 30. Expanded 557 x 240: art 72 (radius 14, click raises the player), title 22/600, artist
// 18 dim, waveform; seek row (elapsed, 6 px bar, -remaining); prev / play-pause / next (44 buttons, 48 apart),
// output button at the right (opens the stock Quick Settings, where the output is chosen).
// Data {player, title, artist, artUrl, status, canNext, canPrev, canSeek, lengthUs, positionUs, positionAtMs, tint}.

import St from 'gi://St';
import Gio from 'gi://Gio';

import {BaseView, binBox, drawingArea, easeTo, fixedBox, label, leadSlot, place, roundButton, setGlyph, setText, textAt,
    trailSlot, centred} from './common.js';
import {drawArtMask, drawBar} from './draw.js';
import {BUBBLE_W, CARD_W, GLYPH, MUSIC_X, PRESS, WAVE, WINGS} from './metrics.js';
import {clean, musicTimes, safeArtUri, waveColours, waveScale, WAVE_BARS} from './model.js';

const H = 240;

// Cover art: a placeholder (the mock's art gradient) under an async St.Icon of the cover, under a mask
// that rounds the corners against the black island.
class Art {
    constructor(size, radius, cls) {
        this.actor = binBox(`island-art-box ${cls}`);
        this.actor.set_size(size, size);
        this._ph = new St.Widget({style_class: 'island-art', x_expand: true, y_expand: true});
        this._ph.set_style(`border-radius: ${radius}px;`);
        this._icon = new St.Icon({style_class: 'island-art-icon', icon_size: size, x_expand: true, y_expand: true});
        this._icon.visible = false;
        this._mask = drawingArea('island-art-mask', size, size, (cr, w, h) => drawArtMask(cr, w, h, radius));
        this._mask.x_expand = true;
        this._mask.y_expand = true;
        for (const a of [this._ph, this._icon, this._mask])
            this.actor.add_child(a);
        this.uri = undefined;
    }

    set(url) {
        const uri = safeArtUri(url);
        if (uri === this.uri)
            return;
        this.uri = uri;
        if (uri) {
            this._icon.gicon = new Gio.FileIcon({file: Gio.File.new_for_uri(uri)});
            this._icon.visible = true;
        } else {
            this._icon.gicon = null;
            this._icon.visible = false;
        }
    }
}

class Wave {
    constructor() {
        this.actor = fixedBox('island-wave');
        this.actor.set_size(WAVE.box, WAVE.box);
        const total = WAVE_BARS.length * WAVE.barW + (WAVE_BARS.length - 1) * WAVE.gap;
        const x0 = (WAVE.box - total) / 2;
        this.bars = WAVE_BARS.map((_b, i) => {
            const bar = new St.Widget({style_class: 'island-wave-bar'});
            bar.set_position(x0 + i * (WAVE.barW + WAVE.gap), (WAVE.box - WAVE.barH) / 2);
            bar.set_size(WAVE.barW, WAVE.barH);
            bar.set_pivot_point(0.5, 0.5);
            bar.set_scale(1, 0.35);
            this.actor.add_child(bar);
            return bar;
        });
        this._tint = undefined;
    }

    setTint(tint) {
        if (tint === this._tint)
            return;
        this._tint = tint;
        const c = waveColours(tint);
        for (const b of this.bars) {
            b.set_style(`background-gradient-direction: vertical; background-gradient-start: ${c.top}; ` +
                `background-gradient-end: ${c.bottom};`);
        }
    }

    frame(ms) {
        this.bars.forEach((b, i) => b.set_scale(1, waveScale(i, ms)));
    }
}

export class MusicView extends BaseView {
    constructor(kind, ctx) {
        super(kind, ctx, 'island-music');
        this._wave = null;
        if (this.mode === 'bubble') {
            this._art = new Art(GLYPH.bubbleArt, GLYPH.artRadius, 'island-art-small');
            centred(this._root, this._art.actor);
        } else if (this.mode === 'expanded' || this.mode === 'drop') {
            this._buildExpanded();
        } else {
            this._art = new Art(GLYPH.art, GLYPH.artRadius, 'island-art-small');
            leadSlot(this._root).add_child(this._art.actor);
            this._wave = new Wave();
            trailSlot(this._root).add_child(this._wave.actor);
        }
        if (this._wave)
            this._animate(ms => this._wave.frame(ms));
        this._art.set(null);
        this._wave?.setTint(null);
    }

    _buildExpanded() {
        const M = MUSIC_X;
        const innerW = CARD_W - 2 * M.padX;
        // Top row (72): art, meta, waveform.
        this._art = new Art(M.art, M.artRadius, 'island-art-big');
        place(this._art.actor, M.padX, M.padTop, M.art, M.art);
        this._root.add_child(this._art.actor);
        this._onClick(this._art.actor, () => this.run('media.raise'));
        const metaX = M.padX + M.art + M.artGap;
        const metaW = innerW - M.art - M.artGap - M.artGap - WAVE.box;
        const metaTop = M.padTop + (M.topH - 28 - 24) / 2;
        this._metaW = metaW;
        this._title = textAt(label('island-mx-title'), metaX, metaTop, metaW, 28, 22);
        this._artist = textAt(label('island-mx-artist'), metaX, metaTop + 28, metaW, 24, 18);
        this._root.add_child(this._title);
        this._root.add_child(this._artist);
        this._wave = new Wave();
        this._waveX = CARD_W - M.padX - WAVE.box;
        place(this._wave.actor, this._waveX, M.padTop + (M.topH - WAVE.box) / 2);
        this._root.add_child(this._wave.actor);

        // Rows are spread like justify-content: space-between between the paddings.
        const ctlTop = H - M.padBottom - M.ctlH;
        const free = H - M.padTop - M.padBottom - M.topH - M.seekRowH - M.ctlH;
        const seekTop = M.padTop + M.topH + free / 2;
        const seekMid = seekTop + M.seekRowH / 2;
        this._elapsed = textAt(label('island-mx-time'), M.padX, seekTop, M.seekSpan, M.seekRowH, 13);
        this._remaining = textAt(label('island-mx-time island-mx-time-end'), CARD_W - M.padX - M.seekSpan, seekTop,
            M.seekSpan, M.seekRowH, 13);
        this._root.add_child(this._elapsed);
        this._root.add_child(this._remaining);
        const barX = M.padX + M.seekSpan + M.seekGap;
        const barW = innerW - 2 * (M.seekSpan + M.seekGap);
        this._fraction = 0;
        this._seek = drawingArea('island-mx-seek', barW, M.seekBarH, (cr, w, h) => drawBar(cr, w, h, this._fraction, 0.2));
        place(this._seek, barX, seekMid - M.seekBarH / 2, barW, M.seekBarH);
        this._root.add_child(this._seek);
        // A taller invisible hit area over the thin bar for seeking.
        this._seekHit = binBox('island-mx-seek-hit');
        place(this._seekHit, barX, seekMid - 10, barW, 20);
        this._root.add_child(this._seekHit);
        this._onClick(this._seekHit, ev => this._seekTo(ev));

        // Controls (44): prev, play, next centred, 48 apart; output button at the right edge (-10).
        const cx = CARD_W / 2;
        const mk = (name, icon, x, action) => {
            const b = roundButton('island-mx-btn', name, M.btn, icon, action, PRESS.cb);
            place(b, x, ctlTop);
            this._root.add_child(b);
            return b;
        };
        this._play = mk('pause', M.bigIcon, cx - M.btn / 2, () => this.run('media.playPause'));
        this._prev = mk('prev', M.icon, cx - M.btn / 2 - M.btnGap - M.btn, () => this.run('media.prev'));
        this._next = mk('next', M.icon, cx + M.btn / 2 + M.btnGap, () => this.run('media.next'));
        this._air = mk('air-dim', M.sideIcon, CARD_W - M.padX - M.btn - M.sideOffset, () => this.run('cc.moreSettings'));
    }

    _seekTo(event) {
        const d = this._data;
        if (!d?.canSeek || !(d.lengthUs > 0) || !event?.get_coords)
            return;
        const [sx, sy] = event.get_coords();
        const [ok, lx] = this._seekHit.transform_stage_point(sx, sy);
        if (!ok)
            return;
        const w = this._seekHit.width || 1;
        const f = Math.min(1, Math.max(0, lx / w));
        this.run('media.seek', Math.round(f * d.lengthUs));
    }

    // Privacy dots in the header row (expanded): the waveform moves left and the title column narrows (mock
    // .mx-top .wave margin-right, .mx-meta flex: 1).
    setPrivacyInset(px) {
        if (this.mode !== 'expanded' || !this._wave)
            return;
        const p = Math.max(0, px);
        easeTo(this._wave.actor, {x: this._waveX - p});
        for (const l of [this._title, this._artist])
            easeTo(l, {width: Math.max(0, this._metaW - p)});
    }

    preferredSize(mode) {
        if (mode === 'compact')
            return {...WINGS.music};
        if (mode === 'bubble')
            return {w: BUBBLE_W, h: 56};
        return {w: CARD_W, h: H};
    }

    get playing() {
        return this._data?.status === 'Playing';
    }

    _wantsAnimation() {
        return !!this._wave && this.playing;
    }

    update(data) {
        super.update(data);
        const d = data ?? {};
        this._art.set(d.artUrl);
        this._wave?.setTint(d.tint ?? null);
        if (this._title) {
            setText(this._title, clean(d.title, 120) || clean(d.player, 60) || 'Not playing');
            setText(this._artist, clean(d.artist, 120));
            setGlyph(this._play._icon, this.playing ? 'pause' : 'play');
            for (const [b, can] of [[this._prev, d.canPrev], [this._next, d.canNext]]) {
                b.reactive = can !== false;
                b.opacity = can === false ? 89 : 255;
            }
            this.tick(Date.now());
        }
        this._syncAnimation();
    }

    tick(nowMs) {
        if (!this._title)
            return;
        const t = musicTimes(this._data, nowMs);
        setText(this._elapsed, t.elapsed);
        setText(this._remaining, t.remaining);
        if (Math.abs(t.fraction - this._fraction) > 1e-4) {
            this._fraction = t.fraction;
            this._seek.queue_repaint();
        }
    }
}

