import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findGlyphs, lint, uiFiles } from "../../scripts/design-lint.mjs";

const glyphs = (source) => findGlyphs(source).map((hit) => `${hit.line}:${hit.glyph}`);

test("glyphs used as icons in strings and templates fail", () => {
  assert.deepEqual(glyphs('jsx("span", { children: done ? "✓" : "✕" });'), ["1:✓", "1:✕"]);
  assert.deepEqual(glyphs("const a = 1;\nconst label = `${open ? '▾' : '▸'} Section`;"), ["2:▾", "2:▸"]);
  assert.deepEqual(glyphs("const t = `first line\nsecond ⟳`;"), ["2:⟳"]);
  assert.deepEqual(glyphs('const items = ["• one", "↳ reply", "●"];'), ["1:•", "1:↳", "1:●"]);
});

test("comments, plain prose and the allowed characters pass", () => {
  assert.deepEqual(glyphs("// ⟳ inside the floor: asked again later\n/* ✓ ▸ • */ const x = 1;"), []);
  assert.deepEqual(
    glyphs('const a = "checking…", b = `${from} → ${to}`, c = "2 open · 1 late", d = "⌘Enter saves", e = "1–5";'),
    [],
  );
});

test("design-lint-ignore on the line or the line before keeps a glyph", () => {
  assert.deepEqual(glyphs('const a = "✓"; // design-lint-ignore: T3\'s own label, matched verbatim'), []);
  assert.deepEqual(glyphs('// design-lint-ignore: matched verbatim\nconst a = "✓";\nconst b = "✓";'), ["3:✓"]);
});

test("the lint walks src/features without self-tests, and knows the legacy glyphs", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-design-lint-"));
  try {
    fs.mkdirSync(path.join(root, "src/features/demo"), { recursive: true });
    fs.writeFileSync(path.join(root, "src/features/demo/client.js"), 'const a = "✓";\nconst b = "●";\n');
    fs.writeFileSync(path.join(root, "src/features/demo/selftest.mjs"), 'assert.match(text, /✓/); const s = "✓";\n');
    fs.writeFileSync(path.join(root, "src/features/demo/notes.md"), "✓\n");
    assert.deepEqual(uiFiles(root), ["src/features/demo/client.js"]);
    assert.deepEqual(lint(root, undefined, []), [
      'src/features/demo/client.js:1: "✓" used as an icon in "✓"',
      'src/features/demo/client.js:2: "●" used as an icon in "●"',
    ]);
    const legacy = [
      { file: "src/features/demo/client.js", glyph: "●", count: 1 },
      { file: "src/features/demo/client.js", glyph: "▸", count: 1 },
    ];
    assert.deepEqual(lint(root, undefined, legacy), [
      'src/features/demo/client.js:1: "✓" used as an icon in "✓"',
      'src/features/demo/client.js: "▸" is gone; remove it from LEGACY in scripts/design-lint.mjs',
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the repository passes the design lint", () => {
  assert.deepEqual(lint(path.resolve(import.meta.dirname, "../..")), []);
});
