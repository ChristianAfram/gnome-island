// island-ctl: talk to the helper from a terminal.
//   gjs -m island-ctl.js timer 10m "tea"     start a timer (10m, 90s, 1h30m, 2:30, plain number = minutes)
//   gjs -m island-ctl.js timer list
//   gjs -m island-ctl.js timer cancel|pause|resume <id>
//   gjs -m island-ctl.js view                print the raw view JSON
import System from 'system';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import { parseDuration } from './lib-timers.js';

const USAGE = 'usage: island-ctl timer <duration> [label] | timer list | timer cancel|pause|resume <id> | view';

async function call(method, args) {
	const conn = await new Promise((resolve, reject) => Gio.bus_get(Gio.BusType.SESSION, null, (_o, res) => {
		try { resolve(Gio.bus_get_finish(res)); } catch (e) { reject(e); }
	}));
	const reply = await new Promise((resolve, reject) => conn.call('dev.island.Helper', '/dev/island/Helper', 'dev.island.Helper', method,
		args === null ? null : new GLib.Variant('(s)', [args]), new GLib.VariantType('(s)'), Gio.DBusCallFlags.NONE, 3000, null,
		(_o, res) => { try { resolve(conn.call_finish(res)); } catch (e) { reject(e); } }));
	return reply.deepUnpack()[0];
}

const fmt = ms => {
	const s = Math.max(0, Math.round(ms / 1000));
	return s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

async function main(argv) {
	const [cmd, a, ...rest] = argv;
	if (cmd === 'view') {
		print(await call('GetView', null));
		return 0;
	}
	if (cmd !== 'timer' || !a) {
		printerr(USAGE);
		return 2;
	}
	if (a === 'list') {
		const view = JSON.parse(await call('GetView', null));
		if (!view.timers.length) {
			print('no timers');
		}
		for (const t of view.timers) {
			const left = t.done ? 'done' : t.pausedRemainingMs !== null ? `paused ${fmt(t.pausedRemainingMs)}` : fmt(t.endsAtMs - Date.now());
			print(`${t.id}  ${left}  ${t.label}`);
		}
		return 0;
	}
	if (['cancel', 'pause', 'resume'].includes(a)) {
		if (!rest[0]) {
			printerr(USAGE);
			return 2;
		}
		const res = JSON.parse(await call('Command', JSON.stringify({ cmd: `timer.${a}`, id: rest[0] })));
		print(res.ok ? `${a} ${rest[0]}: ok` : `error: ${res.error}`);
		return res.ok ? 0 : 1;
	}
	const ms = parseDuration(a);
	if (ms === null) {
		printerr(`cannot read duration "${a}"`);
		return 2;
	}
	const res = JSON.parse(await call('Command', JSON.stringify({ cmd: 'timer.start', ms, label: rest.join(' ') })));
	print(res.ok ? `started ${res.id} (${fmt(ms)})` : `error: ${res.error}`);
	return res.ok ? 0 : 1;
}

const loop = new GLib.MainLoop(null, false);
let code = 0;
main(ARGV).then(c => { code = c; }).catch(e => { printerr(`island-ctl: ${e.message} (is island-helper running?)`); code = 1; }).finally(() => loop.quit());
loop.run();
System.exit(code);
