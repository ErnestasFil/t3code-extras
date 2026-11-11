// Builds a minimal T3 Code app bundle in a temp folder for tests: Info.plist, app.asar and,
// optionally, an Electron Framework binary carrying the fuse bytes.
import { execFileSync } from "node:child_process";
import fs from "../../src/fs.mjs";
import os from "node:os";
import path from "node:path";
import { createArchive } from "./archive-builder.mjs";
import { headerHash } from "../../src/archive.mjs";
import { describeApp } from "../../src/macos.mjs";

const FUSE_SENTINEL = "dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX";

export function tempDir(prefix = "t3code-extras-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// files: archive content, e.g. { "package.json": '{"version":"1.0.0"}', "assets/a.js": "..." }
// integrity: "on" | "off" | null (no Electron Framework binary)
export function createFakeApp(dir, { files, integrity = null, version = "1.0.0" } = {}) {
  const appPath = path.join(dir, "T3 Code (Nightly).app");
  const contents = path.join(appPath, "Contents");
  fs.mkdirSync(path.join(contents, "Resources"), { recursive: true });
  fs.mkdirSync(path.join(contents, "MacOS"), { recursive: true });
  const plist = path.join(contents, "Info.plist");
  execFileSync("plutil", ["-create", "xml1", plist]);
  execFileSync("plutil", ["-insert", "CFBundleIdentifier", "-string", "com.t3tools.t3code", plist]);
  execFileSync("plutil", ["-insert", "CFBundleExecutable", "-string", "T3 Code (Nightly)", plist]);
  createArchive(path.join(contents, "Resources/app.asar"), {
    "package.json": JSON.stringify({ name: "t3code", version }),
    ...files,
  });
  if (integrity) {
    execFileSync("plutil", ["-insert", "ElectronAsarIntegrity", "-xml", "<dict/>", plist]);
    execFileSync("plutil", ["-insert", "ElectronAsarIntegrity.Resources/app\\.asar", "-xml", "<dict/>", plist]);
    const hash = headerHash(path.join(contents, "Resources/app.asar"));
    execFileSync("plutil", ["-insert", "ElectronAsarIntegrity.Resources/app\\.asar.hash", "-string", hash, plist]);
    const framework = path.join(contents, "Frameworks/Electron Framework.framework");
    fs.mkdirSync(framework, { recursive: true });
    // sentinel, version byte, fuse count, then one byte per fuse; the asar integrity fuse is index 4
    const fuses = ["0", "0", "0", "0", integrity === "on" ? "1" : "0", "0"].join("");
    fs.writeFileSync(
      path.join(framework, "Electron Framework"),
      Buffer.concat([
        Buffer.from(`xx${FUSE_SENTINEL}`),
        Buffer.from([1, fuses.length]),
        Buffer.from(fuses),
        Buffer.from("yy"),
      ]),
    );
  }
  return describeApp(appPath);
}

// A feature that appends a comment to the first .js file under assets/ containing `needle`.
export function fakeFeature(id, needle, { fail = false } = {}) {
  return {
    id,
    title: `Fake ${id}`,
    findTarget(archive) {
      const hits = archive.findScripts("assets", (source) => source.includes(needle));
      if (hits.length !== 1) throw new Error(`${needle} found ${hits.length}x`);
      return hits[0];
    },
    build(source) {
      if (fail) throw new Error("self-test failed");
      return { code: `${source}\n/* ${id} was here */`, report: [`${id} ok`] };
    },
  };
}
