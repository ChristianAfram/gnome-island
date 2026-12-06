#!/bin/sh
# After login: is GNOME Island running on this desktop? Read-only.
u=island@christianafram.github.io
echo "== extension"; gnome-extensions info "$u" | grep -E 'State|Version' || echo "not found"
echo "== helper";    systemctl --user is-active island-helper.service; ps -o rss=,cmd= -C island-helper
echo "== view";      gdbus call --session -d dev.island.Helper -o /dev/island/Helper -m dev.island.Helper.GetView 2>&1 | cut -c1-200
echo "== shell log since login (island lines and JS errors)"
journalctl --user -b -o cat _COMM=gnome-shell 2>/dev/null | grep -iE '\[island\]|island@|JS ERROR' | tail -20
echo "== other extensions"; gsettings get org.gnome.shell disable-user-extensions
