<!-- Use bullet points when possible instead of a wall of text. -->

## Changes

<!-- What problem are we solving? -->
<!-- Why this approach? -->
<!-- Any other approaches that were rejected? -->

<!-- If the change is visible in T3 Code, include screenshots. -->

## How did you test this code?

<!-- Briefly describe the steps you took. -->

## Checklist

- [ ] **Self-review:** I reviewed my own code.
- [ ] **Readable:** names say what things are; comments explain why, not what.
- [ ] **Code hygiene:** no `console.log` debugging, commented-out code or leftovers.
- [ ] **Tests:** `npm test` passes; new logic has tests, including edge cases.
- [ ] **Real app:** I applied the patch to a copy of T3 Code and checked it (`npm run test:app` when it touches patch sites).
- [ ] **Safe by default:** if T3 Code changed and a patch site can't be found, the feature is skipped and the app is left working.
- [ ] **No secrets or personal data:** no tokens, user paths, account names or private prompts.
