import { world, defer, GError } from './world.mjs';
import { fakeStream } from './gi-Gio.mjs';

class Session {
	constructor() {
		if (world.soupMissing) {
			throw new GError('Soup is not available');
		}
		world.soupSession = this;
		this.aborted = false;
	}
	send_async(msg, _prio, cancellable, cb) {
		defer(() => cb(this, { msg, cancellable }));
	}
	send_finish(res) {
		const art = world.httpArt.get(res.msg.url);
		if (res.cancellable?.cancelled) {
			throw new GError('Operation was cancelled', 19);
		}
		if (!art) {
			throw new GError('Could not connect');
		}
		res.msg.art = art;
		return fakeStream(art.pixbuf, art.bodySize ?? 100);
	}
	abort() { this.aborted = true; }
}
class Message {
	static new(method, url) {
		const m = new Message();
		m.method = method;
		m.url = url;
		return m;
	}
	get_status() { return this.art?.status ?? 0; }
	get_response_headers() { return { get_content_length: () => this.art?.length ?? 0 }; }
}
export default { Session, Message };
