// Maps the shell's gi://, cairo and resource:/// imports onto small fakes so core code runs in plain node.
// Unmapped resource:/// modules resolve to a missing file, so code that imports them fails to load
// (that is how the extension sees a broken or missing source).
const here = new URL('./', import.meta.url);
export async function resolve(specifier, context, next) {
	if (specifier.startsWith('gi://')) {
		const name = specifier.slice(5).split('?')[0];
		return {url: new URL(`gi-${name}.mjs`, here).href, shortCircuit: true};
	}
	if (specifier === 'cairo') {
		return {url: new URL('cairo.mjs', here).href, shortCircuit: true};
	}
	if (specifier.startsWith('resource:///org/gnome/shell/')) {
		const name = specifier.slice('resource:///org/gnome/shell/'.length).replace(/\//g, '-');
		return {url: new URL(`shell-${name}`, here).href, shortCircuit: true};
	}
	return next(specifier, context);
}
