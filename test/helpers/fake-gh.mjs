#!/usr/bin/env node
// Stands in for the GitHub CLI in the release tests: releases live in a JSON file, tags in the bare
// repository that plays GitHub. Knows only the calls scripts/release.mjs makes. FAKE_GH is a folder:
//
//   releases.json   [{ id, tag_name, draft, author, assets }]
//   calls.log       one line per call
//   fail            when it exists: "upload" fails like gh (which deletes its draft), "stopped" like a
//                   run that was stopped halfway (the draft stays)
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const home = process.env.FAKE_GH;
const store = path.join(home, "releases.json");
const releases = fs.existsSync(store) ? JSON.parse(fs.readFileSync(store, "utf8")) : [];
const save = (list) => fs.writeFileSync(store, JSON.stringify(list));
const args = process.argv.slice(2);
fs.appendFileSync(path.join(home, "calls.log"), `${args.join(" ")}\n`);
const flag = (name) => args[args.indexOf(name) + 1];
const fail = (message) => {
  console.error(message);
  process.exit(1);
};
if (!process.env.GH_TOKEN) fail("gh: no token");
const canWrite = process.env.GH_TOKEN === "write";

if (args[0] === "api" && args.includes("DELETE")) {
  if (!canWrite) fail("HTTP 403");
  save(releases.filter((release) => !args.at(-1).endsWith(`/releases/${release.id}`)));
} else if (args[0] === "api" && args.some((arg) => arg.includes("/releases?"))) {
  // Drafts are only listed for a token that can write.
  for (const { id, tag_name, draft, author } of releases)
    if (!draft || canWrite) console.log(JSON.stringify({ id, tag_name, draft, author }));
} else if (args[0] === "api" && args[1].includes("/releases/tags/")) {
  const release = releases.find((entry) => !entry.draft && args[1].endsWith(`/${entry.tag_name}`));
  if (!release) fail("gh: Not Found (HTTP 404)");
  console.log(JSON.stringify(release.assets));
} else if (args[0] === "release" && args[1] === "create") {
  if (!canWrite) fail("HTTP 403");
  const tag = args[2];
  const files = args.slice(3, args.indexOf("--repo"));
  const assets = Object.fromEntries(
    files.map((file) => [
      path.basename(file),
      `sha256:${crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex")}`,
    ]),
  );
  const release = { id: releases.length + 100, tag_name: tag, author: "github-actions[bot]", assets };
  Object.assign(release, { title: flag("--title"), notes: fs.readFileSync(flag("--notes-file"), "utf8") });
  const mode = fs.existsSync(path.join(home, "fail")) ? fs.readFileSync(path.join(home, "fail"), "utf8") : "";
  if (mode === "stopped") save([...releases, { ...release, draft: true }]);
  if (mode) fail("HTTP 502: upload failed");
  execFileSync("git", ["-C", process.env.FAKE_GITHUB, "tag", tag, flag("--target")]);
  save([...releases, { ...release, draft: false }]);
} else fail(`fake gh: unknown call ${args.join(" ")}`);
