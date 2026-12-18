// Design lint (part of `npm run lint`): no Unicode glyphs as icons in UI code (docs/design.md,
// "Icons"). It reads the strings and template literals of src/features/**/*.js and *.mjs, so
// comments are never checked; self-tests (selftest.mjs) and test/ aren't checked either.
//
// Allowed in UI text, as docs/design.md says: "…" for something in progress, "→" between two
// versions or dates, "·" between two details, dashes, "⌘" in a key name. Everything in GLYPHS
// below is an icon look-alike and fails. To keep one on purpose, put `design-lint-ignore` in a
// comment on the same line or the line before, with the reason.
import { tokenizer } from "acorn";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Checks, crosses, refresh arrows, chevrons and triangles, bullets and dots, stars, gears, pencils.
export const GLYPHS = "✓✔☑✅✕✖✗✘❌×⟳⟲↻↺🔄▸▹▾▿▴▵◂◃▶▷◀◁►◄▲△▼▽›‹»«⌄⌃❯❮●○◉◎◯⬤•◦∙↳↪⤷⋯⋮☰★☆✎✏✐⚙⚠";

const GLYPH_RE = new RegExp(`[${GLYPHS}]`, "gu");

// Glyphs in code from before this lint, to be replaced by SVG icons when that code is next
// changed (docs/design.md). Remove an entry once it's gone; the lint fails on stale entries too.
export const LEGACY = [
  { file: "src/features/settings/client.js", glyph: "●", count: 1 },
  { file: "src/features/settings/client.js", glyph: "○", count: 1 },
  { file: "src/features/settings/client.js", glyph: "⟳", count: 1 },
  { file: "src/features/settings/client.js", glyph: "›", count: 1 },
];

// Glyphs found in the strings of one file: [{ line, glyph, text }].
export function findGlyphs(source) {
  const ignored = new Set();
  const found = [];
  // All tokens first: a comment after the string on its line is read after the string.
  const tokens = [
    ...tokenizer(source, {
      ecmaVersion: "latest",
      sourceType: "module",
      locations: true,
      onComment(_block, text, _start, _end, startLoc, endLoc) {
        if (!text.includes("design-lint-ignore")) return;
        for (let line = startLoc.line; line <= endLoc.line + 1; line++) ignored.add(line);
      },
    }),
  ];
  for (const token of tokens) {
    const label = token.type.label;
    if (label !== "string" && label !== "template") continue;
    const text = String(token.value ?? "");
    // The line of the glyph itself, counted in the source text (an escaped "\n" isn't a new line).
    // A glyph written as an escape (\u2713) isn't in the source text: then the token's first line.
    const raw = source.slice(token.start, token.end);
    let from = 0;
    for (const match of text.matchAll(GLYPH_RE)) {
      const at = raw.indexOf(match[0], from);
      if (at !== -1) from = at + match[0].length;
      const line = token.loc.start.line + (at === -1 ? 0 : (raw.slice(0, at).match(/\n/g)?.length ?? 0));
      if (!ignored.has(line)) found.push({ line, glyph: match[0], text: text.trim().slice(0, 60) });
    }
  }
  return found;
}

export function uiFiles(root) {
  const dir = path.join(root, "src/features");
  return fs
    .readdirSync(dir, { recursive: true })
    .map((f) => f.split(path.sep).join("/"))
    .filter((f) => /\.m?js$/.test(f) && !/(^|\/)selftest\.mjs$/.test(f) && !/\.test\.m?js$/.test(f))
    .map((f) => `src/features/${f}`)
    .sort();
}

// Problems as lines of text; empty when the lint passes.
export function lint(root, files = uiFiles(root), legacy = LEGACY) {
  const problems = [];
  const left = new Map(legacy.map((e) => [`${e.file}\0${e.glyph}`, e.count]));
  for (const file of files) {
    let hits;
    try {
      hits = findGlyphs(fs.readFileSync(path.join(root, file), "utf8"));
    } catch (error) {
      problems.push(`${file}: can't be read as JavaScript (${error.message})`);
      continue;
    }
    for (const hit of hits) {
      const key = `${file}\0${hit.glyph}`;
      if (left.get(key) > 0) {
        left.set(key, left.get(key) - 1);
        continue;
      }
      problems.push(`${file}:${hit.line}: "${hit.glyph}" used as an icon in "${hit.text}"`);
    }
  }
  for (const [key, count] of left) {
    const [file, glyph] = key.split("\0");
    if (count > 0) problems.push(`${file}: "${glyph}" is gone; remove it from LEGACY in scripts/design-lint.mjs`);
  }
  return problems;
}

// Usage: node scripts/design-lint.mjs [root]. Another root (a copy of src/features to try the
// lint on) is checked without the LEGACY list, which belongs to this repository.
function main(rootArg) {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const problems = rootArg ? lint(path.resolve(rootArg), undefined, []) : lint(repo);
  if (!problems.length) return;
  console.error(problems.join("\n"));
  console.error(
    "\nNo Unicode glyphs as icons (docs/design.md, Icons): use an SVG icon, or plain words. " +
      "A glyph kept on purpose needs a `design-lint-ignore` comment with the reason.",
  );
  process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv[2]);
