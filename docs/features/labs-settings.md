# Extras settings

[Back to README](../../README.md)

Every setting of the extras is in **Settings → T3 Code Extras**, an entry of its own in T3 Code's Settings sidebar,
right under **Labs** (with a puzzle icon). It opens a page inside T3's settings, like T3's own entries. T3's Labs
page is back to just T3's own switches, plus one **T3 Code Extras settings** row with **Open ›** leading to the new
page.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/extras-settings-dark.png">
  <img src="../images/extras-settings.png" width="800" alt="Settings with the T3 Code Extras entry under Labs, open on its Overview tab with a switch per feature">
</picture>

_Rendered with made-up data: the real page code and T3 Code's own stylesheet, not a screenshot of a running app._

## The layout

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/extras-header-dark.png">
  <img src="../images/extras-header.png" width="800" alt="The breadcrumb Settings / T3 Code Extras, then the T3 Code Extras title with v0.4.3, GitHub and Release notes, and the five tabs">
</picture>

T3 Code Extras has a header and five tabs. The header shows the t3code-extras version that patched T3 Code, a link
to GitHub, the release notes of that version and, when a newer release is out, "vX.Y.Z available" (a click opens
the update dialog). The tab you last opened is shown again next time.

| Tab           | What is on it                                                                                                                            |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Overview      | One switch per feature, with **Settings ›** to its own tab if it has one.                                                                |
| Reviews       | The Review reminders switch, then Sidebar, Pop-ups, Schedule and Projects (one row per repository).                                      |
| Quick actions | The Quick actions switch, and every action by project: add, edit, remove, show hidden ones again, restore the defaults.                  |
| Usage         | Usage per account, Custom time ranges and Usage by project.                                                                              |
| Updates       | The installed version and links, Update notice and **Check now**, **Install updates automatically**, **Restart T3 Code** (how and when). |

### Where the page is

T3 Code's settings sidebar is a fixed list in T3's code. t3code-extras adds one entry to it, right after Labs, and
one route, `/settings/t3code-extras`, drawn in T3's own settings layout (same header, padding and highlight). The
page doesn't depend on an environment, so it has no environment picker, and it doesn't show the Labs page's
warning about experimental features.

| Another settings page open                                                                                                                    | T3 Code Extras open                                                                                                                   |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| <img src="../images/extras-sidebar-inactive.png" width="240" alt="The settings sidebar with Labs selected and T3 Code Extras right under it"> | <img src="../images/extras-sidebar-active.png" width="240" alt="The settings sidebar with T3 Code Extras selected, right under Labs"> |

T3's Labs page shows its own switches, then one row leading to the extras:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/labs-extras-link-dark.png">
  <img src="../images/labs-extras-link.png" width="800" alt="T3's Labs page: its Beta switches, then a T3 Code Extras settings row with Open ›">
</picture>

If a T3 Code version changes its sidebar or routes so that the entry can't be added safely, nothing of it is added
and the extras stay on the **Labs** page instead, below T3's own switches, exactly as before. The
`status` command then lists `settings-nav` as `skipped` and says why (see
[Troubleshooting](../troubleshooting.md)). T3's own settings pages keep working either way.

If only T3's settings row or its switch can't be found, the extras settings draw plain ones of their own instead. The
settings work the same, and `plan` says which one is `our own`. **Open ›** on the Labs page is T3's own link where its
Labs page has one, else a plain link to the same page.

## The switches

| Switch                        | Default | Tab                     | Details                                                                         |
| ----------------------------- | ------- | ----------------------- | ------------------------------------------------------------------------------- |
| Usage per account             | On      | Overview, Usage         | [Usage per account](usage-per-account.md)                                       |
| Custom time ranges            | On      | Overview, Usage         | [Custom time ranges](custom-time-ranges.md)                                     |
| Usage by project              | On      | Overview, Usage         | [Usage by project](usage-by-project.md)                                         |
| Quick actions                 | On      | Overview, Quick actions | [Quick actions](quick-actions.md)                                               |
| Update notice                 | On      | Overview, Updates       | [Update notice and restart](update-notice.md)                                   |
| Review reminders              | On      | Overview, Reviews       | [Review reminders](review-reminders.md#options-in-settings)                     |
| New branch button             | On      | Overview                | [New branch](new-branch.md)                                                     |
| Drag pinned threads           | On      | Overview                | [Drag pinned threads](pinned-drag.md)                                           |
| Install updates automatically | Off     | Updates                 | [Install updates automatically](update-notice.md#install-updates-automatically) |
| Restart T3 Code               | Never   | Updates                 | [Automatic restart](update-notice.md#automatic-restart)                         |

## How it behaves

- A change applies right away, in every window. Nothing needs a restart.
- A feature's switch is on the Overview tab and on its own tab; both are the same setting. **New branch
  button** and **Drag pinned threads** have no other settings, so they are on Overview only.
- A feature this T3 Code version couldn't get shows as unavailable: its switch is off and disabled, with "Not
  added to this T3 Code version". The [`status` command](../troubleshooting.md#check-the-status) says why.
- A feature that T3 Code does by itself now has no switch: its row says so. What you had chosen stays saved.
- T3 Code Extras has no switch of its own, so it can't hide itself.
- A setting with many choices (**New thread provider**) is a dropdown in T3 Code's own style, with a search field.
  It follows T3 Code's light or dark theme.

## Where the settings are kept

- The feature switches, the chosen tab, the Quick actions and the Review reminders options are saved in T3 Code's own settings
  storage on this Mac. Every window shares them and they survive T3 Code updates.
- **Install updates automatically** and **Restart T3 Code** (how, and when for Automatically) are kept in `~/.t3code-extras/config.json`, because the
  background job that restarts T3 Code runs outside T3 Code and can't read T3's storage. For **Outside working
  hours** it keeps a copy of the Review reminders working hours there too.

## Known limits

- The settings are per Mac. They are not synced to other machines.
- A T3 Code still patched by an older version (before **Restart T3 Code** had options) shows the old on/off switch.
  Using that switch keeps only on (Automatically, with the default timing) or off (Never); the other options go
  back to their defaults.
- **Restart T3 Code** works only in the T3 Code desktop app. If it is set to Automatically or Ask first but the
  background job is missing, the row says so: run the [install command](../install.md) again.
- The dropdowns are drawn by the extras, styled with T3 Code's colours: T3 Code's own select has no search, and its
  searchable model picker can't be reused on this page. If the dropdown can't be shown, a plain system list with
  the same choices is used.

[Back to README](../../README.md)
