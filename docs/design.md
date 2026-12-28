# Design guidelines

[Back to README](../README.md)

Every extra should look like part of T3 Code, and all extras should look like one another. Every UI change follows
these rules. When in doubt, copy what an existing feature does (`src/features/*/client.js`, `views.js`) and look at
how T3 Code does the same thing nearby.

## Reuse T3's components first

The locators already hand over many of T3's own components. Use them instead of building look-alikes:

| Need                        | Use                                                                                          |
| --------------------------- | -------------------------------------------------------------------------------------------- |
| A settings group and rows   | T3's settings `Section` and `Row` (title, description, control)                              |
| An on/off setting           | T3's `Switch` in a `Row`                                                                     |
| A section of a panel        | The panel's own section component (as Quick actions does in the thread panel)                |
| A sidebar button or tooltip | T3's sidebar item, icon and `Tooltip` (as the update notice does)                            |
| A notice or progress        | T3's toasts (`info`, `loading`, …), updated in place instead of stacking new ones            |
| A confirmation              | T3's alert dialog (as the update dialog does)                                                |
| Provider names and icons    | T3's provider icon and list, never our own logos or names                                    |
| Picking from a list         | T3's select or popover style; long lists use the searchable picker (see [Selects](#selects)) |

Only where T3 has nothing to reuse, build it yourself and match T3:

- **Colours come from T3's CSS variables**, never hard-coded: `--foreground`, `--muted-foreground`, `--background`,
  `--secondary`, `--border`, `--popover`, `--primary`, `--success`, `--warning`, `--destructive`, `--info`, and in
  the sidebar `--sidebar-foreground`, `--sidebar-muted-foreground`, `--sidebar-row-hover` (with a fallback to the
  general variable). Tints are `color-mix(in srgb, var(--x) N%, transparent)`. The exceptions are the shadow of
  floating panels and a GitHub label, which has its own color from GitHub (`label` in `review-reminders/views.js`:
  checked to be six hex digits, and mixed with the text color until its text has 4.5:1 contrast in both themes),
  and the lines of a chart, for which T3 has no variables (`--t3x-up-1` to `-8` in `usage-projects/client.js`: a value for
  each theme, checked to be told apart by colour-blind readers too).
- **It must work in the light and the dark theme.** Check both before opening a pull request.
- **CSS of our own, prefixed.** T3's stylesheet only contains the Tailwind classes T3 itself uses, so use a Tailwind
  class only if T3 already uses it; anything else goes in the feature's own CSS string, rendered once in a
  `<style>` element, with classes prefixed `t3x-` and a short feature prefix (`t3x-rr-` for Review reminders,
  `t3x-x-` for the extras settings). Never style T3's own elements.

## Icons

- Small line SVG icons, drawn like T3's: `fill: none`, `stroke: currentColor`, stroke width about 2 (1.8 on a 16×16
  view box), round caps and joins, `aria-hidden`. 12px in the sidebar and in compact rows.
- Examples in the code: the section chevron in `review-reminders/client.js` (right when collapsed, down when open,
  turning with a short transition) and the pencil in `quick-actions/client.js`.
- The result of something in a row (done, needs you, failed) is a filled circle in its urgency colour with the sign cut
  out in `--background`, 12px, next to its word (`threadIcon` in `review-reminders/views.js`). A row without a result for
  what is asked now (requested again) has a line icon in the info colour instead, so it can't be taken for done.
- The icon takes its colour from the text around it (`currentColor`), so hover and urgency colours apply to it too.
- **No Unicode glyphs as icons** (✓ ✕ ⟳ ↻ ▸ ▾ › ● ○ • ↳ ★ …). Use an SVG for refresh, check, chevrons and the
  like. Some older code still has glyphs; replace them when you touch it.
- `npm run lint` checks this (`scripts/design-lint.mjs`): it fails on those glyphs in the strings of
  `src/features/**` (not in comments or self-tests). Allowed in text: "…", "→" between two versions or dates,
  "·" between two details, dashes, "⌘" in a key name. A glyph kept on purpose (e.g. T3's own text, matched
  verbatim) gets a `design-lint-ignore` comment with the reason, on its line or the line before.
- A button with only an icon gets a `title` and an `aria-label`.

## Typography

- T3's sans font everywhere: `font: inherit` on buttons and inputs, never a font family of our own.
- Monospace (`var(--font-mono)` with `font-variant-numeric: tabular-nums`) only for numbers that change or line up:
  counts, timers, durations, hours, minutes, and for code and commands.
- Sizes, as the sidebar uses them:

  | Text                        | Size     | Style                                             |
  | --------------------------- | -------- | ------------------------------------------------- |
  | Sidebar section header      | 11px     | UPPERCASE, letter-spacing .06em, muted            |
  | Group name (e.g. a project) | 12px     | sentence case, muted                              |
  | Row title                   | 13px     | normal colour, one line with an ellipsis (or two) |
  | Row details (second line)   | 11px     | muted, one line with an ellipsis                  |
  | Small labels and badges     | 9.5–10px | semibold, tinted background of their colour       |
  | A GitHub label (pill)       | 11px     | normal weight, tinted background of its colour    |

- In Settings, T3's `Section` and `Row` set the sizes; don't override them. Extra text inside a row is 12–12.5px,
  labels muted.

## Spacing, rows and states

- Sidebar rows: padding `6px 8px`, `2px` between rows, corner radius `7px`, full width, text cut with an ellipsis
  rather than wrapping. Section headers: padding `4px 8px`, the same radius.
- Small controls (buttons, selects, inputs): padding `3px 8–10px`, radius `6px`, `--secondary` background with a
  `--border` outline. Floating panels (menus, tooltips): `--popover` background, `--border` outline, radius `8px`.
- Hover: headers and plain buttons get the `--sidebar-row-hover` (or `--secondary`) background; clickable rows get
  a 1px `--border` outline, also on keyboard focus (`:focus-visible`). The selected option of a group gets the
  `--secondary` background and semibold text, or a `--primary` outline for option cards.
- Everything clickable works with the keyboard (a real `button`, or `role="button"` with `tabIndex` and Enter /
  Space) and shows `aria-expanded` when it opens and closes something.
- Animations are short (about .15s) and stop under `prefers-reduced-motion`.

## Urgency colours

Use the same five meanings everywhere (defined once in `views.js` as `--t3x-ok`, `--t3x-warn`, `--t3x-late`,
`--t3x-info`, `--t3x-muted`):

| Name  | Variable             | Use it for                                                                 |
| ----- | -------------------- | -------------------------------------------------------------------------- |
| ok    | `--success`          | On time, all done, nothing to do                                           |
| warn  | `--warning`          | Due soon; a problem the user can fix (a missing `gh` login, a rate limit)  |
| late  | `--destructive`      | Overdue; invalid input; something that failed                              |
| info  | `--info`             | Neutral highlights: links, something in progress, a thread already open    |
| muted | `--muted-foreground` | Not the user's turn: team requests, waiting on someone else, no time limit |

Colour is never the only signal: pair it with text (a time, "overdue", a count) so it reads without colour too.

## Selects

- A handful of options (up to about five): a segmented control or option cards, so every choice is visible.
- More than a handful: the searchable picker in T3's style (a field that filters as you type, the list in a
  popover like T3's own pickers), not a plain `<select>`.

## Empty, loading and error states

- **Loading:** a short lowercase word with a spinning icon, e.g. "checking…" next to the refresh button, or a
  sentence for a whole section ("Looking for review requests…"). Keep the old content visible while it refreshes.
- **Empty:** say what is empty and, when it helps, what to do: "nothing to do", "No T3 project with a GitHub
  repository yet". When a section has nothing useful to show, show nothing rather than an empty box.
- **Errors in the sidebar:** one muted line with a `--warning` stripe saying what went wrong and what the user can
  do, with a link to the fix (a setting, a command). Never a stack trace.
- **Invalid input and failed saves in Settings:** T3's own field error, a short line right under the field with
  T3's classes `text-xs text-destructive` and `role="alert"` (`fieldError` in `settings/client.js`), the field
  itself outlined in `--destructive`. No box, stripe or tinted background. Say what's wrong in a few words ("End
  must be after start (18:00)").

## Wording

- Short and in sentence case: "Check GitHub now", not "Check GitHub Now".
- Plain words for what the user sees, no jargon or internal names ("patch site", "flag", "locator").
- Use T3's names for T3's things (thread, project, provider, Settings → …). Write the setting's effect, not how
  it works.
- "…" (the character) for something in progress or a choice that opens more.

## Settings

Every setting of the extras is in the T3 Code Extras page of T3's Settings (see
[Extras settings](features/labs-settings.md)), in a tab per feature, built from T3's `Section`, `Row` and `Switch`:

- A new feature gets a switch on the Overview tab and on its own tab (the same setting), plus its options on its
  tab. A change applies right away, without a restart.
- A feature that couldn't be added to the running T3 build shows a disabled switch with the reason, never an error.
- Previews in Settings use the same code as the real thing (as the timer style previews use `views.js`), so they
  can't drift apart.

[Back to README](../README.md)
