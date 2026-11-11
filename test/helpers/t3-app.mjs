// The original (unpatched) T3 Code Nightly archive for the tests in test/app.
// T3CODE_EXTRAS_TEST_ASAR is used as given (point it at an original app.asar). Otherwise the first
// installed Nightly app or t3code-extras backup without our patch marker is used.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openArchive } from "../../src/archive.mjs";
import { CLIENT_ASSETS } from "../../src/features/assets.mjs";
import { findApps } from "../../src/macos.mjs";

function candidates() {
  const list = [];
  for (const app of findApps()) list.push(app.asar);
  const appsDir = path.join(os.homedir(), ".t3code-extras/apps");
  if (fs.existsSync(appsDir))
    for (const dir of fs.readdirSync(appsDir)) {
      const backups = path.join(appsDir, dir, "backups");
      if (fs.existsSync(backups))
        for (const f of fs.readdirSync(backups).filter((n) => n.endsWith("-app.asar")))
          list.push(path.join(backups, f));
    }
  return list;
}

const isUnpatched = (archive) =>
  archive.findScripts(CLIENT_ASSETS, (source) => source.includes("/*t3code-extras:")).length === 0;

export function originalArchive() {
  if (process.env.T3CODE_EXTRAS_TEST_ASAR) return openArchive(process.env.T3CODE_EXTRAS_TEST_ASAR);
  for (const file of candidates()) {
    if (!fs.existsSync(file)) continue;
    const archive = openArchive(file);
    if (isUnpatched(archive)) return archive;
  }
  return null;
}

// For node:test: { skip } when no original archive is available (e.g. in CI).
export const archive = originalArchive();
export const skipWithoutApp = archive
  ? {}
  : { skip: "no unpatched T3 Code Nightly found (set T3CODE_EXTRAS_TEST_ASAR)" };
