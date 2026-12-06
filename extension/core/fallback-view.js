// Minimal built-in views, used when extension/views/index.js is missing, fails to load, or returns no view
// for a kind. The island then still works alone: idle shows the clock, drop-ins show one line of text,
// privacy shows a dot. Same interface as the VIEWS classes (see docs/CONTRACT.md "Views").

import St from 'gi://St';
import Clutter from 'gi://Clutter';

import {formatClock} from '../lib/format.js';
import {cleanString} from '../lib/view-model.js';

function textFor(kind, data) {
    if (!data)
        return '';
    switch (kind) {
    case 'idle':
    case 'clock':
    case 'control-centre':
        return formatClock(data, data.format);
    case 'greeting':
        return cleanString(data.text, 64);
    case 'notification':
        return cleanString(data.title || data.appName || '');
    case 'usage-alert':
        return `Claude ${data.window === 'week' ? 'week' : '5h'} usage ${Math.round(data.percent ?? 0)}%`;
    case 'timer-done':
        return 'Timer done';
    case 'claude-needs':
        return cleanString(data.project ? `Claude needs you: ${data.project}` : 'Claude needs you');
    default:
        return '';
    }
}

export class FallbackView {
    constructor(kind, _ctx = {}) {
        this._kind = kind;
        this._actor = new St.Widget({
            style_class: `island-fallback island-fallback-${kind}`,
            layout_manager: new Clutter.BinLayout(),
            x_expand: true, y_expand: true,
        });
        this._label = new St.Label({
            style_class: 'island-fallback-label',
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
            x_expand: true, y_expand: true,
        });
        this._actor.add_child(this._label);
    }

    get actor() {
        return this._actor;
    }

    preferredSize(_mode) {
        return null;    // geometry.sizeFor defaults
    }

    update(data) {
        if (this._label)
            this._label.set_text(textFor(this._kind, data));
    }

    setVisibleProgress(p) {
        if (this._actor)
            this._actor.opacity = Math.round(255 * Math.min(1, Math.max(0, p)));
    }

    destroy() {
        if (this._actor) {
            this._actor.destroy();
            this._actor = null;
            this._label = null;
        }
    }
}

// Privacy overlay fallback: one coloured dot (screencast red > camera green > mic orange).
export class FallbackPrivacyView {
    constructor(_ctx = {}) {
        this._actor = new St.Widget({style_class: 'island-privacy-dot', width: 8, height: 8});
    }

    get actor() {
        return this._actor;
    }

    preferredSize() {
        return {w: 8, h: 8};
    }

    update(data) {
        if (!this._actor)
            return;
        for (const c of ['screencast', 'camera', 'mic'])
            this._actor.remove_style_class_name(`island-privacy-${c}`);
        const which = data?.screencast ? 'screencast' : data?.camera ? 'camera' : data?.mic ? 'mic' : null;
        if (which)
            this._actor.add_style_class_name(`island-privacy-${which}`);
    }

    setVisibleProgress(p) {
        if (this._actor)
            this._actor.opacity = Math.round(255 * Math.min(1, Math.max(0, p)));
    }

    destroy() {
        if (this._actor) {
            this._actor.destroy();
            this._actor = null;
        }
    }
}

export function createFallbackView(kind, ctx) {
    if (kind === 'privacy')
        return new FallbackPrivacyView(ctx);
    return new FallbackView(kind, ctx);
}
