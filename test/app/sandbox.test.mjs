// The features are built and self-tested in the background job's sandbox as they are outside it. A self-test
// that needs something the profile refuses would only skip its feature, on the user's Mac, after the next T3
// Code update.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describeJob } from "../../src/launch-agent.mjs";
import { sandboxed } from "../../src/sandbox.mjs";
import { isolate } from "../helpers/isolate.mjs";
import { archive, skipWithoutApp } from "../helpers/t3-app.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const works = spawnSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"]).status === 0;
const options = works ? skipWithoutApp : { skip: "sandbox-exec can't run here" };

test("every feature is built the same in the sandbox", options, () => {
  isolate();
  const tool = ["bin", "src", "node_modules", "package.json"].map((name) => path.join(repo, name));
  const { spec } = describeJob({ script: path.join(repo, "bin/t3code-extras.mjs"), tool, apps: [], appDirs: [] });
  // The archive to read may be anywhere; in the job it is the app's own.
  spec.params.ARCHIVE = archive.path;
  spec.profile += '(allow file-read* (literal (param "ARCHIVE")))\n';
  const code = `import crypto from "node:crypto";
    import { buildFeatures } from ${JSON.stringify(path.join(repo, "src/patcher.mjs"))};
    import { features } from ${JSON.stringify(path.join(repo, "src/features/index.mjs"))};
    const { built, skipped, notNeeded, files } = await buildFeatures(${JSON.stringify(archive.path)}, features);
    const reasons = (list) => list.map((entry) => [entry.feature.id, entry.reason, entry.warnings]);
    console.log(JSON.stringify({ built: reasons(built), skipped: reasons(skipped), notNeeded: reasons(notNeeded),
      files: files.map((f) => [f.relPath, crypto.createHash("sha256").update(f.code).digest("hex")]) }));`;
  const command = [process.execPath, "--input-type=module", "-e", code];
  const run = ([program, ...args]) => {
    const result = spawnSync(program, args, { encoding: "utf8", cwd: "/", maxBuffer: 1e8 });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const inside = run(sandboxed(spec, command));
  assert.deepEqual(inside.skipped, []);
  assert.deepEqual(inside, run(command));
});
