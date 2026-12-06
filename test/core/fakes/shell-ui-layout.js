// Fake ui/layout.js: PressureBarrier with the real one's shape (addBarrier connects 'hit' / 'left', emits 'trigger'
// once the pushed distance across the barrier reaches the threshold). Test: emit 'hit' with {dx, dy, time}.
import {Emitter} from './world.mjs';

export class PressureBarrier extends Emitter {
	constructor(threshold, timeout, actionMode) {
		super();
		this._threshold = threshold;
		this._timeout = timeout;
		this._actionMode = actionMode;
		this._barriers = [];
		this._pressure = 0;
		this._isTriggered = false;
	}
	addBarrier(barrier) {
		barrier._pressureHitId = barrier.connect('hit', (b, e) => this._onHit(e));
		barrier._pressureLeftId = barrier.connect('left', () => {
			this._pressure = 0;
			this._isTriggered = false;
		});
		this._barriers.push(barrier);
	}
	removeBarrier(barrier) {
		barrier.disconnect(barrier._pressureHitId);
		barrier.disconnect(barrier._pressureLeftId);
		this._barriers.splice(this._barriers.indexOf(barrier), 1);
	}
	destroy() {
		for (const b of this._barriers) {
			b.disconnect(b._pressureHitId);
			b.disconnect(b._pressureLeftId);
		}
		this._barriers = [];
	}
	_onHit(event) {
		if (this._isTriggered) {
			return;
		}
		this._pressure += Math.abs(event.dy ?? 0);
		if (this._pressure >= this._threshold) {
			this._isTriggered = true;
			this._pressure = 0;
			this.emit('trigger');
		}
	}
}
