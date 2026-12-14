#!/bin/sh
# Pack the Linux release: package-linux.sh <mera binary> <out.tar.gz>
# The archive holds one folder, mera/, with the binary, its icon, the .desktop entry and install.sh.
set -eu
bin=$1
out=$2
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/mera"
install -m755 "$bin" "$work/mera/mera"
install -m644 "$root/apps/web/public/icon-512.png" "$work/mera/mera.png"
install -m644 "$root/apps/desktop/linux/mera.desktop" "$work/mera/mera.desktop"
install -m755 "$root/apps/desktop/linux/install.sh" "$work/mera/install.sh"
tar -C "$work" -czf "$out" mera
echo "packed $out"
