// Writes the island's glyph files (extension/views/icons/*.svg) from icon-defs.mjs. Run: node test/views/gen-icons.mjs
import fs from 'node:fs';
import path from 'node:path';
import {ICONS} from './icon-defs.mjs';

const dir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../extension/views/icons');
fs.mkdirSync(dir, {recursive: true});
for (const [name, text] of Object.entries(ICONS))
    fs.writeFileSync(path.join(dir, `${name}.svg`), text);
console.log(`wrote ${Object.keys(ICONS).length} icons to ${dir}`);
