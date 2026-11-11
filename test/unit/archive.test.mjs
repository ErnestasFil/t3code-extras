import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { openArchive, readHeader, readText, verifyArchive, writeArchive } from "../../src/archive.mjs";
import { createArchive } from "../helpers/archive-builder.mjs";
import { tempDir } from "../helpers/fake-app.mjs";

const files = {
  "package.json": '{"version":"1.0.0"}',
  "assets/a.js": "export const a = 1;",
  "assets/b.js": "export const b = 2;",
  "assets/empty.js": "",
  "assets/style.css": "body{}",
};

test("reads files and lists directories", () => {
  const file = path.join(tempDir(), "app.asar");
  createArchive(file, files);
  const archive = openArchive(file);
  assert.equal(archive.readText("assets/b.js"), files["assets/b.js"]);
  assert.equal(archive.readText("assets/empty.js"), "");
  assert.deepEqual(archive.list("assets").sort(), ["a.js", "b.js", "empty.js", "style.css"]);
  assert.deepEqual(
    archive.findScripts("assets", (s) => s.includes("b =")),
    ["assets/b.js"],
  );
  assert.throws(() => archive.readText("assets/missing.js"), /not a file/);
});

test("replacing a file keeps every other byte and verifies", () => {
  const dir = tempDir();
  const source = path.join(dir, "app.asar");
  const dest = path.join(dir, "patched.asar");
  createArchive(source, files);
  const replacements = new Map([["assets/a.js", Buffer.from("export const a = 'a much longer replacement';")]]);
  writeArchive(source, dest, replacements);
  assert.equal(verifyArchive(dest, replacements, readHeader(source).header), 5);
  assert.equal(readText(dest, "assets/a.js"), "export const a = 'a much longer replacement';");
  for (const name of ["package.json", "assets/b.js", "assets/empty.js", "assets/style.css"])
    assert.equal(readText(dest, name), files[name]);
  assert.throws(
    () => writeArchive(source, path.join(dir, "x.asar"), new Map([["nope.js", Buffer.from("")]])),
    /not a packed file/,
  );
  assert.throws(() => writeArchive(source, dest, replacements), /EEXIST/, "never overwrites");
});

test("verification catches damaged files and changed unpacked entries", () => {
  const dir = tempDir();
  const source = path.join(dir, "app.asar");
  createArchive(source, files);
  const original = readHeader(source).header;
  const dest = path.join(dir, "patched.asar");
  writeArchive(source, dest, new Map());
  const data = fs.readFileSync(dest);
  data[data.length - 1] ^= 0xff; // the last byte belongs to the last file
  fs.writeFileSync(dest, data);
  assert.throws(() => verifyArchive(dest, new Map(), original), /assets\/style.css changed/);

  const withUnpacked = structuredClone(original);
  withUnpacked.files["native.node"] = { size: 3, unpacked: true };
  assert.throws(() => verifyArchive(source, new Map(), withUnpacked), /unpacked/);
});

test("verification catches a renamed file and a wrong integrity record of a replaced file", () => {
  const dir = tempDir();
  const source = path.join(dir, "app.asar");
  createArchive(source, files);
  const original = readHeader(source).header;
  const renamed = structuredClone(original);
  renamed.files.assets.files["renamed.js"] = renamed.files.assets.files["a.js"];
  delete renamed.files.assets.files["a.js"];
  assert.throws(() => verifyArchive(source, new Map(), renamed), /list of files changed/);

  const dest = path.join(dir, "patched.asar");
  const replacement = Buffer.from("x".repeat(5 * 1024 * 1024)); // more than one integrity block
  writeArchive(source, dest, new Map([["assets/a.js", replacement]]));
  assert.equal(verifyArchive(dest, new Map([["assets/a.js", replacement]]), original), 5);
  assert.throws(
    () => verifyArchive(dest, new Map([["assets/a.js", Buffer.from("other")]]), original),
    /patched content/,
  );
});

test("verification catches a replaced file whose integrity record is wrong though its bytes are right", () => {
  const dir = tempDir();
  const source = path.join(dir, "app.asar");
  createArchive(source, files);
  const original = readHeader(source).header;
  // An archive holding the right bytes for a.js, but the integrity record of other content.
  const tampered = path.join(dir, "tampered.asar");
  createArchive(
    tampered,
    { ...files, "assets/a.js": "new content" },
    { integrityFor: { "assets/a.js": "something else" } },
  );
  assert.throws(
    () => verifyArchive(tampered, new Map([["assets/a.js", Buffer.from("new content")]]), original),
    /wrong integrity record/,
  );
});

test("files without an integrity record are compared with the source archive's bytes", () => {
  const dir = tempDir();
  const source = path.join(dir, "app.asar");
  createArchive(source, files, { withoutIntegrity: ["assets/b.js"] });
  const original = readHeader(source).header;
  const dest = path.join(dir, "patched.asar");
  writeArchive(source, dest, new Map());
  assert.equal(verifyArchive(dest, new Map(), original, source), 5);
  const data = fs.readFileSync(dest);
  const at = data.indexOf("export const b = 2;");
  data.write("export const b = 9;", at); // same size, different content
  fs.writeFileSync(dest, data);
  assert.throws(() => verifyArchive(dest, new Map(), original, source), /assets\/b.js changed/);
});
