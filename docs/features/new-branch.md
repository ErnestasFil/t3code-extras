# New branch

[Back to README](../../README.md)

Start a story in one step: a branch with exactly the name you type, its own worktree, a thread with the same name, and
one of your quick actions sent once everything is set up. T3 Code's own new-thread button makes up the branch name.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/new-branch-dark.png">
  <img src="../images/new-branch-light.png" width="846" alt="The sidebar with three buttons next to Search, the middle one for a new branch, and the New branch dialog with a project, the branch SHOP-214, the base development, the provider Claude Work · Opus 5 with Medium reasoning and the quick action Implement issue">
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
| Provider         | The account and model the thread works with. See [below](#the-provider).                                                                                                                              |
| Reasoning        | How much the model thinks. Only there when the chosen model has levels. See [below](#the-provider).                                                                                                   |
| When ready, send | **Nothing**, or one of the project's [quick actions](quick-actions.md). Remembered per project.                                                                                                       |

Enter creates, Esc closes. What you typed is still there when you open the dialog again.

### The provider

The dialog always shows which account and model will do the work. The list is the one of **New thread provider** in the
[Reviews settings](review-reminders.md), with the same search. An account that is off in T3 Code can't be picked. The
field starts with the first of these that can be used now:

1. what you used here last for this project
2. the repository's own **New thread provider**
3. the **New thread provider** for all repositories
4. T3 Code's default, with its real name: **T3 default (Codex · GPT-6)**

Your saved **New thread provider** also counts while Review reminders is switched off. What you used is remembered per
project once the thread is made. From then on it comes before the settings; pick **T3 default** to follow T3 Code.

**Reasoning** has the levels T3 Code lists for the chosen model, and works as in the
[Reviews settings](review-reminders.md#reasoning): **Default (High)** is the model's own default, and another model
keeps the level if it has it. It starts with the level of the choice the field starts with, and is remembered with the
provider. With **T3 default** there is no Reasoning field.

The thread and the quick action both get exactly the provider and reasoning you saw. If it can't be used any more when you press
Create, the dialog says so and nothing is made. A thread that exists already keeps its own provider.

## What Create does

1. Gets the newest version of the base branch from the remote (`git fetch`).
2. T3 Code makes the branch and its worktree from it, in its own worktree folder, and a thread on it with the
   branch's name.
3. T3 Code runs the project's setup script. The message field is locked until it is done, as for
   [review threads](review-reminders.md). **Use now** unlocks it earlier.
4. The quick action is sent, once, with the provider and reasoning the dialog showed.

If the branch exists already, here or on the remote, the dialog says so before you press Create:

- It gets a worktree with its own commits. Nothing is reset, and **From** isn't used.
- If it has a worktree, that one is used. If it is open in the project's own folder, the thread works there.
  If the project is itself a worktree and the branch is open in the repository's main folder, no thread is started: the
  dialog names that folder. A thread that is on the branch already can still be opened.
  A folder that git lists for the branch is never used if it doesn't lead back to this repository, or if the project only
  borrows the repository of another folder; the dialog names it.
- If it has a thread, that thread is opened and nothing is sent.

Nothing is ever overwritten, moved, deleted or pushed.

## When something goes wrong

| What happened                                                            | What you see                                                                                                          |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| The project has its own git settings for reaching the remote             | A quiet line in the dialog: the branches weren't refreshed, so the list may be older. Create still fetches.           |
| No network, not signed in, the base is gone, or a branch is in the way   | The reason in the dialog, with everything you typed. No thread is made.                                               |
| The provider shown is off or gone, or T3 Code's default has changed      | The dialog says so before anything is made. Choose another one, or press Create again for the new default.            |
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
- In a project whose git folder is somewhere else (`git init --separate-git-dir`, or a `.git` that is a link), a branch
  that already has a worktree can't be opened from here: git keeps no way back that proves the two belong together. New
  branches work.
- `baseBranch` is ignored in a `worky.json` that is a link out of the project, not a plain file or larger than 1 MB.
- Other options of a model, such as fast mode, can't be chosen here. They are T3 Code's own defaults.
- If T3 Code's list of providers can't be found in a build, the field has only T3 Code's default. If only the
  reasoning levels can't be found, there is no Reasoning field and the model's default is used.
- If a T3 Code build changes its sidebar or dialogs too much, this feature is skipped and the sidebar is T3 Code's own.
  If only the setup's progress can't be found, the thread isn't locked and the quick action is offered instead of
  sent. See [Troubleshooting](../troubleshooting.md).

## Privacy

`git fetch` from the project's own remote, with your own git login, is the only network request: when the dialog opens
(at most once a minute per project) and when you press Create. It updates what git knows about the remote and no
branch of yours. The project's git hooks don't run for it.

Opening the dialog starts no program that the project's own git settings name, such as an SSH command or a credential
helper. It also doesn't let the project decide where your login goes or have a file written. If its settings say
anything of that kind, the branches aren't refreshed. Your own git settings work as always. Create does use the
project's, so use it only in projects you trust; see [Safety](../how-it-works.md#safety).

The project used last, the quick action, the provider and the reasoning used per project, and quick actions that are still waiting
are kept in T3 Code's own settings storage on this Mac. See
[How it works, safety and privacy](../how-it-works.md).

[Back to README](../../README.md)
