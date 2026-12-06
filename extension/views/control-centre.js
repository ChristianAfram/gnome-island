// Control centre: the expanded idle card (mock cc), 557 x 290, padding 30, grid 150 60 60 197 / 150 70, gap 10.
//   conn tile: 2 x 2 round buttons 56 (white .14, blue when on): airplane, wifi, bluetooth, do not disturb (mock);
//     when cc.airplane is missing or {available:false} the airplane slot goes and the fourth slot is the "more"
//     button (stock Quick Settings through cc.moreSettings).
//   two vertical sliders (brightness, volume): white fill from the bottom, glyph 24 at 16 from the bottom,
//     dark once the fill covers it; brightness hidden when null (volume then spans both columns).
//   calendar tile: month title (red, uppercase), weekday letters, days; today in a red 23 px circle.
//   power tile: lock, suspend, power off (36 round buttons). workspace tile: dots (current 24 wide) + label.
// Data {hour, minute, format, cc: {wifi:{available,on,ssid}, bt:{available,on}, dnd, volume, muted,
//   brightness, workspaces:{count, active}, airplane?}}.

import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import GLib from 'gi://GLib';

import {BaseView, animationsEnabled, binBox, drawingArea, easeTo, fadeSwap, fixedBox, glyph, label, place, roundButton, setGlyph,
    setText, textAt} from './common.js';
import {monthGrid} from './calendar-model.js';
import {drawSlider} from './draw.js';
import {CC, PRESS, ccAreas} from './metrics.js';
import {clamp} from './model.js';
import {LONG_PRESS_MS} from '../lib/geometry.js';

const SEND_MS = 50;      // at most one slider action per 50 ms while dragging
const HOLD_MS = 400;     // incoming state does not move a slider for this long after a local change
const MAX_WS_DOTS = 7;
const SLIDER_MS = 120;   // mock .vs .fill: transition height .12s linear (a change from outside slides)
const TOGGLE_MS = 250;   // mock .cbtn: transition background .25s (the colour itself is a CSS transition)

// Locale's first day of the week (0 = Sunday), as the stock calendar gets it.
function localeWeekStart() {
    try {
        const v = Shell.util_get_week_start?.();
        if (Number.isInteger(v) && v >= 0 && v <= 6)
            return v;
    } catch {
        // fall back to Monday
    }
    return 1;
}

function localeNames() {
    try {
        const mf = new Intl.DateTimeFormat(undefined, {month: 'long'});
        const wf = new Intl.DateTimeFormat(undefined, {weekday: 'narrow'});
        const months = [];
        for (let m = 0; m < 12; m++)
            months.push(mf.format(new Date(2026, m, 1)));
        const days = [];
        for (let d = 0; d < 7; d++)
            days.push(wf.format(new Date(2026, 0, 4 + d)));     // 4 Jan 2026 is a Sunday
        return {months, days};
    } catch {
        return {months: null, days: null};
    }
}

export class ControlCentreView extends BaseView {
    constructor(kind, ctx) {
        super(kind, ctx, 'island-cc', {fixed: true});
        this._cc = null;
        this._areas = ccAreas();
        this._values = {bri: 0, vol: 0};
        this._drawn = {bri: 0, vol: 0};       // what the fill shows now (slides to _values)
        this._slide = {bri: null, vol: null}; // {from, t0} while sliding
        this._hold = {bri: 0, vol: 0};
        this._lastSend = {bri: 0, vol: 0};
        this._calKey = null;
        this._wsCount = -1;
        this._names = localeNames();
        this._buildConn();
        this._buildSliders();
        this._buildCalendar();
        this._buildPower();
        this._buildWorkspaces();
        this._animate(ms => this._frame(ms));
    }

    _wantsAnimation() {
        return !!(this._slide.bri || this._slide.vol);
    }

    _frame(ms) {
        for (const key of Object.keys(this._slide)) {
            const sl = this._slide[key];
            if (!sl)
                continue;
            if (sl.t0 === null)
                sl.t0 = ms;
            const u = Math.min(1, (ms - sl.t0) / SLIDER_MS);
            this._drawn[key] = sl.from + (this._values[key] - sl.from) * u;
            if (u >= 1)
                this._slide[key] = null;
            this._sliders[key].draw.queue_repaint();
        }
        if (!this._wantsAnimation())
            this._syncAnimation();
    }

    setVisibleProgress(p) {
        super.setVisibleProgress(p);
        if (this._visible === 0 && this._wantsAnimation()) {
            for (const key of Object.keys(this._slide))
                this._jump(key);
            this._syncAnimation();
        }
    }

    _jump(key) {
        this._slide[key] = null;
        this._drawn[key] = this._values[key];
        this._sliders[key]?.draw.queue_repaint();
    }

    preferredSize() {
        return {w: CC.w, h: CC.h};
    }

    _tile(area, cls = '') {
        const t = fixedBox(`island-cc-tile ${cls}`.trim());
        place(t, area.x, area.y, area.w, area.h);
        this._root.add_child(t);
        return t;
    }

    // ---------------------------------------------------------------- connectivity

    _buildConn() {
        this._conn = this._tile(this._areas.conn, 'island-cc-conn');
        // iOS: long press on a connectivity tile opens its full menu (here: the stock Quick Settings).
        const mk = (name, action) => {
            let held = 0, longFired = false;
            const stop = () => { if (held) { GLib.Source.remove(held); held = 0; } };
            const b = roundButton('island-cc-btn', name, CC.conn.btn, CC.conn.icon, () => {
                if (!longFired)
                    this.run(action);
                longFired = false;
            }, PRESS.cbtn);
            b.connect('notify::pressed', () => {
                stop();
                if (b.pressed)
                    longFired = false;
                if (b.pressed && name !== 'more')
                    held = GLib.timeout_add(GLib.PRIORITY_DEFAULT, LONG_PRESS_MS, () => {
                        held = 0; longFired = true;
                        if (this._visible > 0)
                            this.run('cc.moreSettings');
                        return GLib.SOURCE_REMOVE;
                    });
            });
            b.connect('destroy', stop);
            this._conn.add_child(b);
            return b;
        };
        this._btn = {
            airplane: mk('plane', 'cc.airplaneToggle'),
            wifi: mk('wifi', 'cc.wifiToggle'),
            bt: mk('bt', 'cc.btToggle'),
            dnd: mk('moon', 'cc.dndToggle'),
            more: mk('more', 'cc.moreSettings'),
        };
        this._btn.more.add_style_class_name('island-cc-more');
        this._layoutConn(false);
    }

    _layoutConn(airplane) {
        const {btn, gap} = CC.conn;
        const o = (this._areas.conn.w - 2 * btn - gap) / 2;
        const slots = [[o, o], [o + btn + gap, o], [o, o + btn + gap], [o + btn + gap, o + btn + gap]];
        const order = airplane ? ['airplane', 'wifi', 'bt', 'dnd'] : ['wifi', 'bt', 'dnd', 'more'];
        for (const k of Object.keys(this._btn))
            this._btn[k].visible = false;
        order.forEach((k, i) => {
            this._btn[k].visible = true;
            place(this._btn[k], slots[i][0], slots[i][1]);
        });
        // With airplane present the conn tile is exactly the mock's (plane, wifi, bt, moon) and there is no
        // "more" button (the mock has none; the stock Quick Settings stay reachable from the overview's top bar).
        this._airplane = airplane;
    }

    _setToggle(key, state) {
        const b = this._btn[key];
        const on = !!state?.on;
        const available = state ? state.available !== false : false;
        if (on)
            b.add_style_class_name('island-on');
        else
            b.remove_style_class_name('island-on');
        b.reactive = available;
        const op = available ? 255 : 102;
        if (b.opacity !== op)
            easeTo(b, {opacity: op}, this._visible > 0 ? TOGGLE_MS : 0);
    }

    // ---------------------------------------------------------------- sliders

    _buildSliders() {
        this._sliders = {};
        for (const [key, glyphName, action] of [['bri', 'sun', 'cc.setBrightness'], ['vol', 'speaker', 'cc.setVolume']]) {
            const area = this._areas[key];
            const tile = fixedBox('island-cc-slider');
            place(tile, area.x, area.y, area.w, area.h);
            const draw = drawingArea('island-cc-slider-fill', area.w, area.h,
                (cr, w, h) => drawSlider(cr, w, h, this._drawn[key], CC.tileRadius));
            place(draw, 0, 0, area.w, area.h);
            tile.add_child(draw);
            const icon = glyph(glyphName, CC.slider.icon);
            icon._glyphName = glyphName;
            tile.add_child(icon);
            this._root.add_child(tile);
            const s = {key, tile, draw, icon, glyphName, action, dragging: false};
            this._sliders[key] = s;
            this._placeSlider(s, area);
            this._wireSlider(s);
        }
    }

    _placeSlider(s, area) {
        place(s.tile, area.x, area.y, area.w, area.h);
        place(s.draw, 0, 0, area.w, area.h);
        place(s.icon, (area.w - CC.slider.icon) / 2, area.h - CC.slider.iconBottom - CC.slider.icon,
            CC.slider.icon, CC.slider.icon);
        s.h = area.h;
    }

    _wireSlider(s) {
        s.tile.reactive = true;
        const fromEvent = event => {
            if (!event?.get_coords)
                return null;
            const [sx, sy] = event.get_coords();
            const [ok, , ly] = s.tile.transform_stage_point(sx, sy);
            return ok ? clamp(1 - ly / (s.tile.height || s.h), 0, 1) : null;
        };
        this._connect(s.tile, 'button-press-event', (_a, event) => {
            if (event?.get_button && event.get_button() !== 1)
                return Clutter.EVENT_PROPAGATE;
            s.dragging = true;
            const v = fromEvent(event);
            if (v !== null)
                this._setLocal(s, v, false);
            return Clutter.EVENT_STOP;
        });
        this._connect(s.tile, 'motion-event', (_a, event) => {
            if (!s.dragging)
                return Clutter.EVENT_PROPAGATE;
            const v = fromEvent(event);
            if (v !== null)
                this._setLocal(s, v, false);
            return Clutter.EVENT_STOP;
        });
        this._connect(s.tile, 'button-release-event', (_a, event) => {
            if (!s.dragging)
                return Clutter.EVENT_PROPAGATE;
            s.dragging = false;
            const v = fromEvent(event);
            this._setLocal(s, v ?? this._values[s.key], true);
            return Clutter.EVENT_STOP;
        });
        this._connect(s.tile, 'leave-event', () => {
            if (s.dragging) {
                s.dragging = false;
                this._setLocal(s, this._values[s.key], true);
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._connect(s.tile, 'scroll-event', (_a, event) => {
            const dir = event?.get_scroll_direction?.();
            const D = Clutter.ScrollDirection ?? {};
            let step = dir === D.UP ? 0.05 : dir === D.DOWN ? -0.05 : 0;
            if (dir === D.SMOOTH && event?.get_scroll_delta) {
                const [, dy] = event.get_scroll_delta();
                step = Number.isFinite(dy) ? clamp(-dy * 0.05, -0.1, 0.1) : 0;
            }
            if (step)
                this._setLocal(s, clamp(this._values[s.key] + step, 0, 1), true);
            return Clutter.EVENT_STOP;
        });
    }

    _setLocal(s, v, final) {
        this._values[s.key] = v;
        this._jump(s.key);     // the hand moves the fill directly
        const now = Date.now();
        this._hold[s.key] = now + HOLD_MS;
        this._paintSlider(s);
        if (final || now - this._lastSend[s.key] >= SEND_MS) {
            this._lastSend[s.key] = now;
            this.run(s.action, v);
        }
    }

    _paintSlider(s) {
        const v = this._values[s.key];
        let name = s.glyphName;
        if (s.key === 'vol' && (this._cc?.muted || v <= 0))
            name = 'speaker-muted';
        const lit = v * (s.h || CC.rows[0]) > CC.slider.litAt;
        const want = lit ? `${name}-dark` : name;
        // The glyph changing colour (white / dark under the fill, mock color .2s): out and back in, no cut.
        if (want !== s.want) {
            const first = s.want === undefined;
            s.want = want;
            const apply = () => setGlyph(s.icon, s.want);
            if (first)
                apply();
            else
                fadeSwap([s.icon], apply, {visible: this._visible > 0, alive: () => this.alive});
        }
        s.draw.queue_repaint();
    }

    get sliderValues() {
        return {...this._values};
    }

    // ---------------------------------------------------------------- calendar

    _buildCalendar() {
        this._cal = this._tile(this._areas.cal, 'island-cc-cal');
        this._calCells = [];
    }

    _renderCalendar(now = new Date()) {
        const weekStart = localeWeekStart();
        const key = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}-${weekStart}`;
        if (key === this._calKey)
            return;
        this._calKey = key;
        for (const a of this._calCells)
            a.destroy();
        this._calCells = [];
        const g = monthGrid({year: now.getFullYear(), month: now.getMonth(), today: now.getDate(), weekStart,
            monthNames: this._names.months, weekdayLetters: this._names.days});
        this._grid = g;
        const {padX, headH, headPadL, headGap, wdH, dayH, today} = CC.cal;
        const area = this._areas.cal;
        const innerW = area.w - 2 * padX;
        const cw = innerW / 7;
        const blockH = headH + headGap + wdH + g.rows * dayH;
        const top = (area.h - blockH) / 2;
        const add = a => {
            this._cal.add_child(a);
            this._calCells.push(a);
            return a;
        };
        const head = add(textAt(label('island-cal-head'), padX + headPadL, top, innerW - headPadL, headH, 12.5));
        setText(head, g.title.toLocaleUpperCase());
        const cell = (col, y, h, cls, text) => {
            const box = binBox('island-cal-cell');
            const x0 = Math.round(padX + col * cw);
            const x1 = Math.round(padX + (col + 1) * cw);
            place(box, x0, y, x1 - x0, h);
            const l = label(cls, {x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
            l.set_text(text);
            box.add_child(l);
            return add(box);
        };
        g.weekdays.forEach((d, i) => cell(i, top + headH + headGap, wdH, 'island-cal-wd', d));
        const daysTop = top + headH + headGap + wdH;
        for (const c of g.cells) {
            if (!c.day)
                continue;
            const y = daysTop + c.row * dayH;
            if (c.today) {
                const box = cell(c.col, y, dayH, 'island-cal-day island-cal-today-label', String(c.day));
                const l = box.get_first_child();
                box.remove_child(l);
                const circle = binBox('island-cal-today', {x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
                circle.set_size(today, today);
                circle.add_child(l);
                box.add_child(circle);
                this._todayCell = box;
            } else {
                cell(c.col, y, dayH, `island-cal-day${c.weekend ? ' island-cal-weekend' : ''}`, String(c.day));
            }
        }
    }

    get calendar() {
        return this._grid;
    }

    // ---------------------------------------------------------------- power + workspaces

    _buildPower() {
        const tile = this._tile(this._areas.power, 'island-cc-power');
        const {btn, gap, icon} = CC.power;
        const x0 = (this._areas.power.w - 3 * btn - 2 * gap) / 2;
        const y = (this._areas.power.h - btn) / 2;
        [['lock', 'cc.lock'], ['suspend', 'cc.suspend'], ['power', 'cc.powerOff']].forEach(([name, action], i) => {
            const b = roundButton('island-cc-round', name, btn, icon, () => this.run(action), PRESS.rbtn);
            place(b, x0 + i * (btn + gap), y);
            tile.add_child(b);
        });
    }

    _buildWorkspaces() {
        this._ws = this._tile(this._areas.ws, 'island-cc-ws');
        const {rowH, rowGap, labelH} = CC.ws;
        const top = (this._areas.ws.h - rowH - rowGap - labelH) / 2;
        this._wsRow = new St.BoxLayout({style_class: 'island-ws-row'});
        this._wsRowTop = top;
        this._ws.add_child(this._wsRow);
        this._wsLabel = textAt(label('island-ws-label', {x_align: Clutter.ActorAlign.CENTER}), 0, top + rowH + rowGap,
            this._areas.ws.w, labelH, 12.5);
        this._ws.add_child(this._wsLabel);
        this._wsDots = [];
    }

    _renderWorkspaces(ws) {
        const count = clamp(Number.isInteger(ws?.count) ? ws.count : 1, 1, MAX_WS_DOTS);
        const active = clamp(Number.isInteger(ws?.active) ? ws.active : 0, 0, Math.max(0, (ws?.count ?? 1) - 1));
        const {dot, cur, gap, rowH} = CC.ws;
        if (count !== this._wsCount) {
            this._wsCount = count;
            const dead = new Set(this._wsDots);
            this._signals = this._signals.filter(([obj]) => !dead.has(obj));
            for (const d of this._wsDots)
                d.destroy();
            this._wsDots = [];
            for (let i = 0; i < count; i++) {
                const d = new St.Widget({style_class: 'island-ws-dot', y_align: Clutter.ActorAlign.CENTER});
                d.set_size(dot, dot);
                this._onClick(d, () => this.run('cc.workspace', i));
                this._wsRow.add_child(d);
                this._wsDots.push(d);
            }
        }
        this._wsDots.forEach((d, i) => {
            const isCur = i === Math.min(active, count - 1);
            const w = isCur ? cur : dot;
            if (isCur)
                d.add_style_class_name('island-ws-cur');
            else
                d.remove_style_class_name('island-ws-cur');
            if (typeof d.ease === 'function' && this._visible > 0)
                d.ease({width: w, duration: 400, mode: Clutter.AnimationMode.EASE_OUT_QUINT});
            else
                d.set_width(w);
        });
        const rowW = (count - 1) * (dot + gap) + cur;
        place(this._wsRow, (this._areas.ws.w - rowW) / 2, this._wsRowTop, rowW, rowH);
        const wsText = `Workspace ${active + 1}`;
        if (wsText !== this._wsWant) {
            const first = this._wsWant === undefined;
            this._wsWant = wsText;
            const apply = () => setText(this._wsLabel, this._wsWant);
            if (first)
                apply();
            else
                fadeSwap([this._wsLabel], apply, {visible: this._visible > 0, alive: () => this.alive});
        }
    }

    // ---------------------------------------------------------------- data

    update(data) {
        super.update(data);
        const cc = data?.cc ?? null;
        this._cc = cc;
        const airplane = !!cc?.airplane && cc.airplane.available !== false;
        if (airplane !== this._airplane)
            this._layoutConn(airplane);
        this._setToggle('wifi', cc?.wifi);
        this._setToggle('bt', cc?.bt);
        this._setToggle('dnd', cc ? {available: true, on: !!cc.dnd} : null);
        if (airplane)
            this._setToggle('airplane', cc.airplane);

        // Sliders: brightness hidden when null; volume then spans both slider columns.
        const hasBri = typeof cc?.brightness === 'number';
        this._sliders.bri.tile.visible = hasBri;
        const volArea = hasBri ? this._areas.vol
            : {...this._areas.bri, w: this._areas.bri.w + CC.gap + this._areas.vol.w};
        this._placeSlider(this._sliders.vol, volArea);
        const now = Date.now();
        for (const [key, v] of [['bri', cc?.brightness], ['vol', cc?.volume]]) {
            const s = this._sliders[key];
            if (!s.dragging && now >= this._hold[key] && typeof v === 'number' && Number.isFinite(v)) {
                const nv = clamp(v, 0, 1);
                if (nv !== this._values[key]) {
                    this._values[key] = nv;
                    // a change from outside (keys, another app) slides the fill like the mock's .12s transition
                    if (this._visible > 0 && animationsEnabled() && this._clock) {
                        this._slide[key] = {from: this._drawn[key], t0: null};
                        this._syncAnimation();
                    } else {
                        this._jump(key);
                    }
                }
            }
            this._paintSlider(s);
        }
        this._sliders.vol.tile.reactive = typeof cc?.volume === 'number';

        this._renderCalendar(new Date());
        this._renderWorkspaces(cc?.workspaces);
    }

    tick(_nowMs) {
        this._renderCalendar(new Date());
    }
}
