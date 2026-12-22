# Quick actions

[Back to README](../../README.md)

Saved prompts in the thread panel. One click sends one to the current thread. Quick actions is its own section of
the panel, with its own drag grip, so you can move it like T3 Code's own sections.

<img src="../images/quick-actions-panel-0.1.17.png" width="280" alt="Quick actions section in the thread panel, between Changes and Lineage">

## Where to turn it on or off

Settings → T3 Code Extras → Quick actions tab → **Quick actions**. It is on by default. See [Extras settings](labs-settings.md).

It is also an item of T3 Code's own **Show in thread details** menu (right-click the thread panel, or Settings →
Appearance → Thread details), right after **Automations**. Both are the same setting: unchecking the menu item
turns the switch off, and turning the switch off unchecks the item. The menu's **Reset to default** turns it back
on, like T3 Code's own items.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/extras-tab-quick-actions-dark.png">
  <img src="../images/extras-tab-quick-actions.png" width="800" alt="The Quick actions tab of the T3 Code Extras settings">
</picture>

_Rendered with made-up data: the real page code and T3 Code's own stylesheet, not a screenshot of a running app._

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
  <img src="../images/quick-actions-projects.png" width="320" alt="Quick actions in a thread of acme/web: Implement and Review for all projects, then Run migrations and Update screenshots only for acme/web">
</picture>

- Actions you saved before this choice existed are for all projects, unchanged.
- A project is its git repository, so all T3 Code projects and worktrees of one repository share their actions. A
  project without a git remote is on its own; when it gets a remote later, it keeps its actions.
- New (draft) threads show the actions of the project they are for.

## Editing actions

- Click the pencil next to an action to change it. **Reset** puts a default action's name and prompt back as they
  were, and **Remove** deletes it.
- **+ Add action** adds your own. It starts as **All projects**.
- **Available in** decides where the action shows: **All projects**, or **Selected projects** with a searchable list
  to add projects from. In a thread, that starts with the thread's project. You can change it at any time.
- The line under the prompt says where the action shows. For an all-projects action it says that your changes apply
  everywhere.
- **Restore default actions** brings back the default all-projects actions, and removes your own all-projects ones
  (it asks first and names them). Actions of single projects always stay.
- ⌘Enter saves.
- Actions are saved on this Mac, in T3 Code's own settings storage. Every open window follows a change. They are kept
  across T3 Code updates. Until you change the list, the defaults are shown.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/quick-actions-editor-dark.png">
  <img src="../images/quick-actions-editor.png" width="500" alt="The dialog of a new action, available only in acme/web">
</picture>

### Every action in one place

Settings → T3 Code Extras → **Quick actions** lists every action by where it shows, with **Edit** and **Remove**, also
those of projects you have no thread open in. When a project is removed from T3 Code or its repository is renamed, its
actions stay listed there under the old name: edit one to move it to another project.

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

- If this T3 Code build's list of projects can't be found, only the all-projects actions show in threads. The others
  are kept and stay listed in Settings.
- An older version of T3 Code Extras shows every action in all projects, and forgets the chosen projects when the list
  is changed there. The names and prompts stay.
- Moving the section needs T3 Code 0.1.14 or newer, where the thread panel has movable sections. If this T3 Code
  build doesn't have the parts it needs, Quick actions is shown inside the **Automations** section instead and
  moves along with it.
- If T3 Code Extras is reverted or uninstalled, T3 Code drops the Quick actions section from its saved order and
  keeps the rest.
- The Show in thread details item needs the movable section (see above); without it, use the switch. T3 Code's
  Settings → **Restore defaults** turns Quick actions back on too, as it resets the thread details items.

[Back to README](../../README.md)
