// A fake VIEWS index for the core tests.
import St from '../fakes/gi-St.mjs';
export const built = [];
export function createView(kind, ctx) {
	if (kind === 'none') {
		return null;
	}
	const actor = new St.Widget({style_class: `fake-view-${kind}`});
	const v = {kind, ctx, actor, data: null, destroyed: false,
		preferredSize: () => null, update(d) { this.data = d; }, setVisibleProgress() {}, destroy() { this.destroyed = true; actor.destroy(); }};
	if (kind === 'timer') {
		v.ticks = [];
		v.tick = now => v.ticks.push(now);
	}
	built.push(v);
	return v;
}
