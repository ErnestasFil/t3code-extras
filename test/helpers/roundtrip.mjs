// Applies a fake feature to a fake app and reverts it, printing what happened as JSON. Run as a
// separate process so it can use another runtime (T3 Code's Electron) than the test runner.
import fs from "../../src/fs.mjs";
import { inspect, apply, revert, integrityProblem } from "../../src/patcher.mjs";
import { createFakeApp, fakeFeature, tempDir } from "./fake-app.mjs";

process.env.T3CODE_EXTRAS_HOME = tempDir();
const app = createFakeApp(tempDir(), { files: { "assets/one.js": "const one = 'ONE';" }, integrity: "on" });
const original = fs.readFileSync(app.asar);
const originalInfoPlist = fs.readFileSync(app.infoPlist);
const applied = await apply(app, [fakeFeature("one", "ONE")], { log: () => {} });
const patched = inspect(app.asar).patched && integrityProblem(app) === null;
const reverted = await revert(app);
console.log(
  JSON.stringify({
    electron: process.versions.electron ?? null,
    applied: applied.status,
    patched,
    reverted: reverted.status,
    restored: fs.readFileSync(app.asar).equals(original) && fs.readFileSync(app.infoPlist).equals(originalInfoPlist),
  }),
);
