#!/bin/bash
# Regenerate templates/builtin/*.svg from the app's own drawing code (Templates.swift), so a page
# this server makes from a built-in id is the page the app would make. Run it when
# `npm run parity` says the app's built-ins changed.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
app="${ONIONSKIN_APP_REPO:-$here/../onionskin}"
out="$here/templates/builtin"
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
cat > "$work/main.swift" <<'SWIFT'
import Foundation
for kind in TemplateKind.allCases {
    let url = URL(fileURLWithPath: CommandLine.arguments[1]).appendingPathComponent("\(kind.rawValue).svg")
    try Data(SVGWriter.write(Templates.template(for: kind)).utf8).write(to: url)
}
SWIFT
cd "$app"
swiftc -Onone -o "$work/export" Onionskin/DesignSystem/Metrics.swift Onionskin/DesignSystem/RGB.swift \
  Onionskin/Storage/{JSONCoding,TemplateKind,Page,LayerDocument,FolderNode,CalendarLookup,WeekRotation}.swift \
  Onionskin/SVG/{SVGNode,SVGValues,PathDataParser,SVGParser,SVGWriter}.swift \
  Onionskin/Templates/{SVGBuild,Templates}.swift "$work/main.swift"
mkdir -p "$out"
"$work/export" "$out"
cat Onionskin/Templates/{SVGBuild,Templates}.swift Onionskin/Storage/TemplateKind.swift | shasum -a 256 | cut -d' ' -f1 > "$out/source.sha256"
ls "$out"
