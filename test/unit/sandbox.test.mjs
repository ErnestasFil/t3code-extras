// The background job's sandbox, for real: sandbox-exec with the profile the job gets, around plain Node.js.
// (T3 Code's own program is never started in here: one that dies makes macOS show a message.)
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describeJob } from "../../src/launch-agent.mjs";
import { SANDBOX_ENV, launchCommand, markerFile, realPath, sandboxProfile, sandboxed } from "../../src/sandbox.mjs";
import { sandboxProblem } from "../../src/sandbox-check.mjs";
import { createHarmlessApp } from "../helpers/harmless-app.mjs";
import { createFakeApp, tempDir } from "../helpers/fake-app.mjs";
import { isolate } from "../helpers/isolate.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cli = path.join(repo, "bin/t3code-extras.mjs");
const tool = ["bin", "src", "node_modules", "package.json"].map((name) => path.join(repo, name));
const works = spawnSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"]);
const skip = works.status === 0 ? false : `sandbox-exec can't run here: ${works.error ?? works.stderr}`;

const example = (over = {}) =>
  sandboxProfile({
    runtime: "/Applications/T3 Code (Nightly).app/Contents/MacOS/T3 Code (Nightly)",
    tool: ["/Users/me/.t3code-extras/t3code-extras.mjs"],
    home: "/Users/me/.t3code-extras",
    appDirs: ["/Applications", "/Users/me/Applications"],
    apps: [],
    databases: ["/Users/me/.t3/userdata/statev2.sqlite"],
    marker: "/Users/me/.t3code-extras/sandbox-starting",
    ...over,
  });

test("the profile refuses by default and never carries a path of the user, however it is spelled", () => {
  const odd = `/Users/me/a "b" (c) \\ 'd' ;e`;
  const { profile, params } = example({ home: odd });
  assert.match(profile, /^\(version 1\)\n\(deny default\)/);
  assert.ok(!profile.includes("/Users"));
  assert.equal(params.EXTRAS_HOME_0, odd);
  assert.deepEqual(
    new Set(profile.match(/\(param "[A-Z_0-9]+"\)/g).map((p) => p.slice(8, -2))),
    new Set(Object.keys(params)),
  );
  const allowed = profile.split("\n").filter((line) => line.startsWith("(allow"));
  assert.ok(!allowed.some((line) => /network|appleevent|job-creation|\(allow default/.test(line)));
  const command = sandboxed({ profile, params }, ["/bin/x", "y"]);
  assert.equal(command[0], "/usr/bin/sandbox-exec");
  assert.ok(command.includes(`EXTRAS_HOME_0=${odd}`));
  assert.deepEqual(command.slice(-5), ["-p", profile, "--", "/bin/x", "y"]);
});

test("paths are the real ones, also of files that don't exist yet", () => {
  const dir = fs.realpathSync(tempDir());
  fs.mkdirSync(path.join(dir, "real"));
  fs.symlinkSync(path.join(dir, "real"), path.join(dir, "link"));
  assert.equal(realPath(path.join(dir, "link/not/yet")), path.join(dir, "real/not/yet"));
  assert.equal(realPath("/tmp"), "/private/tmp");
});

describe("in the sandbox", { skip }, () => {
  let dir, home, app, job, database, server, writer;

  // Runs `code` (an async function body) in the job's sandbox and returns what it returns.
  const inside = (code, { env = {}, spec = job.spec } = {}) => {
    const wrapped = `(async () => { const fs = require("node:fs"), cp = require("node:child_process");
      const attempt = (work) => { try { return work() ?? "ok"; } catch (error) { return error.code; } };
      ${code} })().then((value) => console.log(JSON.stringify(value)), (error) => console.log(JSON.stringify("threw " + error.message)))`;
    const [program, ...args] = sandboxed(spec, [process.execPath, "-e", wrapped]);
    const result = spawnSync(program, args, {
      encoding: "utf8",
      cwd: "/",
      timeout: 30_000,
      env: { ...process.env, ...env },
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const q = JSON.stringify;

  before(async () => {
    isolate();
    // A folder with everything that needs quoting, reached through a link.
    const real = path.join(fs.realpathSync(tempDir()), `it's "my" (odd) \\ folder`);
    fs.mkdirSync(real);
    dir = path.join(fs.realpathSync(tempDir()), "link");
    fs.symlinkSync(real, dir);
    home = path.join(dir, "extras home");
    fs.mkdirSync(path.join(home, "apps"), { recursive: true });
    fs.writeFileSync(path.join(home, "config.json"), "{}");
    fs.writeFileSync(path.join(home, "t3code-extras.mjs"), "tool");
    fs.writeFileSync(path.join(dir, "secret.txt"), "secret");
    fs.mkdirSync(path.join(dir, "apps"));
    app = createFakeApp(path.join(dir, "apps"), { files: { "assets/a.js": "let a;" }, integrity: "on" });
    fs.mkdirSync(path.join(dir, "t3/userdata"), { recursive: true });
    Object.assign(process.env, {
      T3CODE_EXTRAS_HOME: home,
      T3CODE_EXTRAS_APP_DIRS: path.join(dir, "apps"),
      T3CODE_HOME: path.join(dir, "t3"),
    });
    database = path.join(dir, "t3/userdata/statev2.sqlite");
    // A live T3 Code: another process that keeps the database open and writes it all the time.
    writer = spawn(process.execPath, [
      "--no-warnings",
      "-e",
      `const { DatabaseSync } = require("node:sqlite");
       const db = new DatabaseSync(process.argv[1]);
       db.exec("PRAGMA journal_mode=WAL; CREATE TABLE orchestration_v2_projection_runs (id INTEGER PRIMARY KEY, status TEXT); CREATE TABLE noise (x); INSERT INTO orchestration_v2_projection_runs VALUES (1, 'completed')");
       process.stdin.on("data", (status) => { db.prepare("UPDATE orchestration_v2_projection_runs SET status = ?").run(String(status).trim()); console.log("done"); });
       setInterval(() => db.exec("INSERT INTO noise VALUES (randomblob(2000))"), 2);
       console.log("ready");`,
      database,
    ]);
    await new Promise((resolve) => writer.stdout.once("data", resolve));
    server = http.createServer((_, response) => response.end("hello")).listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    job = describeJob({ script: cli, tool, apps: [app], appDirs: [path.join(dir, "apps")] });
  });
  after(() => {
    writer?.kill();
    server?.close();
    delete process.env.T3CODE_HOME;
  });

  test("install's own check passes: everything the job needs works", async () => {
    const problem = await sandboxProblem({ ...job, command: [process.execPath, cli, "check-sandbox"] });
    assert.equal(problem, null);
  });

  test("reads: T3 Code, its own files; not the user's, nor other folders", () => {
    const read = (file) => inside(`return attempt(() => void fs.readFileSync(${q(file)}))`);
    assert.equal(read(app.asar), "ok");
    assert.equal(read(path.join(home, "config.json")), "ok");
    // The same file by the data volume's own name, which is below the /System that may be read.
    const other = path.join("/System/Volumes/Data", fs.realpathSync(path.join(dir, "secret.txt")));
    assert.equal(fs.readFileSync(other, "utf8"), "secret");
    for (const file of [
      other,
      path.join(dir, "secret.txt"),
      path.join(home, "t3code-extras.mjs"),
      "/private/etc/hosts",
    ])
      assert.equal(read(file), "EPERM", file);
    const lists = inside(
      `return [${[os.homedir(), "/Volumes", "/Users", "/System/Volumes/Data/Users", os.tmpdir(), dir, "/Library/Keychains", path.join(os.homedir(), "Library")].map(q)}].map((d) => attempt(() => void fs.readdirSync(d)))`,
    );
    assert.deepEqual(new Set(lists), new Set(["EPERM"]));
  });

  test("writes: the two app files and their temporary names, and its state; nothing else", () => {
    const write = (files) =>
      inside(`return ${q(files)}.map((f) => attempt(() => { fs.writeFileSync(f, ""); fs.rmSync(f); }))`);
    const contents = path.join(app.path, "Contents");
    const allowed = [
      path.join(contents, "Resources/.app.asar.t3code-extras-1.tmp"),
      path.join(contents, "Resources/.t3code-extras-probe-1"),
      path.join(contents, ".Info.plist.t3code-extras-1.tmp"),
      path.join(home, "apps/state.json"),
    ];
    assert.deepEqual(
      write(allowed),
      allowed.map(() => "ok"),
    );
    const refused = [
      path.join(contents, "MacOS/x"),
      path.join(contents, "Resources/x"),
      path.join(contents, "x"),
      path.join(home, "x"),
      path.join(home, "t3code-extras.mjs"),
      path.join(home, "config.json"),
      markerFile(home),
      path.join(dir, "secret.txt"),
      `${database}-shm`,
      path.join(os.tmpdir(), "t3code-extras-x"),
    ];
    assert.deepEqual(
      write(refused),
      refused.map(() => "EPERM"),
    );
  });

  test("no network: not this Mac, not a name, not a local socket", async () => {
    const socket = path.join(fs.realpathSync(tempDir()), "s");
    const local = net.createServer().listen(socket);
    await new Promise((resolve) => local.once("listening", resolve));
    const code = `const go = (o) => new Promise((r) => require("node:net").connect(o).on("connect", () => r("connected")).on("error", (e) => r(e.code)));
      return [await go({ port: ${server.address().port}, host: "127.0.0.1" }), await go({ path: ${q(socket)} }),
        await require("node:dns/promises").lookup("example.com").then(() => "found", (e) => e.code)]`;
    const [tcp, unix, dns] = inside(code);
    local.close();
    assert.equal(tcp, "EPERM");
    assert.equal(unix, "EPERM");
    assert.match(dns, /ENOTFOUND|EAI_/);
  });

  test("programs: its own by full path, no others; children are limited too", () => {
    const start = (file, ...args) =>
      `(() => { const r = cp.spawnSync(${q(file)}, ${q(args)}, { encoding: "utf8" }); return r.error?.code ?? r.status + r.stdout.trim(); })()`;
    const secret = path.join(dir, "secret.txt");
    const got = inside(
      `return [${[
        start("/bin/sh", "-c", "true"),
        start("/bin/launchctl", "list"),
        start("/usr/bin/security", "list-keychains"),
        start("/usr/bin/curl", "--version"),
        start("/usr/bin/plutil", "-extract", "CFBundleIdentifier", "raw", app.infoPlist),
        start("/usr/bin/osascript", "-e", `read POSIX file ${q(secret)}`),
        start("/usr/bin/osascript", "-e", 'tell application "Finder" to get name of home'),
        start("/usr/bin/osascript", "-e", 'do shell script "echo hi"'),
        start("/usr/bin/osascript", "-e", "the clipboard"),
      ]}]`,
    );
    assert.deepEqual(got.slice(0, 5), ["EPERM", "EPERM", "EPERM", "EPERM", "0com.t3tools.t3code"]);
    for (const answer of got.slice(5, 8)) assert.match(answer, /^1$/, "osascript can't");
    assert.ok(["0", "1"].includes(got[8]), `the clipboard stays empty: ${got[8]}`);
  });

  test("processes: sees them all, can ask one to quit, can't kill it", async () => {
    const other = spawn("/bin/sleep", ["60"]);
    const ended = new Promise((resolve) => other.once("exit", (_, signal) => resolve(signal)));
    const got =
      inside(`return [cp.spawnSync("/bin/ps", ["-axo", "pid="], { encoding: "utf8" }).stdout.split(/\\s+/).includes("${other.pid}"),
      attempt(() => void process.kill(${other.pid}, 0)), attempt(() => void process.kill(${other.pid}, "SIGKILL")), attempt(() => void process.kill(${other.pid}, "SIGTERM"))]`);
    assert.deepEqual(got, [true, "ok", "EPERM", "ok"]);
    assert.equal(await ended, "SIGTERM");
  });

  test("the state database of a T3 Code that writes it all the time: idle and busy are told apart", async () => {
    const ask = () =>
      inside(`return (await import(${q(path.join(repo, "src/restart.mjs"))})).threadActivity(${q(database)})`);
    const set = (status) =>
      new Promise((resolve) => {
        writer.stdout.once("data", resolve);
        writer.stdin.write(`${status}\n`);
      });
    for (let round = 0; round < 3; round++) {
      await set("running");
      assert.equal(ask(), "busy");
      await set("completed");
      assert.equal(ask(), "idle");
    }
  });

  test("what the sandbox blocks is named in the log, in plain words", () => {
    const other = path.join(dir, "secret.txt");
    const [program, ...args] = sandboxed(job.spec, [
      process.execPath,
      "--input-type=module",
      "-e",
      `import { threadActivity } from ${q(path.join(repo, "src/restart.mjs"))};
       import { plainMessage } from ${q(path.join(repo, "src/sandbox.mjs"))};
       import fs from "node:fs";
       console.log(await threadActivity(${q(other)}));
       try { fs.writeFileSync(${q(other)}, "") } catch (error) { console.log(plainMessage(error)) }`,
    ]);
    const result = spawnSync(program, args, {
      encoding: "utf8",
      cwd: "/",
      env: { ...process.env, [SANDBOX_ENV]: "on" },
    });
    assert.match(
      result.stderr,
      /blocked by the background job's sandbox: reading .*secret\.txt, so it can't tell whether threads/,
    );
    assert.match(
      result.stdout,
      /^unknown\nopening .*secret\.txt was blocked by the background job's sandbox \(EPERM\)/,
    );
  });

  test("the job's whole command: applies --auto from launchd's environment, and the marker is gone", () => {
    const marker = markerFile(home);
    const [program, ...args] = launchCommand({ spec: job.spec, home, watched: [app.path], command: job.command });
    const result = spawnSync(program, args, {
      encoding: "utf8",
      cwd: "/",
      env: launchdEnv(job.environment),
      timeout: 60_000,
    });
    // The made-up app has nothing to patch: that is as far as an apply gets here, and the app stays as it was.
    assert.match(result.stdout, /NOT applied: no feature could be applied/, result.stderr);
    assert.ok(!fs.existsSync(marker));
    assert.deepEqual(fs.readdirSync(path.dirname(app.asar)), ["app.asar"]);
  });
});

const launchdEnv = (more) => ({
  HOME: os.homedir(),
  PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
  TMPDIR: os.tmpdir(),
  ...more,
});

// A job whose program can't start in its sandbox: the profile keeps Node.js from being read.
describe("a start that fails", { skip }, () => {
  test("is noticed: the next run goes on without the sandbox and says so once; an update gives one more try", async () => {
    isolate();
    const home = process.env.T3CODE_EXTRAS_HOME;
    // A program of its own, so that it can be "updated".
    const runtime = path.join(home, "node");
    fs.symlinkSync(process.execPath, runtime);
    const { spec, command, environment } = describeJob({ script: cli, tool, apps: [], appDirs: [], runtime });
    const broken = {
      ...spec,
      profile: spec.profile.replace('(allow process-exec* (literal (param "RUNTIME_0"))', "(allow process-exec*"),
    };
    assert.notEqual(broken.profile, spec.profile);
    const [program, ...args] = launchCommand({ spec: broken, home, watched: [], command });
    const start = () =>
      spawnSync(program, args, { encoding: "utf8", cwd: "/", env: launchdEnv(environment), timeout: 60_000 });
    const wentWithout = /could not start in its sandbox; it goes on without it/;

    const first = start();
    assert.notEqual(first.status, 0);
    assert.ok(!wentWithout.test(first.stdout));
    assert.ok(fs.existsSync(markerFile(home)));
    const second = start();
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, wentWithout);
    const third = start();
    assert.equal(third.status, 0);
    assert.equal(third.stdout, "", "told once, and not tried again");

    // T3 Code was updated: one more try, then never again.
    const touch = (at) =>
      fs.writeFileSync(path.join(home, "sandbox-failed.json"), JSON.stringify({ failures: at, program: "older" }));
    touch(1);
    assert.match(start().stdout, /tries its sandbox again on the next run/);
    assert.notEqual(start().status, 0);
    assert.match(start().stdout, wentWithout);
    assert.equal(JSON.parse(fs.readFileSync(path.join(home, "sandbox-failed.json"))).failures, 2);
    touch(2);
    assert.equal(start().stdout, "");
    assert.equal(start().status, 0);
  });

  test("install finds a profile this Mac refuses before it starts the tool in it, and one that is too strict", async () => {
    isolate();
    fs.mkdirSync(path.join(process.env.T3CODE_EXTRAS_HOME, "apps"));
    const { spec, environment } = describeJob({
      script: cli,
      tool,
      apps: [],
      appDirs: [process.env.T3CODE_EXTRAS_APP_DIRS],
    });
    const command = [process.execPath, cli, "check-sandbox"];
    const check = (from, to) =>
      sandboxProblem({ spec: { ...spec, profile: spec.profile.replace(from, to) }, command, environment });
    assert.match(
      await check("(deny default)", "(deny default) (allow no-such-thing)"),
      /^macOS refuses the sandbox: .*no-such-thing/,
    );
    assert.equal(await check('(literal "/usr/sbin/ioreg")', ""), "in it, it can't tell how long you have been away");
    assert.equal(await check("(deny default)", "(allow default)"), "macOS does not enforce it");
  });
});

// The rest is about what the opened app may do. It is a script in a bundle made here, without any window.
describe("an app opened from the sandbox", { skip }, () => {
  test("the restart quits and reopens it, and the new one is not in the sandbox", { timeout: 60_000 }, async (t) => {
    isolate();
    const dir = fs.realpathSync(tempDir());
    const secret = path.join(dir, "secret.txt");
    fs.writeFileSync(secret, "secret");
    const server = http.createServer((_, response) => response.end("hello")).listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const { app, nextStart, end } = createHarmlessApp(dir, {
      secret,
      url: `http://127.0.0.1:${server.address().port}/`,
    });
    const { spec } = describeJob({ script: cli, tool, apps: [], appDirs: [] });
    let latest = null;
    try {
      const outside = spawnSync("/usr/bin/open", [app.path], { encoding: "utf8" });
      const first = outside.status === 0 ? await nextStart() : null;
      if (!first) return t.skip(`an app can't be opened here outside the sandbox either: ${outside.stderr}`);
      latest = first.pid;
      const code = `import { isRegistered, restartApp } from ${JSON.stringify(path.join(repo, "src/restart.mjs"))};
        const registered = isRegistered(${first.pid});
        console.log(JSON.stringify({ registered, ...(await restartApp(${JSON.stringify(app)}, { pid: ${first.pid} })) }));`;
      const [program, ...args] = sandboxed(spec, [process.execPath, "--input-type=module", "-e", code]);
      const env = { ...process.env, [SANDBOX_ENV]: "on", ELECTRON_RUN_AS_NODE: "1" };
      // Not spawnSync: the app asks the server in this process meanwhile.
      const run = spawn(program, args, { cwd: "/", env });
      let output = "";
      for (const stream of [run.stdout, run.stderr]) stream.on("data", (data) => (output += data));
      await new Promise((resolve) => run.once("close", resolve));
      const result = JSON.parse(output.split("\n")[0] || "null");
      assert.equal(result?.problem, null, output);
      latest = result.pid;
      assert.equal(result.registered, true, "`lsappinfo find` answers in the sandbox");
      assert.equal(result.attempts, 1);
      const second = await nextStart();
      assert.equal(second.pid, result.pid);
      assert.notEqual(second.pid, first.pid);
      assert.deepEqual(second.lines, ["secret", "hello", "[]"], "all files, the network, and a clean environment");
    } finally {
      end(latest);
      server.close();
    }
  });

  // CI's screen only: the question would come up in front of whoever runs the tests.
  test(
    "the Ask first dialog comes up in it",
    { skip: process.env.CI ? false : "shows a dialog; runs in CI only" },
    (t) => {
      isolate();
      const { spec } = describeJob({ script: cli, tool, apps: [], appDirs: [] });
      const dialog = [
        "/usr/bin/osascript",
        "-e",
        "activate",
        "-e",
        'display dialog "test" buttons {"Later"} default button 1 giving up after 1',
      ];
      const outside = spawnSync(dialog[0], dialog.slice(1), { encoding: "utf8", timeout: 20_000 });
      if (!/gave up:true/.test(outside.stdout))
        return t.skip(`no dialog without the sandbox either: ${outside.stderr}`);
      const [program, ...args] = sandboxed(spec, dialog);
      const inside = spawnSync(program, args, { encoding: "utf8", timeout: 20_000 });
      assert.match(inside.stdout, /gave up:true/, inside.stderr);
    },
  );
});
