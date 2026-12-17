#!/bin/bash
# Removes T3 Code Extras: restores the original T3 Code apps from their backups, removes the launch
# agent and deletes ~/.t3code-extras. From the unzipped release:
#
#   bash ~/Downloads/t3code-extras/uninstall.sh
#
# or straight from GitHub:
#
#   curl -fsSL https://github.com/ErnestasFil/t3code-extras/releases/latest/download/uninstall.sh | bash
#
# (While the repository is private, with the GitHub CLI signed in instead:
#   gh release download --repo ErnestasFil/t3code-extras --pattern uninstall.sh --output - | bash)
#
# It runs `t3code-extras uninstall` with the copy that `install` put in ~/.t3code-extras.
set -euo pipefail

LABEL="dev.t3code-extras.apply"
HOME_DIR="${T3CODE_EXTRAS_HOME:-$HOME/.t3code-extras}"
AGENTS_DIR="${T3CODE_EXTRAS_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
LAUNCHCTL="${T3CODE_EXTRAS_LAUNCHCTL:-launchctl}"
APP_DIRS="${T3CODE_EXTRAS_APP_DIRS:-/Applications:$HOME/Applications}"

[ "$(uname -s)" = Darwin ] || {
  echo "t3code-extras: only macOS is supported for now." >&2
  exit 1
}

tool="$HOME_DIR/t3code-extras.mjs"

# The program that runs the tool: T3 Code Nightly's executable, else Node.js if there is one.
runtime=""
IFS=: read -r -a dirs <<<"$APP_DIRS"
for dir in "${dirs[@]}"; do
  for app in "$dir"/T3\ Code*Nightly*.app; do
    executable="$app/Contents/MacOS/$(basename "$app" .app)"
    if [ -x "$executable" ]; then
      runtime="$executable"
      break 2
    fi
  done
done
[ -n "$runtime" ] || runtime="$(command -v node || true)"
# Tests run the tool with Node.js instead: executing a program inside a fake (unsigned) app bundle
# makes macOS check that bundle and show a "damaged" warning.
runtime="${T3CODE_EXTRAS_RUNTIME:-$runtime}"

if [ -f "$tool" ] && [ -n "$runtime" ]; then
  ELECTRON_RUN_AS_NODE=1 "$runtime" "$tool" uninstall
  exit $?
fi

# Without the installed copy (or anything to run it) there is no patched app it could restore:
# remove what is left of the installation.
"$LAUNCHCTL" bootout "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || true
rm -f "$AGENTS_DIR/$LABEL.plist"
if [ -d "$HOME_DIR/apps" ] && [ -n "$(ls -A "$HOME_DIR/apps")" ]; then
  echo "t3code-extras: the launch agent is removed. Backups of patched apps are kept in $HOME_DIR/apps." >&2
  exit 1
fi
rm -rf "$HOME_DIR"
echo "T3 Code Extras is uninstalled."
