# Quick actions

[Back to README](../../README.md)

Saved prompts in the thread panel. One click sends one to the current thread. Quick actions is its own section of
the panel, with its own drag grip, so you can move it like T3 Code's own sections.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/quick-actions-panel-dark.png">
  <img src="../images/quick-actions-panel.png" width="320" alt="Quick actions in the thread panel, between Automations and Lineage: Implement, Review, Open PR, Address PR comments and + Add action">
</picture>

_Pictures rendered with made-up data: the real page code and T3 Code's own stylesheet, not screenshots of a running app._

## Where to turn it on or off

Settings → T3 Code Extras → Quick actions tab → **Quick actions**. It is on by default. See [Extras settings](labs-settings.md).

It is also an item of T3 Code's own **Show in thread details** menu (right-click the thread panel, or Settings →
Appearance → Thread details), right after **Automations**. Both are the same setting: unchecking the menu item
turns the switch off, and turning the switch off unchecks the item. The menu's **Reset to default** turns it back
on, like T3 Code's own items.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/extras-tab-quick-actions-dark.png">
  <img src="../images/extras-tab-quick-actions.png" width="800" alt="The Quick actions tab of the T3 Code Extras settings: every action by project, with the projects Implement and Review are hidden in">
</picture>

## The default actions

| Action              | What the prompt asks for                                                                 |
| ------------------- | ---------------------------------------------------------------------------------------- |
| Implement           | Read the task, make a plan, implement it in the codebase's style, run checks, summarize. |
| Review              | Review the branch's changes without changing files; findings by severity.                |
| Open PR             | Commit the task's changes, push, open a pull request with the repository's template.     |
| Address PR comments | Fix the right review comments, reply to each, commit and push.                           |

## All projects, or only some

Each action is for **all projects**, or only for the projects you choose. A thread shows the all-projects actions
first, then its own project's under **Only** and the project's name. A project without actions of its own shows the
plain list, without group labels.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/quick-actions-projects-dark.png">
  <img src="../images/quick-actions-projects.png" width="320" alt="Quick actions in a thread of acme/web: Review and Open PR for all projects, with an eye button on Review under the mouse, then Implement and Run migrations only for acme/web">
</picture>

- Actions you saved before this choice existed are for all projects, unchanged.
- A project is its git repository, so all T3 Code projects and worktrees of one repository share their actions. A
  project without a git remote is on its own; when it gets a remote later, it keeps its actions.
- New (draft) threads show the actions of the project they are for.

### Hide an all-projects action in one project

For example when a project has its own **Implement** and the general one is in the way.

- **Hide:** move the mouse over the action, or go to it with Tab, and press the crossed-out eye before the pencil. It
  is hidden in this project only, right away. On a touch screen the eye is always there.
- **Undo:** "Hidden in acme/web · Undo" shows under the list for a few seconds, and longer while the mouse or the focus is
  on it. **Undo** puts the action back in its place. After hiding by keyboard the focus is on it already.
- **Show again later:** in Settings → T3 Code Extras → **Quick actions**, press the eye next to the project under the
  action, after **Hidden in** (see [Every action in one place](#every-action-in-one-place)). When all actions of a project
  are hidden, the panel says where to find them.
- Hidden actions aren't offered by [New branch](new-branch.md) for that project either.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/quick-actions-hidden-dark.png">
  <img src="../images/quick-actions-hidden.png" width="320" alt="The same panel right after hiding the general Implement: Hidden in acme/web, and Undo, under + Add action">
</picture>

## Changing the order

Drag an action up or down by its name. A line shows where it will land, and the new order is saved when you let go.
With the keyboard: go to the action with Tab, then press Option (Alt) with the up or down arrow. The focus stays on it.

- An action moves within its own group, **All projects** or **Only** and the project's name. To change the group, use
  **Available in** in the [editor](#editing-actions).
- The order under **All projects** is the same in every project. An action hidden in this project keeps its place among
  the others.
- An action of several projects has one place in the list for all of them. Moving it in one project changes the others
  only where they show the same actions.
- A drag never sends anything. **Escape**, or letting go away from the list, leaves the order as it was.
- You can sort while the actions can't be used, such as during a new thread's setup.
- Settings and [New branch](new-branch.md) use the same order.

## Editing actions

- Click the pencil next to an action to change it. **Reset** puts a default action's name and prompt back as they
  were, and **Remove** deletes it.
- **+ Add action** adds your own. It starts as **All projects**.
- **Available in** decides where the action shows: **All projects**, or **Selected projects** with a searchable list
  to add projects from. In a thread, that starts with the thread's project. In Settings the list has every project T3
  Code knows. You can change it at any time.
- **Except in**, under **All projects**, lists the projects the action is hidden in. Add or remove some there, also for
  projects you have no thread open in. Saving with **Selected projects** drops this list.
- The line under the prompt says where the action shows, such as "Shows in all projects except acme/web". For an
  all-projects action it also says that your changes apply everywhere it shows.
- **Restore default actions**, in Settings → T3 Code Extras → **Quick actions**, brings back the default all-projects actions in their first order, also where you hid
  them, and removes your own all-projects ones (it asks first and names them). Actions of single projects always stay.
- ⌘Enter saves.
- Actions are saved on this Mac, in T3 Code's own settings storage. Every open window follows a change. They are kept
  across T3 Code updates. Until you change the list, the defaults are shown.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/quick-actions-editor-dark.png">
  <img src="../images/quick-actions-editor.png" width="500" alt="The dialog of a new action, available only in acme/web">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/quick-actions-except-dark.png">
  <img src="../images/quick-actions-except.png" width="500" alt="The dialog of Implement, for all projects, with acme/web under Except in">
</picture>

### Every action in one place

Settings → T3 Code Extras → **Quick actions** lists every action by where it shows, with **Edit** and **Remove**, also
those of projects you have no thread open in. When a project is removed from T3 Code or its repository is renamed, its
actions stay listed there under the old name: edit one to move it to another project.

An all-projects action that is hidden somewhere lists those projects in its row, after **Hidden in**. The eye next to a
project shows the action there again, right away. A project that was removed from T3 Code or renamed stays there under its
old name until you press its eye.

## How it behaves

- A click puts the prompt into the thread's composer and sends it through T3 Code's own send button, with all of
  T3's checks (permissions, queueing while a turn runs).
- A draft you are typing is never sent along.
- If T3 Code doesn't send it, the prompt stays in the composer.
- **Moving the section:** drag its grip, as with T3 Code's own sections. The place is saved in T3 Code's own
  section order and kept after a restart. It starts right after **Automations**, and an order you saved earlier
  isn't changed.
- With the switch off (or the menu item unchecked), the section and its grip are hidden, and the saved order is
  left alone.

## Known limits

- On a T3 Code build where the T3 Code Extras settings can't be added, the panel has no eye, as there would be no way to
  show an action again later. What is hidden already stays hidden until the settings are back; the pencil of the same
  action in another project's thread can also change it, with **Except in**.
- If this T3 Code build's list of projects can't be found, only the all-projects actions show in threads, also hidden
  ones. The others are kept and stay listed in Settings.
- With a finger, a drag scrolls the panel instead of moving an action, as T3 Code's own sections can't be dragged by
  touch either.
- An older version of T3 Code Extras shows every action in all projects, and forgets the chosen projects when the list
  is changed there. The names and prompts stay. A version before hiding existed shows hidden actions again, and forgets
  where they were hidden when the list is changed there.
- Moving the section needs T3 Code 0.1.14 or newer, where the thread panel has movable sections. If this T3 Code
  build doesn't have the parts it needs, Quick actions is shown inside the **Automations** section instead and
  moves along with it.
- If T3 Code Extras is reverted or uninstalled, T3 Code drops the Quick actions section from its saved order and
  keeps the rest.
- The Show in thread details item needs the movable section (see above); without it, use the switch. T3 Code's
  Settings → **Restore defaults** turns Quick actions back on too, as it resets the thread details items.

[Back to README](../../README.md)
