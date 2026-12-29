# New branch

[Back to README](../../README.md)

Start a story in one step: a branch with exactly the name you type, its own worktree, a thread with the same name, and
one of your quick actions sent once everything is set up. T3 Code's own new-thread button makes up the branch name.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/new-branch-dark.png">
  <img src="../images/new-branch-light.png" width="846" alt="The sidebar with three buttons next to Search, the middle one for a new branch, and the New branch dialog with a project, the branch SHOP-214, the base development and the quick action Implement issue">
</picture>

_T3 Code's own page with made-up data: the button, and the dialog it opens._

## Where to turn it on or off

Settings → T3 Code Extras → Overview tab → **New branch button**. It is on by default. See
[Extras settings](labs-settings.md).

## The dialog

Click the button between T3 Code's filter and new-thread buttons, next to **Search**.

| Field            | What it is                                                                                                                                                                                            |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Project          | One entry per repository. Starts with the one you used here last, else the open thread's project.                                                                                                     |
| Branch or issue  | The branch, exactly as you type it. A pasted Linear issue link becomes its issue code: `https://linear.app/acme/issue/SHOP-214/round-the-totals` turns into `SHOP-214`. Names git won't take say why. |
| From             | The branch on the remote to start from. Starts with `baseBranch` of the project's `worky.json`, else the remote's default branch.                                                                     |
| When ready, send | **Nothing**, or one of the project's [quick actions](quick-actions.md). Remembered per project.                                                                                                       |

Enter creates, Esc closes. What you typed is still there when you open the dialog again.

## What Create does

1. Gets the newest version of the base branch from the remote (`git fetch`).
2. T3 Code makes the branch and its worktree from it, in its own worktree folder, and a thread on it with the
   branch's name.
3. T3 Code runs the project's setup script. The message field is locked until it is done, as for
   [review threads](review-reminders.md). **Use now** unlocks it earlier.
4. The quick action is sent, once, with the model T3 Code gives new threads of that project.

If the branch exists already, here or on the remote, the dialog says so before you press Create:

- It gets a worktree with its own commits. Nothing is reset, and **From** isn't used.
- If it has a worktree, that one is used. If it is open in the project's own folder, the thread works there.
- If it has a thread, that thread is opened and nothing is sent.

Nothing is ever overwritten, moved, deleted or pushed.

## When something goes wrong

| What happened                                                            | What you see                                                                                                          |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| No network, not signed in, the base is gone, or a branch is in the way   | The reason in the dialog, with everything you typed. No thread is made.                                               |
| T3 Code can't make the worktree, for example because the folder is taken | A notification with T3 Code's reason. **Try again** opens the dialog with what you typed. The new thread stays empty. |
| The setup script fails, is cancelled, or takes more than 20 minutes      | A notification says so. The quick action is not sent; **Send now** sends it.                                          |
| You press **Use now**                                                    | The same: the quick action waits for **Send now**.                                                                    |
| T3 Code is closed before the setup is done                               | Next time a notification offers the quick action once. It is never sent by itself.                                    |

## Known limits

- For a branch that exists already, T3 Code runs the setup script but doesn't report whether it worked. If there is a
  script, the quick action is offered with **Send now** instead of sent by itself.
- It works for projects on this Mac, not for projects on another machine.
- If making the thread fails after an existing branch got its worktree, that worktree stays. The next try uses it.
- There is no keyboard shortcut.
- If a T3 Code build changes its sidebar or dialogs too much, this feature is skipped and the sidebar is T3 Code's own.
  If only the setup's progress can't be found, the thread isn't locked and the quick action is offered instead of
  sent. See [Troubleshooting](../troubleshooting.md).

## Privacy

`git fetch` from the project's own remote, with your own git login, is the only network request: when the dialog opens
(at most once a minute per project) and when you press Create. It updates what git knows about the remote and no
branch of yours. The project used last, the quick action chosen per project, and quick actions that are still waiting
are kept in T3 Code's own settings storage on this Mac. See
[How it works, safety and privacy](../how-it-works.md).

[Back to README](../../README.md)
