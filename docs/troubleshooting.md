# Troubleshooting

[Back to README](../README.md)

Start with [`status`](#check-the-status). Re-applies and restarts are logged in `~/.t3code-extras/apply.log`.

<details>
<summary><b>T3 Code updated and the extras are gone</b></summary>

They are re-applied automatically, usually within half a minute of the update. If T3 Code is open (also when you
reopened it while they were being re-applied), you get the notification "T3 Code Extras is ready: restart T3 Code
to load it". Restart T3 Code, or set **Restart T3 Code** in Settings → T3 Code Extras → Updates to
**Automatically** or **Ask first**. `status` says `running old code: restart it` until you do.

If macOS missed the update, for example because the Mac slept, the extras come back at the next hourly check at the
latest.

If re-applying takes minutes (see the times in `~/.t3code-extras/apply.log`), the background job may still have
an older low-priority setting: run the [install command](install.md) again, which rewrites and reloads it.

</details>

<details>
<summary><b>T3 Code doesn't restart by itself</b></summary>

The Updates tab shows what the background job is waiting for, e.g. "Restart pending since 14:57 — waiting until
you're idle". It never restarts while a thread runs, a terminal command runs or you're using T3 Code, nor outside
the time window you chose. After **Keep trying for** it gives up and sends a notification. With **Ask first**, a
**Later** waits an hour and **Don't ask again** waits for the next update. While a
restart waits, it is checked every two minutes. Every decision is logged in `~/.t3code-extras/apply.log`.

</details>

<details>
<summary><b>A feature is missing</b></summary>

First look in Settings → T3 Code Extras: its switch may be off. If it says it was not added to this T3 Code
version, or the section isn't there at all, check `status`: a feature marked `skipped` (also in
`plan`) means that T3 Code build changed something it relies on, and a new T3 Code
Extras release is needed. A `WARNING` under a feature (also in `status`) means that it works only in part, and says
what is missing. T3 Code itself is unaffected.

`not needed` is no problem: T3 Code does by itself now what that feature added, e.g.
`not needed   pinned-drag (T3 Code does it itself)`.

</details>

<details>
<summary><b>macOS says T3 Code "is damaged"</b></summary>

This should never happen: T3 Code Extras updates the app's integrity check along with the patch. If you see it,
[uninstall](uninstall.md) (this restores the original) and
[open an issue](https://github.com/ErnestasFil/t3code-extras/issues/new/choose).

</details>

<details>
<summary><b>"cannot write into the app … App Management"</b></summary>

macOS lets only allowed apps change other apps. Open System Settings → Privacy & Security → App Management, switch
on your terminal app, then run the [install command](install.md) again.

</details>

<details>
<summary><b>The status says "not sandboxed"</b></summary>

The background job normally runs in a [sandbox](how-it-works.md#what-the-background-job-may-do). Without it the extras work
all the same. The reason is in brackets:

- `set up by an older version`: run the [install command](install.md) again.
- `it could not start in its sandbox on …`: the job noticed it by itself and goes on without the sandbox, so it can't
  fail again and again. After the next T3 Code update it tries once more; the install command tries at once.
- Anything else is what didn't work when `install` tried it on your Mac. Please
  [open an issue](https://github.com/ErnestasFil/t3code-extras/issues/new/choose) with that line.

A line `blocked by the background job's sandbox: …` in `~/.t3code-extras/apply.log` names something the job wanted
and wasn't allowed to do. T3 Code is unchanged or complete then. Please report that line too.

</details>

<details>
<summary><b>Review reminders shows a note instead of pull requests</b></summary>

Usually the GitHub CLI isn't installed or isn't signed in (`gh auth login`), GitHub's rate limit is used up, or a
`worky.json` is broken. See
[Problems and messages](features/review-reminders.md#problems-and-messages).

</details>

Something still wrong? [Open an issue](https://github.com/ErnestasFil/t3code-extras/issues/new/choose) with the
output of `status`.

## Check the status

The installed tool says what is applied. Run it like this:

```sh
ELECTRON_RUN_AS_NODE=1 \
  "/Applications/T3 Code (Nightly).app/Contents/MacOS/T3 Code (Nightly)" \
  ~/.t3code-extras/t3code-extras.mjs status
```

If T3 Code is in `~/Applications`, use `"$HOME/Applications/T3 Code (Nightly).app/…"` instead.

The line `background job` says when the job starts: `when T3 Code or a setting changes, at login and once an hour`,
and also `every two minutes` while something waits. Only `every two minutes (set up by an older version …)` means that
the job is still the old one: run the [install command](install.md) again.

The other commands run the same way, with their name in place of `status`:

| Command  | What it does                                                                          |
| -------- | ------------------------------------------------------------------------------------- |
| `status` | What is applied, skipped (and why) or not needed, auto-apply, and whether to restart. |
| `plan`   | Dry run: locate and self-test every feature, write nothing.                           |
| `apply`  | Apply now.                                                                            |
| `revert` | Restore the original apps and pause auto-apply until the next `apply`.                |

[Back to README](../README.md)
