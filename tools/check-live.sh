#!/usr/bin/env bash
# Read-only snapshot of the LIVE session's extension state, for before/after comparisons around any test or
# install step. Uses only `gsettings get` and a file check; changes nothing.
#   tools/check-live.sh > before.txt; ...; tools/check-live.sh | diff before.txt - && echo unchanged
set -u
echo "enabled-extensions: $(gsettings get org.gnome.shell enabled-extensions 2>&1)"
echo "disabled-extensions: $(gsettings get org.gnome.shell disabled-extensions 2>&1)"
echo "disable-user-extensions: $(gsettings get org.gnome.shell disable-user-extensions 2>&1)"
marker="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/gnome-shell-disable-extensions"
if [ -e "$marker" ]; then
	echo "crash-guard marker: PRESENT ($marker)"
else
	echo "crash-guard marker: absent"
fi
