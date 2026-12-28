# Drag pinned threads

[Back to README](../../README.md)

Drag pinned threads up and down to change their order while the sidebar is grouped into project folders. T3 Code
does this in its flat list only.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/pinned-drag-dark.png">
  <img src="../images/pinned-drag-light.png" width="816" alt="The sidebar with project folders three times: before the drag, while a pinned thread is dragged up, and in its new place">
</picture>

_T3 Code's own page with made-up data: before, during and after a drag._

## Where to turn it on or off

Settings → T3 Code Extras → Overview tab → **Drag pinned threads**. It is on by default. See
[Extras settings](labs-settings.md).

## How it behaves

- It is T3 Code's own drag: the same movement, the same saving and the same error message if saving fails. The order
  is the one T3 Code shows in the flat list too.
- A thread group in the pinned section moves as a whole by its name. Its threads can swap places inside it.
- Only the order of pinned threads changes. Drop a pinned thread on a folder, on another section, above the list or
  inside another thread group, and nothing happens.
- Esc cancels a drag. Dragging a thread into the chat works as before.
- Threads in the folders, the folders themselves and the flat list work as T3 Code has them.

## Known limits

- While this is on, dropping a pinned thread on another project's folder no longer opens T3 Code's dialog to move it
  to that project. Unpin the thread first, or turn this off.
- If a T3 Code build changes its sidebar too much, this feature is skipped and pinned threads stay where they are, as
  in T3 Code itself. It is also skipped once T3 Code can do this by itself. See
  [Troubleshooting](../../README.md#troubleshooting).

[Back to README](../../README.md)
