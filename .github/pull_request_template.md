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

<!-- For a visible change: light and dark theme. No private data (accounts, repositories, prompts, tokens). -->

| Light | Dark |
| ----- | ---- |
|       |      |

## Checklist

- [ ] One feature or fix; no unrelated changes.
- [ ] Docs updated: `docs/features/<feature>.md`, the README if a feature or setting changed, `docs/how-it-works.md`
      if network use or stored data changed.
- [ ] UI follows [docs/design.md](https://github.com/ErnestasFil/t3code-extras/blob/main/docs/design.md): T3's components and CSS variables, SVG icons, light
      and dark.
- [ ] Every patch site is located by stable anchors, found exactly once, self-tested, and skipped gracefully (T3
      keeps working, `plan`/`status` say why) when a T3 build changes.
- [ ] New logic has unit tests; no secrets, personal data, `console.log` debugging or commented-out code.
