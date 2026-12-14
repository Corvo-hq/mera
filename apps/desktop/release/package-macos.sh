#!/bin/sh
# Pack the macOS release: package-macos.sh <universal mera binary> <version> <out.zip>
# Builds Mera.app (icon, Info.plist with the microphone prompt). With MACOS_SIGN_IDENTITY set it is
# signed with that Developer ID and the hardened runtime; without it, ad hoc (opens after
# right-click > Open, see README "Desktop releases").
set -eu
bin=$1
version=$2
out=$3
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
app="$work/Mera.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
install -m755 "$bin" "$app/Contents/MacOS/mera"
sed "s|@VERSION@|$version|g" "$here/Info.plist" > "$app/Contents/Info.plist"

iconset="$work/mera.iconset"
mkdir "$iconset"
src="$root/apps/web/public/icon-512.png"
for s in 16 32 128 256 512; do
  sips -z $s $s "$src" --out "$iconset/icon_${s}x${s}.png" >/dev/null
  d=$((s * 2))
  [ $d -le 512 ] && sips -z $d $d "$src" --out "$iconset/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$iconset" -o "$app/Contents/Resources/mera.icns"

if [ -n "${MACOS_SIGN_IDENTITY:-}" ]; then
  codesign --force --options runtime --timestamp --entitlements "$here/entitlements.plist" \
    --sign "$MACOS_SIGN_IDENTITY" "$app"
else
  codesign --force --sign - "$app"
fi
codesign --verify --strict "$app"
ditto -c -k --keepParent "$app" "$out"
echo "packed $out"
