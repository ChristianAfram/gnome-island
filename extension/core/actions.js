// The action bus. Views call actions.run(name, ...args); sources, the helper client and CORE register
// the handlers. Unknown names are a no-op that logs once.

export class Actions {
    constructor({wrap = (fn, _label) => fn, log = (...a) => console.error('[island]', ...a)} = {}) {
        this._handlers = new Map();
        this._wrap = wrap;
        this._log = log;
        this._missing = new Set();
    }

    // Returns an unregister function. A later register for the same name replaces the earlier one.
    register(name, fn) {
        if (typeof name !== 'string' || typeof fn !== 'function')
            return () => {};
        const wrapped = this._wrap(fn, `action ${name}`);
        this._handlers.set(name, wrapped);
        return () => {
            if (this._handlers.get(name) === wrapped)
                this._handlers.delete(name);
        };
    }

    // Register every function of an object (name -> fn), called with `self` as `this`.
    registerAll(obj, self = null) {
        const offs = [];
        if (!obj || typeof obj !== 'object')
            return () => {};
        for (const [name, fn] of Object.entries(obj)) {
            if (typeof fn === 'function')
                offs.push(this.register(name, (...args) => fn.apply(self, args)));
        }
        return () => offs.forEach(off => off());
    }

    has(name) {
        return this._handlers.has(name);
    }

    names() {
        return [...this._handlers.keys()].sort();
    }

    run(name, ...args) {
        const fn = this._handlers.get(name);
        if (!fn) {
            if (!this._missing.has(name)) {
                this._missing.add(name);
                this._log(`no handler for action ${name}`);
            }
            return undefined;
        }
        return fn(...args);
    }

    clear() {
        this._handlers.clear();
        this._missing.clear();
    }
}
