// Identifies the patch code. Every patched file carries this hash in its marker, so when the tool
// changes (an update of t3code-extras), `apply` rebuilds the app from its original backup.
// The release bundle (scripts/build.mjs) defines __T3CODE_EXTRAS_BUILD__ with the hash of its
// sources; when running from a checkout the hash is computed from src/.
//
// The version is part of the hash: the patched app tells which t3code-extras version it runs (for
// the update notice), so a release that only raises the version must still rebuild the app.
import crypto from "node:crypto";
import fs from "./fs.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SOURCE_DIR = path.dirname(fileURLToPath(import.meta.url));

export function sourceHash(dir = SOURCE_DIR, version = "") {
  const hash = crypto.createHash("sha256").update(version);
  const visit = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (/\.(mjs|js)$/.test(entry.name)) hash.update(path.relative(dir, full)).update(fs.readFileSync(full));
    }
  };
  visit(dir);
  return hash.digest("hex").slice(0, 12);
}

// The version in package.json, next to src/ in a checkout.
export function packageVersion(root = path.dirname(SOURCE_DIR)) {
  return String(JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version);
}

function checkoutBuild() {
  const version = packageVersion();
  return { codeHash: sourceHash(SOURCE_DIR, version), bundled: false, version };
}

/* global __T3CODE_EXTRAS_BUILD__ */
export const build = typeof __T3CODE_EXTRAS_BUILD__ === "object" ? __T3CODE_EXTRAS_BUILD__ : checkoutBuild();
