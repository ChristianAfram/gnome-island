import { world, Emitter } from './world.mjs';

export class FakeStream extends Emitter {
	constructor(props = {}) {
		super();
		Object.assign(this, { volume: 0, is_muted: false, state: 2, app: '' }, props);
		this.pushed = 0;
	}
	set_volume(v) { const ch = v !== this.volume; this.volume = v; return ch; }
	push_volume() { this.pushed++; }
	change_is_muted(m) { this.is_muted = m; this.emit('notify::is-muted'); }
	get_application_id() { return this.app; }
}

export class FakeMixer extends Emitter {
	constructor() {
		super();
		this.state = 2; // READY
		this.sink = new FakeStream({ volume: 32768 });
		this.source = new FakeStream({ volume: 40000 });
		this.sources = [];
		this.outputs = [];
	}
	get_state() { return this.state; }
	get_default_sink() { return this.sink; }
	get_default_source() { return this.source; }
	get_sources() { return this.sources; }
	get_source_outputs() { return this.outputs; }
	get_vol_max_norm() { return 65536; }
}

export function getMixerControl() {
	if (!world.mixer) {
		world.mixer = new FakeMixer();
	}
	return world.mixer;
}
