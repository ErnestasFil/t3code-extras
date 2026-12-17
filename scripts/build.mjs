// Builds the release: one self-contained file, dist/t3code-extras.mjs, that runs on Node.js 22+ and
// on T3 Code's own Electron binary (ELECTRON_RUN_AS_NODE=1), so users need nothing else; its
// checksum, dist/t3code-extras.mjs.sha256, which install.sh checks before running it; and
// dist/t3code-extras-v<version>.zip, everything a user needs in one folder (the bundle, its
// checksum, install.sh, uninstall.sh and INSTALL.txt).
//
// The bundle defines __T3CODE_EXTRAS_BUILD__ (see src/build-info.mjs) with the hash of the
// sources and version it was built from: patched apps carry it, so an update rebuilds them from their
// backups. The first line names the version; the update notice reads it from the installed copy.
//
// Not minified: the features inject their client code into T3 Code with Function.prototype.toString,
// and readable code is easier to check for someone running it on their machine.
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { sourceHash } from "../src/build-info.mjs";
import { REPOSITORY_URL } from "../src/repository.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
// `--outdir <dir>` builds somewhere else (the install script tests use a temp folder).
const outdirFlag = process.argv.indexOf("--outdir");
const outdir = outdirFlag > 0 ? path.resolve(process.argv[outdirFlag + 1]) : path.join(root, "dist");
const outfile = path.join(outdir, "t3code-extras.mjs");

const build = { codeHash: sourceHash(path.join(root, "src"), version), bundled: true, version };
await esbuild.build({
  entryPoints: [path.join(root, "bin/t3code-extras.mjs")],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  // `original-fs` exists only in Electron; src/fs.mjs loads it with require() when running there.
  external: ["original-fs"],
  define: { __T3CODE_EXTRAS_BUILD__: JSON.stringify(build) },
  banner: {
    js: `// T3 Code Extras ${version} (${build.codeHash}). ${REPOSITORY_URL} (MIT)`,
  },
  legalComments: "eof",
  logLevel: "warning",
});

const digest = crypto.createHash("sha256").update(fs.readFileSync(outfile)).digest("hex");
fs.writeFileSync(`${outfile}.sha256`, `${digest}  t3code-extras.mjs\n`);

// The zip unpacks to a folder named t3code-extras, so the instructions can name the path.
const folder = path.join(outdir, "t3code-extras");
fs.rmSync(folder, { recursive: true, force: true });
fs.mkdirSync(folder);
for (const file of [outfile, `${outfile}.sha256`]) fs.copyFileSync(file, path.join(folder, path.basename(file)));
for (const file of ["install.sh", "uninstall.sh", "docs/INSTALL.txt"])
  fs.copyFileSync(path.join(root, file), path.join(folder, path.basename(file)));
const zip = path.join(outdir, `t3code-extras-v${version}.zip`);
fs.rmSync(zip, { force: true });
execFileSync("zip", ["-qrX", zip, "t3code-extras"], { cwd: outdir });
fs.rmSync(folder, { recursive: true });

console.log(`${path.relative(root, outfile)} ${version} (${build.codeHash}), sha256 ${digest}`);
console.log(path.relative(root, zip));
