import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

// Placeholder so CI has something to run until the patcher lands; removed by the first feature PR.
test("package.json is valid", () => {
  const pkg = JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.name, "t3code-extras");
});
