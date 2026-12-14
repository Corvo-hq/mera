#!/bin/sh
# Put Mera in the application menu for this user:
#   ~/.local/bin/mera, the icon, and ~/.local/share/applications/mera.desktop.
# Works from the downloaded mera-desktop-linux-x86_64.tar.gz (the binary next to this script) and from
# the repo after `cargo build --release -p mera-desktop`. Remove with: install.sh --remove
set -e
here=$(cd "$(dirname "$0")" && pwd)
if [ -f "$here/mera" ]; then
  src_bin="$here/mera"
  src_icon="$here/mera.png"
else
  root=$(cd "$here/../../.." && pwd)
  src_bin="$root/target/release/mera"
  src_icon="$root/apps/web/public/icon-512.png"
fi
bin="$HOME/.local/bin/mera"
icon="$HOME/.local/share/icons/hicolor/512x512/apps/mera.png"
entry="$HOME/.local/share/applications/mera.desktop"
if [ "$1" = "--remove" ]; then
  rm -f "$bin" "$icon" "$entry"
  echo "removed"
  exit 0
fi
install -Dm755 "$src_bin" "$bin"
install -Dm644 "$src_icon" "$icon"
mkdir -p "$(dirname "$entry")"
sed "s|@BIN@|$bin|" "$here/mera.desktop" > "$entry"
update-desktop-database "$(dirname "$entry")" 2>/dev/null || true
gtk-update-icon-cache -q "$HOME/.local/share/icons/hicolor" 2>/dev/null || true
echo "installed: $bin, $entry"
