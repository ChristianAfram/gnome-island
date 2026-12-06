// Small async file helpers on Gio. Everything here is non-blocking.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

// make sure the async calls below return promises on this GJS
Gio._promisify(Gio.File.prototype, 'query_info_async', 'query_info_finish');
Gio._promisify(Gio.File.prototype, 'load_contents_async', 'load_contents_finish');
Gio._promisify(Gio.File.prototype, 'enumerate_children_async', 'enumerate_children_finish');
Gio._promisify(Gio.File.prototype, 'replace_contents_bytes_async', 'replace_contents_finish');
Gio._promisify(Gio.File.prototype, 'delete_async', 'delete_finish');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async', 'next_files_finish');
Gio._promisify(Gio.FileEnumerator.prototype, 'close_async', 'close_finish');

const decoder = new TextDecoder('utf-8');

/** Reads a small text file; null when it is missing, unreadable or larger than maxBytes. */
export async function readSmall(path, maxBytes = 64 * 1024) {
	const file = Gio.File.new_for_path(path);
	try {
		const info = await file.query_info_async('standard::size', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null);
		if (info.get_size() > maxBytes) {
			return null;
		}
		const [bytes] = await file.load_contents_async(null);
		return bytes.length > maxBytes ? null : decoder.decode(bytes);
	} catch {
		return null;
	}
}

/** Lists a folder: [{name, size, mtimeMs}] for regular files, [] on any failure. */
export async function listDir(path, attrs = 'standard::name,standard::size,standard::type,time::modified') {
	const out = [];
	try {
		const dir = Gio.File.new_for_path(path);
		const en = await dir.enumerate_children_async(attrs, Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, null);
		for (;;) {
			const batch = await en.next_files_async(64, GLib.PRIORITY_DEFAULT, null);
			if (batch.length === 0) {
				break;
			}
			for (const info of batch) {
				if (info.get_file_type() === Gio.FileType.REGULAR) {
					out.push({ name: info.get_name(), size: info.get_size(), mtimeMs: info.get_modification_date_time()?.to_unix() * 1000 || 0 });
				}
			}
		}
		await en.close_async(GLib.PRIORITY_DEFAULT, null);
	} catch {
		// folder missing or unreadable
	}
	return out;
}

/** Atomic write (temp file + rename done by GIO). Returns true on success. */
export async function writeAtomic(path, text) {
	try {
		const file = Gio.File.new_for_path(path);
		await file.replace_contents_bytes_async(new GLib.Bytes(new TextEncoder().encode(text)), null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
		return true;
	} catch (e) {
		console.error('[island-helper] write failed', path, e.message);
		return false;
	}
}

export function ensureDir(path) {
	GLib.mkdir_with_parents(path, 0o700);
}
