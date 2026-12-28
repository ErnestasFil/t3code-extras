# Uninstall

[Back to README](../README.md)

```sh
curl -fsSL https://github.com/ErnestasFil/t3code-extras/releases/latest/download/uninstall.sh \
  | bash
```

This restores the original T3 Code, removes the background job and deletes `~/.t3code-extras`. If an app can't be
restored, its backup is kept and the command says where. Restart T3 Code afterwards.

From the zip: `bash ~/Downloads/t3code-extras/uninstall.sh`. The installed copy does the work, so any version's
`uninstall.sh` will do.

## Revert without uninstalling

To get the original T3 Code back but keep T3 Code Extras installed, run `revert`, then restart T3 Code:

```sh
ELECTRON_RUN_AS_NODE=1 \
  "/Applications/T3 Code (Nightly).app/Contents/MacOS/T3 Code (Nightly)" \
  ~/.t3code-extras/t3code-extras.mjs revert
```

If T3 Code is in `~/Applications`, use `"$HOME/Applications/T3 Code (Nightly).app/…"` instead.

The extras stay off, also after T3 Code updates, until you run `apply` the same way. The other commands are in
[Troubleshooting](troubleshooting.md#check-the-status).

[Back to README](../README.md)
