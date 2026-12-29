# The T3 nightly check

[Back to README](../README.md)

T3 Code Nightly updates about every six hours, and a new build can break a feature. Two workflows check every new
build, so the maintainer knows before updating:

- **T3 watch** (`.github/workflows/t3-watch.yml`, `scripts/t3-watch.mjs`) looks for a new build about every 30 minutes.
- **T3 nightly** (`.github/workflows/t3-nightly.yml`, `scripts/t3-nightly.mjs`) checks it. It fails and opens an issue
  when T3 Code Extras doesn't fully work.

## What it does

1. T3 watch looks for T3's newest nightly. Nothing new, or files still being uploaded: nothing more happens. For a
   new build it starts T3 nightly, unless a run of that isn't finished yet.
2. T3 nightly downloads T3's Mac zip, verifies it (SHA-512 from T3's `nightly-mac.yml`, and GitHub's
   digest; T3's `SHA256SUMS` doesn't list the Mac zip) and takes `app.asar` out.
3. It checks the latest Extras release and `main` with it. Each one works only when its app tests pass **and** every
   feature is built, none skipped and none working only in part. A feature that T3 does by itself now
   (`not needed` in the log) counts as working. A run in which no test ran is never green.
4. It records the result and fails if the release or `main` is broken. The failed job's name and the issue say which
   build and features, and what is needed: a new release (`main` already fixes it) or a fix.

T3 Code itself is never started. The app tests do evaluate parts of its code, in a job with a read-only token.
The check runs on Linux, so the real install (`test/app/auto-install.test.mjs`) is only tested on a Mac.

| Situation                                 | What happens                                                                              |
| ----------------------------------------- | ----------------------------------------------------------------------------------------- |
| Same T3 build and Extras release          | Checked once: at most one failed run and one issue                                        |
| New Extras release                        | The newest T3 build is checked again                                                      |
| The check itself crashes (network, …)     | Tried again by the next run; not recorded as broken                                       |
| It keeps crashing                         | A failed run and an issue after about an hour, then a failed run and a comment once a day |
| No app test ran, or no feature was tried  | The same, but at once                                                                     |
| T3's Mac files missing for over two hours | Counts as a crash of the check                                                            |

`main` is checked together with the release, not after every change to it. To check again, start it by hand: Actions →
T3 nightly → Run workflow, with a T3 version or empty for the newest. A run started by hand always checks and fails
when something is broken.

## How the maintainer is told

GitHub emails the person who started a run. The watch's runs are started by `github-actions[bot]`, so their failures
email nobody. Instead the workflows open an issue assigned to the repository's owner:

- **A build that doesn't work:** one issue per T3 build and Extras release. It is closed automatically once a later
  release works on that build or a newer one, or the same build works when checked again. If only `main` is broken, it
  is closed once `main` works. An issue closed by hand stays closed.
- **The check can't finish** (see the table): one issue, closed automatically once the check works again.
- **The watch stopped:** one issue. Close it yourself once solved; while it is open, no new one is opened.

A check started by hand that finds something broken gives two emails: the failed run's to whoever started it, and the
issue's, if there is none yet.

## The watch

GitHub may start a `schedule` only every few hours, so the runs of T3 watch form a chain. Each one looks, waits 30
minutes and starts the next, about 48 a day. The wait is the wait timer of the environment `t3-watch-pause`: it uses no
runner, and `deployment: false` keeps it off the repository's deployments page.

- A failed look doesn't end the chain.
- If less than 15 minutes passed since the look, the next run isn't started: the timer is missing, or someone pressed
  "Start all waiting jobs". So the chain can't become a fast loop.
- Only one run of the chain goes on at a time and one more can wait. A newer waiting run replaces the older one, which
  GitHub shows as cancelled, and carries the chain on.
- The schedule only starts the chain again when it isn't running.
- Each run deletes up to ten successful runs of T3 watch that are older than a day. Failed ones stay.

### Start, stop and restart

- **Start:** Actions → T3 watch → Run workflow, on `main`. Or wait for the schedule.
- **Stop:** Actions → T3 watch → ⋯ → Disable workflow, then cancel the run that is waiting (left alone, it starts no
  other one). Only cancelling isn't enough: the schedule starts the chain again.
- **Restart:** enable the workflow, then start it.

GitHub switches workflows with a schedule off after 60 days without activity in the repository. That ends the chain
too, with an issue. Enable the workflow and start it.

### No credentials

Both workflows use only the `GITHUB_TOKEN` that GitHub makes for each job: no secrets, personal tokens, deploy keys or
GitHub App. The jobs that can write run only this repository's own scripts from `main`, never code from a pull request
or from T3; the job that runs T3's code has a read-only token, which isn't passed to that code.

### In a fork or a new repository

Create the environment first: Settings → Environments → New environment, named `t3-watch-pause`, with a **wait timer of
30 minutes** and deployments only from the branch `main`. If it is missing, GitHub creates it without a timer, and the
chain stops after its first run. Wait timers need a public repository, except on GitHub Enterprise. Issues must be
switched on for the maintainer to be told, and `RECORD_COMMIT` in `scripts/t3-nightly.mjs` must be a commit of that
repository.

## Reading the result

The update notice reads it to say, [before you update T3 Code](features/update-notice.md#before-you-update-t3-code),
whether T3 Code Extras works with the new build.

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
