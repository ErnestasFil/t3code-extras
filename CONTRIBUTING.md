# Contributing

Bugs and ideas are welcome as [issues](https://github.com/ErnestasFil/t3code-extras/issues/new/choose). Security
problems: see [SECURITY.md](SECURITY.md). Pull requests are welcome too; this page says how.

## How a change gets in

1. Fork the repository and create a branch from `main`.
2. Open a pull request against `main`. Fill in the template.
3. CI (lint and unit tests on Node 22 and 24) runs on a pull request from a fork only after the maintainer approves
   the run.
4. Only the maintainer merges, always as a squash merge. Releases are made by the maintainer from `main`; don't
   change the version in `package.json`.

One feature or one fix per pull request. Leave out unrelated changes (reformatting, renames, drive-by refactors):
they make the review slower and the release notes wrong.

## Setup and checks

Needs Node.js 22 or newer (`engines` in `package.json`; CI tests 22 and 24) and macOS with
[T3 Code Nightly](https://t3.codes) for the app tests.

```sh
npm ci
npm run lint      # Prettier, also for Markdown and YAML
npm test          # unit tests, no T3 Code needed (this is what CI runs, with lint)
npm run test:app  # every feature against a real, unpatched T3 Code archive (read only)
```

`npm run lint` must pass: fix it with `npx prettier --write .`.

**App tests.** CI has no T3 Code, so run `npm run test:app` yourself for anything that touches a patch site or the
code injected into T3 Code. It locates, builds and self-tests every feature against an original `app.asar` and
fails on any skipped feature or warning. Point it at the T3 builds you test on with a copy of their archive:

```sh
cp "/Applications/T3 Code (Nightly).app/Contents/Resources/app.asar" /tmp/t3-6373.asar
T3CODE_EXTRAS_TEST_ASAR=/tmp/t3-6373.asar npm run test:app
```

Without the variable it uses the first installed Nightly app or backup in `~/.t3code-extras` that isn't patched.

**Trying it in the app.** Never patch your real T3 Code from tests or experiments. Copy the app and work on the
copy:

```sh
cp -R "/Applications/T3 Code (Nightly).app" /tmp/T3-test.app
node bin/t3code-extras.mjs plan  --app /tmp/T3-test.app   # dry run: locate and self-test, write nothing
node bin/t3code-extras.mjs apply --app /tmp/T3-test.app   # then open /tmp/T3-test.app
```

Set `T3CODE_EXTRAS_HOME` to an empty folder to keep the copy's backups out of `~/.t3code-extras`.

## Rules for patches

T3 Code's bundles are minified and change with every Nightly build. Every change to T3's code follows the
pattern of the existing features (`src/features/*/locate.mjs`, `selftest.mjs`, `src/patcher.mjs`):

- **Anchored.** `locate.mjs` finds the patch site by things that stay stable (UI strings, JSX prop names, object
  shapes, module names; see `src/ast.mjs`), never by minified names or offsets. It must find **exactly one** site
  and throw a `locate: …` error otherwise (none, or more than one).
- **Self-tested.** `selftest.mjs` runs the patched code (with stand-ins for React and T3's stores) before anything
  is written. `apply` writes nothing for a feature whose self-test fails.
- **Skips gracefully.** When a T3 build changed and the site can't be found, the feature is skipped, the other
  features still apply, T3 Code keeps working, and `plan`/`status` say why. Code injected into T3 must not break
  T3 if it throws at runtime (see the error boundary in `quick-actions/client.js`).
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

## Commits, titles and docs

- **Pull request title** = the line in the release notes (the squash commit's subject). Start with the area, then
  say what changes for the user, in plain words, sentence case, no full stop:
  - `Reviews: a clear chevron shows whether a section is open or collapsed`
  - `Labs: tabs per feature; a new thread provider per repository`
  - `Usage: work on T3 Code 0.1.11 to 0.1.17`
  - `Docs: …`, `CI: …`
- **Docs with the code.** A new or changed feature updates its page in `docs/features/<feature>.md` (and the
  README's feature table or settings when they change). Privacy-relevant changes update
  [How it works](docs/how-it-works.md).
- **Screenshots** of every visible change, in both the light and the dark theme. Don't show private data
  (account names, repositories, prompts, tokens).
- **Comments** explain why, not what. No commented-out code, no debugging `console.log`.
