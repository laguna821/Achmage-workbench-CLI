#!/bin/bash
# Run on a fresh macOS runner, for both the first-launch and the upgrade trials.
set -euo pipefail
dmg=${1:?path to the candidate DMG}
mount=$(mktemp -d)
app="Achmage Workbench.app"
dest="$HOME/Applications/$app"
test ! -e "$dest"
hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$mount" "$dmg"
trap 'hdiutil detach "$mount"' EXIT
bash scripts/release/verify-macos-app.sh "$mount/$app"
mkdir -p "$HOME/Applications"
ditto "$mount/$app" "$dest"
bash scripts/release/verify-macos-app.sh "$dest"
# Gatekeeper trust is separate from integrity. An ad-hoc build has no Developer ID ticket.
if ! spctl --assess --type execute --verbose=4 "$dest"; then
  echo "::notice::Gatekeeper did not grant automatic approval. See the macOS first-launch instructions."
fi
