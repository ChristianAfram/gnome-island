// Validation of D-Bus Command(s) input. Pure.
import { MIN_MS, MAX_MS } from './lib-timers.js';
import { SESSION_ID_RE } from './lib-claude.js';

export const MAX_COMMAND_BYTES = 64 * 1024;
const ID_RE = /^t\d{1,9}$/;

/**
 * Text -> {ok:true, cmd, args} | {ok:false, error}. Shape: {"cmd":"timer.start","ms":600000,"label":"tea"}
 * (arguments flat next to cmd, or inside "args"). Only known commands, every argument bounded.
 */
export function parseCommand(text) {
	if (typeof text !== 'string') {
		return { ok: false, error: 'not a string' };
	}
	if (text.length > MAX_COMMAND_BYTES || new TextEncoder().encode(text).length > MAX_COMMAND_BYTES) {
		return { ok: false, error: 'too large' };
	}
	let raw;
	try {
		raw = JSON.parse(text);
	} catch {
		return { ok: false, error: 'bad json' };
	}
	if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.cmd !== 'string') {
		return { ok: false, error: 'missing cmd' };
	}
	const a = raw.args && typeof raw.args === 'object' && !Array.isArray(raw.args) ? raw.args : raw;
	switch (raw.cmd) {
		case 'timer.start': {
			const ms = Number(a.ms);
			if (!Number.isFinite(ms) || ms < MIN_MS || ms > MAX_MS) {
				return { ok: false, error: 'ms out of range' };
			}
			if (a.label !== undefined && typeof a.label !== 'string') {
				return { ok: false, error: 'label must be text' };
			}
			return { ok: true, cmd: raw.cmd, args: { ms: Math.round(ms), label: String(a.label ?? '').slice(0, 200) } };
		}
		case 'timer.pause':
		case 'timer.resume':
		case 'timer.cancel':
			return typeof a.id === 'string' && ID_RE.test(a.id) ? { ok: true, cmd: raw.cmd, args: { id: a.id } } : { ok: false, error: 'bad id' };
		case 'claude.clear':
			return typeof a.sessionId === 'string' && SESSION_ID_RE.test(a.sessionId) ? { ok: true, cmd: raw.cmd, args: { sessionId: a.sessionId } } : { ok: false, error: 'bad sessionId' };
		default:
			return { ok: false, error: 'unknown command' };
	}
}
