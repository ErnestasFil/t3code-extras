<!-- Title: "Area: what changes for the user", e.g. "Reviews: a clear chevron shows whether a section is open or collapsed". It becomes the line in the release notes. See CONTRIBUTING.md. -->

## What and why

<!-- What problem does this solve, and why this approach? Bullet points are fine. -->

## How it was tested

- [ ] `npm test`
- [ ] `npm run lint`
- [ ] `npm run test:app` against these T3 Code Nightly builds (version and build number):
- [ ] Applied to a copy of T3 Code and checked by hand (`node bin/t3code-extras.mjs apply --app <copy>`)

<!-- Anything else you tried, and what you couldn't test. -->

## Screenshots

<!-- Every visible state of the change (closed, open, empty, loading, error, …), one row each, light and dark theme: the more the better. Required for a visible change, welcome for anything else (a CI job summary, a command's output). "Not updated" doesn't count. Attach them, don't commit them: drag them in here, or write ![Light, the open section](./open-light.png) and run gh pr edit <number> --body-file <file> --attach './open-light.png#Light, the open section'. Fake data only: made-up repositories, PRs, accounts, provider names and paths. -->

| Light | Dark |
| ----- | ---- |
|       |      |

## Checklist

- [ ] One feature or fix; no unrelated changes.
- [ ] Docs updated: `docs/features/<feature>.md`, `docs/features/labs-settings.md` if a setting changed, the README's
      list if a feature is new, `docs/how-it-works.md` if network use or stored data changed.
- [ ] Screenshots of every visible state in light and dark (the more the better), with fake data only; images in
      `docs/images/` that show what changed are updated.
- [ ] No AI attribution lines (`Co-Authored-By:` naming an AI tool, "Generated with …") in the description or
      commits.
- [ ] UI follows [docs/design.md](https://github.com/ErnestasFil/t3code-extras/blob/main/docs/design.md): T3's components and CSS variables, SVG icons, light
      and dark.
- [ ] Every patch site is located by stable anchors, found exactly once, self-tested, and skipped gracefully (T3
      keeps working, `plan`/`status` say why) when a T3 build changes.
- [ ] New logic has unit tests; no secrets, personal data, `console.log` debugging or commented-out code.
