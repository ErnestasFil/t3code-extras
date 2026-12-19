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

## Editing actions

- Click the pencil next to an action to change its name or prompt. **Reset** puts a default action back as it
  was, and **Remove** deletes it.
- **+ Add action** adds your own.
- ⌘Enter saves.
- Actions are saved on this Mac, in T3 Code's own settings storage, and are used in every thread. They are kept
  across T3 Code updates. Until you change the list, the defaults are shown.

<img src="../images/quick-actions-editor.png" width="500" alt="Edit dialog for the Review action">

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

- Moving the section needs T3 Code 0.1.14 or newer, where the thread panel has movable sections. If this T3 Code
  build doesn't have the parts it needs, Quick actions is shown inside the **Automations** section instead and
  moves along with it.
- If T3 Code Extras is reverted or uninstalled, T3 Code drops the Quick actions section from its saved order and
  keeps the rest.
- The Show in thread details item needs the movable section (see above); without it, use the switch. T3 Code's
  Settings → **Restore defaults** turns Quick actions back on too, as it resets the thread details items.

[Back to README](../../README.md)
