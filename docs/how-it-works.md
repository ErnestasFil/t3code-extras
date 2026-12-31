# How it works, safety and privacy

[Back to README](../README.md)

## How it works

- T3 Code's interface is JavaScript inside the app (`app.asar`). T3 Code Extras finds the right places in it by
  structure, not by names (those change every build), adds the extras and writes the archive back.
- Settings, Reviews and Usage look for each place by several independent clues, so one renamed or moved part of
  T3 Code doesn't take them away. When a clue is gone but the place is certain, `plan` says so in one line
  (`clues: … found by 2 of 3 clues; missing: …`). When clues point at different places, nothing is guessed: the
  feature is skipped.
- Each feature checks itself on the patched code first. If a T3 Code build changed too much, that feature is
  skipped and T3 Code keeps working without it.
- When a T3 Code build does by itself what a feature adds, that feature is not needed there: nothing is patched for
  it, and that counts as working. Only when this is certain; otherwise the feature is skipped.
- The app's integrity check is updated along with the patch, so macOS keeps opening it.
- T3 Code Nightly updates often, and each update replaces the patched files. A small background job (a launch
  agent) re-applies the extras and shows a notification: restart T3 Code to load them. **Restart T3 Code** can
  do that restart for you, or ask first; see [Automatic restart](features/update-notice.md#automatic-restart).
- The job starts as soon as the app's files change and runs at normal priority, so the extras are back within
  about half a minute of an update. If T3 Code was open, or you reopened it while the extras were being
  re-applied, it still runs the code without them: the notification "T3 Code Extras is ready: restart T3 Code to
  load it" says so.
- Between updates the job doesn't run, except:
  - when you change the restart setting or **Install updates automatically**, or run a command that changes the app,
  - at login and once an hour, in case macOS missed an update, e.g. while the Mac slept. That run only looks whether the app
    changed and ends at once.
  - every two minutes while something waits, almost always a [restart](features/update-notice.md#automatic-restart).
    In between, a small shell waits. When the restart is done or given up, this stops.

## Safety

- **The background job runs in a sandbox.** macOS keeps it from everything it doesn't need. See
  [What the background job may do](#what-the-background-job-may-do).
- **Backup first.** The original app archive is saved to `~/.t3code-extras` before the first change. Uninstall
  puts it back.
- **Small footprint.** It only touches:
  - T3 Code's app files,
  - its own folder `~/.t3code-extras`,
  - one launch agent file, `~/Library/LaunchAgents/dev.t3code-extras.apply.plist`.
- Quick actions, the feature switches and the Review reminders options are saved in T3 Code's own settings
  storage, and so is what Review reminders remembers per pull request (seen, hidden, snoozed, and the thread a click
  made for it) and what New branch remembers (the last project, the quick action, the provider and the reasoning per
  project, and quick actions still waiting). The restart setting and **Install updates automatically** are in `~/.t3code-extras/config.json`; what an
  automatic install did is in `auto-install.json` next to it, and the last answers from GitHub are in
  `update-check.json` and `t3-check.json`. That you chose **Wait for the fix** is in T3 Code's settings storage.
- Before a restart it reads T3 Code's state database (`~/.t3/userdata`) without changing it.
- [Usage by project](features/usage-by-project.md#privacy) reads the projects, threads and sessions in the same database too, only while
  the Usage page is open, without changing it. What it finds goes to T3's own Usage page and isn't saved.
- [New branch](features/new-branch.md) lets T3 Code's own server make the branch and the worktree, with the call T3 Code
  uses for a new thread: it takes an exact branch name, picks the folder, links the thread and runs the setup script.
  A small part in T3 Code's desktop process only fetches and looks. It runs git without a shell, checks every name and
  folder first, answers only T3 Code's own pages, and never makes, moves, deletes or pushes a branch.
- **Project folders aren't trusted.** Of a project's files, Review reminders and New branch read only plain files, up to
  a size, and no `worky.json` that is a link out of the project. **Open file** opens `worky.json` only if it is a plain
  file, not a link or a folder. New branch works in a worktree the project lists only if that folder's own `.git` leads
  back to the project's repository, and that repository is really the project's: it is the project's own `.git` folder, or
  it names the project's folder itself, as for a linked worktree or a submodule.
- Review reminders runs git in a project only to read what is there, and git can't contact a remote then. The
  `git fetch` of New branch runs no hooks, no `ext::` remotes and no tidying up.
- A project's git settings can name a program for reaching the remote, such as an SSH command or a credential helper.
  They can also send your login another way, or have a file written. When New branch's dialog opens, it doesn't fetch if
  they do any of this; your own git settings are used as always. When you press
  **Create**, the project's are used too, because people set an SSH key per project. So press it only in projects you
  trust. A `git clone` never brings such settings along; a copied or unpacked folder can.

### What the background job may do

macOS enforces this (with its `sandbox-exec`), also for the programs the job starts:

- **Network:** none.
- **Read:** T3 Code Nightly, macOS's own files, the installed tool, its settings, and T3 Code's state database. Not your
  projects, documents, SSH keys, GitHub login, browser data, other disks or other users' folders. It can still see whether a
  file exists and how big it is.
- **Change:** `app.asar` and `Info.plist` in T3 Code Nightly (with their temporary names), its own state in
  `~/.t3code-extras/apps`, and throw-away folders for the self-tests. Not the tool itself, your settings or the
  launch agent's file.
- **Programs:** the ones it starts (`ps`, `plutil`, `ioreg`, `lsappinfo`, `open`, `osascript` and the program that runs
  it), no others. It can't control other apps, use your keychain, or kill a process, only ask one to quit.

T3 Code itself is not in the sandbox, also when the job reopens it. `install`, `revert` and `uninstall` run outside
it, so it can never keep you from getting the original app back.

`install` first tries whether the job works in the sandbox on your Mac. If not, or if the job later can't
start in it (after a macOS or T3 Code update), it runs without the sandbox, as it did before there was one, so the extras
keep coming back after updates. You get a line in the output, in `apply.log` and in [`status`](troubleshooting.md#check-the-status).

What it does **not** protect from:

- A malicious T3 Code Extras release. The job writes T3 Code's own code, and that code runs with all of T3 Code's rights.
  The sandbox limits mistakes and direct access. To check what you install, see [Check a release](check-a-release.md).
- `open` can open other apps, files and web addresses too: macOS has no way to allow it for T3 Code only. Other
  macOS services stay reachable as well, except the known ones for passwords, downloads, file search and the clipboard.
- Apple calls `sandbox-exec` deprecated. It still works on current macOS versions; if it goes, the job runs without it.

## Privacy

Nothing about you leaves your Mac. No telemetry, no accounts. The only network requests are these:

- **Releases from GitHub**: the install and uninstall scripts, the update check (the recent releases and their
  notes, also when you click **Check now**) and the download when you click Update, or when **Install updates
  automatically** is on (off by default). See [The update check](features/update-notice.md#the-update-check) for how often. Turn **Update notice**
  off in Settings → T3 Code Extras and no check is made at all.
- **Test results from GitHub**: while T3 Code offers an update of its own, the public results of the
  [T3 nightly check](t3-nightly-check.md), to say whether T3 Code Extras works with that build. One request without a
  login, at most as often as the update check, and none once your version is known to work with it. It only names this
  repository. Turning **Update notice** off stops it too. See
  [Before you update T3 Code](features/update-notice.md#before-you-update-t3-code).
- **Review reminders** asks GitHub through your GitHub CLI login, only for the GitHub repositories of your T3
  projects that are switched on in the extras settings. With none, or with the feature off, `gh` is never run. See
  [How often GitHub is asked](features/review-reminders.md#how-often-github-is-asked).
- **New branch** runs `git fetch` on the chosen project's own remote with your git login: when its dialog opens, at most
  once a minute per project and not if the project has its own git settings for reaching it, and when you press Create.
  Without using the button there is no request.

[Back to README](../README.md)
