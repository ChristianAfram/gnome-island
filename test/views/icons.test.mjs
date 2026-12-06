// Glyph files: generated from icon-defs.mjs (ported from the mock), every name the views use exists.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {ICONS} from './icon-defs.mjs';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const iconDir = path.join(root, 'extension/views/icons');
const viewsDir = path.join(root, 'extension/views');

test('icon files match their definitions (run node test/views/gen-icons.mjs after a change)', () => {
    for (const [name, text] of Object.entries(ICONS))
        assert.equal(fs.readFileSync(path.join(iconDir, `${name}.svg`), 'utf8'), text, name);
    const files = fs.readdirSync(iconDir).filter(f => f.endsWith('.svg')).map(f => f.slice(0, -4)).sort();
    assert.deepEqual(files, Object.keys(ICONS).sort());
});

test('no currentColor, every icon has a 24 viewBox and a baked colour', () => {
    for (const [name, text] of Object.entries(ICONS)) {
        assert.ok(!text.includes('currentColor'), name);
        assert.ok(text.includes('viewBox="0 0 24 24"'), name);
        assert.match(text, /stroke="#[0-9a-f]{6}"/, name);
    }
});

test('every glyph name used by the views exists', () => {
    const used = new Set();
    for (const f of fs.readdirSync(viewsDir).filter(f => f.endsWith('.js'))) {
        const src = fs.readFileSync(path.join(viewsDir, f), 'utf8');
        for (const m of src.matchAll(/(?:glyph|roundButton|setGlyph)\([^)]*?'([a-z-]+)'/g))
            used.add(m[1]);
        for (const m of src.matchAll(/\['(?:bri|vol)', '([a-z-]+)'/g))
            used.add(m[1]);
    }
    // names built in code: '<name>-dark' for the slider glyphs, play/pause swaps, HUD glyphs, control-centre mk(name)
    for (const n of ['sun-dark', 'speaker-dark', 'speaker-muted', 'speaker-muted-dark', 'play', 'pause', 'play-orange',
        'pause-orange', 'sun', 'speaker', 'claude-orange', 'timer-orange', 'msg', 'plane', 'wifi', 'bt', 'moon', 'more'])
        used.add(n);
    const missing = [...used].filter(n => !ICONS[n] && !n.startsWith('island-'));
    assert.deepEqual(missing, []);
    assert.ok(used.size >= 20, String(used.size));
});
