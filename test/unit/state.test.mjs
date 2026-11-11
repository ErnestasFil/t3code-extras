import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { appId, appStore } from "../../src/state.mjs";
import { tempDir } from "../helpers/fake-app.mjs";

const NIGHTLY = "/Applications/T3 Code (Nightly).app";

test("app ids are readable and differ per path", () => {
  assert.match(appId(NIGHTLY), /^t3-code-nightly-[0-9a-f]{8}$/);
  assert.notEqual(appId(NIGHTLY), appId("/Users/me/Applications/T3 Code (Nightly).app"));
});

test("old backups are pruned, keeping the current version and the newest other one", () => {
  process.env.T3CODE_EXTRAS_HOME = tempDir();
  const store = appStore(NIGHTLY);
  fs.mkdirSync(store.backupDir, { recursive: true });
  ["1.0", "1.1", "1.2", "1.3"].forEach((version, i) => {
    const { archive, checksum } = store.backup(version);
    fs.writeFileSync(archive, version);
    fs.writeFileSync(checksum, version);
    fs.utimesSync(archive, 1000 + i, 1000 + i);
  });
  assert.deepEqual(store.pruneBackups("1.1").sort(), ["1.0", "1.2"]);
  assert.deepEqual(fs.readdirSync(store.backupDir).sort(), [
    "1.1-app.asar",
    "1.1-app.asar.sha256",
    "1.3-app.asar",
    "1.3-app.asar.sha256",
  ]);
});

test("only one run at a time", async () => {
  process.env.T3CODE_EXTRAS_HOME = tempDir();
  const store = appStore(NIGHTLY);
  await store.withLock(async () => {
    await assert.rejects(() => store.withLock(async () => {}), /another run/);
  });
  assert.equal(await store.withLock(async () => 42), 42, "the lock is released");
});

test("a lock whose owner process is gone is taken over; a live owner's lock is not", async () => {
  process.env.T3CODE_EXTRAS_HOME = tempDir();
  const store = appStore(NIGHTLY);
  const lock = `${store.dir}/.lock`;
  fs.mkdirSync(lock, { recursive: true });
  fs.writeFileSync(`${lock}/owner.json`, JSON.stringify({ pid: 2 ** 22 + 12345, token: "dead" }));
  assert.equal(await store.withLock(async () => "ran"), "ran", "abandoned lock reclaimed");

  fs.mkdirSync(lock, { recursive: true });
  fs.writeFileSync(`${lock}/owner.json`, JSON.stringify({ pid: process.ppid, token: "alive" }));
  const old = new Date(Date.now() - 24 * 3600 * 1000);
  fs.utimesSync(lock, old, old);
  await assert.rejects(() => store.withLock(async () => {}), /another run/, "an old lock of a live process stays");
  fs.rmSync(lock, { recursive: true });
});

test("the lock is released only by its owner, also after an error", async () => {
  process.env.T3CODE_EXTRAS_HOME = tempDir();
  const store = appStore(NIGHTLY);
  await assert.rejects(() => store.withLock(async () => Promise.reject(new Error("boom"))), /boom/);
  assert.equal(fs.existsSync(`${store.dir}/.lock`), false, "released after an error");
  await store.withLock(async () => {
    fs.writeFileSync(`${store.dir}/.lock/owner.json`, JSON.stringify({ pid: process.pid, token: "someone else" }));
  });
  assert.equal(fs.existsSync(`${store.dir}/.lock`), true, "another owner's lock is left in place");
});

test("while another run is taking over a dead owner's lock, a second run backs off", async () => {
  process.env.T3CODE_EXTRAS_HOME = tempDir();
  const store = appStore(NIGHTLY);
  fs.mkdirSync(`${store.dir}/.lock`, { recursive: true });
  fs.writeFileSync(`${store.dir}/.lock/owner.json`, JSON.stringify({ pid: 2 ** 22 + 12345, token: "dead" }));
  fs.mkdirSync(`${store.dir}/.lock-reclaim`); // the other run, mid-takeover
  await assert.rejects(() => store.withLock(async () => {}), /another run/);
  const old = new Date(Date.now() - 5 * 60 * 1000);
  fs.utimesSync(`${store.dir}/.lock-reclaim`, old, old); // ...that crashed minutes ago
  assert.equal(await store.withLock(async () => "ran"), "ran");
  assert.equal(fs.existsSync(`${store.dir}/.lock-reclaim`), false);
});

test("pruning also removes set-aside backups and copies left by interrupted runs", () => {
  process.env.T3CODE_EXTRAS_HOME = tempDir();
  const store = appStore(NIGHTLY);
  fs.mkdirSync(store.backupDir, { recursive: true });
  const { archive, checksum } = store.backup("1.0");
  fs.writeFileSync(archive, "kept");
  fs.writeFileSync(checksum, "kept");
  for (const leftover of [`${archive}.replaced-1700000000000`, `${archive}.tmp-99999999`])
    fs.writeFileSync(leftover, "x");
  store.pruneBackups("1.0");
  assert.deepEqual(fs.readdirSync(store.backupDir).sort(), ["1.0-app.asar", "1.0-app.asar.sha256"]);
});
