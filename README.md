# T3 Code Extras

**Per-account usage, custom time ranges, one-click prompts and in-app updates for the [T3 Code](https://t3.codes) desktop app.**

macOS · T3 Code Nightly · MIT · Not affiliated with T3 Tools

![Usage page with one row and one chart line per account](docs/images/demo-usage-accounts.png)

## Features

<table>
  <tr>
    <td width="50%" valign="top">
      <b>Usage per account</b><br>
      Using a personal and a work Claude Code (or Codex)? The Usage page gets a row, a chart line and a
      Breakdown tab for each account. Account numbers always add up to the provider total.
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/demo-account-breakdown.png" alt="Account tab in the Breakdown section">
    </td>
  </tr>
  <tr>
    <td valign="top">
      <b>Custom time ranges</b><br>
      <b>All time</b> and <b>Custom…</b> (dates and hours) next to T3 Code's own periods. Up to 24 hours
      gets an hourly chart; totals use the exact hours.
    </td>
    <td valign="top">
      <img src="docs/images/demo-custom-range.png" alt="Custom range picker">
    </td>
  </tr>
  <tr>
    <td valign="top">
      <b>Quick actions</b><br>
      Saved prompts in the thread panel: one click sends one to the current thread. Edit the defaults or add
      your own. A draft you are typing is never sent along. Drag its grip to move it in the panel, like
      T3 Code's own sections.
    </td>
    <td valign="top">
      <img src="docs/images/quick-actions.png" width="240" alt="Quick actions block in the thread panel">
    </td>
  </tr>
  <tr>
    <td valign="top">
      <b>Update notice</b><br>
      When a new T3 Code Extras release is out, an update button appears at the bottom of the sidebar, next to
      T3 Code's own. Click it, then <b>Update</b>: the release is downloaded, its checksum checked and it is
      installed. Then <b>Restart T3 Code</b> in the same dialog loads it: T3 Code quits as usual (running agents
      and terminal commands stop) and opens again. Nothing is installed or restarted
      until you click.
    </td>
    <td valign="top">
      <img src="docs/images/update-notice-dialog.png" alt="Update t3code-extras dialog with Cancel and Update">
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <b>Review reminders</b><br>
      <b>Reviews</b> at the top of the sidebar lists the pull requests waiting for your review, with a countdown
      in working hours for projects that use <a href="https://github.com/Luksys3/worky">Worky</a>'s review time,
      and <b>My PRs</b> shows how your own ones stand. See <a href="#review-reminders">Review reminders</a>.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <b>Your choice of extras</b><br>
      Don't want one of them? <b>Settings → Labs → T3 Code Extras</b> has a switch for each feature (Labs asks
      you to confirm once before it opens). A change applies right away, in every window. A feature this T3 Code
      version couldn't get shows as unavailable. The same section can let T3 Code restart by itself to load new
      extras (see below).
    </td>
    <td valign="top">
      <img src="docs/images/extras-settings.png" alt="T3 Code Extras section in Settings, Labs, with a switch per feature">
    </td>
  </tr>
</table>

## Install

Needs [T3 Code Nightly](https://t3.codes) in `/Applications` or `~/Applications`. Nothing else (no Node.js).

```sh
curl -fsSL https://github.com/ErnestasFil/t3code-extras/releases/latest/download/install.sh \
  | bash
```

Then **restart T3 Code**. Updates show up as a button in T3 Code's sidebar; running the same command again
works too.

<details>
<summary>Install from the zip instead</summary>

1. Download `t3code-extras-v<version>.zip` from the [latest release](https://github.com/ErnestasFil/t3code-extras/releases/latest) and double-click it.
2. In Terminal (change the path if the folder isn't in Downloads):

   ```sh
   bash ~/Downloads/t3code-extras/install.sh
   ```

3. Restart T3 Code.

</details>

## Uninstall

```sh
curl -fsSL https://github.com/ErnestasFil/t3code-extras/releases/latest/download/uninstall.sh \
  | bash
```

This restores the original T3 Code, removes the background job and deletes `~/.t3code-extras` (if an app can't
be restored, its backup is kept and the command says where). Restart T3 Code afterwards. From the zip: `bash ~/Downloads/t3code-extras/uninstall.sh`.

## How it works

- T3 Code's interface is JavaScript inside the app (`app.asar`). T3 Code Extras finds the right places in it by
  structure, not by names (those change every build), adds the extras and writes the archive back.
- Each feature checks itself on the patched code first. If a T3 Code build changed too much, that feature is
  skipped and T3 Code keeps working without it.
- T3 Code Nightly updates often, and each update replaces the patched files. A small background job (a launch
  agent) re-applies the extras and shows a notification: restart T3 Code to load them.
- **Restart T3 Code automatically** (Settings → Labs → T3 Code Extras, off by default) does that restart for
  you, after a re-apply and after an update from the sidebar. The background job checks every two minutes and
  restarts only when T3 Code is idle: no agent run is live in its own records (read only), no command is
  running in one of its terminals, and you aren't using it (no input for 3 minutes, or another app in front).
  It asks T3 Code's main process to quit, the same as the Quit menu (T3 closes its terminals and server
  itself), waits for it to exit and opens the app again; it never forces anything. It checks that T3 Code
  really started again and tries a few times; if it still isn't running, you get a notification to open it
  yourself. Every restart is logged in `~/.t3code-extras/apply.log`. Shells left idle at their prompt in T3's
  terminals are closed by the restart. If T3 Code stays busy for an hour, or it can't tell, it doesn't restart
  and asks you to instead. The setting is kept in `~/.t3code-extras/config.json`, because the
  background job runs outside T3 Code.

### Review reminders

A project takes part when its repository has a `worky.json` with `reviewTimeHours` (hours of working time to
review a pull request) and, optionally, `reviewTimeLabels` (`{ "label": hours }`; when several labels match,
the shortest limit wins; case is ignored). If the checked-out branch's `worky.json` is missing or has no
`reviewTimeHours`, the one on the team's base branch is used: `origin/<baseBranch>` when that file names a
`baseBranch`, otherwise the remote's default branch (`origin/HEAD`), read with `git show` from what was last
fetched (nothing is fetched). Labs shows which one each project uses.

Projects on GitHub without review time are shown too (turn **Include projects without worky.json** off in
Labs to leave them out): their requests have a grey stripe and how long ago they were asked, never amber or
overdue, and only the "review requested" pop-up. They come after the projects with review time. The rules follow [Worky's README](https://github.com/Luksys3/worky#review-time):

- Only pull requests that request **your** review count; drafts don't, and team-only requests are shown
  without a timer (Folded by default).
- The clock starts at the latest request for you, or when the pull request was marked ready if that was later.
- It counts working hours only. They are taken from the first of these that is set: the hours you set in
  Labs (a time zone and a range per day), Worky's own `worky.reviews.workingHours` and `worky.reviews.timeZone`
  in the user settings of VS Code (or VS Code Insiders, or Cursor), or Monday to Friday 09:00–17:00 in your
  Mac's time zone. In Worky's settings a day that isn't named is a day off.
  Daylight saving time is handled; public holidays are not skipped.

Click a row to open its thread: a thread of any T3 project of that repository (worktree projects included)
whose folder or branch is the pull request's head branch, the most recently updated one. Without one, T3 Code
checks the branch out into a new worktree, runs the project's setup script and opens a new, empty thread on it
(one checkout at a time per folder, as T3's own pull request checkout does). Right-click for New thread, Open on GitHub, Snooze 1h and Hide this PR. A pop-up (and a macOS
notification while T3 Code is in the background) comes once when a review is requested, when it turns amber
and when it's overdue. **My PRs** lists only your open pull requests that need you: changes requested, new
comments, CI failing, merge conflicts, and approved ones (until you open or mark them seen; something new
brings them back). Ones just waiting for a review are hidden unless **Also show PRs waiting for review** is on
in Labs; merged and closed ones are never listed. With nothing to do the header says "nothing to do ✓". Its
menu can put the reviewers' comments into the thread's composer as a draft (never sent for you).

It uses the [GitHub CLI](https://cli.github.com) you are signed in to (`gh auth login`). Projects with review
time are checked every 5 minutes by default, the others every 15 (whole minutes, 1 to 120, in Labs), and each
repository can have its own interval, be hidden, or have My PRs off (one row per GitHub repository, however
many T3 projects it has). Checks run only while a T3 Code window is in front and the sidebar shows; in the
background at most every 15 minutes; when a window comes back to the front after being away at least the
shortest interval (then only the repositories at least half way to due); and on ⟳. Every check is one `gh api graphql` call for all the repositories that are due (and those
due soon, so the intervals line up), never more than one a minute; the countdowns are redrawn every minute
from what was fetched. Review comments are fetched in full only when you send them to a thread. Close to
GitHub's rate limit (under a fifth left) or after a rate-limited answer it waits for GitHub's reset time. A
broken `worky.json` or a `gh` failure only shows as a note in the section. Its options (projects, intervals,
timer style, team requests, warn earlier, pop-ups, working hours) are under **Settings → Labs → T3 Code
Extras → Review reminders**.

## Safety and privacy

- **Backup first.** The original app archive is saved to `~/.t3code-extras` before the first change. Uninstall
  puts it back.
- **Nothing about you leaves your Mac.** No telemetry, no accounts. The only network requests are fetching
  releases from GitHub: the install and uninstall scripts, the update check and the download when you click
  Update. The check runs only while T3 Code is open, about every ten minutes (every half hour after a
  failure, so a rate limit can reset), and stays quiet when GitHub can't be reached. If GitHub's public API
  doesn't answer with a release (rate limited, or none it can see), it may ask the GitHub CLI, if installed,
  and then also download the update with it. Turn **Update notice** off in Settings → Labs → T3 Code Extras
  and no check is made at all.
  **Review reminders** asks GitHub through your GitHub CLI login, only for the GitHub repositories of your T3
  projects that are switched on in Labs; with none, or with the feature off, `gh` is never run.
- **Small footprint.** It only touches T3 Code's app files, its own folder `~/.t3code-extras` and one launch
  agent file (`~/Library/LaunchAgents/dev.t3code-extras.apply.plist`). Quick actions and the feature switches
  are saved in T3 Code's own settings storage, the restart setting in `~/.t3code-extras/config.json`. Before a
  restart it reads T3 Code's state database (`~/.t3/userdata`) without changing it.

## Troubleshooting

<details>
<summary><b>T3 Code updated and the extras are gone</b></summary>

They are re-applied automatically within a couple of minutes, and you get a notification. Restart T3 Code, or
turn on **Restart T3 Code automatically** in Settings → Labs → T3 Code Extras to have it done for you.

</details>

<details>
<summary><b>A feature is missing</b></summary>

First look in Settings → Labs → T3 Code Extras: its switch may be off. If it says it was not added to this T3
Code version, or the section isn't there at all, check the status (below). If the feature isn't listed under
`features`, run `plan`: a feature marked `skipped` means that T3 Code build changed something it relies on,
and a new T3 Code Extras release is needed. T3 Code itself is unaffected.

</details>

<details>
<summary><b>macOS says T3 Code "is damaged"</b></summary>

This should never happen: T3 Code Extras updates the app's integrity check along with the patch. If you see it,
uninstall (restores the original) and [open an issue](https://github.com/ErnestasFil/t3code-extras/issues/new/choose).

</details>

<details>
<summary><b>"cannot write into the app … App Management"</b></summary>

macOS lets only allowed apps change other apps. Open System Settings → Privacy & Security → App Management,
switch on your terminal app, then run the install command again.

</details>

### Check the status

```sh
ELECTRON_RUN_AS_NODE=1 \
  "/Applications/T3 Code (Nightly).app/Contents/MacOS/T3 Code (Nightly)" \
  ~/.t3code-extras/t3code-extras.mjs status
```

If T3 Code is in `~/Applications`, use `"$HOME/Applications/T3 Code (Nightly).app/…"` instead.

`status` shows what is applied and whether T3 Code needs a restart. Replace it with `plan` for a dry run,
`apply` to apply now or `revert` to restore the original until the next `apply`.

Something still wrong? [Open an issue](https://github.com/ErnestasFil/t3code-extras/issues/new/choose) with the
output of `status`.

## Compatibility

| Platform | T3 Code         | Status    |
| -------- | --------------- | --------- |
| macOS    | Nightly channel | Supported |
| Windows  | —               | Planned   |
| Linux    | —               | Planned   |

## Development

Requires Node.js 22+.

```sh
npm ci
npm test          # unit tests
npm run test:app  # against the installed T3 Code Nightly (read only)
npm run lint
npm run build     # dist/t3code-extras.mjs, the release bundle
```

`node bin/t3code-extras.mjs <command> [--app <path>]` runs the tool from a checkout, optionally against a test
copy of the app.

Bugs and ideas: [issues](https://github.com/ErnestasFil/t3code-extras/issues/new/choose) (see
[CONTRIBUTING.md](CONTRIBUTING.md)). Security reports: [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). T3 Code is made by [T3 Tools](https://t3.codes) and is MIT-licensed. T3 Code Extras is a
separate project, not affiliated with or endorsed by T3 Tools; it changes only the copy of T3 Code installed on
your Mac.
