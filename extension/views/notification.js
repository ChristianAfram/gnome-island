// Drop-in cards, 557 x 150 (mock .nt): notification, usage-alert, timer-done; the Card is reused by
// claude-needs. Icon tile 56 at the left, then app name + time, title, two-line body.

import St from 'gi://St';
import Clutter from 'gi://Clutter';

import {BaseView, binBox, easeTo, fadeSwap, glyph, label, margins, multiLabel, place, setGlyph, setText, LINE} from './common.js';
import {CARD_H, CARD_W, NOTE} from './metrics.js';
import {clean, usageAlertText} from './model.js';

/**
 * The card layout. tile: 'app' (a gicon fills it), 'msg', 'claude', 'timer'.
 * fill({tile, gicon, app, appClass, when, title, body})
 */
export class Card {
    // visible(): whether the card shows now; a new item then fades in over the old one instead of a cut.
    constructor(parent, h = CARD_H.notification, visible = () => false, alive = () => true) {
        this._shown = visible;
        this._alive = alive;
        this._sig = undefined;
        const top = Math.round((h - NOTE.icon) / 2);
        this.tile = binBox('island-appicon');
        place(this.tile, NOTE.padX, top, NOTE.icon, NOTE.icon);
        parent.add_child(this.tile);
        this._tileKind = null;
        this._icon = null;

        const x = NOTE.padX + NOTE.icon + NOTE.gap;
        const w = CARD_W - NOTE.padX - x;
        // Text column centred vertically like the mock's flex row (align-items: center).
        const holder = binBox('island-card-text');
        place(holder, x, 0, w, h);
        parent.add_child(holder);
        this.column = new St.BoxLayout({style_class: 'island-card-column', orientation: Clutter.Orientation.VERTICAL,
            x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.FILL, y_align: Clutter.ActorAlign.CENTER});
        holder.add_child(this.column);

        const topRow = new St.BoxLayout({style_class: 'island-card-top', x_expand: true});
        topRow.set_height(NOTE.topH);
        this.app = label('island-card-app', {x_expand: true});
        this.when = label('island-card-when', {x_expand: false});
        topRow.add_child(this.app);
        topRow.add_child(this.when);
        this.column.add_child(topRow);

        // Title: line box 24 after a 3 px gap; body: lines of 21 after 1 px (half-leading added as margins).
        this.title = label('island-card-title', {x_expand: true});
        const tLead = (NOTE.titleH - 19 * LINE) / 2;
        margins(this.title, {top: NOTE.titleGap + tLead, bottom: tLead});
        this.column.add_child(this.title);

        this.body = multiLabel('island-card-body', 16 * LINE, NOTE.bodyLines, {x_expand: true});
        margins(this.body, {top: NOTE.bodyGap + (NOTE.bodyLineH - 16 * LINE) / 2});
        this.column.add_child(this.body);
    }

    // Privacy dots in the header row: the time moves left (mock .nt-top .when margin-right).
    setInset(px) {
        easeTo(this.when, {margin_right: Math.max(0, px)});
    }

    _setTile(kind, gicon) {
        if (kind === this._tileKind && kind !== 'app')
            return;
        for (const k of ['app', 'msg', 'claude', 'timer'])
            this.tile.remove_style_class_name(`island-appicon-${k}`);
        this.tile.add_style_class_name(`island-appicon-${kind}`);
        this._tileKind = kind;
        if (kind === 'app') {
            if (!this._icon || this._icon._glyphName) {
                this._icon?.destroy();
                this._icon = new St.Icon({style_class: 'island-appicon-gicon', icon_size: NOTE.icon,
                    x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
                this.tile.add_child(this._icon);
            }
            this._icon.gicon = gicon;
            return;
        }
        const name = kind === 'claude' ? 'claude-orange' : kind === 'timer' ? 'timer-orange' : 'msg';
        if (!this._icon || !this._icon._glyphName) {
            this._icon?.destroy();
            this._icon = glyph(name, NOTE.glyph);
            this._icon._glyphName = name;
            this.tile.add_child(this._icon);
        } else {
            setGlyph(this._icon, name);
        }
    }

    fill(item) {
        const {tile = 'msg', gicon = null, app = '', appClass = null, title = '', body = ''} = item;
        const sig = [tile, gicon?.to_string?.() ?? '', app, appClass ?? '', title, body].join('\n');
        const next = this._sig !== undefined && sig !== this._sig;
        this._sig = sig;
        if (next)
            fadeSwap([this.tile, this.column], () => this._fill(item), {visible: this._shown(), alive: this._alive});
        else
            this._fill(item);
    }

    _fill({tile = 'msg', gicon = null, app = '', appClass = null, when = 'now', title = '', body = ''}) {
        this._setTile(tile === 'app' && !gicon ? 'msg' : tile, gicon);
        for (const c of ['island-orange', 'island-red'])
            this.app.remove_style_class_name(c);
        if (appClass)
            this.app.add_style_class_name(appClass);
        setText(this.app, clean(app, 60));
        setText(this.when, clean(when, 20));
        setText(this.title, clean(title, 120));
        setText(this.body, clean(body, 300));
        this.body.visible = !!this.body.text;
    }
}

/** notification / usage-alert / timer-done. Drop mode is the design; other modes reuse the card. */
export class DropCardView extends BaseView {
    constructor(kind, ctx) {
        super(kind, ctx, 'island-card', {fixed: true});
        this._card = new Card(this._root, CARD_H[kind] ?? CARD_H.notification, () => this._visible > 0, () => this.alive);
    }

    preferredSize(mode) {
        if (mode === 'compact')
            return null;
        return {w: CARD_W, h: CARD_H[this.kind] ?? CARD_H.notification};
    }

    setPrivacyInset(px) {
        this._card.setInset(px);
    }

    update(data) {
        super.update(data);
        const d = data ?? {};
        switch (this.kind) {
        case 'usage-alert': {
            const t = usageAlertText(d);
            this._card.fill({tile: 'claude', app: t.app, appClass: d.percent >= 95 ? 'island-red' : 'island-orange',
                title: t.title, body: t.body});
            break;
        }
        case 'timer-done':
            this._card.fill({tile: 'timer', app: 'Timer', appClass: 'island-orange', title: 'Timer done',
                body: clean(d.label, 120)});
            break;
        default:
            // Notifications carry no time (sources/notifications.js): a drop-in is shown as it arrives, so "now".
            this._card.fill({tile: 'app', gicon: d.gicon ?? null, app: d.appName || 'Notification',
                when: 'now', title: d.title || d.appName || '', body: d.body ?? ''});
        }
    }
}

