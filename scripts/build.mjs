// Builds the release: one self-contained file, dist/t3code-extras.mjs, that runs on Node.js 22+ and
// on T3 Code's own Electron binary (ELECTRON_RUN_AS_NODE=1), so users need nothing else; and next to
// it the checksum and the zip (scripts/pack.mjs).
//
// The bundle defines __T3CODE_EXTRAS_BUILD__ (see src/build-info.mjs) with the hash of the
// sources and version it was built from: patched apps carry it, so an update rebuilds them from their
// backups. The first line names the version; the update notice reads it from the installed copy.
//
// Not minified: the features inject their client code into T3 Code with Function.prototype.toString,
// and readable code is easier to check for someone running it on their machine.
//
// Reproducible: the same sources give the same bundle, byte for byte, in any folder, so anyone can
// build a release's tag and compare (docs/check-a-release.md). Nothing about the machine, the folder
// or the time may get into it.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { sourceHash } from "../src/build-info.mjs";
import { REPOSITORY_URL } from "../src/repository.mjs";
import { BUNDLE, pack, zipName } from "./pack.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
// `--outdir <dir>` builds somewhere else (the install script tests use a temp folder).
const outdirFlag = process.argv.indexOf("--outdir");
const outdir = outdirFlag > 0 ? path.resolve(process.argv[outdirFlag + 1]) : path.join(root, "dist");
const outfile = path.join(outdir, BUNDLE);

const build = { codeHash: sourceHash(path.join(root, "src"), version), bundled: true, version };
await esbuild.build({
  entryPoints: [path.join(root, "bin/t3code-extras.mjs")],
  outfile,
  // esbuild names each source file in a comment, relative to this folder.
  absWorkingDir: root,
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

const digest = pack({ root, outdir, version });

console.log(`${path.relative(root, outfile)} ${version} (${build.codeHash}), sha256 ${digest}`);
console.log(path.relative(root, path.join(outdir, zipName(version))));
