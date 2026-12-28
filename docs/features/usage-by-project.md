# Usage by project

[Back to README](../../README.md)

See where your usage goes: which project, which kind of work and which threads. It is on T3 Code's own Usage page, with
T3's own time range and Cost/Tokens buttons.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/usage-by-project-all-dark.png">
  <img src="../images/usage-by-project-all-light.png" width="800" alt="The Usage page with the chart by project, the counts under it, and the list of projects after T3's Breakdown">
</picture>

_Made-up projects and numbers._

## Where to turn it on or off

Settings → T3 Code Extras → Usage tab → **Usage by project**. It is on by default. See
[Extras settings](labs-settings.md). Off, the Usage page is as it was before.

## What you get

### All projects

- T3's chart stays as it is. **By account** and **By project** above it change what its lines show.
- By project, the chart has at most five lines. The rest is joined as **Other**; the list shows every project.
- Right under the chart, in one row: how many threads and pull requests, and the usage per thread and per day (per hour
  in a short time range). In a narrow window it is two by two.
- **Projects**, at the end of the page, after T3's **Breakdown**: each one's share, amount, threads and pull requests.
  Click one to open it.

### One project

Click a project, or choose it in the project menu at the top. **All projects** goes back.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/usage-by-project-one-dark.png">
  <img src="../images/usage-by-project-one-light.png" width="800" alt="One project: its amount and share, a chart by kind of work, the models and the threads that used the most">
</picture>

- The project's amount and its share of all usage.
- A chart and a list by kind of work, and the models.
- **Threads that used the most**, then all other threads together. Click a thread to open it.

The project stays chosen when you change the time range. A project keeps its colour too.

### When you change the time range

The last numbers stay, dimmed, until all of the new ones are there: T3's, the split by project, and those of every
connected machine. Then the whole page changes at once. A range you looked at before shows right away and is counted
again quietly. If a machine takes longer than ten seconds, the page shows what is there without it.

## Kinds of work

What T3 Code knows about a thread comes first. The title only counts when nothing else is known and its start is plain.
The first rule that fits decides:

1. **Reviews**: T3 opened the thread to review a pull request, or you opened it from
   [Review reminders](review-reminders.md) for someone else's pull request (from the version with this feature on).
2. A provider's own subagent counts as the same kind as the thread that started it.
3. **Planning**: the thread's agent started three or more other threads. Helpers it asked for a review or a check don't
   count.
4. **Reviews**: an agent started the thread, and its title says review, reviewer, audit, verify or double-check, or
   starts with check.
5. **Releases**: all pull requests the thread made or linked are releases (the title or branch starts with
   `release`).
6. **Building**: the thread made or linked a pull request itself.
7. By the start of the title:
   - **Reviews**: review, re-review, audit, verify, second opinion.
   - **Planning**: plan, planning, roadmap, orchestrate, orchestrator, coordinate, brainstorm.
   - **Releases**: release, publish, deploy.
   - **Building**: `feat:`, `fix:` and the like, or add, build, change, create, fix, implement, improve, make, migrate,
     move, refactor, remove, rename, replace, rewrite, support, update.
8. **Not known**: everything else. It is not a guess.

A thread has one kind. Releases are only shown when there are any.

## How to read the numbers

- **They add up to T3's total.** T3 counts the usage; this only divides what T3 counted. Shares are rounded.
- **Not matched** is usage that belongs to no T3 thread, for example when you used Claude Code in a terminal. A deleted
  thread or project still counts and is marked as deleted, as long as T3 keeps it in its database.
- **The cost is an API estimate**, as T3 Code says too: what the tokens would cost at API prices, not what you paid.
- **It is not your share of a weekly limit.** Providers don't say how they count towards their limits. Use the shares to
  see what is big and what is small.
- A pull request counts once per project, also when several threads worked on it.
- A session that several threads share (a forked thread that went on in the same one) counts for the oldest of them.

## Several machines

With more than one machine connected, each one splits its own usage, so each needs T3 Code Extras with this feature. One
that can't is a row of its own, **Not split by project**, with a note that says why. The same project on two machines is
two rows, with the machine's name.

## Privacy

Thread titles and project names come from T3 Code's own database, which is only read, never changed. They go from T3
Code's server to its Usage page, the same way as everything else T3 shows. Nothing is sent anywhere else, and the split
isn't saved. What is saved in T3 Code's settings storage: the colour of each project (by its id), whether you chose
**By account** or **By project**, and the ids of the threads opened as reviews.

## Known limits

- Tested with made-up Claude Code and Codex sessions. Other providers use the same count, but weren't tested.
- With more than eight projects among the biggest five over time, a smaller one can get another colour.
- In a very narrow window the project menu is hidden. The list and **All projects** still work.
- If a T3 Code build changes the Usage page or its server too much, only this feature is skipped. The Usage page,
  [Usage per account](usage-per-account.md) and [Custom time ranges](custom-time-ranges.md) keep working. See
  [Troubleshooting](../troubleshooting.md).

[Back to README](../../README.md)
