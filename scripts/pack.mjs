// The release files around the bundle: its checksum (t3code-extras.mjs.sha256), which install.sh
// checks before running it, and t3code-extras-v<version>.zip, everything a user needs in one folder
// (the bundle, its checksum, install.sh, uninstall.sh and INSTALL.txt).
//
// No dependencies: scripts/build.mjs uses it, and so does the release workflow, in a job that runs
// no npm package (scripts/release.mjs).
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const BUNDLE = "t3code-extras.mjs";
export const zipName = (version) => `t3code-extras-v${version}.zip`;
export const sha256 = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

// `outdir` has the bundle; `root` is the checkout with the scripts. Returns the bundle's sha256.
export function pack({ root, outdir, version }) {
  const outfile = path.join(outdir, BUNDLE);
  const digest = sha256(outfile);
  fs.writeFileSync(`${outfile}.sha256`, `${digest}  ${BUNDLE}\n`);

  // The zip unpacks to a folder named t3code-extras, so the instructions can name the path.
  const folder = path.join(outdir, "t3code-extras");
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(folder);
  for (const file of [outfile, `${outfile}.sha256`]) fs.copyFileSync(file, path.join(folder, path.basename(file)));
  for (const file of ["install.sh", "uninstall.sh", "docs/INSTALL.txt"])
    fs.copyFileSync(path.join(root, file), path.join(folder, path.basename(file)));
  const zip = path.join(outdir, zipName(version));
  fs.rmSync(zip, { force: true });
  execFileSync("zip", ["-qrX", zip, "t3code-extras"], { cwd: outdir });
  fs.rmSync(folder, { recursive: true });
  return digest;
}
