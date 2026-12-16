Extra features for **T3 Code Nightly** on macOS: per-account numbers and custom time ranges on the Usage page, and Quick actions in the thread panel. See the [README](https://github.com/ErnestasFil/t3code-extras#readme) for what each one does.

## Install or update

1. Download `t3code-extras-v<version>.zip` below and double-click it. You get a folder named `t3code-extras`.
2. In Terminal (change the path if the folder isn't in Downloads):

   ```sh
   bash ~/Downloads/t3code-extras/install.sh
   ```

3. Restart T3 Code.

After that, the extras are re-applied automatically when T3 Code updates itself (you get a notification; restart T3 Code once more to load them).

## Uninstall

```sh
bash ~/Downloads/t3code-extras/uninstall.sh
```

This restores the original T3 Code from its backup and removes everything T3 Code Extras installed.

## Requirements

- macOS, with [T3 Code Nightly](https://t3.codes) in `/Applications` or `~/Applications`. Nothing else: the tool runs on T3 Code's own runtime.
- Windows and Linux are planned.

Not affiliated with or endorsed by T3 Tools.
