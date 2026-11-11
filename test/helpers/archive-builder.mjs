// Builds small asar archives for tests: files is { "dir/name.js": "content" }.
// integrityFor: { relPath: "other content" } writes the integrity record of other content;
// withoutIntegrity: [relPath] leaves the record out (older asar versions had none).
import fs from "../../src/fs.mjs";
import { encodeHeader, integrityOf } from "../../src/archive.mjs";

export function createArchive(destPath, files, { integrityFor = {}, withoutIntegrity = [] } = {}) {
  const header = { files: {} };
  const chunks = [];
  let offset = 0;
  for (const [relPath, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const parts = relPath.split("/");
    let node = header;
    for (const dir of parts.slice(0, -1)) node = node.files[dir] ??= { files: {} };
    const entry = { size: data.length, offset: String(offset) };
    if (!withoutIntegrity.includes(relPath))
      entry.integrity = integrityOf(Buffer.from(integrityFor[relPath] ?? content));
    node.files[parts.at(-1)] = entry;
    chunks.push(data);
    offset += data.length;
  }
  fs.writeFileSync(destPath, Buffer.concat([encodeHeader(JSON.stringify(header)), ...chunks]));
}
