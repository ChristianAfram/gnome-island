// Maps the shell's gi:// and resource:/// imports onto small fakes so the sources run in plain node.
//   gi://Gio, gi://Soup?version=3.0           -> fakes/gi-Gio.mjs, fakes/gi-Soup.mjs
//   resource:///org/gnome/shell/ui/main.js     -> fakes/shell-ui-main.js
//   resource:///org/gnome/shell/ui/status/volume.js -> fakes/shell-ui-status-volume.js
const here = new URL('./', import.meta.url);
export async function resolve(specifier, context, next) {
	if (specifier.startsWith('gi://')) {
		const name = specifier.slice(5).split('?')[0];
		return { url: new URL(`gi-${name}.mjs`, here).href, shortCircuit: true };
	}
	if (specifier.startsWith('resource:///org/gnome/shell/')) {
		const name = specifier.slice('resource:///org/gnome/shell/'.length).replace(/\//g, '-');
		return { url: new URL(`shell-${name}`, here).href, shortCircuit: true };
	}
	return next(specifier, context);
}
