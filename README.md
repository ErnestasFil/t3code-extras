<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/banner-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/images/banner-light.svg">
  <img src="docs/images/banner-light.svg" alt="T3 Code Extras: extra features for the T3 Code desktop app" width="100%">
</picture>

# T3 Code Extras

Extra features for the [T3 Code](https://t3.codes) desktop app: usage per account and by project, custom time
ranges, quick actions, review reminders, dragging pinned threads in folder view and in-app updates.

[![Latest release](https://img.shields.io/github/v/release/ErnestasFil/t3code-extras?label=release)](https://github.com/ErnestasFil/t3code-extras/releases/latest)
[![macOS](https://img.shields.io/badge/platform-macOS-lightgrey)](#compatibility)
[![T3 Code Nightly](https://img.shields.io/badge/T3%20Code-Nightly-blue)](https://t3.codes)
[![MIT license](https://img.shields.io/github/license/ErnestasFil/t3code-extras)](LICENSE)

```sh
curl -fsSL https://github.com/ErnestasFil/t3code-extras/releases/latest/download/install.sh \
  | bash
```

Then restart T3 Code. To uninstall, run the same command with `uninstall.sh` (see [Uninstall](#uninstall)).

## Contents

[Features](#features) · [Install](#install) · [Settings](#settings) · [Updating](#updating) ·
[Uninstall](#uninstall) · [Troubleshooting](#troubleshooting) · [Compatibility](#compatibility) ·
[Development](#development) · [Contributing](#contributing) · [License](#license)

## Features

| Feature                   | What it does                                                                               | Docs                                           |
| ------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------- |
| Usage per account         | A row, a chart line and a Breakdown tab for each provider account on the Usage page.       | [Details](docs/features/usage-per-account.md)  |
| Custom time ranges        | **All time** and **Custom…** (dates and hours) next to T3 Code's own periods.              | [Details](docs/features/custom-time-ranges.md) |
| Usage by project          | Where the usage goes: by project, by kind of work and by thread, on the Usage page.        | [Details](docs/features/usage-by-project.md)   |
| Quick actions             | Saved prompts in the thread panel, sent with one click, for all projects or only some.     | [Details](docs/features/quick-actions.md)      |
| Update notice and restart | Installs new releases in one click. Warns before a T3 Code update Extras can't handle yet. | [Details](docs/features/update-notice.md)      |
| Review reminders          | Pull requests waiting for your review, with Worky review times, and My PRs in the sidebar. | [Details](docs/features/review-reminders.md)   |
| Drag pinned threads       | Drag pinned threads into another order while the sidebar shows project folders.            | [Details](docs/features/pinned-drag.md)        |
| Extras settings           | Every setting in Settings → T3 Code Extras, right under Labs, in tabs per feature.         | [Details](docs/features/labs-settings.md)      |

How the patching works, and what it does and doesn't touch: [How it works, safety and privacy](docs/how-it-works.md).

## Install

Needs [T3 Code Nightly](https://t3.codes) in `/Applications` or `~/Applications`. Nothing else (no Node.js).

1. Run the install command at the top of this page.
2. Restart T3 Code.

The original app archive is backed up to `~/.t3code-extras` before the first change. A background job keeps the
extras applied after T3 Code updates itself.

<details>
<summary>Install from the zip instead</summary>

1. Download `t3code-extras-v<version>.zip` from the
   [latest release](https://github.com/ErnestasFil/t3code-extras/releases/latest) and double-click it.
2. In Terminal (change the path if the folder isn't in Downloads):

   ```sh
   bash ~/Downloads/t3code-extras/install.sh
   ```

3. Restart T3 Code.

</details>

## Settings

Everything is in **Settings → T3 Code Extras**, the entry right under Labs in the Settings sidebar, in tabs:
**Overview** (a switch for each feature), **Reviews**, **Quick actions**, **Usage** and **Updates**. A change
applies right away, in every window.

| Setting                       | Default | More                                                                                          |
| ----------------------------- | ------- | --------------------------------------------------------------------------------------------- |
| One switch per feature        | On      | [Extras settings](docs/features/labs-settings.md)                                             |
| Review reminders options      |         | [Options in Settings](docs/features/review-reminders.md#options-in-settings)                  |
| Install updates automatically | Off     | [Install updates automatically](docs/features/update-notice.md#install-updates-automatically) |
| Restart T3 Code               | Never   | [Automatic restart](docs/features/update-notice.md#automatic-restart)                         |

## Updating

- **From the sidebar:** when a release is out, an update button appears at the bottom of the sidebar. Click it to
  see what's new, then **Update**, then **Restart T3 Code**. Nothing is installed or restarted until you click. See
  [Update notice and restart](docs/features/update-notice.md).
- **By itself:** switch on **Install updates automatically** in Settings → T3 Code Extras → Updates. New releases then
  install in the background and load at the next restart. It is off by default.
- **From Terminal:** run the [install command](#install) again.
- **After T3 Code updates itself:** the extras are re-applied within a couple of minutes and you get a
  notification to restart T3 Code. **Restart T3 Code** can do the restart for you once T3 Code is idle, or ask
  first.

## Uninstall

```sh
curl -fsSL https://github.com/ErnestasFil/t3code-extras/releases/latest/download/uninstall.sh \
  | bash
```

This restores the original T3 Code, removes the background job and deletes `~/.t3code-extras`. If an app can't be
restored, its backup is kept and the command says where. Restart T3 Code afterwards.

From the zip: `bash ~/Downloads/t3code-extras/uninstall.sh`. The installed copy does the work, so any version's
`uninstall.sh` will do.

### Revert without uninstalling

The installed tool has four commands. Run them like this:

```sh
ELECTRON_RUN_AS_NODE=1 \
  "/Applications/T3 Code (Nightly).app/Contents/MacOS/T3 Code (Nightly)" \
  ~/.t3code-extras/t3code-extras.mjs status
```

If T3 Code is in `~/Applications`, use `"$HOME/Applications/T3 Code (Nightly).app/…"` instead.

| Command  | What it does                                                              |
| -------- | ------------------------------------------------------------------------- |
| `status` | What is applied or skipped (and why), auto-apply, and whether to restart. |
| `plan`   | Dry run: locate and self-test every feature, write nothing.               |
| `apply`  | Apply now.                                                                |
| `revert` | Restore the original apps and pause auto-apply until the next `apply`.    |

## Troubleshooting

Start with `status` (see [Revert without uninstalling](#revert-without-uninstalling)). Re-applies and restarts are
logged in `~/.t3code-extras/apply.log`.

<details>
<summary><b>T3 Code updated and the extras are gone</b></summary>

They are re-applied automatically, usually within half a minute of the update. If T3 Code is open (also when you
reopened it while they were being re-applied), you get the notification "T3 Code Extras is ready: restart T3 Code
to load it". Restart T3 Code, or set **Restart T3 Code** in Settings → T3 Code Extras → Updates to
**Automatically** or **Ask first**. `status` says `running old code: restart it` until you do.

If re-applying takes minutes (see the times in `~/.t3code-extras/apply.log`), the background job may still have
an older low-priority setting: run the install command again, which rewrites and reloads it.

</details>

<details>
<summary><b>T3 Code doesn't restart by itself</b></summary>

The Updates tab shows what the background job is waiting for, e.g. "Restart pending since 14:57 — waiting until
you're idle". It never restarts while a thread runs, a terminal command runs or you're using T3 Code, nor outside
the time window you chose. After **Keep trying for** it gives up and sends a notification. With **Ask first**, a
**Later** waits an hour and **Don't ask again** waits for the next update. Every decision is logged in
`~/.t3code-extras/apply.log`.

</details>

<details>
<summary><b>A feature is missing</b></summary>

First look in Settings → T3 Code Extras: its switch may be off. If it says it was not added to this T3 Code
version, or the section isn't there at all, check `status`: a feature marked `skipped` (also in
`plan`) means that T3 Code build changed something it relies on, and a new T3 Code
Extras release is needed. A `WARNING` under a feature (also in `status`) means that it works only in part, and says
what is missing. T3 Code itself is unaffected.

</details>

<details>
<summary><b>macOS says T3 Code "is damaged"</b></summary>

This should never happen: T3 Code Extras updates the app's integrity check along with the patch. If you see it,
uninstall (this restores the original) and
[open an issue](https://github.com/ErnestasFil/t3code-extras/issues/new/choose).

</details>

<details>
<summary><b>"cannot write into the app … App Management"</b></summary>

macOS lets only allowed apps change other apps. Open System Settings → Privacy & Security → App Management, switch
on your terminal app, then run the install command again.

</details>

<details>
<summary><b>Review reminders shows a note instead of pull requests</b></summary>

Usually the GitHub CLI isn't installed or isn't signed in (`gh auth login`), GitHub's rate limit is used up, or a
`worky.json` is broken. See
[Problems and messages](docs/features/review-reminders.md#problems-and-messages).

</details>

Something still wrong? [Open an issue](https://github.com/ErnestasFil/t3code-extras/issues/new/choose) with the
output of `status`.

## Compatibility

| Platform | T3 Code         | Status    |
| -------- | --------------- | --------- |
| macOS    | Nightly channel | Supported |
| Windows  | —               | Planned   |
| Linux    | —               | Planned   |

T3 Code Nightly changes often. A feature that a new build breaks is skipped until a T3 Code Extras release fixes
it; the rest keep working. Every new build is [checked automatically](docs/t3-nightly-check.md), usually within
an hour of its release.

## Development

Requires Node.js 22+.

```sh
npm ci
npm test          # unit tests
npm run test:app  # against the installed T3 Code Nightly (read only)
npm run lint
npm run build     # dist/t3code-extras.mjs, the release bundle
```

`node bin/t3code-extras.mjs <command> [--app <path>]` runs the tool from a checkout, optionally against a test copy
of the app.

## Contributing

Bugs and ideas: [issues](https://github.com/ErnestasFil/t3code-extras/issues/new/choose). Pull requests from forks
are welcome: read [CONTRIBUTING.md](CONTRIBUTING.md) (setup, checks, rules for patches) and the
[design guidelines](docs/design.md) for UI changes. Security reports: [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). T3 Code is made by [T3 Tools](https://t3.codes) and is MIT-licensed. T3 Code Extras is a separate
project, not affiliated with or endorsed by T3 Tools; it changes only the copy of T3 Code installed on your Mac.
