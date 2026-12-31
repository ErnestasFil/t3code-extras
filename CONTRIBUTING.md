# Contributing

Bugs and ideas are welcome as [issues](https://github.com/ErnestasFil/t3code-extras/issues/new/choose). Security
problems: see [SECURITY.md](SECURITY.md). Pull requests are welcome too; this page says how.

## How a change gets in

1. Fork the repository and create a branch from `main`.
2. Open a pull request against `main`. Fill in the template.
3. CI checks it: lint and unit tests on Node 22 and 24, and the [pull request rules](#pull-request-rules). CI,
   including the PR rules check, runs on a fork PR only after the maintainer approves it.
4. Only the maintainer merges, always as a squash merge. Releases are made by the maintainer from `main`; don't
   change the version in `package.json`.

One feature or one fix per pull request. Leave out unrelated changes (reformatting, renames, drive-by refactors):
they make the review slower and the release notes wrong.

## Setup and checks

Needs Node.js 22 or newer (`engines` in `package.json`; CI tests 22 and 24) and macOS with
[T3 Code Nightly](https://t3.codes) for the app tests.

```sh
npm ci --ignore-scripts   # nothing here needs the install scripts of packages
npm run lint      # Prettier (also Markdown and YAML) and the design lint
npm test          # unit tests, no T3 Code needed (this is what CI runs, with lint)
npm run test:app  # every feature against a real, unpatched T3 Code archive (read only)
npm run build     # dist/t3code-extras.mjs, the release bundle, and the zip
```

`npm run lint` must pass: fix formatting with `npx prettier --write .`. The design lint
(`scripts/design-lint.mjs`) fails on Unicode glyphs used as icons in `src/features` (see
[Icons](docs/design.md#icons)).

**App tests.** CI on pull requests has no T3 Code (only the [T3 nightly check](docs/t3-nightly-check.md) runs them,
on new T3 builds with the latest release and `main`), so run `npm run test:app` yourself for anything that touches a
patch site or the code injected into T3 Code. It locates, builds and self-tests every feature against an original `app.asar` and
fails on any skipped feature or warning. Point it at the T3 builds you test on with a copy of their archive:

```sh
cp "/Applications/T3 Code (Nightly).app/Contents/Resources/app.asar" /tmp/t3-6373.asar
T3CODE_EXTRAS_TEST_ASAR=/tmp/t3-6373.asar npm run test:app
```

Without the variable it uses the first installed Nightly app or backup in `~/.t3code-extras` that isn't patched.

`test/app/usage-projects-frames.test.mjs` draws T3's real Usage page in Google Chrome without a window, with made-up
machines (`test/helpers/usage-page.mjs`), and looks at every frame. It is skipped without Chrome;
`CHROME=/path/to/chrome` uses another Chromium.

**Trying it in the app.** Never patch your real T3 Code from tests or experiments. Copy the app and work on the
copy:

```sh
cp -R "/Applications/T3 Code (Nightly).app" /tmp/T3-test.app
node bin/t3code-extras.mjs plan  --app /tmp/T3-test.app   # dry run: locate and self-test, write nothing
node bin/t3code-extras.mjs apply --app /tmp/T3-test.app   # then open /tmp/T3-test.app
```

Set `T3CODE_EXTRAS_HOME` to an empty folder to keep the copy's backups out of `~/.t3code-extras`.

## Workflows and packages

- Name every action by its full commit SHA with the version behind it (`actions/checkout@<sha> # v7.0.1`), only
  actions from GitHub, and check the SHA against the action's own tags. `actions/checkout` gets
  `persist-credentials: false`, and `npm ci` gets `--ignore-scripts`. `test/unit/workflows.test.mjs` checks this.
- A job that can write or sign never installs or runs an npm package. The release workflow
  (`.github/workflows/release.yml`) is split for that; its steps are in `scripts/release.mjs`.
- `dependencies` in `package.json` is what building the release needs; everything else is in `devDependencies`, so
  that it is never installed where the release is built.
- The build is reproducible: the same sources give the same `dist/t3code-extras.mjs`. See
  [Check a release](docs/check-a-release.md).

## Pictures in the README

`npm run readme-images` draws the banner and the feature pictures again, light and dark, into
`docs/images/readme-*.png`. Change them in `scripts/readme-images/` (`banner.mjs`, `features.mjs`), not by hand, and
use made-up data only. It needs macOS and Google Chrome; `CHROME=/path/to/chrome` uses another Chromium.

## Rules for patches

T3 Code's bundles are minified and change with every Nightly build. Every change to T3's code follows the
pattern of the existing features (`src/features/*/locate.mjs`, `selftest.mjs`, `src/patcher.mjs`):

- **Anchored.** `locate.mjs` finds the patch site by things that stay stable (UI strings, JSX prop names, object
  shapes, module names; see `src/ast.mjs`), never by minified names or offsets. It must find **exactly one** site
  and throw a `locate: …` error otherwise (none, or more than one).
  Don't spell out the exact shape around it: `src/features/lookups.mjs` finds an element however T3 wraps, orders or
  shows it, and still takes it only when exactly one fits.
- **By several clues.** A place the feature can't do without must not hang on one name or text of T3's. Look it up by
  two or three clues of a different kind and let `agree` (`src/features/lookups.mjs`) decide; `findChunkByClues`
  (`src/features/assets.mjs`) does the same for the file:

  ```js
  const list = agree(
    "the settings sidebar's items", // what it is, for the messages
    {
      "data-settings-section": callsMarkedSo, // each clue in words: every place it finds
      "a list of paths": callsOnPaths,
    },
    notes, // from the build context: lines for the report
  );
  ```

  - Good second clues: the address of the route and the chunk it loads, what the component draws, a set of props of
    which most must be there (`hasMost`), how a hook's result is used. Another text next to the first is not: it goes
    in the same T3 change.
  - Each clue must be right by itself, as it may be the last one left. One that can't tell two places apart returns
    both. Check every clue on the T3 builds you have: alone, it finds the right place or that place among others.
  - Clues that agree on one place win. A clue that finds nothing has no say, and `plan` shows
    `clues: … found by 2 of 3 clues; missing: …`: time to replace it. Clues that name different places skip the feature;
    there is no vote.
  - A name our code itself uses (a prop we pass, a field we read) is no clue: when T3 renames it, finding the place
    doesn't help. Use a part of our own instead, or skip.
  - Don't count on a function having a name. Since build 6952 T3's bundler writes one that is used once where it is
    used, `(function(e){…})(n)`, and a component may be `var Page = function(){…}`. `moduleFunctions` (`src/ast.mjs`),
    `functionOf`, `callsOf` and `importedValue` (`src/features/lookups.mjs`) read all of these the same.
  - Unit-test each clue: change it in the made-up chunk and check that the same place is found.

- **Self-tested.** `selftest.mjs` runs the patched code (with stand-ins for React and T3's stores) before anything
  is written. `apply` writes nothing for a feature whose self-test fails.
- **Skips gracefully.** When a T3 build changed and the site can't be found, the feature is skipped, the other
  features still apply, T3 Code keeps working, and `plan`/`status` say why. Code injected into T3 must not break
  T3 if it throws at runtime (see the error boundary in `quick-actions/client.js`).
- **Not needed once T3 has it.** When T3 Code does by itself what a feature adds, its `build` returns
  `{ notNeeded: "T3 Code does it itself" }` instead of `code` (see `src/patcher.mjs`): nothing is patched, and that counts
  as working everywhere. Return it only on positive evidence in T3's code (see `src/features/pinned-drag/locate.mjs`);
  when it is unclear, throw, so that a broken feature is never taken for one that isn't needed.
- **Tested.** Unit tests in `test/unit` for locating (on small fake bundles, see `test/helpers`), the self-test and
  any logic; an app test in `test/app` for a new feature.
- **Compatible.** It works on the T3 Code Nightly builds people use now, not only the newest. If a T3 build moved
  something, support the old and the new shape. Say in the pull request which builds you tested.
- **No needless network calls.** A feature asks the network only when it must, and as rarely as it can.
- **Private.** Nothing leaves the user's Mac except the GitHub requests listed in
  [How it works](docs/how-it-works.md#privacy), which the user can switch off. No telemetry, no other services.
  Settings stay in T3's own settings storage or `~/.t3code-extras`.
- **Small footprint.** Touch only T3's app files, `~/.t3code-extras` and the launch agent (see
  [Safety](docs/how-it-works.md#safety)).
- **A switch.** A new feature gets a switch in the extras settings and listens to it, so it can be turned off
  without a restart.

UI changes follow the [design guidelines](docs/design.md).

## Pull request rules

The "PR rules" check (`scripts/pr-rules.mjs`, run by `.github/workflows/pr-rules.yml`) checks every pull request
against the rules marked **(checked)** and runs again when the title, the description or the labels change. It
lists each failed rule and how to fix it in the job summary. Run it before opening a pull request:

```sh
node scripts/pr-rules.mjs --title "Reviews: …" --body-file description.md   # compares with origin/main
```

- **Title (checked)** = the line in the release notes (the squash commit's subject):
  `Area: what changes for the user`, in plain words.
  - The area is one of `Reviews`, `Labs`, `Usage`, `Quick actions`, `Updates`, `Settings`, `Install`,
    `Patcher`, `Docs`, `README`, `CI`, `Release`, `Security`. A new area goes in `AREAS` in
    `scripts/pr-rules.mjs` and in this list.
  - Sentence case after the colon, no full stop at the end, at most 90 characters. The check calls a title Title
    Case when most of its words (three letters or more, after the first) are capitalised. Acronyms and the names
    in `NAMES` in `scripts/pr-rules.mjs` (T3 Code, Claude, Codex, GitHub, macOS, …) don't count; add a name there
    when a title needs it.
  - `Reviews: a clear chevron shows whether a section is open or collapsed`,
    `Labs: tabs per feature; a new thread provider per repository`, `Usage: work on T3 Code 0.1.11 to 0.1.17`.
- **Description (checked)**: the template's sections `## What and why`, `## How it was tested` and
  `## Checklist` are there, and What and why says what changes and why. The template's comments may stay.
- **Docs with the code (checked)**: a change under `src/features/<feature>/` also changes the feature's page in
  `docs/features/` or the README (its list of features). When nothing a user sees or reads changed, the
  maintainer adds the `no-docs-needed` label (only the maintainer can set labels). Privacy-relevant changes
  update [How it works](docs/how-it-works.md).
- **Screenshots (checked)** of every visible state of a change (closed and open, empty, loading, error, …), each
  in the light and the dark theme, the more the better: one row of the Light | Dark table per state. They help
  for work without UI too: a CI job summary, a command's output. When UI code changed
  (`src/features/*/client.js`, `views.js` or `picker.js`), the check needs at least one row with an image or a
  link in both columns (an uploaded `github.com/user-attachments/…` image counts). "Not updated" doesn't count.
- **Attach screenshots to the pull request**, don't commit them: drag them into the description on github.com, or
  reference the files in the description as `![Light, the open section](./open-light.png)` and upload them with
  `gh pr create --attach` or `gh pr edit --attach` (gh 2.103 or newer), which rewrites the references:

  ```sh
  gh pr edit 123 --body-file description.md \
    --attach './open-light.png#Light, the open section' --attach './open-dark.png#Dark, the open section'
  ```

  Never commit screenshots that only the pull request needs, and never create a branch to host images. Only
  images the docs show go in `docs/images/`; one that shows what changed is updated in the same pull request
  (the check reminds you; it can't tell which image shows what).

- **Fake data only** in screenshots: made-up repositories, pull requests, accounts, provider names and paths,
  never real personal or work data. Take them in your own T3 Code with the extras applied and fake demo data
  (demo projects and repositories), or render the real component markup headless with T3's stylesheet. Don't
  launch a patched copy of the app with a separate home or user-data folder for screenshots: on macOS that brings
  up "Keychain Not Found" and "app is damaged" dialogs.
- **No AI attribution (checked)**: no `Co-Authored-By:` trailer for an AI tool (one with an AI company's address
  such as `noreply@anthropic.com`, or naming Codex, Copilot, ChatGPT or Gemini) and no line starting with
  "Generated with …" or "Generated by …" an AI tool, in the description or in any commit of the pull request.
  Prose that mentions a tool is fine, and so is using one; the maintainer doesn't want these lines in this
  repository.
- **CI changes reviewed (checked)**: a pull request that changes `.github/workflows/`, `scripts/pr-rules.mjs`,
  `scripts/design-lint.mjs` or a script the release workflow runs with rights (`scripts/release.mjs`,
  `scripts/release-notes.mjs`, `scripts/pack.mjs`) fails until the maintainer has reviewed it and added the `ci-change-reviewed` label.
  The check runs the base branch's copy of its script, but GitHub takes the workflow file from the pull request,
  so a pull request can't change the script without changing the workflow, which the maintainer reviews.
- **Approval labels are one-shot per head commit.** `no-docs-needed` and `ci-change-reviewed` approve the
  commits the maintainer reviewed, not later ones: a label counts when the pull request's timeline shows the
  maintainer (write, maintain or admin access) added it after the latest push. A label left on from before a push
  doesn't count. After a passing run the workflow removes the approval labels (after a failing run, the ones left
  on from before the push), and the check keeps passing for that head on the timeline. Any new push needs a fresh
  approval: the maintainer adds the label again. A label someone other than the workflow removes is withdrawn. On
  a pull request from a fork the workflow can't remove labels; the job summary says so, and the maintainer removes
  them by hand. The job summary shows each approval as "Approved by @user at time for commit; label removed".
- **UI code** follows the [design guidelines](docs/design.md); the design lint in `npm run lint` checks the icons.
- **Comments** explain why, not what. No commented-out code, no debugging `console.log`.
