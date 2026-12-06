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
#   ISLAND_BIN_DIR      where the Rust helper binary `island-helper` is copied (default ~/.local/bin)
#   ISLAND_UNIT_DIR     where helper-rs/island-helper.service is copied (default ~/.config/systemd/user)
#   ISLAND_SKIP_HELPER  set to 1 to skip building and installing the Rust helper
#   ISLAND_SKIP_BUILD   set to 1 to skip cargo and install a ready binary: ISLAND_HELPER_BIN (default helper-rs/target/release/island-helper)
# The Rust helper is built with cargo (skipped with a note when cargo is missing). Its unit file is only copied:
# nothing is enabled or started, the owner does that with the extension, once.
set -euo pipefail

UUID='island@christianafram.github.io'
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
src="$here/extension"
dest="${ISLAND_INSTALL_DIR:-$HOME/.local/share/gnome-shell/extensions/$UUID}"
backups="${ISLAND_BACKUP_DIR:-$HOME/.local/share/island-backups}"
bindir="${ISLAND_BIN_DIR:-$HOME/.local/bin}"
unitdir="${ISLAND_UNIT_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user}"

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

# Rust helper: build, then copy the binary and the unit file. Nothing is enabled or started.
if [ "${ISLAND_SKIP_HELPER:-0}" = 1 ]; then
	echo "install: ISLAND_SKIP_HELPER=1, Rust helper skipped (the GJS helper in the extension folder stays)."
elif [ "${ISLAND_SKIP_BUILD:-0}" != 1 ] && ! command -v cargo >/dev/null; then
	echo "install: cargo not found, Rust helper not built (the GJS helper in the extension folder stays)."
else
	built="${ISLAND_HELPER_BIN:-$here/helper-rs/target/release/island-helper}"
	if [ "${ISLAND_SKIP_BUILD:-0}" != 1 ]; then
		manifest="$here/helper-rs/Cargo.toml"
		[ -f "$manifest" ] || { echo "install: $manifest missing" >&2; exit 1; }
		nice -n 10 cargo build --release --manifest-path "$manifest"
	fi
	[ -x "$built" ] || { echo "install: $built missing or not executable" >&2; exit 1; }
	mkdir -p "$bindir" "$unitdir"
	install -m 0755 "$built" "$bindir/island-helper"
	install -m 0644 "$here/helper-rs/island-helper.service" "$unitdir/island-helper.service"
	echo "install: helper binary in $bindir/island-helper, unit file in $unitdir/island-helper.service (not enabled, not started)."
fi
echo "install: nothing was enabled. Next step (owner present): enable, then log out and back in."
