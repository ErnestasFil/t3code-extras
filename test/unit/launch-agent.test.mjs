import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { LABEL, isLoaded, plistXml } from "../../src/launch-agent.mjs";
import { isolate } from "../helpers/isolate.mjs";
import { tempDir } from "../helpers/fake-app.mjs";

test("the launch agent runs apply --auto on archive changes, at login and every 2 minutes", () => {
  const file = path.join(tempDir(), `${LABEL}.plist`);
  const xml = plistXml({
    runtime: "/Applications/T3 Code (Nightly).app/Contents/MacOS/T3 Code (Nightly)",
    runAsNode: true,
    script: "/Users/me/.t3code-extras/t3code-extras.mjs",
    watchPaths: ["/a & b/app.asar"],
    logFile: "/tmp/apply.log",
  });
  fs.writeFileSync(file, xml);
  execFileSync("plutil", ["-lint", "-s", file]);
  const plist = JSON.parse(execFileSync("plutil", ["-convert", "json", "-o", "-", file], { encoding: "utf8" }));
  assert.deepEqual(plist.ProgramArguments.slice(1), ["/Users/me/.t3code-extras/t3code-extras.mjs", "apply", "--auto"]);
  assert.deepEqual(plist.WatchPaths, ["/a & b/app.asar"]);
  assert.equal(plist.EnvironmentVariables.ELECTRON_RUN_AS_NODE, "1");
  assert.equal(plist.RunAtLoad, true);
  assert.equal(plist.StartInterval, 120);
  // Background would confine a re-apply to the efficiency cores and throttled disk access (minutes).
  assert.equal(plist.ProcessType, "Standard");
  assert.equal(plist.LowPriorityIO, undefined);
});

test("isLoaded tells loaded, not loaded and unknown apart", () => {
  isolate();
  assert.equal(isLoaded(), false);
  fs.writeFileSync(process.env.FAKE_LAUNCHCTL_STATE, "");
  assert.equal(isLoaded(), true);
  process.env.FAKE_LAUNCHCTL_MODE = "broken";
  assert.throws(() => isLoaded(), /cannot ask launchd/);
});
