// One place that owns every timer, signal, patch, keybinding, actor and clean-up step of an enable() run.
// dispose() undoes everything synchronously in reverse order and flips `alive` to false, so late
// async callbacks can check `registry.alive` and bail out.

import GLib from 'gi://GLib';

export class Registry {
    constructor({wrap = fn => fn, log = (...a) => console.error('[island]', ...a)} = {}) {
        this.alive = true;
        this._wrap = wrap;
        this._log = log;
        this._timers = new Set();
        this._signals = new Map();      // handle -> {obj, id}
        this._nextHandle = 1;
        this._stack = [];               // clean-up steps, run LIFO
    }

    // ---- timers -------------------------------------------------------------------------------------------
    // One-shot timeout. Returns the GLib source id (use clearTimer to cancel).
    timeout(ms, fn, label = 'timeout') {
        if (!this.alive)
            return 0;
        const wrapped = this._wrap(fn, label);
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(0, Math.round(ms)), () => {
            this._timers.delete(id);
            if (this.alive)
                wrapped();
            return GLib.SOURCE_REMOVE;
        });
        this._timers.add(id);
        return id;
    }

    // Repeating timer; fn returning false stops it.
    interval(ms, fn, label = 'interval') {
        if (!this.alive)
            return 0;
        const wrapped = this._wrap(fn, label, false);
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(1, Math.round(ms)), () => {
            if (!this.alive) {
                this._timers.delete(id);
                return GLib.SOURCE_REMOVE;
            }
            const keep = wrapped() !== false;
            if (!keep)
                this._timers.delete(id);
            return keep ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE;
        });
        this._timers.add(id);
        return id;
    }

    clearTimer(id) {
        if (id && this._timers.delete(id)) {
            try {
                GLib.Source.remove(id);
            } catch (e) {
                this._log('timer remove failed', e?.message);
            }
        }
        return 0;
    }

    // ---- signals ------------------------------------------------------------------------------------------
    connect(obj, signal, fn, label = signal) {
        if (!this.alive || !obj)
            return 0;
        const id = obj.connect(signal, this._wrap(fn, `signal ${label}`));
        const handle = this._nextHandle++;
        this._signals.set(handle, {obj, id});
        return handle;
    }

    // connect with an explicit fallback return value (event handlers must return a boolean)
    connectEvent(obj, signal, fn, fallback, label = signal) {
        if (!this.alive || !obj)
            return 0;
        const id = obj.connect(signal, this._wrap(fn, `event ${label}`, fallback));
        const handle = this._nextHandle++;
        this._signals.set(handle, {obj, id});
        return handle;
    }

    disconnect(handle) {
        const s = handle && this._signals.get(handle);
        if (!s)
            return 0;
        this._signals.delete(handle);
        try {
            s.obj.disconnect(s.id);
        } catch (e) {
            this._log('disconnect failed', e?.message);
        }
        return 0;
    }

    // ---- patches ------------------------------------------------------------------------------------------
    // Replace obj[name] with replacement. Restores only if obj[name] is still ours: then the own property is
    // deleted (falls back to the prototype) or the saved own value is put back.
    patch(obj, name, replacement) {
        const hadOwn = Object.prototype.hasOwnProperty.call(obj, name);
        const original = obj[name];
        obj[name] = replacement;
        this.onDispose(() => {
            if (obj[name] !== replacement) {
                this._log(`patch ${name} was replaced by someone else; left alone`);
                return;
            }
            if (hadOwn)
                obj[name] = original;
            else
                delete obj[name];
        });
        return original;
    }

    // ---- actors and generic steps ------------------------------------------------------------------------
    // Destroy the actor on dispose (unless already destroyed).
    own(actor) {
        this.onDispose(() => {
            try {
                actor.destroy();
            } catch (e) {
                this._log('destroy failed', e?.message);
            }
        });
        return actor;
    }

    onDispose(fn) {
        this._stack.push(fn);
        return fn;
    }

    counts() {
        return {timers: this._timers.size, signals: this._signals.size, steps: this._stack.length};
    }

    dispose() {
        this.alive = false;
        for (const id of [...this._timers]) {
            try {
                GLib.Source.remove(id);
            } catch (e) {
                this._log('timer remove failed', e?.message);
            }
        }
        this._timers.clear();
        for (const handle of [...this._signals.keys()].reverse())
            this.disconnect(handle);
        while (this._stack.length) {
            const fn = this._stack.pop();
            try {
                fn();
            } catch (e) {
                this._log('dispose step failed', e?.message);
            }
        }
    }
}
