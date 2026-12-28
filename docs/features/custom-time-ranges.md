# Custom time ranges

[Back to README](../../README.md)

Adds **All time** and **Custom…** (dates and hours) to the period selector on the Usage page, next to T3 Code's
own periods.

![Custom range picker](../images/demo-custom-range.png)

## Where to turn it on or off

Settings → T3 Code Extras → Usage tab → **Custom time ranges**. It is on by default. See
[Extras settings](labs-settings.md).

## Options

- **All time**: all usage T3 Code has. Once chosen, its label shows the oldest day with data.
- **Custom…**: a **From** and a **To**, each a date and an hour, in your local time. **Apply** uses the range.

## How it behaves

- A range of up to 24 hours gets an hourly chart.
- A longer range gets a daily chart.
- Totals always use the exact hours you picked, also for a range longer than a day.
- With [Usage per account](usage-per-account.md) on, the accounts are split out in every range, and so are the
  projects with [Usage by project](usage-by-project.md).

## Known limits

- Hours are whole hours.
- The picked range is remembered on this Mac.
- If a T3 Code build changes the period selector too much, this feature is skipped and T3 Code's own periods
  keep working. See [Troubleshooting](../../README.md#troubleshooting).

[Back to README](../../README.md)
