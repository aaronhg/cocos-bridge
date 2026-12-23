#!/usr/bin/env bash
# Install cocos-bridge into a Cocos Creator project's extensions/.
#
#   ./install.sh /path/to/CocosProject
#
# Self-contained: the bridge has ZERO dependencies (the editor's own Node runs
# it), so there is nothing to npm install, link or build.
set -euo pipefail

unset CDPATH # with it, `cd` may print the folder too
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# May $1 be replaced? Nothing there, a link (only the link goes), or an installed copy: not a git checkout,
# and this checkout is not in it.
replaceable() {
  [ ! -e "$1" ] || [ -L "$1" ] || { [ ! -e "$1/.git" ] && grep -qs '"name": "cocos-bridge"' "$1/package.json" && [[ "$SRC/" != "$(cd "$1" && pwd -P)/"* ]]; } ||
    { echo "✗ $1 is not an installed copy of the bridge, or this checkout is in it — move it away first" >&2; exit 1; }
}

PROJECT="${1:-}"
[ -n "$PROJECT" ] || { echo "usage: ./install.sh <path-to-cocos-project>" >&2; exit 1; }
[ -d "$PROJECT/assets" ] || { echo "✗ not a Cocos project (no assets/): $PROJECT" >&2; exit 1; }

DEST="$PROJECT/extensions/cocos-bridge"
UPDATE=; [ -e "$DEST" ] && UPDATE=1
replaceable "$DEST"
mkdir -p "$PROJECT/extensions"
echo "→ installing → $DEST"
# Copy first, then swap: a copy that fails leaves the old install.
NEW="$PROJECT/extensions/.cocos-bridge.$$"
trap 'rm -rf "${NEW:?}"' EXIT
mkdir "$NEW"
cp -R "$SRC/main.js" "$SRC/package.json" "$SRC/i18n" "$NEW/"
rm -rf "${DEST:?}" # no slash after it: of a link, only the link goes
mv "$NEW" "$DEST"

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
if [ -n "$UPDATE" ]; then
  echo "  In Cocos Creator: Extension Manager → reload (or restart the editor)."
else
  echo "  Restart Cocos Creator (Extension Manager → reload is not enough for a NEW extension)."
fi
echo "  Confirm:  curl -s -X POST http://127.0.0.1:3789/ready -d '{}' -H 'content-type: application/json'"
