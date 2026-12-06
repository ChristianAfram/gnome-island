import {register} from 'node:module';
register('./hooks.mjs', import.meta.url);
// The shell's `global` object.
const {fakeGlobal} = await import('./world.mjs');
globalThis.global = fakeGlobal;
