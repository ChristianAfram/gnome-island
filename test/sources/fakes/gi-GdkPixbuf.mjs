import { world, defer, GError } from './world.mjs';

const Pixbuf = {
	new_from_stream_at_scale_async(stream, _w, _h, _keep, cancellable, cb) {
		defer(() => cb(null, { stream, cancellable }));
	},
	new_from_stream_finish(res) {
		if (res.cancellable?.cancelled) {
			throw new GError('Operation was cancelled', 19);
		}
		const spec = res.stream.pixbuf;
		if (!spec) {
			throw new GError('Unrecognized image file format');
		}
		return {
			get_pixels: () => spec.pixels, get_width: () => spec.width, get_height: () => spec.height,
			get_rowstride: () => spec.rowstride ?? spec.width * spec.channels, get_n_channels: () => spec.channels,
			get_has_alpha: () => spec.channels === 4,
		};
	},
};
export default { Pixbuf };
