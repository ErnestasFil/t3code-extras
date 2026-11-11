// The launch agent may run the tool with T3 Code's own Electron binary instead of Node. Electron's
// `fs` handles .asar files differently, so apply and revert are run for real in that runtime.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { findApps } from "../../src/macos.mjs";

const app = findApps().find((a) => a.executable);
const script = fileURLToPath(new URL("../helpers/roundtrip.mjs", import.meta.url));

test(
  "apply and revert work when running on T3 Code's Electron",
  app ? {} : { skip: "T3 Code Nightly is not installed" },
  () => {
    const output = execFileSync(app.executable, [script], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      encoding: "utf8",
    });
    const result = JSON.parse(output.trim().split("\n").at(-1));
    assert.ok(result.electron, "ran on Electron");
    assert.deepEqual(result, {
      electron: result.electron,
      applied: "applied",
      patched: true,
      reverted: "reverted",
      restored: true,
    });
  },
);
