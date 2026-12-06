// Cover tint: the average colour of an album cover, computed without blocking the shell.
// file:// art is read with Gio async IO, only when it is a regular file (query_info first: no FIFOs, devices or
// directories). http(s):// art is downloaded with Soup 3 only if that library loads; otherwise the tint is null (the view
// then falls back to white). Both paths read at most MAX_DOWNLOAD_BYTES into memory (also when a server sends no
// Content-Length) and are cut after REQUEST_TIMEOUT_MS. Results are cached by URL in memory only.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';

const SAMPLE = 24; // the picture is scaled to at most 24x24 while decoding
const MAX_DOWNLOAD_BYTES = 8 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 8000;
const CHUNK_BYTES = 64 * 1024;
export const TINT_LIMITS = Object.freeze({MAX_DOWNLOAD_BYTES, REQUEST_TIMEOUT_MS});
const CACHE_MAX = 40;
const MIN_BRIGHTEST_CHANNEL = 110; // a dark cover is lifted so the waveform stays visible on the black pill

const hex = n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');

/** Pure. pixels = array-like of bytes. Returns '#rrggbb' or null (empty or fully transparent or pure black). */
export function averageTint(pixels, width, height, rowstride, channels, hasAlpha) {
	if (!pixels || width < 1 || height < 1 || channels < 3) {
		return null;
	}
	let r = 0;
	let g = 0;
	let b = 0;
	let n = 0;
	for (let y = 0; y < height; y++) {
		let i = y * rowstride;
		for (let x = 0; x < width; x++, i += channels) {
			if (hasAlpha && pixels[i + 3] < 128) {
				continue;
			}
			r += pixels[i];
			g += pixels[i + 1];
			b += pixels[i + 2];
			n++;
		}
	}
	if (n === 0) {
		return null;
	}
	r /= n;
	g /= n;
	b /= n;
	const top = Math.max(r, g, b);
	if (top < 1) {
		return null;
	}
	if (top < MIN_BRIGHTEST_CHANNEL) {
		const k = MIN_BRIGHTEST_CHANNEL / top;
		r *= k;
		g *= k;
		b *= k;
	}
	return `#${hex(r)}${hex(g)}${hex(b)}`;
}

/** Only these schemes are fetched. Anything else (data:, ftp:, a bare path) gives null. */
export function artKind(url) {
	if (typeof url !== 'string' || url.length > 2048) {
		return null;
	}
	if (/^file:\/\//i.test(url)) {
		return 'file';
	}
	if (/^https?:\/\//i.test(url)) {
		return 'http';
	}
	return null;
}

export class TintLoader {
	constructor() {
		this._cache = new Map();
		this._inflight = new Map();
		this._requests = new Set();
		this._cuts = new Set();
		this._session = null;
		this._soupLoading = null;
		this._Soup = null;
		this._alive = true;
	}

	/** Cached tint: a string, null (computed, no colour) or undefined (never computed). */
	peek(url) {
		return this._cache.get(url);
	}

	/** Resolves to '#rrggbb' or null. Never rejects. */
	load(url) {
		const kind = artKind(url);
		if (!kind || !this._alive) {
			return Promise.resolve(null);
		}
		if (this._cache.has(url)) {
			return Promise.resolve(this._cache.get(url));
		}
		const running = this._inflight.get(url);
		if (running) {
			return running;
		}
		const p = (kind === 'file' ? this._fromFile(url) : this._fromHttp(url))
			.catch(() => null)
			.then(tint => {
				this._inflight.delete(url);
				if (this._alive) {
					this._remember(url, tint);
				}
				return this._alive ? tint : null;
			});
		this._inflight.set(url, p);
		return p;
	}

	destroy() {
		this._alive = false;
		for (const c of this._requests) {
			try {
				c.cancel();
			} catch {
				// ignore
			}
		}
		this._requests.clear();
		for (const id of [...this._cuts]) {
			this._dropCut(id);
		}
		try {
			this._session?.abort();
		} catch {
			// ignore
		}
		this._session = null;
		this._cache.clear();
		this._inflight.clear();
	}

	_remember(url, tint) {
		this._cache.set(url, tint);
		if (this._cache.size > CACHE_MAX) {
			this._cache.delete(this._cache.keys().next().value);
		}
	}

	_cancellable() {
		const c = new Gio.Cancellable();
		this._requests.add(c);
		return c;
	}

	_dropCut(id) {
		if (this._cuts.delete(id)) {
			GLib.source_remove(id);
		}
	}

	_release(c) {
		this._requests.delete(c);
	}

	/** Cancels c after REQUEST_TIMEOUT_MS; returns the timer id (drop it with _dropCut). */
	_cutAfterTimeout(c) {
		const cut = GLib.timeout_add(GLib.PRIORITY_DEFAULT, REQUEST_TIMEOUT_MS, () => {
			this._cuts.delete(cut);
			c.cancel();
			return GLib.SOURCE_REMOVE;
		});
		this._cuts.add(cut);
		return cut;
	}

	async _fromFile(url) {
		const c = this._cancellable();
		const cut = this._cutAfterTimeout(c);
		try {
			const file = Gio.File.new_for_uri(url);
			const info = await new Promise((resolve, reject) => {
				file.query_info_async('standard::type,standard::size', Gio.FileQueryInfoFlags.NONE,
					GLib.PRIORITY_DEFAULT, c, (f, res) => {
						try {
							resolve(f.query_info_finish(res));
						} catch (error) {
							reject(error);
						}
					});
			});
			if (info.get_file_type() !== Gio.FileType.REGULAR || info.get_size() > MAX_DOWNLOAD_BYTES) {
				return null;
			}
			const stream = await new Promise((resolve, reject) => {
				file.read_async(GLib.PRIORITY_DEFAULT, c, (f, res) => {
					try {
						resolve(f.read_finish(res));
					} catch (error) {
						reject(error);
					}
				});
			});
			return await this._decodeCapped(stream, c);
		} finally {
			this._dropCut(cut);
			this._release(c);
		}
	}

	async _fromHttp(url) {
		const Soup = await this._loadSoup();
		if (!Soup || !this._alive) {
			return null;
		}
		const c = this._cancellable();
		// A stalled download is cut after 8 s, whatever the server does.
		const cut = this._cutAfterTimeout(c);
		try {
			if (!this._session) {
				this._session = new Soup.Session({timeout: 8, idle_timeout: 8});
			}
			const msg = Soup.Message.new('GET', url);
			if (!msg) {
				return null;
			}
			const stream = await new Promise((resolve, reject) => {
				this._session.send_async(msg, GLib.PRIORITY_DEFAULT, c, (s, res) => {
					try {
						resolve(s.send_finish(res));
					} catch (error) {
						reject(error);
					}
				});
			});
			if (msg.get_status() !== 200) {
				this._closeStream(stream);
				return null;
			}
			const length = msg.get_response_headers().get_content_length();
			if (length > MAX_DOWNLOAD_BYTES) {
				this._closeStream(stream);
				return null;
			}
			return await this._decodeCapped(stream, c);
		} finally {
			this._dropCut(cut);
			this._release(c);
		}
	}

	/**
	 * Reads at most MAX_DOWNLOAD_BYTES of `stream` into a memory stream (null when there is more), closes `stream`, then
	 * decodes the memory copy. A missing or lying Content-Length cannot make the shell read more than the cap.
	 */
	async _decodeCapped(stream, c) {
		let mem = null;
		try {
			mem = Gio.MemoryInputStream.new();
			let total = 0;
			for (;;) {
				const bytes = await new Promise((resolve, reject) => {
					stream.read_bytes_async(CHUNK_BYTES, GLib.PRIORITY_DEFAULT, c, (s, res) => {
						try {
							resolve(s.read_bytes_finish(res));
						} catch (error) {
							reject(error);
						}
					});
				});
				const n = bytes ? bytes.get_size() : 0;
				if (n === 0) {
					break;
				}
				total += n;
				if (total > MAX_DOWNLOAD_BYTES || !this._alive) {
					return null;
				}
				mem.add_bytes(bytes);
			}
		} finally {
			this._closeStream(stream);
		}
		return await this._decode(mem, c);
	}

	_closeStream(stream) {
		try {
			stream.close_async(GLib.PRIORITY_DEFAULT, null, (s, res) => {
				try {
					s.close_finish(res);
				} catch {
					// ignore
				}
			});
		} catch {
			// ignore
		}
	}

	// One import shared by every caller: concurrent first loads must not see a half-finished attempt as "no Soup".
	_loadSoup() {
		this._soupLoading ??= import('gi://Soup?version=3.0')
			.then(mod => (this._Soup = mod.default ?? mod))
			.catch(() => (this._Soup = null));
		return this._soupLoading;
	}

	async _decode(stream, c) {
		try {
			const pixbuf = await new Promise((resolve, reject) => {
				GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, SAMPLE, SAMPLE, true, c, (_o, res) => {
					try {
						resolve(GdkPixbuf.Pixbuf.new_from_stream_finish(res));
					} catch (error) {
						reject(error);
					}
				});
			});
			if (!pixbuf) {
				return null;
			}
			return averageTint(pixbuf.get_pixels(), pixbuf.get_width(), pixbuf.get_height(), pixbuf.get_rowstride(),
				pixbuf.get_n_channels(), pixbuf.get_has_alpha());
		} finally {
			this._closeStream(stream);
		}
	}
}
