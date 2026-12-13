#!/bin/sh
# Put the release build in the application menu for this user:
#   ~/.local/bin/mera, the icon, and ~/.local/share/applications/mera.desktop.
# Build first: cargo build --release -p mera-desktop. Remove with: install.sh --remove
set -e
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../.." && pwd)
bin="$HOME/.local/bin/mera"
icon="$HOME/.local/share/icons/hicolor/512x512/apps/mera.png"
entry="$HOME/.local/share/applications/mera.desktop"
if [ "$1" = "--remove" ]; then
  rm -f "$bin" "$icon" "$entry"
  echo "removed"
  exit 0
fi
install -Dm755 "$root/target/release/mera" "$bin"
install -Dm644 "$root/apps/web/public/icon-512.png" "$icon"
mkdir -p "$(dirname "$entry")"
sed "s|@BIN@|$bin|" "$here/mera.desktop" > "$entry"
update-desktop-database "$(dirname "$entry")" 2>/dev/null || true
gtk-update-icon-cache -q "$HOME/.local/share/icons/hicolor" 2>/dev/null || true
echo "installed: $bin, $entry"
