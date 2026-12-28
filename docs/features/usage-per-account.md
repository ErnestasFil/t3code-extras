# Usage per account

[Back to README](../../README.md)

Using a personal and a work Claude Code (or Codex)? The Usage page gets a row, a chart line and a Breakdown tab for
each account.

![Usage page with one row and one chart line per account](../images/demo-usage-accounts.png)

## Where to turn it on or off

Settings → T3 Code Extras → Usage tab → **Usage per account**. It is on by default. See [Extras settings](labs-settings.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/extras-tab-usage-dark.png">
  <img src="../images/extras-tab-usage.png" width="800" alt="The Usage tab of the T3 Code Extras settings: Usage per account, Custom time ranges and Usage by project">
</picture>

_Rendered with made-up data: the real page code and T3 Code's own stylesheet, not a screenshot of a running app._

## What you get

- Under each provider on the Usage page, one row per account.
- One chart line per account.
- An **Account** tab in the Breakdown section, and the accounts under each model.

![Account tab in the Breakdown section](../images/demo-account-breakdown.png)

## How it works

- T3 Code's usage data already says which folder each piece of usage came from. An account is one such folder,
  matched to a provider instance by its home path (Settings → Providers).
- Account numbers always add up to the provider total.
- Usage whose folder is unknown gets its own row and line, so nothing is left out of the total.

## Options

None, apart from the switch. It works together with [Custom time ranges](custom-time-ranges.md) and
[Usage by project](usage-by-project.md).

## Known limits

- An account is told apart by its home folder. Two accounts that share one folder count as one.
- If a T3 Code build changes the Usage page too much, this feature is skipped and the page works as before. See
  [Troubleshooting](../../README.md#troubleshooting).

[Back to README](../../README.md)
