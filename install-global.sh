#!/usr/bin/env bash
#
# install-global.sh — install cocos-bridge for EVERY Cocos project on this machine.
#
# Run once and every project the editor opens has the bridge — no per-project
# copy into <project>/extensions/ (that is install.sh).
#
# The install is a SYMLINK back to this checkout, so edits here take effect on the
# next editor restart with no reinstall.
#
# TWO target paths, because 3.8 changed where the editor looks:
#
#   editor < 3.8    ~/.CocosCreator/extensions/cocos-bridge
#                     the "global extension" dir, one for all versions (documented up to 3.6)
#   editor >= 3.8   ~/.CocosCreator/builtin-extensions/<ver>/cocos-bridge
#                     per editor version — 3.8 dropped the global dir (launch.ts has
#                     `// 全局插件，即将废弃` with the scan entry commented out, and the
#                     3.8 manual removed the Global tab)
#
# Both are written. The one an editor doesn't read is inert, so there is no need to
# know the exact cutoff release, and mixed 3.5.x / 3.8.x installs keep working.
#
# Usage:    bash install-global.sh
#           COCOS_DIR=/path/to/Creator bash install-global.sh   # editors not in /Applications/Cocos/Creator
# Windows:  see the mklink commands printed at the end.
#
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)" # this checkout IS the extension
HOME_DIR="$HOME/.CocosCreator"
COCOS_DIR="${COCOS_DIR:-/Applications/Cocos/Creator}"

[ -f "$SRC/package.json" ] || { echo "✗ $SRC/package.json not found — run this from inside the cocos-bridge checkout" >&2; exit 1; }

# Replace whatever is at $1 (stale symlink, or a real copy from an older install)
# with a link to this checkout.
link_ext() {
    rm -rf "$1"
    mkdir -p "$(dirname "$1")"
    ln -sfn "$SRC" "$1"
    echo "    $1"
}

echo "[1/2] Linking the legacy global dir (editor < 3.8)…"
link_ext "$HOME_DIR/extensions/cocos-bridge"

echo "[2/2] Linking per-version dirs (editor >= 3.8)…"
found=0
for dir in "$COCOS_DIR"/*/; do
    [ -d "$dir" ] || continue
    ver="$(basename "$dir")"
    # only x.y[.z] dirs, and only 3.8+ — older editors read the legacy path above
    case "$ver" in [0-9]*.[0-9]*) ;; *) continue ;; esac
    major="${ver%%.*}"; rest="${ver#*.}"; minor="${rest%%.*}"
    if [ "$major" -gt 3 ] || { [ "$major" -eq 3 ] && [ "$minor" -ge 8 ]; }; then
        link_ext "$HOME_DIR/builtin-extensions/$ver/cocos-bridge"
        found=$((found + 1))
    fi
done
[ "$found" -gt 0 ] || echo "    (no 3.8+ editor found under $COCOS_DIR — set COCOS_DIR if yours lives elsewhere)"

# The GLOBAL cocos-bridge.json. Its presence is what auto-starts the bridge in
# every project this editor opens; a single project can opt out with its own
# cocos-bridge.json carrying {"autoStart": false}. Never overwrite an existing one.
if [ -f "$HOME_DIR/cocos-bridge.json" ]; then
    echo "    (kept existing $HOME_DIR/cocos-bridge.json)"
else
    mkdir -p "$HOME_DIR"
    cp "$SRC/cocos-bridge.default.json" "$HOME_DIR/cocos-bridge.json"
    echo "    wrote $HOME_DIR/cocos-bridge.json — the bridge auto-starts in every project"
fi

echo ""
echo "Done ✓  all of the above -> $SRC"
echo ""
echo "Next:"
echo "  1) Restart Cocos Creator (Extension Manager → reload is not enough for a NEW extension)."
echo "  2) Any project then has menu Panel → Bridge, and the endpoint auto-starts."
echo "  3) Confirm:  curl -s -X POST http://127.0.0.1:3789/ready \\"
echo "                    -H 'content-type: application/json' -d '{}'"
echo "  4) Installing a new editor version later? Re-run this script to add its link."
echo ""
echo "Note: if a project already has a per-project copy at <project>/extensions/cocos-bridge"
echo "      from install.sh, it collides with the global one by name. Keep only one —"
echo "      removing the per-project copy and using the global install is simpler."
echo ""
echo "# Windows (PowerShell, as Administrator) — legacy path plus one per 3.8+ version:"
echo "#   mklink /D \"%USERPROFILE%\\.CocosCreator\\extensions\\cocos-bridge\" \"<checkout>\""
echo "#   mklink /D \"%USERPROFILE%\\.CocosCreator\\builtin-extensions\\3.8.8\\cocos-bridge\" \"<checkout>\""
