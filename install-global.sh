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

unset CDPATH # with it, `cd` may print the folder too
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)" # this checkout IS the extension; -P: may be run through its own link
HOME_DIR="$HOME/.CocosCreator"
COCOS_DIR="${COCOS_DIR:-/Applications/Cocos/Creator}"

[ -f "$SRC/package.json" ] || { echo "✗ $SRC/package.json not found — run this from inside the cocos-bridge checkout" >&2; exit 1; }

# May $1 be replaced? Nothing there, a link (only the link goes), or an installed copy: not a git checkout,
# and this checkout is not in it.
replaceable() {
  [ ! -e "$1" ] || [ -L "$1" ] || { [ ! -e "$1/.git" ] && grep -qs '"name": "cocos-bridge"' "$1/package.json" && [[ "$SRC/" != "$(cd "$1" && pwd -P)/"* ]]; } ||
    { echo "✗ $1 is not an installed copy of the bridge, or this checkout is in it — move it away first" >&2; exit 1; }
}

# Every place a link goes: the legacy global dir (editor < 3.8), and one per editor >= 3.8.
DESTS=("$HOME_DIR/extensions/cocos-bridge")
for dir in "$COCOS_DIR"/*/; do
    [ -d "$dir" ] || continue
    ver="$(basename "$dir")"
    # only x.y… dirs, and only 3.8+ — older editors read the legacy path above
    case "$ver" in [0-9]*.[0-9]*) ;; *) continue ;; esac
    major="${ver%%.*}"; rest="${ver#*.}"
    major="${major%%[!0-9]*}"; minor="${rest%%[!0-9]*}" # digits only: 3.8-beta is 3 and 8
    if [ "$major" -gt 3 ] || { [ "$major" -eq 3 ] && [ "$minor" -ge 8 ]; }; then
        DESTS+=("$HOME_DIR/builtin-extensions/$ver/cocos-bridge")
    fi
done
for dest in "${DESTS[@]}"; do replaceable "$dest"; done # all of them, before the first change

echo "Linking…"
for dest in "${DESTS[@]}"; do
    rm -rf "${dest:?}" # no slash after it: of a link, only the link goes
    mkdir -p "$(dirname "$dest")"
    ln -s "$SRC" "$dest"
    echo "    $dest"
done
[ "${#DESTS[@]}" -gt 1 ] || echo "    (no 3.8+ editor found under $COCOS_DIR — set COCOS_DIR if yours lives elsewhere)"

# The GLOBAL cocos-bridge.json. Its presence is what auto-starts the bridge in
# every project this editor opens; a single project can opt out with its own
# cocos-bridge.json carrying {"autoStart": false}. Never overwrite an existing one.
if [ -f "$HOME_DIR/cocos-bridge.json" ]; then
    echo "    (kept existing $HOME_DIR/cocos-bridge.json)"
else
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
