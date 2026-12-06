import fs from 'node:fs';

class File {
    constructor(path) { this.path = path; }
    static new_for_uri(uri) { return new File(new URL(uri).pathname); }
    static new_for_path(p) { return new File(p); }
    get_parent() { return new File(this.path.replace(/\/[^/]*$/, '')); }
    get_child(name) { return new File(`${this.path}/${name}`); }
    get_path() { return this.path; }
    query_exists() { return fs.existsSync(this.path); }
}

class FileIcon {
    constructor({file}) { this.file = file; }
    to_string() { return this.file.get_path(); }
}

export default {File, FileIcon, ThemedIcon: class { constructor({name}) { this.name = name; } }};
