// Pure download tracking: which partial files are active, how fast they grow.

export const PARTIAL_RE = /\.(part|crdownload)$/;
export const ACTIVE_WINDOW_MS = 20e3;
export const MAX_NAME = 200;

export const isPartial = name => PARTIAL_RE.test(name) && !name.startsWith('.com.google.Chrome.');

export function cleanName(name) {
	return String(name).replace(PARTIAL_RE, '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, MAX_NAME);
}

/**
 * state = {files: Map name -> {bytes, atMs, rate}}; files = [{name, bytes, mtimeMs}] from one directory scan.
 * A file is active when it is a partial file that changed within ACTIVE_WINDOW_MS. Rate is bytes/s smoothed between scans.
 * Returns {state, download: {name, bytes, rate, active}|null}. The featured file is the one that changed last.
 */
export function stepDownloads(state, files, nowMs) {
	const prev = state?.files ?? new Map();
	const nextFiles = new Map();
	let best = null;
	let active = 0;
	for (const f of files) {
		if (!isPartial(f.name) || !(f.bytes >= 0)) {
			continue;
		}
		const old = prev.get(f.name);
		let rate = 0;
		if (old && nowMs > old.atMs) {
			const inst = Math.max(0, (f.bytes - old.bytes) / ((nowMs - old.atMs) / 1000));
			rate = old.rate ? old.rate * 0.5 + inst * 0.5 : inst;
		}
		nextFiles.set(f.name, { bytes: f.bytes, atMs: nowMs, rate });
		const growing = old ? f.bytes > old.bytes : false;
		if (growing || nowMs - f.mtimeMs <= ACTIVE_WINDOW_MS) {
			active++;
			if (!best || f.mtimeMs > best.mtimeMs) {
				best = { ...f, rate };
			}
		}
	}
	return {
		state: { files: nextFiles },
		download: best ? { name: cleanName(best.name), bytes: Math.floor(best.bytes), rate: Math.round(best.rate), active } : null,
	};
}
