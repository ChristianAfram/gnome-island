// Damped spring solver for the island morph. Pure: no gi://, no resource:// imports.
// Semi-implicit Euler with fixed 1/240 s substeps, so the result does not depend on the frame rate.

const SUBSTEP = 1 / 240;
const MAX_DT = 0.25;          // a stalled frame never simulates more than a quarter second
const DONE_DIST = 0.5;
const DONE_VEL = 5;

const finite = v => typeof v === 'number' && Number.isFinite(v);

export class Spring {
    constructor({stiffness, damping, mass = 1, value = 0} = {}) {
        this.stiffness = finite(stiffness) && stiffness > 0 ? stiffness : 195;
        this.damping = finite(damping) && damping >= 0 ? damping : 20.9;
        this.mass = finite(mass) && mass > 0 ? mass : 1;
        this.value = finite(value) ? value : 0;
        this.target = this.value;
        this.velocity = 0;
        this._acc = 0;
    }

    setTarget(v) {
        if (finite(v))
            this.target = v;
        return this;
    }

    // Change stiffness/damping without losing the current velocity (a redirected morph keeps its momentum).
    setParams({stiffness, damping, mass} = {}) {
        if (finite(stiffness) && stiffness > 0)
            this.stiffness = stiffness;
        if (finite(damping) && damping >= 0)
            this.damping = damping;
        if (finite(mass) && mass > 0)
            this.mass = mass;
        return this;
    }

    snap(v = this.target) {
        if (finite(v)) {
            this.value = v;
            this.target = v;
        } else {
            this.value = this.target;
        }
        this.velocity = 0;
        this._acc = 0;
        return this;
    }

    step(dtSeconds) {
        if (!finite(dtSeconds) || dtSeconds <= 0)
            return this.value;
        if (this.done) {
            this.value = this.target;
            this.velocity = 0;
            return this.value;
        }
        this._acc += Math.min(dtSeconds, MAX_DT);
        while (this._acc >= SUBSTEP) {
            this._acc -= SUBSTEP;
            const force = -this.stiffness * (this.value - this.target) - this.damping * this.velocity;
            this.velocity += (force / this.mass) * SUBSTEP;
            this.value += this.velocity * SUBSTEP;
        }
        if (!finite(this.value) || !finite(this.velocity))
            this.snap(this.target);   // never leak NaN into actor sizes
        else if (this.done)
            this.snap(this.target);
        return this.value;
    }

    get done() {
        return Math.abs(this.value - this.target) < DONE_DIST && Math.abs(this.velocity) < DONE_VEL;
    }
}

// Drives several named values with the same spring parameters, e.g. {w, h, r}.
export class SpringVec {
    constructor({stiffness, damping, mass = 1, value = {w: 0, h: 0, r: 0}} = {}) {
        this._springs = {};
        for (const [k, v] of Object.entries(value))
            this._springs[k] = new Spring({stiffness, damping, mass, value: v});
    }

    get keys() {
        return Object.keys(this._springs);
    }

    _each(fn) {
        for (const [k, s] of Object.entries(this._springs))
            fn(k, s);
    }

    setTarget(obj = {}) {
        for (const [k, v] of Object.entries(obj)) {
            if (!this._springs[k])
                this._springs[k] = new Spring({...this._params(), value: finite(v) ? v : 0});
            this._springs[k].setTarget(v);
        }
        return this;
    }

    _params() {
        const first = Object.values(this._springs)[0];
        return first ? {stiffness: first.stiffness, damping: first.damping, mass: first.mass} : {};
    }

    setParams(p) {
        this._each((_k, s) => s.setParams(p));
        return this;
    }

    snap(obj) {
        this._each((k, s) => s.snap(obj && k in obj ? obj[k] : s.target));
        return this;
    }

    step(dtSeconds) {
        this._each((_k, s) => s.step(dtSeconds));
        return this.value;
    }

    // One component's value, without building an object (hot path).
    get(key) {
        return this._springs[key]?.value ?? 0;
    }

    get value() {
        const out = {};
        this._each((k, s) => (out[k] = s.value));
        return out;
    }

    get target() {
        const out = {};
        this._each((k, s) => (out[k] = s.target));
        return out;
    }

    get velocity() {
        const out = {};
        this._each((k, s) => (out[k] = s.velocity));
        return out;
    }

    get done() {
        return Object.values(this._springs).every(s => s.done);
    }
}
