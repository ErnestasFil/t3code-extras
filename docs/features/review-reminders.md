# Review reminders

[Back to README](../../README.md)

**Reviews** at the top of the sidebar lists the pull requests waiting for your review. Projects that use
[Worky](https://github.com/Luksys3/worky)'s review time get a countdown in working hours. **My PRs**, under it,
lists your own pull requests that need you.

It uses the [GitHub CLI](https://cli.github.com) you are signed in to (`gh auth login`).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/review-reminders-sidebar-dark.png">
  <img src="../images/review-reminders-sidebar-light.png" width="660" alt="The Reviews section: rows grouped by project with green, amber and red countdowns and each label as a pill in its own color; the hover card shows the full title, all labels and the times">
</picture>

_Rendered with made-up data: the real sidebar code and T3 Code's own stylesheet, not a screenshot of a running app._

## Contents

- [Where to turn it on or off](#where-to-turn-it-on-or-off)
- [Which projects take part](#which-projects-take-part)
- [The worky.json rules](#the-workyjson-rules)
- [Working hours](#working-hours)
- [The Reviews section](#the-reviews-section)
- [My PRs](#my-prs)
- [What the thread is doing](#what-the-thread-is-doing)
- [Pop-ups](#pop-ups)
- [Options in Settings](#options-in-settings)
- [How often GitHub is asked](#how-often-github-is-asked)
- [GitHub cost](#github-cost)
- [Problems and messages](#problems-and-messages)
- [Known limits](#known-limits)

## Where to turn it on or off

Settings → T3 Code Extras → **Reviews** tab (or the **Overview** tab). It is on by default. Its options are
on the same tab, under the switch (see [Options in Settings](#options-in-settings)). With the feature off, `gh` is never
run.

## Which projects take part

- Every T3 project whose folder is a git checkout with a GitHub remote: `origin`, or else the first GitHub remote.
- Projects whose repository has a `worky.json` with `reviewTimeHours` get the countdown.
- Projects on GitHub without review time are shown too, unless you turn **Include projects without worky.json**
  off in the extras settings. Their requests have a grey stripe and how long ago they were asked, never amber or overdue, and they
  get only the "review requested" pop-up. They come after the projects with review time. My PRs works for them as
  usual.
- Settings are per GitHub repository, however many T3 projects it has (worktree projects included). Whether a
  repository has review time is decided per repository too, so a worktree project on a branch without
  `worky.json` follows its repository.
- With no T3 project on GitHub, the section is hidden. The extras settings say so instead.

## The worky.json rules

The rules follow [Worky's README](https://github.com/Luksys3/worky#review-time). They are reimplemented from that
description; no Worky code is used.

A `worky.json` at the root of the repository, for example in `acme/storefront`:

```json
{
  "baseBranch": "development",
  "reviewTimeHours": 8,
  "reviewTimeLabels": { "P0 Critical": 1, "P1 Urgent": 4 }
}
```

- `reviewTimeHours`: the hours of working time to review a pull request. It must be a positive number.
- `reviewTimeLabels` (optional): `{ "label": hours }`, its own limit for a pull request with that label.
  - When several of a pull request's labels match, the shortest limit wins.
  - Case is ignored. Labels that differ only by case count as one, with the shortest limit.
  - A matching label's limit is used even when it's longer than `reviewTimeHours`.
- Only the label that set the limit is shown on the row. Pull requests on the default limit show no label. The
  hover card shows all labels.

### The base-branch fallback

If the checked-out branch's `worky.json` is missing or has no `reviewTimeHours`, the one on the team's base branch
is used, so a checkout of an older branch still follows the team's rules:

1. `origin/<baseBranch>` when the working tree's `worky.json` names a `baseBranch`;
2. otherwise the remote's default branch (`origin/HEAD`).

It is read with `git cat-file blob <ref>:worky.json` from what was last fetched. Nothing is fetched, also not in a partial
clone (`--filter`), where the file may be missing until you check that branch out. Any git failure counts
as "no review time". A working-tree file that has `reviewTimeHours` always wins.

The extras settings show which file each project uses, for example "worky.json · 8h from origin/development" or
"no review time".

## Working hours

The countdown counts working hours only. They come from the first of these that is set:

1. **The extras settings**: the hours you set under **Working hours** (a time zone and a range per day).
2. **Worky's VS Code settings**: `worky.reviews.workingHours` and `worky.reviews.timeZone` in the user settings of
   VS Code, or else VS Code Insiders, or else Cursor. A day that isn't named there is a day off.
3. **The default**: Monday to Friday 09:00–17:00 in your Mac's time zone.

The format is Worky's: a day is `"09:00-17:00"`, several ranges are `"09:00-12:00, 13:00-17:00"`, and `""` is a
day off.

- The extras settings show which source is in use ("set here", "Worky's VS Code settings" or "the default").
- **Time zone** is a dropdown like **New thread provider**'s, with a search field. This Mac's zone is first, marked
  "(this Mac)", then UTC, then every zone under its region (Europe, America, …), each with its UTC offset now
  (`UTC+2`). Type part of a city or region, with spaces for the underscores (`new york`), or an offset (`utc+2`).
- A row per day, Monday to Sunday: a switch (off is a day off), then **from** and **to**, two dropdowns of times
  in 15-minute steps that you can also type into (`17` leaves 17:00 to 17:45). The end times show how long the
  range is (`8h 30m`). A saved time between the steps (08:50) stays in its place.
- **+** adds more hours later the same day (a second range, e.g. after a lunch break), **×** removes a range.
  Switching a day off and on again brings back the hours it had.
- A problem is shown under the day it belongs to, in red, as T3's own settings show an invalid field: an end that
  isn't after its start ("End must be after start (18:00)", with the end time outlined), ranges that overlap, or a
  time that doesn't exist (`09:75`). Nothing is saved until it's fixed ("Not saved until the hours are fixed."
  below the days). Changes apply right away otherwise.
- Saved hours the editor can't read (Worky's `"1300-1700"`) are shown as they are saved, under their day, so you
  can pick the hours to replace them. A saved time zone that isn't one stays in the dropdown, marked, next to this
  Mac's zone.
- **Copy Monday to Tue–Fri** gives Tuesday to Friday Monday's hours.
- **Reset to Worky's settings** (when VS Code has them) or **Reset to default** goes back to the next source.
- Unknown day names or a week with no working time at all are errors. The default hours are used then.
- Daylight saving time is handled. Public holidays are not skipped.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/working-hours-dark.png">
  <img src="../images/working-hours-light.png" width="720" alt="Working hours: the time zone, then a row per day with a switch and from and to times; Monday has two ranges, Friday to Sunday are days off">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/working-hours-time-zone-dark.png">
  <img src="../images/working-hours-time-zone-light.png" width="720" alt="The time zone dropdown while searching: new york leaves America, New York, UTC-5">
</picture>

_Rendered with made-up data: the real page code and T3 Code's own stylesheet, not a screenshot of a running app._

## The Reviews section

- It sits under T3 Code's search field. While the sidebar shows only some projects, T3 Code's button that shows all of
  them again is between the two. Reviews lists every project's requests either way.
- Only pull requests that request **your** review count. Drafts don't.
- Requests that ask only your team are shown without a timer, with a dashed grey stripe. **Team requests** in the extras settings
  shows them as rows, folds them into one line (the default) or hides them.
- The clock starts at the latest request for you, or when the pull request was marked ready if that was later.
- The stripe is green with time left, amber from **Warn earlier** (default: 1 hour left) and red when overdue.
- Rows are grouped by project, and the most urgent come first. Collapsed, the header shows the most urgent times.
- Countdowns are redrawn every minute from what was last fetched. Redrawing asks GitHub nothing.
- The label that set the limit is a soft pill in the label's own GitHub color, in every timer style and in the hover
  card. Very light, very dark and pale colors are mixed with more of the text color, so the label stays readable in
  the light and the dark theme. A label without a usable color is grey.
- A long label is shortened with "…", so the author stays in the row. The hover card has the full name.
- A pull request with a thread says what the thread is doing: see [What the thread is doing](#what-the-thread-is-doing).
- Hovering a row shows the full title, all labels, the exact times and the thread.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/review-reminders-timer-styles-dark.png">
  <img src="../images/review-reminders-timer-styles-light.png" width="660" alt="The four timer styles with the same rows: Stripe, Deadline clock, Filling pill and Bar">
</picture>

_Rendered with made-up data: the real sidebar code and T3 Code's own stylesheet, not a screenshot of a running app._

### Clicking a row

- A click opens the pull request's thread: a thread of any T3 project of that repository (worktree projects
  included) whose folder or branch is the pull request's head branch. With several, the most recently updated one
  opens.
  - The thread a click made for the pull request always counts, whatever its branch, also after a restart. An unsent
    draft of it opens again too. If you use that draft for something else (T3 Code's own **New thread** takes it
    over, or you pick another branch in it), it no longer counts.
  - Archived, deleted and subagent threads don't count.
  - A pull request from a fork matches a thread only by the pull request's link in it.
  - A head branch equal to the repository's default branch never matches the project's main folder.
- The sidebar stays where it is after a click on a row, so the next row is right there. T3 Code itself
  scrolls its thread list to a thread that opens. It still does when you open one any other way: with the keyboard,
  from search, a notification or a link.
- The row of the open thread is marked: see [The open thread](#the-open-thread).
- Without a thread, T3 Code checks the branch out into a new worktree, runs the project's setup script and opens a
  new, empty thread on it. This is the same as T3 Code's own pull request checkout, one checkout at a time per
  folder. The worktree is on the pull request's head branch.
  - If the checkout fails, a message says so, and the new thread gets a worktree **from** the head branch when you
    send the first message. T3 Code always makes a new branch for such a worktree and names it itself
    ("t3/…"). The thread still gets the pull request's name and link. Click the row again before sending to retry
    the checkout. For a fork, the message only explains.
- The new thread opens right away, locked until it's ready: until the checkout is done and, if the project has a
  setup script, until that script has finished.
  - While it's locked, the composer shows **Running setup… You can type once it's done.** Typing and sending are
    off, and so are the **Quick actions** buttons. The setup terminal shows the script's output as usual.
  - **Use now** in that banner unlocks the thread at once. Use it for a setup script that leaves a server or a
    watcher running.
  - The row shows a spinner with **Preparing…**, then **Running setup…**, and a pop-up says the same. Clicking
    the row again meanwhile opens the same thread. It never makes a second one.
  - The script counts as finished when its terminal has had no command running for a moment and a half, or has
    exited or closed. If no command shows up within 10 seconds (a script quicker than T3 Code's check), the thread
    unlocks then.
  - If the checkout fails, the thread unlocks at once, and a pop-up says what went wrong. A failing setup script
    ends its terminal, so the thread unlocks and the error is in that terminal.
  - After 3 minutes the thread unlocks anyway, and the pop-up says the script is still running.
  - Without a setup script, the thread unlocks right after the checkout (within about a second and a half).
  - Only threads made by a click here are locked. The lock is kept in memory, so reloading T3 Code unlocks
    them.
- The new thread is named after the pull request, as its row shows it: "#123 Fix the login redirect", cut at 100
  characters. It works the same from Reviews and My PRs.
  - The name shows from the moment the thread opens, while it is still an unsent draft: on its row in T3 Code's
    sidebar (instead of the setup terminal's label, such as "setup-setup", or what you type in the composer) and
    in the chat header (instead of "New thread").
  - T3 Code names a new thread itself when its first message is sent: from the message, or from a terminal it
    refers to (a setup script's terminal is named after the command it runs, such as "pnpm"), then with its title
    model. Once that is done, the thread is renamed with T3 Code's own **Rename thread**, so later naming leaves
    it alone. If T3 Code's title still arrives afterwards, the name is set again.
  - Rename it yourself and your name stays.
  - A renamed thread still opens from its row: threads are never matched by name.
- The new thread uses the provider, model and reasoning chosen under **New thread provider** in the extras settings: the repository's own
  choice, else the global one. With **T3 default** (the default) it gets what T3 Code picks for any new thread. If
  a chosen provider instance or model is gone or turned off, the next choice is used (repository → global → T3
  default). If only the reasoning level is gone, the model's default is used. The extras settings mark both as
  unavailable.
- Right-click for **New thread**, **Open on GitHub**, **Snooze 1h** and **Hide this PR**.

### The open thread

The row of the thread you have open is marked in Reviews and My PRs, with the background T3 Code gives the open thread
in its own list. Its stripe, timer and state keep their colors.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/review-reminders-open-row-dark.png">
  <img src="../images/review-reminders-open-row-light.png" width="256" alt="Reviews with three rows; the first one, overdue, is open: it has a filled background and a thin border, and keeps its red stripe and timer">
</picture>

_Taken from T3 Code's own page with made-up projects, threads and pull requests._

- The mark follows the open thread however you opened it: from a row, T3 Code's list, the keyboard or a link. It goes
  away when another thread or page is open.
- The new thread a click makes is marked too, from the moment its draft opens.
- With several threads for one pull request, only the one a click on the row opens counts.
- Screen readers hear it as the current one (`aria-current`).

## My PRs

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/review-reminders-my-prs-dark.png">
  <img src="../images/review-reminders-my-prs-light.png" width="352" alt="My PRs under Reviews, with Changes requested, Approved and CI failing rows">
</picture>

_Rendered with made-up data: the real sidebar code and T3 Code's own stylesheet, not a screenshot of a running app._

My PRs lists only your open pull requests that need you:

- changes requested,
- new comments (ones you haven't seen),
- CI failing: as on GitHub's page, only the newest run of each workflow counts, so a cancelled run that a newer one
  replaced doesn't,
- merge conflicts,
- approved: until you open its thread or mark it seen. Something new (a new approval, comment, CI failure or
  conflict) brings it back.

Hidden:

- pull requests that are just waiting for a review, unless **Also show PRs waiting for review** is on in the extras settings
  (it is off by default);
- merged and closed pull requests, always.

New comments still count while a pull request is hidden. With nothing to do the header says "nothing to do ✓",
and projects with no rows left disappear.

Its row menu has **Open thread** (or **New thread**), **Send review comments to thread**, **Open on GitHub** and
**Mark as seen**. **Send review comments to thread** fetches the reviewers' comments in full and puts them into the
thread's composer as a draft, below anything already there. It is never sent for you. Without a thread, the
comments are copied to the clipboard instead.

My PRs can be turned off in the extras settings (**Show my PRs**), or per repository.

## What the thread is doing

In Reviews and My PRs, in every timer style, the second line of a row with a thread says how the thread is doing (in
Filling pill, the first line):

| The row says        | Icon                     | Meaning                                                                        |
| ------------------- | ------------------------ | ------------------------------------------------------------------------------ |
| **thread**          | blue dot                 | There is a thread, and no result to show: nothing has run, or you stopped it.  |
| **working**         | blue spinner             | A turn is running or queued, or background work or a subagent hasn't finished. |
| **done**            | green, check             | The last turn finished and nothing is running.                                 |
| **needs you**       | amber, exclamation       | It waits for you: a question, an approval, or something only you can do.       |
| **failed**          | red, cross               | The last turn stopped with an error or at a usage limit.                       |
| **requested again** | blue, arrow turning back | Reviews only: your review was requested again after the last turn started.     |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/review-reminders-thread-states-dark.png">
  <img src="../images/review-reminders-thread-states-light.png" width="334" alt="Rows in Reviews whose second line ends with requested again, failed, needs you, done, working and thread, each with its icon; a row without a thread shows only the author">
</picture>

_Rendered with made-up data: the real sidebar code and T3 Code's own stylesheet, not a screenshot of a running app._

- **Done is about the thread, not the pull request.** It doesn't mean that the pull request is approved, reviewed or
  fine. The hover card says so too.
- **A result counts only for the latest request.** When your review is requested again after the thread's last turn
  started, that turn looked at the code from before, even if it finished later. The row then says **requested again**
  instead of **done** or **failed**, until you send a message in the thread. **working** and **needs you** always show.
  - If it's the first request for you, or the pull request was only marked ready for review since, the row says
    **thread**, and the hover card says why.
  - A team request counts the same way when one team is asked. With several teams, or when GitHub's answer doesn't have
    the time of the request, the row keeps the thread's result.
- A new message puts the row back to **working**, then to its new result. This needs no check of GitHub.
- The states are T3 Code's own, the ones its sidebar shows on the thread itself, with these differences:
  - T3 Code marks a finished or failed thread only until you open it. The row keeps **done** and **failed** until the
    next turn.
  - T3 Code's "Waiting" (for background work, a subagent or another thread) is **working** here.
  - A command left running on its own, such as a dev server, doesn't count as work, as in T3 Code.
  - A thread T3 Code lost its connection to while it worked says **thread**.
- With several threads for one pull request, it's the one a click on the row opens.
- **Preparing…** and **Running setup…** go first.
- In a narrow sidebar the label and the author are shortened, never the state.
- In a T3 Code build where its thread status can't be found, the row says **thread** only.

## Pop-ups

A pop-up in T3 Code, and a macOS notification while T3 Code is in the background, comes once for each of these:

| When                             | Buttons                               |
| -------------------------------- | ------------------------------------- |
| A review is requested            | Open thread or New thread, Later      |
| A review turns amber             | Open thread or New thread, Later      |
| A review is overdue              | Open thread or New thread, Snooze 1h  |
| Changes are requested on your PR | Open thread or Open on GitHub, GitHub |
| Your PR is approved              | Open on GitHub, Later                 |
| A new comment on your PR         | Open thread or Open on GitHub, Later  |

- Projects without review time only get the "review requested" pop-up.
- For new comments, only the newest five pop up.
- Nothing pops up for what was already there when T3 Code started checking.
- **Pop-ups**, **Pop-ups for reviews** and **Pop-ups for my PRs** in the extras settings turn them off.

## Options in Settings

All on the **Reviews** tab of **Settings → T3 Code Extras**, under the **Review reminders** switch, in four
sections. Changes apply right away, with no restart. With the switch off, only the switch is shown.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/extras-tab-reviews-dark.png">
  <img src="../images/extras-tab-reviews.png" width="800" alt="The Reviews tab: the switch, then Sidebar with the timer styles, Pop-ups, Schedule with the working hours per day, and Projects, with made-up repositories">
</picture>

_Rendered with made-up data: the real page code and T3 Code's own stylesheet, not a screenshot of a running app._

| Section  | Option                              | Default    | What it does                                                         |
| -------- | ----------------------------------- | ---------- | -------------------------------------------------------------------- |
| Sidebar  | Timer style                         | Stripe     | Stripe, Deadline clock, Filling pill or Bar, with live previews.     |
| Sidebar  | Team requests                       | Folded     | Rows, Folded or Hide.                                                |
| Sidebar  | Show my PRs                         | On         | The My PRs list.                                                     |
| Sidebar  | Also show PRs waiting for review    | Off        | Also your PRs with nothing for you to do yet.                        |
| Pop-ups  | Pop-ups                             | On         | All pop-ups and notifications.                                       |
| Pop-ups  | Pop-ups for reviews                 | On         | Requested, amber and overdue.                                        |
| Pop-ups  | Pop-ups for my PRs                  | On         | When a review or a comment arrives.                                  |
| Schedule | Working hours                       |            | See [Working hours](#working-hours).                                 |
| Schedule | Warn earlier                        | 1h left    | When the stripe turns amber: 15 min, 30 min, 1h, 2h or 4h left.      |
| Schedule | Check GitHub every                  | 5 / 15     | Minutes, for projects with review time and for the others. 1–120.    |
| Projects | Include projects without worky.json | On         | The default for repositories without review time, new ones included. |
| Projects | New thread provider                 | T3 default | The provider, model and reasoning of a thread made from a row.       |
| Projects | One row per repository              |            | Show, Check every, My PRs and its own New thread provider.           |

### New thread provider

A thread made from a Reviews or My PRs row gets this provider instance and model, as if you had picked them in its
composer. The list is T3 Code's own: every provider instance by its name (Codex, Claude, or your own instances),
with its models. New instances and models show up there by themselves.

The choice is a dropdown that looks like T3 Code's own selects. Click it (or focus it and press ↓, Enter or
Space) and type to search: every word must be in the instance's name or the model's name, in any case (`claude
opus`). ↑/↓ move, Enter picks, Escape or a click outside closes. The list starts with **Default (…)** and **T3
default**, then one group per provider instance with its models; an instance that is off is greyed out and can't
be picked.

The closed dropdown shows the instance and the model, version included. In a repository's row it uses the free
space next to the other settings; in a narrow window it goes on a line of its own. If a name still doesn't fit, the
instance's name is shortened with "…", never the model's, and the tooltip has the whole name. The settings page
doesn't cut off the open list: it opens above the dropdown when there is too little room below.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/new-thread-provider-dark.png">
  <img src="../images/new-thread-provider-light.png" width="560" alt="New thread provider: a repository row set to Default, and the global choice open with T3 default and a group per provider instance">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/new-thread-provider-search-dark.png">
  <img src="../images/new-thread-provider-search-light.png" width="560" alt="New thread provider while searching: claude son leaves only Work Claude's Sonnet">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/new-thread-provider-closed-dark.png">
  <img src="../images/new-thread-provider-closed-light.png" width="560" alt="Repository rows with their own New thread provider: T3 default, Default (…), and a chosen model with its Reasoning; the global choice above them has one too">
</picture>

- The global **New thread provider** (in Projects) is used for every repository set to **Default**. **T3 default**
  leaves the choice to T3 Code.
- Each repository row has its own **New thread provider**: **Default (…)** follows the global choice (the brackets
  say what that is now), **T3 default** leaves it to T3 Code for this repository, or pick an instance and model.
- A choice that no longer exists (a removed instance, a renamed model) or an instance that is off is shown as
  "unavailable" (in red, at the top of the list), and is skipped silently: a repository's choice falls back to the global one, the global one to
  T3 Code's default. The repository row says which one is used instead.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/new-thread-provider-off-dark.png">
  <img src="../images/new-thread-provider-off-light.png" width="560" alt="A saved choice on a provider instance that is off: marked in red in its greyed-out group, and the trigger outlined">
</picture>
- If you already picked a model yourself in the project's unsent new-thread draft, your pick is kept.

#### Reasoning

Next to a chosen model, a second dropdown sets how much it thinks. The levels and their names are T3 Code's own for
that model.

- **Default (High)**, the first entry, is the model's own default, named when T3 Code tells it. Nothing is saved
  for it, so it follows T3 Code when that changes.
- There is no **Reasoning** when the model has no levels, with **T3 default**, or while a repository follows the
  global choice. Such a repository uses the global reasoning too; one with its own provider uses only its own.
- Choosing another model keeps the level if that model has it, else it goes back to the default.
- A saved level the model no longer has is outlined in red, and the row says which default is used instead. The
  thread opens as usual.
- It counts for new threads only. A thread that exists keeps its own reasoning. Other options of the model, such as
  fast mode, are what T3 Code picks.

### Per-repository settings

The **Projects** section has one row per GitHub repository, however many T3 projects it has. The row's name, icon
and `worky.json` source come from the main checkout, not a worktree folder, and its subtitle says how many T3
projects it covers.

- **Show** (the switch on the right): off hides the repository from the sidebar and greys out its other settings.
  A hidden repository is never queried.
- **Check every**: this repository's own interval. Empty means the default of its group, shown greyed out with
  "default".
- **My PRs**: My PRs for this repository.
- **New thread provider**: see above.

These settings line up from row to row, also when they wrap onto a second line in a narrow window. A long
provider name is cut short; point at it to see all of it.

New repositories get the defaults, with no restart (the extras settings reload their list every 30 seconds). The settings of a
repository you haven't had for 30 days are removed. Settings saved by earlier versions are kept as they are.

## How often GitHub is asked

- Projects with review time are checked every 5 minutes by default, the others every 15. Both can be changed in
  the extras settings, and each repository can have its own interval.
- Checks run only while a T3 Code window is in front and the sidebar shows. In the background, at most every 15
  minutes.
- When a window comes back to the front after being away for at least the shortest interval, it checks the
  repositories that are at least half way to due.
- A project T3 Code didn't list at the last check is checked as soon as it appears, also right after a start, when
  T3 Code draws its sidebar before its projects are loaded.
- ⟳ in the section header checks now.
- **Every check is one `gh api graphql` call** (two when the CI of a pull request of yours looks failing) for all the repositories that are due. Repositories due soon (within
  the next quarter of their interval) are taken along, so the intervals line up: with three 5-minute and four
  15-minute projects, a focused hour makes 13 calls, not 52.
- The second call reads the checks of all your pull requests that look failing, to leave out the replaced runs. Only
  more than 100 checks on a pull request, or more than 40 such pull requests, take further calls (five at most). When
  it fails, or there are too many checks, the row shows GitHub's own summary, which counts replaced runs too.
- Never more than one check a minute. A ⟳ inside that minute waits.
- At most 25 repositories go in one call. The most overdue go first; the rest wait for the next minute.
- Review comments are fetched in full only when you send them to a thread.
- Git facts of a project (remote, `worky.json`, default branch) are kept for 5 minutes, or until `worky.json`
  changes.

## GitHub cost

The calls count against your own GitHub API limit (GraphQL points), as the GitHub CLI's login is yours. Measured
with `rateLimit(dryRun: true)` on a public repository:

| Repositories in one call  | With My PRs      | Without My PRs |
| ------------------------- | ---------------- | -------------- |
| 1                         | 3 points         | 1 point        |
| 25                        | 63 points        | 23 points      |
| 10, 3 of them with My PRs | 14 points in all | —              |

The second call, for the pull requests whose CI looks failing, costs 1 point (measured with 1 to 50 of them).

GitHub's limit is 5,000 points an hour. When close to it (under a fifth left, or less than ten times the next
check's cost), or after a rate-limited answer, it waits for GitHub's reset time, and the section shows **Retry at
HH:MM**.

Only the GitHub repositories of your T3 projects that are switched on in the extras settings are asked about. With none, or with
the feature off, `gh` is never run.

## Problems and messages

These show as a note in the section. The rest of the section keeps working.

- **GitHub CLI isn't signed in**: run `gh auth login` in a terminal, then **Retry**.
- **GitHub CLI isn't installed**: install it from [cli.github.com](https://cli.github.com).
  After either of these it waits 2 minutes before it asks again.
- **Rate limited**: see [GitHub cost](#github-cost).
- **A broken `worky.json`**: the note names the project and line, with **Open file**. Other projects still work.
- **A `worky.json` that isn't read**: it is a folder, a link to a file outside the project, not a plain file, or larger
  than 1 MB. The note says which. **Open file** is only there for a plain file. A link to a file inside the project is
  read, but not opened: macOS chooses the program by what the link leads to.

## Known limits

- Public holidays are not skipped.
- The section relies on T3 Code's sidebar. Each place in it is found by several clues, so one renamed part of T3 Code
  doesn't take the section away; if a place can't be told for sure, the section is left out and `status` says why.
- Only `gh` is used. Without it, or signed out, there is nothing to show.
- Base-branch `worky.json` files are read from what was last fetched. Run `git fetch` to pick up a change.
- Clicking a row without a thread relies on T3 Code's own pull request checkout. If a T3 Code build changes it,
  you get a draft that asks for a worktree from the head branch instead, on a branch T3 Code names (see
  [Clicking a row](#clicking-a-row)), and `status` and `plan` show a `WARNING`.
- Threads made by version 0.6.5 or older on T3 Code builds 6574 and later, on a branch T3 Code named and without
  the pull request's link, are not found from their row. Nothing says for sure which pull request they are for.
  Link the pull request in the thread, and it is found.
- Naming the new thread relies on T3 Code's **Rename thread**. If a T3 Code build changes it, T3 Code names the
  thread itself.
- Waiting for the setup script relies on T3 Code's terminal status. If a T3 Code build changes it, the thread
  unlocks right after the checkout. A setup script that leaves a command running (a watcher or a server) keeps
  the thread locked for 3 minutes, unless you press **Use now**.
- Locking the composer relies on T3 Code's worktree-setup state and its composer banners. If a T3 Code build
  changes them, the thread opens unlocked, and only the row and the pop-up say the setup runs. If only the
  composer's voice-input state changed, the banner shows and sending is off, but typing is not.
- Showing the name on the unsent draft relies on T3 Code's draft row in the sidebar and its builder of a draft's
  thread (the chat header). If a T3 Code build changes one of them, that place shows T3 Code's own label until
  the first message.
- Keeping the sidebar in place after a click relies on T3 Code's own switch for not scrolling to an opened thread. If a
  T3 Code build changes it, the sidebar scrolls to the thread as before. The rest works, and `plan` says so.
- **New thread provider** relies on T3 Code's provider list and its draft model selection. If a T3 Code build
  changes them, the setting has no effect and new threads get T3 Code's default. If only the
  reasoning levels can't be found, there is no **Reasoning** dropdown and T3 Code picks the level.
- A T3 Code pop-up has at most two buttons. **Open on GitHub** is always in the row menu.

[Back to README](../../README.md)
