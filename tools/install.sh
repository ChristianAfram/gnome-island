#!/usr/bin/env bash
# Stage 1 install ONLY: copy extension/ to the extensions folder and compile its schema.
# It enables nothing, touches no dconf/gsettings key and does not talk to the running shell.
# Enabling is a separate step with the owner present (see docs/CONTRACT.md and the skill
# gnome-shell-extension-safely): one logout/login, rollback `gnome-extensions disable <uuid>`.
#
# Env overrides (tests use them; never point tests at the real folder):
#   ISLAND_INSTALL_DIR  target folder   (default ~/.local/share/gnome-shell/extensions/island@christianafram.github.io)
#   ISLAND_BACKUP_DIR   where an existing install is copied first, OUTSIDE the extensions folder so the shell
#                       does not scan stale copies (default ~/.local/share/island-backups)
set -euo pipefail

UUID='island@christianafram.github.io'
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
src="$here/extension"
dest="${ISLAND_INSTALL_DIR:-$HOME/.local/share/gnome-shell/extensions/$UUID}"
backups="${ISLAND_BACKUP_DIR:-$HOME/.local/share/island-backups}"

[ -f "$src/metadata.json" ] || { echo "install: $src/metadata.json missing" >&2; exit 1; }
grep -q "\"uuid\": *\"$UUID\"" "$src/metadata.json" || { echo "install: uuid in metadata.json is not $UUID" >&2; exit 1; }
command -v glib-compile-schemas >/dev/null || { echo "install: glib-compile-schemas not found" >&2; exit 1; }

# Check the schema compiles before anything is copied.
glib-compile-schemas --strict --dry-run "$src/schemas"

if [ -d "$dest" ] && [ -n "$(ls -A "$dest" 2>/dev/null)" ]; then
	stamp="$(date +%Y%m%d-%H%M%S)"
	mkdir -p "$backups"
	cp -a "$dest" "$backups/$UUID-$stamp"
	echo "install: previous copy backed up to $backups/$UUID-$stamp"
fi

mkdir -p "$dest"
cp -a "$src/." "$dest/"
glib-compile-schemas --strict "$dest/schemas"
[ -f "$dest/schemas/gschemas.compiled" ] || { echo "install: gschemas.compiled missing" >&2; exit 1; }

echo "install: copied to $dest and compiled the schema."
echo "install: nothing was enabled. Next step (owner present): enable, then log out and back in."
