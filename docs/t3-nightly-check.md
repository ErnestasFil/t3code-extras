# The T3 nightly check

[Back to README](../README.md)

T3 Code Nightly updates about every six hours, and a new build can break a feature. The **T3 nightly** workflow
(`.github/workflows/t3-nightly.yml`, logic in `scripts/t3-nightly.mjs`) checks every new build and fails when T3 Code
Extras doesn't fully work on it, so the maintainer knows before updating.

## What it does

1. About every ten minutes it looks for T3's newest nightly. Nothing new, or files still being uploaded: it stops.
2. For a new build it downloads T3's Mac zip, verifies it (SHA-512 from T3's `nightly-mac.yml`, and GitHub's
   digest; T3's `SHA256SUMS` doesn't list the Mac zip) and takes `app.asar` out.
3. It checks the latest Extras release and `main` with it. Each one works only when its app tests pass **and** every
   feature is built, none skipped and none working only in part. A run in which no test ran is never green.
4. It records the result and fails if the release or `main` is broken. The failed job's name, in the email and in the
   run, says which build and features, and what is needed: a new release (`main` already fixes it) or a fix.

T3 Code itself is never started. The app tests do evaluate parts of its code, in a job with a read-only token.
The check runs on Linux, so the real install (`test/app/auto-install.test.mjs`) is only tested on a Mac.

| Situation                                 | What happens                                        |
| ----------------------------------------- | --------------------------------------------------- |
| Same T3 build and Extras release          | Checked once, so at most one failed run             |
| New Extras release                        | The newest T3 build is checked again                |
| The check itself crashes (network, …)     | Tried again by the next run; not recorded as broken |
| It keeps crashing                         | One failed run after about an hour, then one a day  |
| No app test ran, or no feature was tried  | One failed run at once, then one a day              |
| T3's Mac files missing for over two hours | Counts as a crash of the check                      |

`main` is checked together with the release, not after every change to it. To check again, start it by hand: Actions →
T3 nightly → Run workflow, with a T3 version or empty for the newest. A run started by hand always checks and fails
when something is broken.

GitHub sends the email to whoever last changed the workflow's `cron` line, or re-enabled the workflow, if they have
Actions notifications on. It switches scheduled workflows off after 60 days without activity in the repository; the
Actions page then has a button to enable it again.

## Reading the result

The results are JSON in a check run named `T3 nightly check` on this repository's first commit: a fixed place where no
workflow runs (`RECORD_COMMIT` in the script says why not on the release's commit). One request, no login:

```
GET https://api.github.com/repos/ErnestasFil/t3code-extras/commits/b2200b8af58e671b1dc30a6c2d45e3cf8ad6394d/check-runs?check_name=T3%20nightly%20check
```

Take the entry of `check_runs` with the highest `id` whose `app.slug` is `github-actions`, and parse its `output.text`:

```json
{
  "schema": 1,
  "results": [
    {
      "t3": "0.9.1-nightly.20300102.104",
      "extras": "2.4.0",
      "ok": false,
      "broken": [{ "feature": "usage", "title": "Usage per account", "reason": "locate: …" }],
      "fixedOnMain": true,
      "checkedAt": "2030-01-02T12:00:00.000Z",
      "main": { "commit": "abcdef1234…", "ok": true, "broken": [] },
      "run": "https://github.com/ErnestasFil/t3code-extras/actions/runs/1"
    }
  ],
  "trouble": null
}
```

- `results` has the newest T3 build first, up to 20. Look up the T3 build and the Extras version you need: no check
  run, or no entry for them, means "not checked", not "works".
- `fixedOnMain` is `null` when the release works. It is as of `checkedAt`.
- `trouble` is about the check itself, never about Extras.
- An Extras release is only checked while it is the latest one.

Without a login GitHub allows 60 API requests an hour per IP address; this is one, on top of the update check's. Ask
at most as often as the update check, and treat an error as "not checked".

[Back to README](../README.md)
