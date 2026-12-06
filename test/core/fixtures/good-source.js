// A fake source module for the core tests: records its life and exposes actions like SOURCES' modules.
export const log = [];
let _instance = null;
export class GoodSource {
	constructor(emit, ctx) {
		this._emit = emit;
		this.ctx = ctx;
		this._alive = false;
		_instance = this;
		log.push('construct');
	}
	start() {
		this._alive = true;
		log.push('start');
	}
	stop() {
		this._alive = false;
		log.push('stop');
		if (_instance === this) {
			_instance = null;
		}
	}
	emit(kind, data) {
		this._emit(kind, data);
	}
}
export const instance = () => _instance;
export const actions = {
	'media.raise': () => log.push('raise'),
	'claude.jump': pid => log.push(`jump ${pid}`),
	'notification.activate': ref => log.push(`activate ${ref?.id}`),
	'notification.shown': data => log.push(`shown ${data?.id}`),
	'notification.ended': data => log.push(`ended ${data?.id}`),
};
export default GoodSource;
