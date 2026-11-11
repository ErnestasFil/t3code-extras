// Reading and rewriting Electron asar archives (T3 Code ships its code in Resources/app.asar).
//
// Layout of an asar file:
//   uint32 4                     size of the next field
//   uint32 headerBufferSize      size of the header buffer below
//   header buffer:               uint32 payloadSize, int32 jsonLength, JSON header, padding to 4 bytes
//   file data                    starts at 8 + headerBufferSize; header entries hold {offset, size}
//                                relative to that point (offsets are strings in the JSON)
//
// Patching replaces a few JavaScript files. Everything else is copied byte for byte in the original
// order, so the new archive differs only in the replaced files and their header entries. Files that
// live outside the archive (`unpacked`, in app.asar.unpacked) and symlinks are never touched.
import crypto from "node:crypto";
import fs from "./fs.mjs";

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");

// Electron checks file contents against these per-file integrity records (block size from asar).
const INTEGRITY_BLOCK_SIZE = 4 * 1024 * 1024;

export function integrityOf(data) {
  const blocks = [];
  for (let offset = 0; offset < data.length; offset += INTEGRITY_BLOCK_SIZE)
    blocks.push(sha256(data.subarray(offset, offset + INTEGRITY_BLOCK_SIZE)));
  if (data.length === 0) blocks.push(sha256(data));
  return { algorithm: "SHA256", hash: sha256(data), blockSize: INTEGRITY_BLOCK_SIZE, blocks };
}

export function readHeader(archivePath) {
  const fd = fs.openSync(archivePath, "r");
  try {
    const sizeBuffer = Buffer.alloc(8);
    readExactly(fd, sizeBuffer, 0);
    const headerBufferSize = sizeBuffer.readUInt32LE(4);
    const headerBuffer = Buffer.alloc(headerBufferSize);
    readExactly(fd, headerBuffer, 8);
    const jsonLength = headerBuffer.readInt32LE(4);
    const headerString = headerBuffer.subarray(8, 8 + jsonLength).toString("utf8");
    return { header: JSON.parse(headerString), headerString, dataStart: 8 + headerBufferSize };
  } finally {
    fs.closeSync(fd);
  }
}

// SHA-256 of the header JSON: the value Electron's asar integrity check compares with Info.plist.
export const headerHash = (archivePath) => sha256(readHeader(archivePath).headerString);

function readExactly(fd, buffer, position) {
  let done = 0;
  while (done < buffer.length) {
    const n = fs.readSync(fd, buffer, done, buffer.length - done, position + done);
    if (n <= 0) throw new Error("unexpected end of archive");
    done += n;
  }
}

// Header entry for "a/b/c.js" (directories are { files: {...} }).
function findEntry(header, relPath) {
  let node = header;
  for (const part of relPath.split("/")) {
    node = node.files?.[part];
    if (node === undefined) return undefined;
  }
  return node;
}

function listDirectory(header, relDir) {
  const node = findEntry(header, relDir);
  return node?.files ? Object.keys(node.files) : [];
}

// Files stored inside the archive, in data order.
export function packedFiles(header) {
  const files = [];
  const visit = (node, prefix) => {
    for (const [name, child] of Object.entries(node.files ?? {})) {
      const relPath = prefix ? `${prefix}/${name}` : name;
      if (child.files) visit(child, relPath);
      else if (!("link" in child) && !child.unpacked) files.push({ relPath, entry: child });
    }
  };
  visit(header, "");
  return files.sort((a, b) => Number(a.entry.offset) - Number(b.entry.offset));
}

// Unpacked files and symlinks: these must be the same before and after patching.
function externalEntries(header) {
  const out = [];
  const visit = (node, prefix) => {
    for (const [name, child] of Object.entries(node.files ?? {})) {
      const relPath = prefix ? `${prefix}/${name}` : name;
      if (child.files) {
        if (child.unpacked) out.push(`${relPath}/`);
        visit(child, relPath);
      } else if (child.unpacked || "link" in child) out.push(`${relPath}:${child.link ?? child.size}`);
    }
  };
  visit(header, "");
  return out;
}

function packedEntry(parsed, relPath) {
  const entry = findEntry(parsed.header, relPath);
  if (!entry || entry.files || "link" in entry) throw new Error(`not a file in the archive: ${relPath}`);
  if (entry.unpacked) throw new Error(`file is stored outside the archive: ${relPath}`);
  return entry;
}

// The last `length` bytes of a file, or all of it when shorter. Patch markers sit at the end of
// patched files, so the whole archive can be scanned for them cheaply.
export function readTail(archivePath, relPath, length, parsed = readHeader(archivePath)) {
  const entry = packedEntry(parsed, relPath);
  const size = Math.min(length, entry.size);
  const data = Buffer.alloc(size);
  const fd = fs.openSync(archivePath, "r");
  try {
    if (size > 0) readExactly(fd, data, parsed.dataStart + Number(entry.offset) + entry.size - size);
  } finally {
    fs.closeSync(fd);
  }
  return data;
}

export const readFile = (archivePath, relPath, parsed = readHeader(archivePath)) =>
  readTail(archivePath, relPath, Infinity, parsed);

export const readText = (archivePath, relPath, parsed) => readFile(archivePath, relPath, parsed).toString("utf8");

export function encodeHeader(headerString) {
  const json = Buffer.from(headerString, "utf8");
  const payloadSize = 4 + json.length + ((4 - (json.length % 4)) % 4);
  const headerBuffer = Buffer.alloc(4 + payloadSize);
  headerBuffer.writeUInt32LE(payloadSize, 0);
  headerBuffer.writeInt32LE(json.length, 4);
  json.copy(headerBuffer, 8);
  const sizeBuffer = Buffer.alloc(8);
  sizeBuffer.writeUInt32LE(4, 0);
  sizeBuffer.writeUInt32LE(headerBuffer.length, 4);
  return Buffer.concat([sizeBuffer, headerBuffer]);
}

// Writes `destPath` (must not exist): `sourcePath` with the files in `replacements`
// (Map relPath -> Buffer) swapped. Returns the new header string (Electron hashes it).
export function writeArchive(sourcePath, destPath, replacements) {
  const { header, dataStart } = readHeader(sourcePath);
  const files = packedFiles(header);
  for (const relPath of replacements.keys())
    if (!files.some((f) => f.relPath === relPath)) throw new Error(`not a packed file: ${relPath}`);

  // New offsets, keeping the original data order. Header entries are updated in place.
  const layout = [];
  let offset = 0;
  for (const { relPath, entry } of files) {
    const replacement = replacements.get(relPath);
    layout.push({ sourceOffset: Number(entry.offset), sourceSize: entry.size, replacement });
    entry.offset = String(offset);
    if (replacement) {
      entry.size = replacement.length;
      entry.integrity = integrityOf(replacement);
    }
    offset += entry.size;
  }
  const headerString = JSON.stringify(header);

  const source = fs.openSync(sourcePath, "r");
  const dest = fs.openSync(destPath, "wx", 0o644);
  try {
    fs.writeSync(dest, encodeHeader(headerString));
    const buffer = Buffer.alloc(8 * 1024 * 1024);
    for (let i = 0; i < layout.length;) {
      if (layout[i].replacement) {
        fs.writeSync(dest, layout[i].replacement);
        i++;
        continue;
      }
      // Copy a run of unchanged, adjacent files in one go.
      const start = layout[i].sourceOffset;
      let end = start + layout[i].sourceSize;
      let j = i + 1;
      while (j < layout.length && !layout[j].replacement && layout[j].sourceOffset === end) {
        end += layout[j].sourceSize;
        j++;
      }
      for (let position = start; position < end;) {
        const n = fs.readSync(source, buffer, 0, Math.min(buffer.length, end - position), dataStart + position);
        if (n <= 0) throw new Error("unexpected end of source archive");
        fs.writeSync(dest, buffer, 0, n);
        position += n;
      }
      i = j;
    }
    fs.fsyncSync(dest);
  } finally {
    fs.closeSync(source);
    fs.closeSync(dest);
  }
  return headerString;
}

// Re-reads a written archive against the archive it was made from (`sourcePath`, whose header may
// be given as `originalHeader`):
//   - the same files at the same paths, the same unpacked files and links;
//   - every unchanged file has its original size and content (against its integrity hash, or the
//     source bytes when it has none);
//   - every replaced file holds exactly the expected bytes, with a matching integrity record.
export function verifyArchive(archivePath, replacements, originalHeader, sourcePath = null) {
  const parsed = readHeader(archivePath);
  const source = sourcePath ? readHeader(sourcePath) : null;
  const written = new Map(packedFiles(parsed.header).map((f) => [f.relPath, f.entry]));
  const original = new Map(packedFiles(originalHeader).map((f) => [f.relPath, f.entry]));
  if (written.size !== original.size || [...original.keys()].some((relPath) => !written.has(relPath)))
    throw new Error("verify: the list of files changed");
  if (JSON.stringify(externalEntries(parsed.header)) !== JSON.stringify(externalEntries(originalHeader)))
    throw new Error("verify: unpacked files or links changed");
  const fd = fs.openSync(archivePath, "r");
  const sourceFd = sourcePath ? fs.openSync(sourcePath, "r") : null;
  try {
    for (const [relPath, entry] of written) {
      const data = Buffer.alloc(entry.size);
      if (entry.size > 0) readExactly(fd, data, parsed.dataStart + Number(entry.offset));
      const expected = replacements.get(relPath);
      if (expected) {
        if (!data.equals(expected)) throw new Error(`verify: ${relPath} does not hold the patched content`);
        if (JSON.stringify(entry.integrity) !== JSON.stringify(integrityOf(expected)))
          throw new Error(`verify: ${relPath} has a wrong integrity record`);
        continue;
      }
      const before = original.get(relPath);
      const sameRecord =
        entry.size === before.size && JSON.stringify(entry.integrity) === JSON.stringify(before.integrity);
      let sameContent;
      if (before.integrity) sameContent = sha256(data) === before.integrity.hash;
      else if (sourceFd !== null) {
        const sourceData = Buffer.alloc(before.size);
        if (before.size > 0) readExactly(sourceFd, sourceData, source.dataStart + Number(before.offset));
        sameContent = data.equals(sourceData);
      } else throw new Error(`verify: ${relPath} has no integrity record and no source to compare with`);
      if (!sameRecord || !sameContent) throw new Error(`verify: ${relPath} changed`);
    }
  } finally {
    fs.closeSync(fd);
    if (sourceFd !== null) fs.closeSync(sourceFd);
  }
  return written.size;
}

// Read access to one archive with the header parsed once. Features use this to find their files.
export function openArchive(archivePath) {
  const parsed = readHeader(archivePath);
  return {
    path: archivePath,
    header: parsed.header,
    has: (relPath) => findEntry(parsed.header, relPath) !== undefined,
    list: (relDir) => listDirectory(parsed.header, relDir),
    readText: (relPath) => readText(archivePath, relPath, parsed),
    readTailText: (relPath, length) => readTail(archivePath, relPath, length, parsed).toString("utf8"),
    // Every packed file, in data order.
    files: () => packedFiles(parsed.header).map((f) => f.relPath),
    // Packed .js files directly in `relDir` whose content passes `test`.
    findScripts(relDir, test) {
      return listDirectory(parsed.header, relDir)
        .map((name) => `${relDir}/${name}`)
        .filter((relPath) => {
          const entry = findEntry(parsed.header, relPath);
          return (
            relPath.endsWith(".js") && !entry.files && !entry.unpacked && test(readText(archivePath, relPath, parsed))
          );
        });
    },
  };
}
