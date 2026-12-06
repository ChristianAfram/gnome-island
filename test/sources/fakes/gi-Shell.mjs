import { world, Emitter } from './world.mjs';

class CameraMonitor extends Emitter {
	constructor() {
		super();
		this.cameras_in_use = false;
		world.cameraMonitor = this;
	}
}
const Shell = {
	CameraMonitor,
	AppSystem: { get_default: () => ({ lookup_app: id => world.apps.get(id) ?? null }) },
};
export default Shell;
