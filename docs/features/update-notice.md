# Update notice and restart

[Back to README](../../README.md)

When a new T3 Code Extras release is out, an update button appears at the bottom of the sidebar, next to T3 Code's
own. Its dialog shows what's new, one click installs the release, and a second one restarts T3 Code to load it.
Nothing is installed or restarted until you click, unless you switch on
[Install updates automatically](#install-updates-automatically).

<img src="../images/update-notice-sidebar.png" width="300" alt="Update button at the bottom of the sidebar, with the tooltip t3code-extras v2.4.0 available and the first three changes of that made-up release">

It also tells you [before you update T3 Code itself](#before-you-update-t3-code) whether T3 Code Extras works with the
new T3 Code build.

## Where to turn it on or off

- Settings → T3 Code Extras → Updates tab → **Update notice**. It is on by default. While it is off, no update check is
  made at all.
- **Update check**, in the same section, says when GitHub was last asked and what it found. **Check now** asks
  again right away. See [The update check](#the-update-check).
- **Install updates automatically**, in the same section, is off by default. See
  [Install updates automatically](#install-updates-automatically).
- **Restart T3 Code**, in the same section, is **Never** by default. See [Automatic restart](#automatic-restart).

## Updating from the sidebar

1. Click the update button. Hovering it shows the first changes of the new release.
2. Read [what's new](#whats-new) and click **Update**. The release is downloaded, its checksum is checked and
   it is installed.
3. Click **Restart T3 Code** in the same dialog. T3 Code quits as usual (running agents and terminal commands
   stop) and opens again with the new release.

<img src="../images/update-notice-dialog.png" width="480" alt="Update t3code-extras dialog: What's new in v2.4.0, v2.3.1 and v2.3.0 with made-up notes, Full release notes, Cancel and Update">

Running the [install command](../install.md) again also updates.

## What's new

The dialog lists the release notes of every release after the one you run, newest first, so skipping a few
releases doesn't hide anything. Each release has its own **What's new in v…** part with how long ago it came out.
Long notes scroll; **Full release notes** below them opens the releases page on GitHub.

- Only what's new is shown. The install command and restart steps at the end of every release are left out: the
  dialog's **Update** button does that for you.
- The notes are drawn like T3 Code's own release notes: headings, bullet points, **bold**, `code` and links. Nothing
  in them is run or shown as HTML.
- Links open in your browser, and only links to the T3 Code Extras repository on GitHub are links at all. A pull
  request number such as #23 links to that pull request.
- After **Update**, while T3 Code waits for its restart, the dialog shows the same notes.

## Before you update T3 Code

When T3 Code offers an update of its own, the tooltip of T3 Code's update button gets one more line:

| What it says                                              | What it means                                                                               |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Works with your T3 Code Extras                            | Go ahead.                                                                                   |
| Wait with this update: Reviews … don't work on it yet     | You would be without these features until the next release. The button gets an amber dot.   |
| Update T3 Code Extras to v2.4.1 first, then this          | A newer release already works with that build, yours doesn't fully. Also with an amber dot. |
| Not tested with T3 Code Extras yet, usually within 35 min | The build is too new to know.                                                               |
| Not tested with your T3 Code Extras                       | Only the latest release is tested, or a newer T3 Code build is out already.                 |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/update-notice-t3-update-dark.png">
  <img src="../images/update-notice-t3-update.png" width="400" alt="Tooltip of T3 Code's update button for a made-up build: Wait with this update: Reviews and Quick actions don't work on it yet. The button has an amber dot">
</picture>

With an amber dot, the click that would install the update asks first. Downloading it never asks.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/update-notice-t3-question-dark.png">
  <img src="../images/update-notice-t3-question.png" width="480" alt="Update T3 Code now? Until a fix is out, you'd be without Reviews and My PRs in the sidebar, and Quick actions. Your settings are kept. Buttons: Update anyway and Wait for the fix">
</picture>

- **Wait for the fix** installs nothing. Once an installed T3 Code Extras works with the offered build, one message
  says "You can update T3 Code now".
- **Update Extras first** is there instead when a newer release already works. It opens the T3 Code Extras update.
- **Update anyway** always works: T3 Code goes on exactly as without T3 Code Extras.
- Only features you have switched on count. If it isn't clear what is affected, it says that something in Extras may
  not work.
- The question also comes for the update button in T3 Code's settings and for **Restart** after updating several
  machines. **Check for Updates…** in the menu has a question of T3 Code's own; the line is added to its text.
- The Updates tab shows the same line under **Update check**.

It never holds you back by mistake: if nothing is known about the build, GitHub can't be reached, or T3 Code changed so
much that its button isn't found, T3 Code updates as usual, without a question.

It doesn't ask when another device updates T3 Code on this Mac, or in the window T3 Code shows when it can't start.

**Where it knows this from.** Every new T3 Code Nightly build is [tested automatically](../t3-nightly-check.md) with the
latest T3 Code Extras release, and the results are public on GitHub. While T3 Code offers an update, T3 Code Extras
reads them with one request, in the rhythm of [the update check](#the-update-check), and stops once your version is
known to work. The answer is kept in `~/.t3code-extras/t3-check.json`. What counts is the exact pair: the build T3 Code
offers and the T3 Code Extras version installed on this Mac.

## The update check

- It runs only while T3 Code is open, about every ten minutes.
- One request asks for the 20 most recent releases: the newest one is the update, and their notes are what the
  dialog shows. They are kept with the check in `~/.t3code-extras/update-check.json`.
- After a failure it waits half an hour, so a GitHub rate limit can reset.
- **Check now** (Settings → T3 Code Extras → Updates) skips the ten minutes, at most once every 30 seconds for all
  windows together. While GitHub's rate limit is used up it still waits, and says until when.
- It stays quiet when GitHub can't be reached.
- If GitHub's public API doesn't answer with a release (rate limited, or no release it can see), it may ask the
  [GitHub CLI](https://cli.github.com), if installed, and then also download the update with it.
- It asks GitHub for the list of recent releases and, while T3 Code offers an update of its own, for the
  [test results](#before-you-update-t3-code) of that build. Nothing about you is sent.

## Install updates automatically

Off by default (Settings → T3 Code Extras → Updates tab). Switched on, a new release is installed in the background
and loads the next time T3 Code restarts. It is the same install as a click on **Update**: the same download and the
same checksum check. The downside: a bad release would reach you without asking too.

**When it installs.** Right after the regular [update check](#the-update-check) finds a newer release, so only while
T3 Code is open and **Update notice** is on. It asks GitHub nothing extra apart from the download. Switching it on
while an update already waits installs that one at once.

**When T3 Code restarts.** Installing never restarts T3 Code. [Restart T3 Code](#automatic-restart), right below it,
decides that:

| Restart T3 Code   | After an automatic install                                                                           |
| ----------------- | ---------------------------------------------------------------------------------------------------- |
| **Never**         | A notification says it is installed. It loads when you restart T3 Code.                              |
| **Ask first**     | A dialog asks, once nothing runs in T3 Code.                                                         |
| **Automatically** | T3 Code restarts by itself once idle. With both settings on, a new release loads without you at all. |

**What you see.** The update button in the sidebar stays, now with "installed": its dialog says the version was
installed automatically, shows what's new and has the **Restart T3 Code** button. The Updates tab says which version
was installed last and when, also after the restart.

**When it doesn't install:**

- **It failed** (no connection, a damaged download, T3 Code's files can't be written): the notice and the Updates tab
  say why. It is tried again after an hour, then six hours, then once a day; **Try again** in the notice does it
  right away.
- **The new version would lose a feature.** Before anything is replaced, the new version is built for your T3 Code. If
  it can't add a feature you have now, the normal update notice says which one, and **Update** installs it anyway.
- **You ran `revert`**, or the background job isn't installed: the switch says it is paused.
- **Another run is working on T3 Code** (a re-apply or a restart): it waits for the next look, about five minutes later.
- It never installs an older version than the one installed.

Switching it off stops future installs, also one that is still downloading. An install that already runs finishes, and
nothing is undone.

**Is it safe while agents run?** Yes. A running T3 Code keeps using the files it started with; the new ones are put
next to them and only read after a restart. The slow part (building the extras) runs at low priority.

## Automatic restart

T3 Code Nightly updates often, and each update replaces the patched files. A small background job (a launch agent)
re-applies the extras and shows a notification: restart T3 Code to load them.

**Restart T3 Code** (Settings → T3 Code Extras → Updates tab) decides what happens to that restart, after a
re-apply and after an update, from the sidebar or installed automatically:

| How               | What happens                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------ |
| **Automatically** | The background job restarts T3 Code for you once it is idle, within the time window you chose.               |
| **Ask first**     | A dialog asks: **Restart now**, **Later** (asked again in an hour) or **Don't ask again** (for this update). |
| **Never**         | Nothing is restarted. A notification says a restart is needed. This is the default.                          |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/extras-settings-restart-dark.png">
  <img src="../images/extras-settings-restart.png" width="600" alt="The Updates tab: Install updates automatically is on and says v2.5.0 was installed automatically and loads when T3 Code restarts; Restart T3 Code is set to Automatically, after 5 minutes away, any time, keep trying for 4 hours, with the line Restart pending since 15:12, waiting for threads to finish">
</picture>

With **Automatically**, three more options say when:

| Option                     | Choices                                                     | Default  |
| -------------------------- | ----------------------------------------------------------- | -------- |
| After you've been away for | 3, 5, 10 or 30 minutes without keyboard or mouse input      | 3 min    |
| When                       | Any time, Outside working hours, or Between a from–to range | Any time |
| Keep trying for            | 1 hour, 4 hours or a day                                    | 1 hour   |

- **Outside working hours** uses the working hours of Review reminders (Reviews tab → Schedule). The background job
  gets a copy whenever they change in the extras settings or the Updates tab is opened.
- **Between** uses this Mac's clock and may cross midnight, e.g. 18:00 to 08:00.
- Outside the window it doesn't check at all. **Keep trying for** counts only time inside the window, added up
  over its openings: with 18:00 to 08:00 and **A day**, it gives up during the second night. Then the row says
  "Gave up after trying for a day" and a notification asks you to restart T3 Code.
- If you switched on the earlier **Restart T3 Code automatically** switch, you now have **Automatically** with
  the same timing (3 minutes, any time, one hour). If it was off, you have **Never**.

The row also shows what the background job is doing, e.g. "Restart pending since 14:57 — waiting until you're
idle", "Gave up after trying for a day" or, after **Later**, when it asks again.

How it behaves:

- While a restart waits, the background job checks every two minutes. With nothing to restart it doesn't. It restarts
  only when T3 Code is idle:
  - no agent run is live in T3 Code's own records (read only),
  - no command is running in one of its terminals,
  - and you aren't using it (no input for the time you chose, or another app in front).
- **Ask first** asks only while no agent run is live and no terminal command runs, and only while you're at the
  Mac. **Later** is the default button, so a Return typed into another app as the dialog appears never restarts
  T3 Code. After **Restart now** it checks again; if something started meanwhile, it doesn't restart, tells you
  and asks again in an hour.
  The question is a macOS dialog, not one inside T3 Code: after a T3 Code update, the running T3 Code doesn't have
  the extras yet. A dialog left unanswered for 10 minutes counts as **Later**.
- It doesn't restart a T3 Code that started less than 10 minutes ago. After a T3 Code update, T3 Code's updater
  opens the new version itself, and the extras are re-applied about half a minute later: quitting it again right
  then would be a second restart you didn't ask for. Settings shows "waiting until T3 Code has run for 10
  minutes", and the usual rules apply after that.
- It asks T3 Code's main process to quit, the same as the Quit menu. T3 Code closes its terminals and server
  itself. The job waits for it to exit and opens the app again. It never forces anything.
- It checks that T3 Code really started again: the new T3 Code must stay running and start its server (or, with
  its local environment switched off, stay running for 20 seconds). A T3 Code that quits again right after it
  was opened doesn't count: the job waits a few seconds and opens it again, up to three times. If it still isn't
  running, you get a notification to open it yourself; it never says "was restarted" unless T3 Code is running.
- Every restart is logged in `~/.t3code-extras/apply.log`.
- Shells left idle at their prompt in T3 Code's terminals are closed by the restart.
- If T3 Code stays busy for the time chosen under **Keep trying for**, or the job can't tell, it doesn't restart
  and asks you to instead.
- The setting is kept in `~/.t3code-extras/config.json`, because the background job runs outside T3 Code.
- Before a restart it reads T3 Code's state database (`~/.t3/userdata`) without changing it.

## Known limits

- The restart stops running agents and terminal commands, the same as quitting T3 Code. The automatic restart
  waits for them, the button in the dialog doesn't.
- **Install updates automatically** and the **Restart T3 Code** options are disabled when T3 Code runs in a browser instead of the desktop app.
- The dialog of **Ask first** is shown by the background job, which waits for your answer (up to 10 minutes)
  before it looks at the app again.

[Back to README](../../README.md)
