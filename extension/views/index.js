// VIEWS entry point: createView(kind, ctx) -> view | null. ctx = {settings, actions, mode}.
// CORE builds one view per (kind, mode) and falls back to core/fallback-view.js for null.

import {ClockView} from './clock.js';
import {GreetingView} from './greeting.js';
import {HudView} from './hud.js';
import {DropCardView} from './notification.js';
import {MusicView} from './music.js';
import {ClaudeNeedsView, ClaudeView} from './claude.js';
import {TimerView} from './timer.js';
import {DownloadView} from './download.js';
import {ChargingView} from './charging.js';
import {PrivacyView} from './privacy.js';
import {ControlCentreView} from './control-centre.js';

const KINDS = {
    'idle': ClockView,
    'clock': ClockView,
    'greeting': GreetingView,
    'control-centre': ControlCentreView,
    'hud': HudView,
    'notification': DropCardView,
    'usage-alert': DropCardView,
    'timer-done': DropCardView,
    'music': MusicView,
    'claude-needs': ClaudeNeedsView,
    'claude': ClaudeView,
    'timer': TimerView,
    'download': DownloadView,
    'charging': ChargingView,
    'privacy': PrivacyView,
};

export const VIEW_KINDS = Object.freeze(Object.keys(KINDS));

export function createView(kind, ctx = {}) {
    const Cls = Object.prototype.hasOwnProperty.call(KINDS, kind) ? KINDS[kind] : null;
    if (!Cls)
        return null;
    return new Cls(kind, ctx ?? {});
}
