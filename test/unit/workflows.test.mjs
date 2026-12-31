// Guards what keeps a bad npm package or action from reaching the repository or a release: see
// "Workflows and packages" in CONTRIBUTING.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const dir = new URL("../../.github/workflows/", import.meta.url);
const workflows = Object.fromEntries(
  fs.readdirSync(dir).map((name) => [name, fs.readFileSync(new URL(name, dir), "utf8")]),
);
const code = (text) => text.replace(/^\s*#.*$/gm, "");

// The jobs of a workflow by id: two spaces deep under `jobs:`, as Prettier writes it.
function jobsOf(text) {
  const parts = code(text)
    .split(/^jobs:\n/m)[1]
    .split(/^ {2}([\w-]+):\n/m);
  return Object.fromEntries(parts.flatMap((id, i) => (i % 2 ? [[id, parts[i + 1]]] : [])));
}
// The steps of a job, each with its settings.
const stepsOf = (job) => job.split(/^ {6}- /m).slice(1);

test("every action is GitHub's own, at a full commit SHA, with its version", () => {
  for (const [name, text] of Object.entries(workflows))
    for (const [line, value] of code(text).matchAll(/^.*\buses:(.*)$/gm))
      assert.match(value, /^ actions\/[\w-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/, `${name}: ${line.trim()}`);
});

test("one action has one version everywhere", () => {
  const versions = new Map();
  for (const text of Object.values(workflows))
    for (const [, action, version] of text.matchAll(/uses: ([\w/-]+)@(.*)$/gm))
      versions.set(action, (versions.get(action) ?? new Set()).add(version));
  for (const [action, found] of versions) assert.equal(found.size, 1, `${action}: ${[...found].join(", ")}`);
});

test("no checkout keeps the token, no package's install script runs, no rights by default", () => {
  for (const [name, text] of Object.entries(workflows)) {
    assert.match(text, /^permissions: \{\}$/m, name);
    for (const [id, job] of Object.entries(jobsOf(text))) {
      assert.match(job, /^ {4}permissions:/m, `${name}, ${id}`);
      for (const step of stepsOf(job)) {
        if (step.includes("actions/checkout@")) assert.match(step, /persist-credentials: false/, `${name}, ${id}`);
        if (/npm (ci|i|install)\b/.test(step)) assert.match(step, /--ignore-scripts/, `${name}, ${id}`);
      }
    }
  }
});

test("a job that can write or sign runs no npm package", () => {
  let checked = 0;
  for (const [name, text] of Object.entries(workflows))
    for (const [id, job] of Object.entries(jobsOf(text))) {
      if (!/^ {6}[\w-]+: write/m.test(job)) continue;
      checked++;
      assert.doesNotMatch(job.replace(/ # .*$/gm, ""), /\b(npm|npx|yarn|pnpm|corepack)\b/, `${name}, ${id}`);
    }
  assert.ok(checked > 5, "the jobs with rights are found");
});

test("the release: only publish can write contents, and every job is for the owner on main", () => {
  const jobs = jobsOf(workflows["release.yml"]);
  assert.deepEqual(Object.keys(jobs), ["plan", "test", "build", "attest", "publish"]);
  for (const [id, job] of Object.entries(jobs)) {
    assert.equal(/contents: write/.test(job), id === "publish", id);
    assert.equal(/id-token: write/.test(job), id === "attest", id);
    for (const condition of [
      "github.actor == github.repository_owner &&",
      "github.triggering_actor == github.repository_owner &&",
      "github.ref == 'refs/heads/main'",
    ])
      assert.ok(job.includes(condition), `${id}: ${condition}`);
    assert.doesNotMatch(job, /cache:/, `${id}: other workflows can write to the cache`);
  }
});
