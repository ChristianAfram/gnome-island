// Pointer and key input for the island: hover, click, long press (>= LONG_PRESS_MS), bubble click, and,
// only while expanded, Esc / click outside through a captured stage event (no pushModal, no grab) plus a
// temporary Escape keybinding (the stage only sees keys when the shell has focus).

import Clutter from 'gi://Clutter';

import {LONG_PRESS_MS} from '../lib/geometry.js';

export function insideActor(actor, x, y) {
    if (!actor || !actor.mapped)
        return false;
    const [ax, ay] = actor.get_transformed_position();
    const [aw, ah] = actor.get_transformed_size();
    return x >= ax && x < ax + aw && y >= ay && y < ay + ah;
}

export class Input {
    /**
     * @param registry core/registry.js Registry (owns every connection and timer)
     * @param opts {pill, bubble, stage, escBinding: {add(fn), remove()} | null,
     *              onHover(bool), onPressChange(bool), onClick(), onLongPress(), onBubbleClick(), onSecondaryClick(),
     *              onClose()}
     * Right button (3) on the pill or the bubble: onSecondaryClick on release over the same actor.
     */
    constructor(registry, opts) {
        this._reg = registry;
        this._o = opts;
        this._pressTimer = 0;
        this._pressed = false;
        this._longFired = false;
        this._bubblePressed = false;
        this._secondary = null;        // actor the right button went down on
        this._captureId = 0;
        this._escOn = false;
        this.longPressMs = LONG_PRESS_MS;
    }

    attach() {
        const {pill, bubble} = this._o;
        const r = this._reg;
        const STOP = Clutter.EVENT_STOP;
        const PROP = Clutter.EVENT_PROPAGATE;
        r.connect(pill, 'notify::hover', () => this._o.onHover?.(!!pill.hover), 'hover');
        // A press on a reactive child (a card button) belongs to it: no pill long press / expand.
        const fromChild = event => {
            const src = global.stage?.get_event_actor?.(event);
            return !!src && src !== pill && src.reactive;
        };
        r.connectEvent(pill, 'button-press-event', (_a, event) => {
            if (fromChild(event))
                return PROP;
            const b = event.get_button();
            if (b === 3)
                return this._secondaryPress(pill);
            if (b !== 1)
                return PROP;
            this._press();
            return STOP;
        }, STOP, 'press');
        r.connectEvent(pill, 'button-release-event', (_a, event) => {
            if (fromChild(event))
                return PROP;
            const b = event.get_button();
            if (b === 3)
                return this._secondaryRelease(pill);
            if (b !== 1)
                return PROP;
            this._release();
            return STOP;
        }, STOP, 'release');
        r.connectEvent(pill, 'leave-event', () => {
            this._cancelPress();
            if (this._secondary === pill)
                this._secondary = null;
            return PROP;
        }, PROP, 'leave');
        if (bubble) {
            r.connectEvent(bubble, 'button-press-event', (_a, event) => {
                const b = event.get_button();
                if (b === 3)
                    return this._secondaryPress(bubble);
                if (b !== 1)
                    return PROP;
                this._bubblePressed = true;
                return STOP;
            }, STOP, 'bubble-press');
            r.connectEvent(bubble, 'button-release-event', (_a, event) => {
                const b = event.get_button();
                if (b === 3)
                    return this._secondaryRelease(bubble);
                if (b !== 1 || !this._bubblePressed)
                    return PROP;
                this._bubblePressed = false;
                this._o.onBubbleClick?.();
                return STOP;
            }, STOP, 'bubble-release');
            r.connectEvent(bubble, 'leave-event', () => {
                this._bubblePressed = false;
                if (this._secondary === bubble)
                    this._secondary = null;
                return PROP;
            }, PROP, 'bubble-leave');
        }
    }

    _secondaryPress(actor) {
        this._cancelPress();
        this._secondary = actor;
        return Clutter.EVENT_STOP;
    }

    _secondaryRelease(actor) {
        if (this._secondary !== actor)
            return Clutter.EVENT_PROPAGATE;
        this._secondary = null;
        this._o.onSecondaryClick?.();
        return Clutter.EVENT_STOP;
    }

    _press() {
        this._cancelPress();
        this._pressed = true;
        this._o.onPressChange?.(true);
        this._longFired = false;
        this._pressTimer = this._reg.timeout(this.longPressMs, () => {
            this._pressTimer = 0;
            if (!this._pressed)
                return;
            this._longFired = true;
            this._pressed = false;
            this._o.onPressChange?.(false);
            this._o.onLongPress?.();
        }, 'long-press');
    }

    _release() {
        if (!this._pressed)
            return;     // long press already fired, or the press was cancelled
        this._pressed = false;
        this._pressTimer = this._reg.clearTimer(this._pressTimer);
        this._o.onPressChange?.(false);
        this._o.onClick?.();
    }

    _cancelPress() {
        if (this._pressed)
            this._o.onPressChange?.(false);
        this._pressed = false;
        this._pressTimer = this._reg.clearTimer(this._pressTimer);
    }

    // Esc and click-outside listening exist only while expanded.
    setExpanded(expanded) {
        if (expanded && !this._captureId) {
            this._captureId = this._reg.connectEvent(this._o.stage, 'captured-event',
                (_a, event) => this._captured(event), Clutter.EVENT_PROPAGATE, 'captured-event');
            if (this._o.escBinding && !this._escOn) {
                this._escOn = true;
                this._o.escBinding.add(() => this._o.onClose?.());
            }
        } else if (!expanded && this._captureId) {
            this._captureId = this._reg.disconnect(this._captureId);
            if (this._o.escBinding && this._escOn) {
                this._escOn = false;
                this._o.escBinding.remove();
            }
        }
    }

    get listening() {
        return !!this._captureId;
    }

    _captured(event) {
        const type = event.type();
        if (type === Clutter.EventType.KEY_PRESS) {
            if (event.get_key_symbol() === Clutter.KEY_Escape) {
                this._o.onClose?.();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }
        if (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.TOUCH_BEGIN) {
            const [x, y] = event.get_coords();
            if (!insideActor(this._o.pill, x, y))
                this._o.onClose?.();
        }
        return Clutter.EVENT_PROPAGATE;
    }

    destroy() {
        this._cancelPress();
        this._secondary = null;
        this.setExpanded(false);
    }
}
