import {world, Emitter} from './world.mjs';

const ALLOWED = new Set(['style_class', 'layout_manager', 'x_expand', 'y_expand', 'x_align', 'y_align', 'reactive',
    'track_hover', 'can_focus', 'text', 'gicon', 'icon_size', 'icon_name', 'orientation', 'width', 'height']);

export class Widget extends Emitter {
    constructor(props = {}) {
        super();
        for (const k of Object.keys(props)) {
            if (!ALLOWED.has(k))
                throw new Error(`${this.constructor.name}: unknown construct property ${k}`);
        }
        this.children = [];
        this.parent = null;
        this.destroyed = false;
        this.visible = true;
        this.opacity = 255;
        this.x = 0;
        this.y = 0;
        this.width = 0;
        this.height = 0;
        this.scale_x = 1;
        this.scale_y = 1;
        this.reactive = false;
        this.margin_top = this.margin_right = this.margin_bottom = this.margin_left = 0;
        this.style = null;
        this.classes = new Set();
        this.repaints = 0;
        const {style_class: sc, ...rest} = props;
        Object.assign(this, rest);
        for (const c of String(sc ?? '').split(' ').filter(Boolean))
            this.classes.add(c);
        world.actors.add(this);
    }

    get style_class() { return [...this.classes].join(' '); }
    add_style_class_name(c) { this.classes.add(c); }
    remove_style_class_name(c) { this.classes.delete(c); }
    has_style_class_name(c) { return this.classes.has(c); }
    set_style(s) { this.style = s; }

    add_child(c) {
        if (c.parent)
            throw new Error('actor already has a parent');
        if (this.destroyed || c.destroyed)
            throw new Error('add_child on a destroyed actor');
        this.children.push(c);
        c.parent = this;
    }

    remove_child(c) {
        const i = this.children.indexOf(c);
        if (i === -1)
            throw new Error('not a child');
        this.children.splice(i, 1);
        c.parent = null;
    }

    get_parent() { return this.parent; }
    get_first_child() { return this.children[0] ?? null; }
    get_children() { return [...this.children]; }

    set_position(x, y) {
        if (!Number.isFinite(x) || !Number.isFinite(y))
            throw new Error(`bad position ${x},${y}`);
        this.x = x;
        this.y = y;
    }

    set_size(w, h) {
        if (!Number.isFinite(w) || !Number.isFinite(h) || w < 0 || h < 0)
            throw new Error(`bad size ${w}x${h}`);
        this.width = w;
        this.height = h;
    }

    set_width(w) { this.width = w; }
    set_height(h) { this.height = h; }
    set_scale(x, y) { this.scale_x = x; this.scale_y = y; }
    set_pivot_point(x, y) { this.pivot = [x, y]; }
    queue_repaint() { this.repaints++; }
    show() { this.visible = true; }
    hide() { this.visible = false; }
    transform_stage_point(x, y) { return [true, x - this.x, y - this.y]; }

    destroy() {
        if (this.destroyed)
            return;
        for (const c of [...this.children])
            c.destroy();
        this.parent?.remove_child(this);
        this.destroyed = true;
        this._dropHandlers();
        for (const t of [...world.timelines]) {
            if (t.actor === this) {
                // A timeline bound to a destroyed actor must have been stopped by its owner first.
                if (t._playing)
                    throw new Error('actor destroyed with a running timeline');
                world.timelines.delete(t);
            }
        }
        world.actors.delete(this);
    }
}

export class Label extends Widget {
    constructor(props = {}) {
        super(props);
        this.isLabel = true;
        this.text = props.text ?? '';
        this.textSets = 0;
        this.clutter_text = {ellipsize: 0, line_wrap: false, single_line_mode: false, use_markup: false};
    }

    set_text(t) {
        if (typeof t !== 'string')
            throw new Error('set_text needs a string');
        this.text = t;
        this.textSets++;
    }

    get_text() { return this.text; }
}

export class Bin extends Widget {
    set_child(c) {
        if (this.child)
            this.remove_child(this.child);
        this.child = c;
        if (c)
            this.add_child(c);
    }
}

export class Button extends Bin {
    click() { if (this.reactive !== false) this.emit('clicked', 1); }
}

export class Icon extends Widget {}
export class BoxLayout extends Widget {}

class FakeCairo {
    constructor(log) { this.ops = log; }
}
for (const m of ['setOperator', 'paint', 'save', 'restore', 'setLineWidth', 'setLineCap', 'setLineJoin', 'newSubPath', 'arc',
    'stroke', 'fill', 'fillPreserve', 'moveTo', 'lineTo', 'closePath', 'translate', 'scale', 'clip', 'resetClip',
    'rectangle', 'setSourceRGBA', 'setFillRule']) {
    FakeCairo.prototype[m] = function (...a) {
        for (const v of a) {
            if (typeof v === 'number' && !Number.isFinite(v))
                throw new Error(`cairo ${m}: non-finite argument`);
        }
        this.ops.push([m, ...a]);
    };
}
FakeCairo.prototype.$dispose = function () { this.disposed = true; };

export class DrawingArea extends Widget {
    get_context() {
        this.lastOps = [];
        this.lastCr = new FakeCairo(this.lastOps);
        return this.lastCr;
    }

    get_surface_size() { return [Math.round(this.width), Math.round(this.height)]; }

    paintNow() {
        this.emit('repaint');
        if (!this.lastCr?.disposed)
            throw new Error('cairo context not disposed');
        return this.lastOps;
    }
}

export default {Widget, Label, Bin, Button, Icon, BoxLayout, DrawingArea};
