// Error guard for every shell-side handler. Pure: no gi://, no resource:// imports.
// guard(fn, label, fallback) returns a wrapped function. Errors are logged once per kind; after
// maxErrors errors within windowMs the guard trips: onTrip runs once and every wrapped handler goes quiet.

export function makeGuard({maxErrors = 5, windowMs = 60000, onTrip = null, now = () => Date.now(),
    log = (...a) => console.error(...a)} = {}) {
    let tripped = false;
    let times = [];
    const seen = new Set();

    function record(label, e) {
        if (tripped)
            return;
        const msg = e && e.message ? e.message : String(e);
        const key = `${label}:${msg}`;
        if (!seen.has(key)) {
            seen.add(key);
            if (seen.size > 200)
                seen.clear();
            try {
                log('[island]', `${label}:`, msg, e && e.stack ? `\n${e.stack}` : '');
            } catch {}
        }
        const t = now();
        times = times.filter(x => t - x < windowMs);
        times.push(t);
        if (times.length >= maxErrors) {
            tripped = true;
            try {
                log('[island]', `${times.length} errors in ${windowMs} ms, going quiet`);
            } catch {}
            if (onTrip) {
                try {
                    onTrip(e);
                } catch (e2) {
                    try {
                        log('[island]', 'onTrip failed:', e2 && e2.message);
                    } catch {}
                }
            }
        }
    }

    function guard(fn, label = 'handler', fallback = undefined) {
        return function guarded(...args) {
            if (tripped)
                return fallback;
            try {
                const r = fn.apply(this, args);
                if (r && typeof r.then === 'function' && typeof r.catch === 'function') {
                    r.catch(e => record(label, e));
                }
                return r;
            } catch (e) {
                record(label, e);
                return fallback;
            }
        };
    }

    // Run fn now under the guard.
    guard.run = (fn, label = 'run', fallback = undefined) => guard(fn, label, fallback)();
    guard.report = (e, label = 'report') => record(label, e);
    Object.defineProperty(guard, 'tripped', {get: () => tripped});
    guard.reset = () => {
        tripped = false;
        times = [];
        seen.clear();
    };
    return guard;
}
