# Install

[Back to README](../README.md)

Needs [T3 Code Nightly](https://t3.codes) in `/Applications` or `~/Applications`. Nothing else (no Node.js).

1. In Terminal:

   ```sh
   curl -fsSL https://github.com/ErnestasFil/t3code-extras/releases/latest/download/install.sh \
     | bash
   ```

2. Restart T3 Code.

The original app archive is backed up to `~/.t3code-extras` before the first change. A background job keeps the
extras applied after T3 Code updates itself. See [How it works](how-it-works.md), [Updating](updating.md) and
[Uninstall](uninstall.md). To make sure that a download was built from this repository's source, see
[Check a release](check-a-release.md).

## Install from the zip

1. Download `t3code-extras-v<version>.zip` from the
   [latest release](https://github.com/ErnestasFil/t3code-extras/releases/latest) and double-click it.
2. In Terminal (change the path if the folder isn't in Downloads):

   ```sh
   bash ~/Downloads/t3code-extras/install.sh
   ```

3. Restart T3 Code.

## Compatibility

| Platform | T3 Code         | Status    |
| -------- | --------------- | --------- |
| macOS    | Nightly channel | Supported |
| Windows  | —               | Planned   |
| Linux    | —               | Planned   |

T3 Code Nightly changes often. A feature that a new build breaks is skipped until a T3 Code Extras release fixes
it; the rest keep working. Every new build is [checked automatically](t3-nightly-check.md), usually within
an hour of its release.

[Back to README](../README.md)
