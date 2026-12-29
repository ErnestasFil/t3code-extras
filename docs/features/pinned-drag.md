# Drag pinned threads

[Back to README](../../README.md)

Drag pinned threads up and down to change their order while the sidebar is grouped into project folders. T3 Code
itself did this in its flat list only, until build 6978 of 0.1.19 (see
[T3 Code does it by itself now](#t3-code-does-it-by-itself-now)).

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

## T3 Code does it by itself now

Since T3 Code 0.1.19 build 6978 you can drag pinned threads between project folders without T3 Code Extras. There
this feature is not needed: nothing of it is added, and the drag is T3 Code's own.

- The switch is gone from the Overview tab; its row says that T3 Code does this by itself now. If you had it off, that
  no longer matters: T3 Code's drag is always on. Your choice stays saved for older T3 Code builds.
- You can again drop a pinned thread on another project's folder: T3 Code offers to move it there.
- `status` lists it as `not needed`. That is no problem, and no update is waiting for it.

## Known limits

- While this is on, dropping a pinned thread on another project's folder no longer opens T3 Code's dialog to move it
  to that project. Unpin the thread first, or turn this off.
- If a T3 Code build changes its sidebar too much, this feature is skipped and pinned threads stay where they are, as
  in T3 Code itself. See [Troubleshooting](../troubleshooting.md).

[Back to README](../../README.md)
