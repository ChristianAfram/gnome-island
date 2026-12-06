import { world, defer, GError } from './world.mjs';

const NM = {
	DBUS_PATH: '/org/freedesktop/NetworkManager',
	DBUS_INTERFACE: 'org.freedesktop.NetworkManager',
	DeviceType: { ETHERNET: 1, WIFI: 2 },
	utils_ssid_to_utf8: data => new TextDecoder().decode(data),
	Client: {
		new_async(cancellable, cb) {
			defer(() => cb(null, { _client: world.nmClient, _cancellable: cancellable }));
		},
		new_finish(res) {
			if (!res._client) {
				throw new GError('NM not running');
			}
			return res._client;
		},
	},
};
export default NM;
