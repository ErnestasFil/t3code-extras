# Labs settings

[Back to README](../../README.md)

Every setting of the extras is in **Settings → Labs → T3 Code Extras**, below T3 Code's own Labs switches. Labs
asks you to confirm once before it opens.

![T3 Code Extras section in Settings, Labs, with a switch per feature](../images/extras-settings.png)

_The picture shows the layout before the tabs: the switches are now on the Overview tab._

## The layout

T3 Code Extras has a header and five tabs. The header shows the t3code-extras version that patched T3 Code, a link
to GitHub, the release notes of that version and, when a newer release is out, "vX.Y.Z available" (a click opens
the update dialog). The tab you last opened is shown again next time.

| Tab           | What is on it                                                                                        |
| ------------- | ---------------------------------------------------------------------------------------------------- |
| Overview      | One switch per feature, each with **Settings ›** to its own tab.                                     |
| Reviews       | The Review reminders switch, then Sidebar, Pop-ups, Schedule and Projects (one row per repository).  |
| Quick actions | The Quick actions switch, and where the actions are edited.                                          |
| Usage         | Usage per account and Custom time ranges.                                                            |
| Updates       | The installed version and its links, the Update notice switch and **Restart T3 Code automatically**. |

T3 Code's settings sidebar has one fixed **Labs** entry; the extras stay on that page instead of adding entries of
their own to the sidebar, which would mean changing T3 Code's navigation.

## The switches

| Switch                        | Default | Tab                     | Details                                                 |
| ----------------------------- | ------- | ----------------------- | ------------------------------------------------------- |
| Usage per account             | On      | Overview, Usage         | [Usage per account](usage-per-account.md)               |
| Custom time ranges            | On      | Overview, Usage         | [Custom time ranges](custom-time-ranges.md)             |
| Quick actions                 | On      | Overview, Quick actions | [Quick actions](quick-actions.md)                       |
| Update notice                 | On      | Overview, Updates       | [Update notice and restart](update-notice.md)           |
| Review reminders              | On      | Overview, Reviews       | [Review reminders](review-reminders.md#options-in-labs) |
| Restart T3 Code automatically | Off     | Updates                 | [Automatic restart](update-notice.md#automatic-restart) |

## How it behaves

- A change applies right away, in every window. Nothing needs a restart.
- A feature's switch is on the Overview tab and on its own tab; both are the same setting.
- A feature this T3 Code version couldn't get shows as unavailable: its switch is off and disabled, with "Not
  added to this T3 Code version". The [`status` command](../../README.md#troubleshooting) says why.
- T3 Code Extras has no switch of its own, so it can't hide itself.
- A setting with many choices (**New thread provider**) is a dropdown in T3 Code's own style, with a search field.
  It follows T3 Code's light or dark theme.

## Where the settings are kept

- The feature switches, the chosen tab, the Quick actions and the Review reminders options are saved in T3 Code's own settings
  storage on this Mac. Every window shares them and they survive T3 Code updates.
- **Restart T3 Code automatically** is kept in `~/.t3code-extras/config.json`, because the background job that
  restarts T3 Code runs outside T3 Code and can't read T3's storage.

## Known limits

- The settings are per Mac. They are not synced to other machines.
- **Restart T3 Code automatically** works only in the T3 Code desktop app. If it is on but the background job is
  missing, the row says so: run the [install command](../../README.md#install) again.
- The dropdowns are drawn by the extras, styled with T3 Code's colours: T3 Code's own select has no search, and its
  searchable model picker can't be reused on this page. If the dropdown can't be shown, a plain system list with
  the same choices is used.

[Back to README](../../README.md)
