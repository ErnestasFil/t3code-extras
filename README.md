# T3 Code Extras

Extra features for the [T3 Code](https://t3.codes) desktop app, **Nightly** channel:

- **Usage per account.** If you use more than one account of a provider (say, a personal and a work Claude Code), the Usage page shows each one: its own row, chart line and breakdown.
- **Custom time ranges.** "All time" and a "Custom…" range (dates and hours) next to T3 Code's own periods.
- **Quick actions.** Saved prompts you send with one click from the thread panel.

> macOS only for now. Windows and Linux are planned.
>
> Not affiliated with or endorsed by T3 Tools. T3 Code is made by [T3 Tools](https://t3.codes).

## Install

You need [T3 Code Nightly](https://t3.codes) in `/Applications` (or `~/Applications`). Nothing else: the tool runs on T3 Code's own runtime, so no Node.js is needed.

1. Get `t3code-extras-v<version>.zip` (from the release, or from whoever shared it with you) and double-click it to unzip. You get a folder named `t3code-extras`.
2. In Terminal (change the path if the folder isn't in Downloads):

   ```sh
   bash ~/Downloads/t3code-extras/install.sh
   ```

3. Restart T3 Code.

T3 Code Nightly updates itself often, and each update replaces the patched files, so T3 Code Extras re-applies itself after every update. You get a notification; restart T3 Code to load the extras again.

To update T3 Code Extras itself, do the same with the newer zip.

With access to this repository and the [GitHub CLI](https://cli.github.com) signed in, you can also install straight from the latest release:

```sh
gh release download --repo ErnestasFil/t3code-extras --pattern install.sh --output - | bash
```

## Uninstall

```sh
bash ~/Downloads/t3code-extras/uninstall.sh
```

This puts back the original T3 Code from the backup made at install time, removes the background job and deletes `~/.t3code-extras`. Restart T3 Code afterwards. (The installed copy does the work, so the `uninstall.sh` of any version will do.)

## What you get

### Usage per account

T3 Code's Usage page adds up everything per provider. With several provider instances (Settings → Providers, each with its own home folder), T3 Code Extras splits each provider into its accounts: a row each, a chart line each in the account's color, and an **Account** tab in the Breakdown section.

![Usage page with one row and one chart line per account](docs/images/demo-usage-accounts.png)

![Account tab in the Breakdown section](docs/images/demo-account-breakdown.png)

The provider totals don't change: account numbers always add up to them. Usage that can't be tied to a folder is shown as "Unattributed".

### Custom time ranges

**All time** and **Custom…** in the period selector. A custom range takes dates and hours. Ranges up to 24 hours get an hourly chart, longer ones a daily chart, and totals use the exact hours.

![Custom range picker](docs/images/demo-custom-range.png)

### Quick actions

A **Quick actions** block in the thread panel, under Automations. Click an action to send its prompt in the current thread. The defaults (Implement, Review, Open PR, Address PR comments) are a starting point: edit them, remove them or add your own with the pencil and **+ Add action**. They are saved on your Mac and used in every thread.

<img src="docs/images/quick-actions.png" width="280" alt="Quick actions block in the thread panel">

An action is only sent into an empty composer, so a draft you are writing is never sent along.

## How it works

T3 Code's interface is JavaScript inside the app (`Contents/Resources/app.asar`). T3 Code Extras finds the right places in that code by its structure, not by names (those change in every build). It adds the extras there and writes the archive back.

- **Backups.** Before the first change, the original archive is backed up to `~/.t3code-extras`. Uninstalling restores it.
- **Checked before writing.** Each feature runs a self-test on the patched code. If T3 Code changed so much that a feature can't be placed safely, that feature is skipped and T3 Code keeps working without it. `status` shows what is applied.
- **Re-applied after updates.** A launch agent (`~/Library/LaunchAgents/dev.t3code-extras.apply.plist`) runs when the app changes, at login and every two minutes, and re-applies to a freshly updated T3 Code.
- **Nothing leaves your Mac.** The tool only reads and writes T3 Code's files, its own folder and the launch agent's file. It makes no network requests (the install script downloads it from GitHub).

The installed tool is a single file, so you can run its commands yourself:

```sh
ELECTRON_RUN_AS_NODE=1 "/Applications/T3 Code (Nightly).app/Contents/MacOS/T3 Code (Nightly)" ~/.t3code-extras/t3code-extras.mjs status
```

`status` shows what is applied and whether T3 Code needs a restart. `plan` is a dry run that changes nothing. `apply` applies now, and `revert` restores the original until the next `apply`.

## Troubleshooting

- **"cannot write into the app … App Management".** macOS lets only allowed apps change other apps. Open System Settings → Privacy & Security → App Management, switch on Terminal (or the terminal app you use), then run the install command again.
- **A feature is missing after a T3 Code update.** Run `status` (above). If it says "skipped", that T3 Code build changed something the feature depends on, and a new T3 Code Extras release is needed. T3 Code itself is unaffected.
- **Something looks wrong.** Uninstall (above): it restores the original T3 Code. Please open an issue with the output of `status`.

## Development

Requires Node.js 22 or later.

```sh
npm ci
npm test          # unit tests
npm run test:app  # against the installed T3 Code Nightly (read only)
npm run lint
npm run build     # dist/t3code-extras.mjs, the release bundle
```

`node bin/t3code-extras.mjs <command>` runs the tool from a checkout. `--app <path>` points it at another copy of the app, for example a test copy.

Releases are published by the repository owner pressing **Run workflow** in Actions → Release, on `main`, and choosing which part of the version to raise (patch, minor or major). The workflow tests, writes the release notes from the pull requests merged since the previous release (the "Changes" section of each; it stops if nothing was merged), raises the version in `package.json`, builds, commits "Release v<version>" to `main`, tags it and publishes the release (see `.github/workflows/release.yml`). Pull `main` afterwards: the release adds that commit. If publishing fails after the commit, press the button again; it releases that version without raising it again. Other people can only run it to a skipped run; keep collaborators at Read or Triage access, since anyone with Write access could create releases or tags directly.

## License

[MIT](LICENSE). T3 Code is a product of T3 Tools.
