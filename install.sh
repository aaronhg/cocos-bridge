#!/usr/bin/env bash
# Install cocos-bridge into a Cocos Creator project's extensions/.
#
#   ./install.sh /path/to/CocosProject
#
# Self-contained: the bridge has ZERO dependencies (the editor's own Node runs
# it), so there is nothing to npm install, link or build.
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT="${1:-}"
[ -n "$PROJECT" ] || { echo "usage: ./install.sh <path-to-cocos-project>" >&2; exit 1; }
[ -d "$PROJECT/assets" ] || { echo "✗ not a Cocos project (no assets/): $PROJECT" >&2; exit 1; }

DEST="$PROJECT/extensions/cocos-bridge"
mkdir -p "$PROJECT/extensions"

echo "→ installing → $DEST"
rm -rf "$DEST"
mkdir -p "$DEST"
cp -R "$SRC/main.js" "$SRC/package.json" "$SRC/i18n" "$DEST/"

# cocos-bridge.json — its PRESENCE is what auto-starts the bridge when the editor
# opens. Goes in the project ROOT (outside assets/, so the asset-db never sees
# it). Never overwrite an existing one.
if [ -f "$PROJECT/cocos-bridge.json" ]; then
  echo "• kept existing $PROJECT/cocos-bridge.json"
else
  cp "$SRC/cocos-bridge.default.json" "$PROJECT/cocos-bridge.json"
  echo "• wrote $PROJECT/cocos-bridge.json — the bridge auto-starts with the editor"
fi

echo "✓ installed"
echo "  In Cocos Creator: Extension Manager → reload (or restart the editor)."
echo "  Confirm:  curl -s -X POST http://127.0.0.1:3789/ready -d '{}' -H 'content-type: application/json'"
