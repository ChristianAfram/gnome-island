// gjs: every glyph file renders through librsvg (GdkPixbuf) at the sizes the views use, with ink in it.
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import System from 'system';

const dir = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_parent()
    .get_child('extension').get_child('views').get_child('icons');
const en = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
let n = 0;
const bad = [];
for (let info = en.next_file(null); info; info = en.next_file(null)) {
    const name = info.get_name();
    if (!name.endsWith('.svg'))
        continue;
    for (const size of [18, 26, 36]) {
        const pb = GdkPixbuf.Pixbuf.new_from_file_at_size(dir.get_child(name).get_path(), size, size);
        const px = pb.get_pixels();
        let ink = 0;
        for (let i = 3; i < px.length; i += 4)
            ink += px[i] > 0 ? 1 : 0;
        if (pb.get_width() !== size || ink < 4)
            bad.push(`${name}@${size}`);
    }
    n++;
}
if (bad.length || n < 20) {
    printerr(`icons failed: ${bad.join(', ')} (n=${n})`);
    System.exit(1);
}
print(`ok ${n} icons render`);
