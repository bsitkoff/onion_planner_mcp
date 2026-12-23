#!/bin/sh
# Compile the app repo's own page rasterizer (tools/remarkable/RMExport) for render_page (#58).
# Output: .renderer/ (gitignored) with the binary and the fonts it loads from its working folder.
# Re-run after the app's rendering or fonts change. Needs Xcode, and the onionskin repo next to
# this one (or ONIONSKIN_APP_REPO).
set -e
HERE="$(cd "$(dirname "$0")/.." && pwd)"
APP="${ONIONSKIN_APP_REPO:-$HERE/../onionskin}"
[ -x "$APP/tools/remarkable/build.sh" ] || { echo "onionskin repo not found at $APP" >&2; exit 1; }
: "${DEVELOPER_DIR:=/Applications/Xcode.app/Contents/Developer}"
export DEVELOPER_DIR

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
OUT="$TMP" "$APP/tools/remarkable/build.sh"

FONTS=Onionskin/DesignSystem/Fonts
mkdir -p "$HERE/.renderer/$FONTS"
cp "$APP/$FONTS"/*.ttf "$HERE/.renderer/$FONTS/"
# Swap the binary in last, by rename, so a page being rendered right now keeps the old one.
cp "$TMP/rmexport" "$HERE/.renderer/rmexport.new"
mv -f "$HERE/.renderer/rmexport.new" "$HERE/.renderer/rmexport"
echo "renderer ready: $HERE/.renderer (onionskin $(git -C "$APP" rev-parse --short HEAD 2>/dev/null || echo unknown))"
