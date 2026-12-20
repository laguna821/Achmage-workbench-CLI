#!/bin/bash
# Check a finished bundle in place. Never repair signatures or remove quarantine in a test.
set -euo pipefail
app=${1:?path to Achmage Workbench.app}
res="$app/Contents/Resources"
test -s "$app/Contents/_CodeSignature/CodeResources"
test -x "$app/Contents/MacOS/achmage-workbench"
test -x "$res/node/node"
test -s "$res/host/host.mjs"
for tool in "$res/ieumoffice/resources/native/xlsx-sidecar" "$res/ieumoffice/resources/ocr/vision-ocr"; do
  test -s "$tool" && test -x "$tool" || { echo "Invalid native tool: $tool" >&2; exit 1; }
done
codesign --display --verbose=2 "$app"
codesign --verify --deep --strict --verbose=2 "$app"
echo "Verified sealed bundle: $app"
