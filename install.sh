#!/bin/bash
# Installs T3 Code Extras for T3 Code Nightly on macOS. From the unzipped release:
#
#   bash ~/Downloads/t3code-extras/install.sh
#
# or straight from GitHub:
#
#   curl -fsSL https://github.com/ErnestasFil/t3code-extras/releases/latest/download/install.sh | bash
#
# (While the repository is private, with the GitHub CLI signed in instead:
#   gh release download --repo ErnestasFil/t3code-extras --pattern install.sh --output - | bash)
#
# It takes the release bundle (next to it, or downloaded), checks its checksum and runs
# `t3code-extras install`, which patches every T3 Code Nightly app it finds and keeps them patched
# after T3 Code updates itself.
# The tool runs on T3 Code's own runtime, so nothing else (not even Node.js) needs installing.
# Run it again to update. To remove everything, run uninstall.sh the same way.
#
# T3CODE_EXTRAS_VERSION=v0.1.0 installs that release instead of the latest one.
set -euo pipefail

REPO="ErnestasFil/t3code-extras"
VERSION="${T3CODE_EXTRAS_VERSION:-latest}"
APP_DIRS="${T3CODE_EXTRAS_APP_DIRS:-/Applications:$HOME/Applications}"
if [ "$VERSION" = latest ]; then
  DOWNLOADS="https://github.com/$REPO/releases/latest/download"
else
  DOWNLOADS="https://github.com/$REPO/releases/download/$VERSION"
fi
# Tests point this at a local folder (file://...).
DOWNLOADS="${T3CODE_EXTRAS_DOWNLOADS:-$DOWNLOADS}"

fail() {
  echo "t3code-extras: $*" >&2
  exit 1
}

[ "$(uname -s)" = Darwin ] || fail "only macOS is supported for now; Windows and Linux are planned."

# T3 Code Nightly's executable runs JavaScript like Node.js with ELECTRON_RUN_AS_NODE=1.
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
[ -n "$runtime" ] || fail "T3 Code Nightly was not found in /Applications or ~/Applications. Install it first: https://t3.codes"
# Tests run the tool with Node.js instead: executing a program inside a fake (unsigned) app bundle
# makes macOS check that bundle and show a "damaged" warning.
runtime="${T3CODE_EXTRAS_RUNTIME:-$runtime}"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# Downloads one release file. The GitHub CLI is the fallback for a private repository (or a
# release that curl can't reach), signed in.
download() {
  if curl -fsSL "$DOWNLOADS/$1" -o "$work/$1" 2>/dev/null; then return 0; fi
  if command -v gh >/dev/null 2>&1; then
    # macOS's bash 3.2 treats an empty array as unset under `set -u`, so no array here.
    if [ "$VERSION" = latest ]; then
      gh release download --repo "$REPO" --pattern "$1" --dir "$work" --clobber 2>/dev/null && return 0
    else
      gh release download "$VERSION" --repo "$REPO" --pattern "$1" --dir "$work" --clobber 2>/dev/null && return 0
    fi
  fi
  fail "could not download $1 from $DOWNLOADS. Check your internet connection (or, while the repository is private, install the GitHub CLI and run \`gh auth login\`), or install from the release zip."
}

# From the release zip, the bundle sits next to this script; piped in (curl | bash, gh | bash)
# there is no such folder, and it is downloaded.
here=""
[ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ] && here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -n "$here" ] && [ -f "$here/t3code-extras.mjs" ] && [ -f "$here/t3code-extras.mjs.sha256" ]; then
  cp "$here/t3code-extras.mjs" "$here/t3code-extras.mjs.sha256" "$work/"
else
  echo "Downloading T3 Code Extras ($VERSION)..."
  download t3code-extras.mjs
  download t3code-extras.mjs.sha256
fi
(cd "$work" && shasum -a 256 -c t3code-extras.mjs.sha256 >/dev/null 2>&1) ||
  fail "t3code-extras.mjs is damaged (checksum mismatch); nothing was changed. Download it again."

# A T3 Code build without Electron's RunAsNode fuse would open the app instead of running the tool.
ELECTRON_RUN_AS_NODE=1 "$runtime" -e 0 >/dev/null 2>&1 ||
  fail "this T3 Code build can't run the tool (it doesn't run scripts with ELECTRON_RUN_AS_NODE); nothing was changed."

ELECTRON_RUN_AS_NODE=1 "$runtime" "$work/t3code-extras.mjs" install
