// View half of the source <-> view cross-check (table: test/contract-table.mjs). Every view, in every mode CORE asks
// for, gets the table's sample (after CORE's validator) through a recording proxy, renders, ticks and lays out; it
// may read only fields the table lists for its kind (a field no source emits is a mismatch). Every action name in the
// views' code must be in the table's action list (the source half checks each one is registered).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {resetWorld, world} from './fakes/world.mjs';
import {createView, VIEW_KINDS} from '../../extension/views/index.js';
import {validateActivity} from '../../extension/lib/view-model.js';
import {SHAPES, ACTIONS, allowedPaths} from '../contract-table.mjs';

// Modes CORE asks for per kind (docs/CONTRACT.md "Core wiring (as built)").
const ACT = ['compact', 'bubble', 'expanded'];
const MODES = {
    idle: ['compact'], clock: ['compact'], greeting: ['drop'], 'control-centre': ['expanded'],
    notification: ['drop'], 'usage-alert': ['drop'], 'timer-done': ['drop'], privacy: ['overlay'],
    hud: ACT, music: ACT, claude: ACT, timer: ACT, download: ACT, charging: ACT, 'claude-needs': [...ACT, 'drop'],
};
const IGNORED = new Set(['then', 'toJSON', 'constructor', 'valueOf', 'toString', 'length']);
const plain = v => v !== null && typeof v === 'object' && (Object.getPrototypeOf(v) === Object.prototype);

// Proxy that records every property path read (nested plain objects too; gicon / ref objects pass through untouched).
function recording(obj, reads, prefix = '') {
    return new Proxy(obj, {
        get(target, prop, recv) {
            const v = Reflect.get(target, prop, recv);
            if (typeof prop === 'symbol' || IGNORED.has(prop))
                return v;
            const p = prefix ? `${prefix}.${prop}` : prop;
            reads.add(p);
            return plain(v) ? recording(v, reads, p) : v;
        },
        has(target, prop) {
            if (typeof prop === 'string')
                reads.add(prefix ? `${prefix}.${prop}` : prop);
            return Reflect.has(target, prop);
        },
    });
}

// What CORE hands each view kind: the validated activity, or CORE's own data.
function dataFor(kind) {
    const s = SHAPES[kind];
    assert.ok(s, `${kind}: in the contract table`);
    if (s.from === 'core')
        return structuredClone(s.sample);
    const v = validateActivity(kind, s.sample);
    assert.ok(v, `${kind}: the table sample passes CORE's validator`);
    return v;
}

test('every view kind is covered by the table and by a mode', () => {
    for (const kind of VIEW_KINDS) {
        assert.ok(SHAPES[kind], `${kind} has a row in test/contract-table.mjs`);
        assert.ok(MODES[kind], `${kind} has its modes listed`);
    }
});

test('views read only fields that the sources (or CORE) really provide, with the table\'s names', () => {
    const bad = [];
    for (const kind of VIEW_KINDS) {
        const allowed = allowedPaths(kind);
        for (const mode of MODES[kind]) {
            resetWorld();
            const reads = new Set();
            const v = createView(kind, {settings: null, actions: {run() {}}, mode});
            const data = recording(dataFor(kind), reads);
            v.update(data);
            v.tick?.(SHAPES[kind].sample.sinceMs ?? 1_800_000_000_000);
            v.preferredSize?.(mode);
            v.setVisibleProgress?.(1);
            v.update(data);
            for (const p of reads) {
                if (!allowed.has(p))
                    bad.push(`${kind}/${mode} reads "${p}"`);
            }
            v.destroy();
        }
    }
    assert.deepEqual(bad, [], 'fields read by a view that no source emits');
    assert.equal(world.actors.size, 0);
});

test('a recording proxy catches a field no source emits (self-test of the checker)', () => {
    const reads = new Set();
    const d = recording({a: 1, cc: {wifi: {on: true}}}, reads);
    void d.a;
    void d.missing;
    void d.cc.wifi.on;
    assert.deepEqual([...reads].sort(), ['a', 'cc', 'cc.wifi', 'cc.wifi.on', 'missing']);
    assert.ok(!allowedPaths('notification').has('sinceMs'), 'notifications carry no sinceMs');
    assert.ok(allowedPaths('control-centre').has('cc.airplane.on'));
    assert.ok(allowedPaths('cc').has('airplane.available'));
});

test('every action name in the views is in the table (and so registered)', () => {
    const dir = new URL('../../extension/views/', import.meta.url).pathname;
    const used = new Set();
    for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.js'))) {
        const src = fs.readFileSync(path.join(dir, f), 'utf8');
        for (const m of src.matchAll(/'((?:media|notification|claude|timer|cc|island)\.[a-zA-Z]+)'/g))
            used.add(m[1]);
    }
    assert.ok(used.size >= 15, `found ${used.size} action names`);
    const unknown = [...used].filter(n => !ACTIONS.includes(n));
    assert.deepEqual(unknown, [], 'action names the views call that nothing registers');
});
