// Every link to a file or a heading of this repository works: in the Markdown files, and in the full
// github.com/<this repository> addresses anywhere (issue templates, release notes, source, scripts).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { REPOSITORY_URL } from "../../src/repository.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
// Also new files that aren't committed yet; not the ones deleted but still in the index.
const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
  cwd: root,
  encoding: "utf8",
})
  .split("\n")
  .filter((file) => file && fs.existsSync(path.join(root, file)));
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const markdown = files.filter((file) => file.endsWith(".md"));

// Code isn't links: fenced blocks and `code`.
const withoutCode = (text) =>
  text.replace(/^ *(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ *\1 *$/gm, "").replace(/(`+)(?!`)[^\n]*?[^`]\1(?!`)/g, "");

// The anchors GitHub gives a page: one per heading, and the ids written in it.
function anchors(text) {
  const found = new Set();
  const plain = text.replace(/^ *(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ *\1 *$/gm, "");
  for (const [, heading] of plain.matchAll(/^#{1,6} +(.+?) *#* *$/gm)) {
    const slug = heading
      .replace(/<[^>]*>/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}_ -]/gu, "")
      .replaceAll(" ", "-");
    let name = slug;
    for (let n = 1; found.has(name); n++) name = `${slug}-${n}`;
    found.add(name);
  }
  for (const [, id] of plain.matchAll(/<a\s+(?:id|name)="([^"]+)"/g)) found.add(id);
  return found;
}

const linksIn = (text) => {
  const body = withoutCode(text).replace(/<!--[\s\S]*?-->/g, "");
  return [
    ...[...body.matchAll(/\]\(\s*<?([^)\s>]+)/g)].map((m) => m[1]),
    ...[...body.matchAll(/\b(?:href|src|srcset)="([^"]+)"/g)].map((m) => m[1]),
  ];
};

// What is wrong with a link to `target` (a path from the root, "" for the README) and `hash`, or null.
function problem(target, hash) {
  const file = target || "README.md";
  // By name in the list, as GitHub tells upper from lower case and macOS doesn't.
  if (!files.includes(file) && !files.some((other) => other.startsWith(`${file}/`))) return "no such file";
  if (hash && file.endsWith(".md") && !anchors(read(file)).has(hash)) return "no such heading";
  return null;
}

test("links between the Markdown files lead somewhere", () => {
  const broken = [];
  let checked = 0;
  for (const file of markdown)
    for (const link of linksIn(read(file))) {
      if (/^[a-z][a-z+.-]*:/i.test(link)) continue;
      checked++;
      const [to, hash] = link.split("#");
      const target = to ? path.posix.normalize(path.posix.join(path.posix.dirname(file), decodeURI(to))) : file;
      const wrong = problem(target.replace(/\/$/, ""), hash);
      if (wrong) broken.push(`${file}: ${link} (${wrong})`);
    }
  assert.deepEqual(broken, []);
  assert.ok(checked > 100, `only ${checked} links found`);
});

test("full addresses of files in this repository lead somewhere", () => {
  const broken = [];
  let checked = 0;
  const address = new RegExp(
    `${REPOSITORY_URL}(?:/(?:blob|tree|raw)/main/([^\\s)"'\`<>#?]+)|(?=#))(?:#([\\w-]+))?`,
    "g",
  );
  for (const file of files.filter((name) => /\.(md|txt|ya?ml|m?js|sh|json)$/.test(name) && !name.startsWith("test/")))
    for (const [link, target = "", hash] of read(file).matchAll(address)) {
      if (!target && hash === "readme") continue; // GitHub's own name for the README
      checked++;
      const wrong = problem(target, hash);
      if (wrong) broken.push(`${file}: ${link} (${wrong})`);
    }
  assert.deepEqual(broken, []);
  assert.ok(checked > 0);
});

test("the README keeps the anchors of its old sections, which older versions and pages link to", () => {
  const found = anchors(read("README.md"));
  const old =
    "features install settings updating uninstall revert-without-uninstalling troubleshooting check-the-status compatibility development contributing license";
  assert.deepEqual(
    old.split(" ").filter((name) => !found.has(name)),
    [],
  );
});

test("every image in docs/images is shown on a page", () => {
  const used = new Set(
    markdown.flatMap((file) =>
      linksIn(read(file)).map((link) => path.posix.normalize(path.posix.join(path.posix.dirname(file), link))),
    ),
  );
  assert.deepEqual(
    files.filter((file) => file.startsWith("docs/images/") && !used.has(file)),
    [],
  );
});

test("the check itself: headings, repeated headings, ids, code", () => {
  const page =
    '# A `b` & c!\n\n## Same\n\n## Same\n\n```sh\n# not a heading\n```\n\n<a id="old"></a>\n\n## <a id="x"></a>New [one](y.md)\n';
  assert.deepEqual([...anchors(page)], ["a-b--c", "same", "same-1", "new-one", "old", "x"]);
  assert.deepEqual(linksIn('[a](b.md#c) `[no](code.md)`\n\n```\n[no](x)\n```\n<img src="i.png">'), ["b.md#c", "i.png"]);
  assert.equal(problem("docs/INSTALL.md"), "no such file");
  assert.equal(problem("README.md", "nothing-here"), "no such heading");
});
