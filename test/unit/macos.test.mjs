import { test } from "node:test";
import assert from "node:assert/strict";
import { appProcesses, dialogScript, parseDialogAnswer, parseProcessTable } from "../../src/macos.mjs";

test("running T3 Code processes: the app and its helpers, not this tool running on its Electron", () => {
  const app = { path: "/Applications/T3 Code (Nightly).app" };
  const ps = [
    "  101  1  101     0 Wed Nov 11 09:07:22 2026 /Applications/T3 Code (Nightly).app/Contents/MacOS/T3 Code (Nightly)",
    "  102  101  102     0 Wed Nov 11 09:07:23 2026 /Applications/T3 Code (Nightly).app/Contents/Frameworks/T3 Code (Nightly) Helper.app/Contents/MacOS/T3 Code (Nightly) Helper --type=renderer",
    "  103  500  103     0 Wed Nov 11 10:00:00 2026 /Applications/T3 Code (Nightly).app/Contents/MacOS/T3 Code (Nightly) /Users/me/.t3code-extras/t3code-extras.mjs apply --auto",
    "  104  500  104     0 Wed Nov 11 10:00:01 2026 /Applications/T3 Code (Nightly).app/Contents/MacOS/T3 Code (Nightly) something",
    "  105  1  105     0 Wed Nov 11 09:00:00 2026 /Applications/T3 Code (Alpha).app/Contents/MacOS/T3 Code (Alpha)",
    "garbage line",
  ].join("\n");
  const found = appProcesses(parseProcessTable(ps), app, 104);
  assert.deepEqual(
    found.map((p) => p.pid),
    [101, 102],
    "not the tool (103), not this process (104), not another app (105)",
  );
  assert.equal(found[0].startedAt, Date.parse("Wed Nov 11 09:07:22 2026"));
  assert.equal(found[1].ppid, 101, "with its parent");
});

test("a dialog's answer: the button clicked, or null when nobody answered", () => {
  assert.equal(parseDialogAnswer("button returned:Restart now, gave up:false\n"), "Restart now");
  assert.equal(parseDialogAnswer("button returned:Later"), "Later");
  assert.equal(parseDialogAnswer("button returned:, gave up:true"), null);
  assert.equal(parseDialogAnswer(""), null);
});

test("a dialog's default button (Return) is the safe one, and must be one of its buttons", () => {
  const script = dialogScript("T3 Code Extras", 'Say "hi"', ["Don't ask again", "Restart now", "Later"], {
    safe: "Later",
    timeoutSeconds: 600,
  }).join("\n");
  assert.match(script, /default button "Later" giving up after 600$/);
  assert.match(script, /display dialog "Say \\"hi\\""/);
  assert.throws(() => dialogScript("t", "x", ["A"], { safe: "B", timeoutSeconds: 1 }), /default button/);
});
