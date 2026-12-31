// Does everything the background job does work in its sandbox on this Mac? `install` tries before it relies on it:
// each ability is tried here (outside) and by a child in the sandbox (the hidden command `check-sandbox`), and
// one that works outside only means that the profile doesn't fit this Mac.
import { spawnSync } from "node:child_process";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import fs from "./fs.mjs";
import * as macos from "./macos.mjs";
import { appVersion } from "./patcher.mjs";
import { openArchive } from "./archive.mjs";
import { frontmostPid, t3StateDatabase, threadActivity, userIdleMs } from "./restart.mjs";
import { PROGRAMS, SANDBOX_EXEC, sandboxed } from "./sandbox.mjs";
import { homeDir } from "./state.mjs";

const TIMEOUT_MS = 60_000;

// { what: whether it works }, in words that end up in "it can't ...".
export async function abilities() {
  const out = {};
  const attempt = async (what, work) => {
    try {
      out[what] = Boolean(await work());
    } catch {
      out[what] = false;
    }
  };
  const writable = (folder) => {
    const file = path.join(folder, `.sandbox-check-${process.pid}`);
    fs.writeFileSync(file, "");
    fs.rmSync(file);
    return true;
  };
  await attempt("save its state", () => writable(path.join(homeDir(), "apps")));
  await attempt("read its settings", () => {
    const file = path.join(homeDir(), "config.json");
    return !fs.existsSync(file) || fs.readFileSync(file, "utf8").length >= 0;
  });
  await attempt("use a temporary folder", () => {
    // As the self-tests do, with a stand-in for git that must count as a program.
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "t3code-extras-selftest-"));
    try {
      fs.mkdirSync(path.join(folder, "bin"));
      fs.writeFileSync(path.join(folder, "bin/git"), "", { mode: 0o755 });
      fs.accessSync(path.join(folder, "bin/git"), fs.constants.X_OK);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
    return true;
  });
  const apps = macos.findApps();
  await attempt("find T3 Code", () => apps.length > 0);
  await attempt("read T3 Code", () => apps.every((app) => appVersion(openArchive(app.asar))));
  await attempt("change T3 Code", () => apps.every((app) => macos.bundleWriteError(app) === null));
  await attempt("list processes", () => macos.processTable().length > 0);
  await attempt("tell how long you have been away", () => userIdleMs() !== null);
  await attempt("tell which app is in front", () => frontmostPid() !== null);
  await attempt("tell whether threads run", async () => {
    const database = t3StateDatabase();
    // While T3 Code is closed there is no -shm file, and only someone who may write there can ask the database.
    // It isn't asked then either: the job only wants to know before it restarts a running T3 Code.
    if (fs.existsSync(`${database}-shm`)) return (await threadActivity(database)) !== "unknown";
    if (fs.existsSync(database)) fs.closeSync(fs.openSync(database, "r"));
    return true;
  });
  await attempt("run AppleScript", () => {
    const result = spawnSync(PROGRAMS.osascript, ["-e", "random number from 1 to 1"], { encoding: "utf8" });
    return result.stdout.trim() === "1";
  });
  await attempt("start `open`", () => !spawnSync(PROGRAMS.open, [], { stdio: "ignore" }).error);
  return out;
}

// What the sandbox must refuse; it isn't on when one of these works.
async function escapes() {
  const network = await new Promise((resolve) => {
    // Port 9 of this Mac: refused by the network when it is reachable, by the sandbox before that.
    const socket = net.connect({ host: "127.0.0.1", port: 9 });
    socket.on("connect", () => (socket.destroy(), resolve(true)));
    socket.on("error", (error) => resolve(error.code !== "EPERM"));
  });
  let write = true;
  const file = path.join(homeDir(), `.sandbox-check-${process.pid}`);
  try {
    fs.writeFileSync(file, "");
    fs.rmSync(file);
  } catch {
    write = false;
  }
  return network || write;
}

export const insideReport = async () => ({ abilities: await abilities(), open: await escapes(), zone: zone() });
const zone = () => new Date(2026, 0, 1).getTimezoneOffset();

const firstLine = (text) =>
  String(text ?? "")
    .trim()
    .split("\n")[0]
    .slice(0, 160);

// null when the job works in the sandbox, otherwise why it can't, in a few words. `outside`: for tests.
export async function sandboxProblem({ spec, command, environment, outside = abilities }) {
  if (!fs.existsSync(SANDBOX_EXEC)) return "this macOS has no sandbox-exec";
  // The environment launchd gives a job, not the one of whoever runs install.
  const env = {
    HOME: os.homedir(),
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    TMPDIR: spawnSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8" }).stdout.trim(),
    ...(process.env.T3CODE_HOME ? { T3CODE_HOME: process.env.T3CODE_HOME } : {}),
    ...environment,
  };
  const run = (what) => {
    const [program, ...args] = sandboxed(spec, what);
    return spawnSync(program, args, { encoding: "utf8", env, timeout: TIMEOUT_MS, killSignal: "SIGKILL" });
  };
  // First with a program of macOS: when the profile itself is refused, T3 Code's program is never started in it,
  // as macOS shows a message about an app whose program dies.
  const plain = run([PROGRAMS.plutil, "-help"]);
  if (plain.status !== 0) return `macOS refuses the sandbox: ${firstLine(plain.stderr) || "it does not start"}`;
  const result = run(command);
  let inside;
  try {
    inside = JSON.parse(result.stdout.trim().split("\n").at(-1));
  } catch {
    return `the tool does not start in it: ${firstLine(result.stderr) || result.signal || `exit ${result.status}`}`;
  }
  if (inside.open) return "macOS does not enforce it";
  if (inside.zone !== zone()) return "it can't tell the local time in it";
  const before = await outside();
  const lost = Object.keys(before).filter((what) => before[what] && !inside.abilities[what]);
  return lost.length ? `in it, it can't ${lost.join(", ")}` : null;
}
