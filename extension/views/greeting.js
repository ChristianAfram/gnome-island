// Login greeting 'hey Chris' (1 s drop-in, 240 x 56 pill). Not in the mock: set like the clock, white.

import Clutter from 'gi://Clutter';

import {BaseView, label, setText} from './common.js';
import {GREETING} from './metrics.js';
import {clean} from './model.js';

export class GreetingView extends BaseView {
    constructor(kind, ctx) {
        super(kind, ctx, 'island-greeting-view', {fixed: false});
        this._label = label('island-greeting', {x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this._root.add_child(this._label);
    }

    preferredSize() {
        return {w: GREETING.w, h: GREETING.h};
    }

    update(data) {
        super.update(data);
        setText(this._label, clean(data?.text, 32) || 'hey Chris');
    }
}
