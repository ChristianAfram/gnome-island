import Gio from './gi-Gio.mjs';
export class Extension {
	constructor() {
		this.path = '/ext';
		this.uuid = 'island@christianafram.github.io';
	}
	getSettings() {
		return new Gio.Settings({schema_id: 'org.gnome.shell.extensions.island'});
	}
}
