import {FakeActor} from './world.mjs';
// A recording cairo context: the path commands of the last repaint can be inspected.
class FakeCairo {
	constructor(log) { this.ops = log; }
	setOperator(o) { this.ops.push(['op', o]); }
	paint() { this.ops.push(['paint']); }
	moveTo(x, y) { this.ops.push(['M', x, y]); }
	lineTo(x, y) { this.ops.push(['L', x, y]); }
	curveTo(...a) { this.ops.push(['C', ...a]); }
	arc(...a) { this.ops.push(['A', ...a]); }
	closePath() { this.ops.push(['Z']); }
	setSourceRGBA(...a) { this.ops.push(['rgba', ...a]); }
	fill() { this.ops.push(['fill']); }
	$dispose() { this.disposed = true; }
}
class Widget extends FakeActor {}
class DrawingArea extends Widget {
	get_context() { this.lastOps = []; this.lastCr = new FakeCairo(this.lastOps); return this.lastCr; }
	get_surface_size() { return [Math.round(this.width), Math.round(this.height)]; }
	// Run the repaint handlers like the shell would.
	paintNow() { this.emit('repaint'); return this.lastOps; }
}
class Label extends Widget {
	constructor(props = {}) { super(props); this.clutter_text = {}; }
}
class Bin extends Widget { set_child(c) { if (this.child) { this.remove_child(this.child); } this.child = c; if (c) { this.add_child(c); } } }
class Button extends Bin {}
class Icon extends Widget {}
class BoxLayout extends Widget {}
const themeContext = {scale_factor: 1};
const ThemeContext = {get_for_stage: () => themeContext, _ctx: themeContext};
export default {ThemeContext, Widget, DrawingArea, Label, Bin, Button, Icon, BoxLayout, Align: {START: 0, MIDDLE: 1, END: 2}};
