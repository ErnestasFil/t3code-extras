# Update notice and restart

[Back to README](../../README.md)

When a new T3 Code Extras release is out, an update button appears at the bottom of the sidebar, next to T3 Code's
own. One click installs it, and a second one restarts T3 Code to load it. Nothing is installed or restarted until
you click.

<img src="../images/update-notice-sidebar.png" width="300" alt="Update button at the bottom of the sidebar, with the tooltip t3code-extras v0.2.0 available">

## Where to turn it on or off

- Settings → T3 Code Extras → Updates tab → **Update notice**. It is on by default. While it is off, no update check is
  made at all.
- **Restart T3 Code**, in the same section, is **Never** by default. See [Automatic restart](#automatic-restart).

## Updating from the sidebar

1. Click the update button.
2. Click **Update**. The release is downloaded, its checksum is checked and it is installed.
3. Click **Restart T3 Code** in the same dialog. T3 Code quits as usual (running agents and terminal commands
   stop) and opens again with the new release.

<img src="../images/update-notice-dialog.png" width="400" alt="Update t3code-extras dialog with Cancel and Update">

Running the [install command](../../README.md#install) again also updates.

## The update check

- It runs only while T3 Code is open, about every ten minutes.
- After a failure it waits half an hour, so a GitHub rate limit can reset.
- It stays quiet when GitHub can't be reached.
- If GitHub's public API doesn't answer with a release (rate limited, or no release it can see), it may ask the
  [GitHub CLI](https://cli.github.com), if installed, and then also download the update with it.
- It only asks GitHub for the latest release. Nothing about you is sent.

## Automatic restart

T3 Code Nightly updates often, and each update replaces the patched files. A small background job (a launch agent)
re-applies the extras and shows a notification: restart T3 Code to load them.

**Restart T3 Code** (Settings → T3 Code Extras → Updates tab) decides what happens to that restart, after a
re-apply and after an update from the sidebar:

| How               | What happens                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------ |
| **Automatically** | The background job restarts T3 Code for you once it is idle, within the time window you chose.               |
| **Ask first**     | A dialog asks: **Restart now**, **Later** (asked again in an hour) or **Don't ask again** (for this update). |
| **Never**         | Nothing is restarted. A notification says a restart is needed. This is the default.                          |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/extras-settings-restart-dark.png">
  <img src="../images/extras-settings-restart.png" width="600" alt="The Updates tab: Restart T3 Code set to Automatically, after 5 minutes away, outside working hours, keep trying for 4 hours, with the line Restart pending since 14:57, waiting until your working hours are over">
</picture>

With **Automatically**, three more options say when:

| Option                     | Choices                                                     | Default  |
| -------------------------- | ----------------------------------------------------------- | -------- |
| After you've been away for | 3, 5, 10 or 30 minutes without keyboard or mouse input      | 3 min    |
| When                       | Any time, Outside working hours, or Between a from–to range | Any time |
| Keep trying for            | 1 hour, 4 hours or a day                                    | 1 hour   |

- **Outside working hours** uses the working hours of Review reminders (Reviews tab → Schedule). The background job
  gets a copy whenever they change in Labs or the Updates tab is opened.
- **Between** uses this Mac's clock and may cross midnight, e.g. 18:00 to 08:00.
- Outside the window it doesn't check at all. **Keep trying for** counts only time inside the window, added up
  over its openings: with 18:00 to 08:00 and **A day**, it gives up during the second night. Then the row says
  "Gave up after trying for a day" and a notification asks you to restart T3 Code.
- If you switched on the earlier **Restart T3 Code automatically** switch, you now have **Automatically** with
  the same timing (3 minutes, any time, one hour). If it was off, you have **Never**.

The row also shows what the background job is doing (made-up times):

| State                                    | The row                                                                                                                                                                                                                                                                      |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Automatically, waiting until you're idle | <picture><source media="(prefers-color-scheme: dark)" srcset="../images/extras-settings-restart-idle-dark.png"><img src="../images/extras-settings-restart-idle.png" width="560" alt="Restart pending since 14:57, waiting until you're idle"></picture>                     |
| Automatically, outside working hours     | <picture><source media="(prefers-color-scheme: dark)" srcset="../images/extras-settings-restart-window-dark.png"><img src="../images/extras-settings-restart-window.png" width="560" alt="Restart pending since 14:57, waiting until your working hours are over"></picture> |
| Automatically, between 18:00 and 08:00   | <picture><source media="(prefers-color-scheme: dark)" srcset="../images/extras-settings-restart-between-dark.png"><img src="../images/extras-settings-restart-between.png" width="560" alt="Restart pending since 14:57, waiting for 18:00 to 08:00"></picture>              |
| Automatically, gave up                   | <picture><source media="(prefers-color-scheme: dark)" srcset="../images/extras-settings-restart-gaveup-dark.png"><img src="../images/extras-settings-restart-gaveup.png" width="560" alt="Gave up after trying for a day: restart T3 Code to load the new extras"></picture> |
| Ask first, after Later                   | <picture><source media="(prefers-color-scheme: dark)" srcset="../images/extras-settings-restart-ask-dark.png"><img src="../images/extras-settings-restart-ask.png" width="560" alt="Restart pending since 14:57, you chose Later; asking again at 15:57"></picture>          |
| Never                                    | <picture><source media="(prefers-color-scheme: dark)" srcset="../images/extras-settings-restart-never-dark.png"><img src="../images/extras-settings-restart-never.png" width="560" alt="T3 Code still runs the previous extras: restart it to load the new ones"></picture>  |

The **Ask first** question, drawn as a mock (the real one is a standard macOS dialog with the same text and
buttons):

<picture><source media="(prefers-color-scheme: dark)" srcset="../images/extras-settings-restart-dialog-mock-dark.png"><img src="../images/extras-settings-restart-dialog-mock.png" width="420" alt="Mock of the Ask first dialog: T3 Code (Nightly) needs a restart to load T3 Code Extras, with the buttons Don't ask again, Restart now and Later (the default)"></picture>

How it behaves:

- The background job checks every two minutes and restarts only when T3 Code is idle:
  - no agent run is live in T3 Code's own records (read only),
  - no command is running in one of its terminals,
  - and you aren't using it (no input for the time you chose, or another app in front).
- **Ask first** asks only while no agent run is live and no terminal command runs, and only while you're at the
  Mac. **Later** is the default button, so a Return typed into another app as the dialog appears never restarts
  T3 Code. After **Restart now** it checks again; if something started meanwhile, it doesn't restart, tells you
  and asks again in an hour.
  The question is a macOS dialog, not one inside T3 Code: after a T3 Code update, the running T3 Code doesn't have
  the extras yet. A dialog left unanswered for 10 minutes counts as **Later**.
- It asks T3 Code's main process to quit, the same as the Quit menu. T3 Code closes its terminals and server
  itself. The job waits for it to exit and opens the app again. It never forces anything.
- It checks that T3 Code really started again and tries a few times. If it still isn't running, you get a
  notification to open it yourself.
- Every restart is logged in `~/.t3code-extras/apply.log`.
- Shells left idle at their prompt in T3 Code's terminals are closed by the restart.
- If T3 Code stays busy for the time chosen under **Keep trying for**, or the job can't tell, it doesn't restart
  and asks you to instead.
- The setting is kept in `~/.t3code-extras/config.json`, because the background job runs outside T3 Code.
- Before a restart it reads T3 Code's state database (`~/.t3/userdata`) without changing it.

## Known limits

- The restart stops running agents and terminal commands, the same as quitting T3 Code. The automatic restart
  waits for them, the button in the dialog doesn't.
- The **Restart T3 Code** options are disabled when T3 Code runs in a browser instead of the desktop app.
- The dialog of **Ask first** is shown by the background job, which waits for your answer (up to 10 minutes)
  before it looks at the app again.

[Back to README](../../README.md)
