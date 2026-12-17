# Labs settings

[Back to README](../../README.md)

Don't want one of the extras? **Settings → Labs → T3 Code Extras** has a switch for each feature. Labs asks you to
confirm once before it opens.

![T3 Code Extras section in Settings, Labs, with a switch per feature](../images/extras-settings.png)

## The switches

| Switch                        | Default | Details                                                 |
| ----------------------------- | ------- | ------------------------------------------------------- |
| Usage per account             | On      | [Usage per account](usage-per-account.md)               |
| Custom time ranges            | On      | [Custom time ranges](custom-time-ranges.md)             |
| Quick actions                 | On      | [Quick actions](quick-actions.md)                       |
| Update notice                 | On      | [Update notice and restart](update-notice.md)           |
| Review reminders              | On      | [Review reminders](review-reminders.md#options-in-labs) |
| Restart T3 Code automatically | Off     | [Automatic restart](update-notice.md#automatic-restart) |

## How it behaves

- A change applies right away, in every window. Nothing needs a restart.
- The Review reminders options sit right under its switch.
- A feature this T3 Code version couldn't get shows as unavailable: its switch is off and disabled, with "Not
  added to this T3 Code version". The [`status` command](../../README.md#troubleshooting) says why.
- This section has no switch of its own, so it can't hide itself.

## Where the settings are kept

- The feature switches, the Quick actions and the Review reminders options are saved in T3 Code's own settings
  storage on this Mac. Every window shares them and they survive T3 Code updates.
- **Restart T3 Code automatically** is kept in `~/.t3code-extras/config.json`, because the background job that
  restarts T3 Code runs outside T3 Code and can't read T3's storage.

## Known limits

- The settings are per Mac. They are not synced to other machines.
- **Restart T3 Code automatically** works only in the T3 Code desktop app. If it is on but the background job is
  missing, the row says so: run the [install command](../../README.md#install) again.

[Back to README](../../README.md)
