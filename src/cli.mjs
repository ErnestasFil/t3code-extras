// Command line interface (see USAGE).
import fs from "./fs.mjs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "./build-info.mjs";
import { features } from "./features/index.mjs";
import * as launchAgent from "./launch-agent.mjs";
import { nextLook, setLookAgain } from "./look-again.mjs";
import * as macos from "./macos.mjs";
import { apply, buildFeatures, changedSinceApply, inspect, integrityProblem, prebuild, revert } from "./patcher.mjs";
import { afterApply, readToolConfig, restartOptions } from "./restart.mjs";
import { insideReport } from "./sandbox-check.mjs";
import { plainMessage, startedByLaunchd } from "./sandbox.mjs";
import { appStore, homeDir, knownApps } from "./state.mjs";

const USAGE = `Usage: t3code-extras <command> [--app <path>]

  install     apply to every T3 Code Nightly app and keep it applied after updates
  uninstall   restore the original apps and remove the launch agent
  status      what is applied, auto-apply, whether T3 Code needs a restart
  apply       apply now (the launch agent runs "apply --auto")
  revert      restore the original apps and pause auto-apply until the next "apply"
  plan        dry run: locate and self-test every feature, write nothing

  --app <path>  work on this app bundle only: another T3 Code channel, or a copy for testing
                (apply, revert, plan, status)`;

const COMMANDS_WITH_APP = new Set(["apply", "revert", "plan", "status"]);

class UsageError extends Error {}

export function parseArgs(argv) {
  const options = { command: null, app: null, auto: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h" || arg === "help") options.help = true;
    else if (arg === "--auto") options.auto = true;
    else if (arg === "--app") {
      const value = argv[++i];
      if (!value || value.startsWith("-")) throw new UsageError("--app needs the path of a T3 Code app");
      options.app = value;
    } else if (arg.startsWith("-")) throw new UsageError(`unknown option ${arg}`);
    else if (options.command) throw new UsageError(`one command at a time (got "${options.command}" and "${arg}")`);
    else options.command = arg;
  }
  if (options.help) return { ...options, command: "help" };
  options.command ??= "status";
  if (options.app && !COMMANDS_WITH_APP.has(options.command))
    throw new UsageError(`${options.command} does not take --app`);
  if (options.auto && !["apply", "install"].includes(options.command))
    throw new UsageError("--auto is only for apply and install");
  return options;
}

const timestamp = () => new Date().toISOString();

function selectApps(options) {
  if (options.app) {
    const app = macos.describeApp(path.resolve(options.app));
    if (!app) throw new Error(`not a T3 Code app: ${options.app}`);
    return [app];
  }
  return macos.findApps();
}

// The launch agent runs the installed copy, so it keeps working when a download or checkout is
// deleted. A release bundle copies itself; a git checkout is used in place.
function installedScript() {
  const self = fileURLToPath(import.meta.url);
  if (!build.bundled) return path.resolve(path.dirname(self), "../bin/t3code-extras.mjs");
  const target = path.join(homeDir(), "t3code-extras.mjs");
  if (path.resolve(self) !== target) {
    fs.mkdirSync(homeDir(), { recursive: true });
    fs.copyFileSync(self, target);
  }
  return target;
}

// Sets up the background job with `script`, and says when it had to do without its sandbox.
async function installJob(script, apps, log) {
  const root = path.dirname(path.dirname(script));
  const tool = build.bundled
    ? [script]
    : ["bin", "src", "node_modules", "package.json"].map((name) => path.join(root, name));
  const { file, unsandboxed } = await launchAgent.install({ script, tool, apps, appDirs: macos.appSearchDirs() });
  if (unsandboxed) {
    const line = `The background job runs without its sandbox: ${unsandboxed}. The extras work all the same.`;
    log(line);
    fs.appendFileSync(path.join(homeDir(), "apply.log"), `[${timestamp()}] ${line}\n`);
  }
  return file;
}

// Runs `work` for every app; one app failing does not stop the others. Returns the exit code.
async function forEachApp(apps, work, log) {
  let failed = 0;
  for (const app of apps) {
    try {
      if ((await work(app)) === false) failed++;
    } catch (error) {
      failed++;
      log(`${app.name}: ${plainMessage(error)}`);
    }
  }
  return failed ? 1 : 0;
}

// The notification after the launch agent applied the extras (status "applied"), or null.
// `restart` is what afterApply did; a restart, a give-up or the Ask first dialog has told the user already.
//
// T3 Code still running when the patch lands (`running`: it was found after the new archive was in
// place) runs the old, unpatched code: also when it was (re)opened while the patch was being
// written, e.g. right after T3 updated itself. That always gets a clear "restart" notification,
// since nothing else tells the user (the running app has no extras to show it). Otherwise only an
// update or a skipped feature is worth telling.
// `mode`: how T3 Code is restarted (Settings: auto | ask | never). "later" and "declined" are
// answers to the Ask first dialog, which the user has just seen.
export function appliedNotice({ running, updated, skipped = [], built = [], version }, restart, mode = "auto") {
  if (["restart", "give-up", "later", "declined"].includes(restart)) return null;
  if (running)
    return `T3 Code Extras is ready: restart T3 Code to load it.${
      restart !== "wait"
        ? ""
        : mode === "ask"
          ? " You'll be asked to restart it once nothing runs in it."
          : " It restarts by itself once you are idle."
    }`;
  const partly = built.some((b) => b.warnings?.length);
  if (updated || skipped.length)
    return `Re-applied to T3 Code ${version}.${
      skipped.length
        ? " Some features were skipped (see apply.log)."
        : partly
          ? " Some features work only in part (see apply.log)."
          : ""
    }`;
  return null;
}

// `outcomes`: gets { status, restart } per app path; an app whose apply threw is not in it.
function applyAll(apps, { auto, respectPause = auto, prebuilt = new Map(), outcomes = new Map() }) {
  // The launch agent logs to a file: lines get a time, and it stays quiet when nothing changed.
  const log = (line) => console.log(auto ? `[${timestamp()}] ${line}` : line);
  return forEachApp(
    apps,
    async (app) => {
      const result = await apply(app, features, { auto, respectPause, prebuilt: prebuilt.get(app.path), log });
      if (result.status.startsWith("failed")) outcomes.set(app.path, { status: result.status });
      // Already reported for this T3 Code build and this version of the extras: stays quiet.
      if (result.status === "failed-before") return false;
      if (result.status === "failed") {
        log(`${app.name}: NOT applied: ${result.error}`);
        if (auto)
          macos.notify("T3 Code Extras", `${app.name} ${result.version}: not applied. ${result.error}`.slice(0, 200));
        return false;
      }
      // The launch agent restarts T3 Code, or asks to, as chosen in Settings (see restart.mjs).
      const config = auto ? readToolConfig() : null;
      const restart = auto ? await afterApply(app, result, { log, config }) : "none";
      outcomes.set(app.path, { status: result.status, restart });
      if (result.status === "applied") {
        const ids = (list) => list.map((entry) => entry.feature.id).join(", ");
        const missing = result.skipped.length ? `; NOT applied: ${ids(result.skipped)} (skipped, see above)` : "";
        log(`${app.name} ${result.version}: applied ${ids(result.built)}${missing}`);
        if (result.running && restart !== "restart") log(`${app.name} is running: restart it to load the changes.`);
        const notice = auto ? appliedNotice(result, restart, restartOptions(config).mode) : null;
        if (notice) macos.notify("T3 Code Extras", notice);
      } else if (result.status === "disabled") {
        if (!auto) log(`${app.name}: left alone, revert was run on it.`);
      } else if (!auto) log(`${app.name}${result.version ? ` ${result.version}` : ""}: already up to date.`);
      return true;
    },
    log,
  );
}

// How `install --auto` ends when it changed nothing on purpose; its last line says why. The update
// service (src/features/update-notice/service.js) reads these, also from releases newer than itself.
export const UNATTENDED_EXIT = { blocked: 3, paused: 4, busy: 75 };

// The version of the installed copy, from its first lines (see scripts/build.mjs), or null.
function installedVersion() {
  try {
    const head = fs.readFileSync(path.join(homeDir(), "t3code-extras.mjs"), "utf8").slice(0, 400);
    return head.match(/^\/\/ T3 Code Extras (\d+\.\d+\.\d+) /m)?.[1] ?? null;
  } catch {
    return null;
  }
}

function isNewer(a, b) {
  const [x, y] = [a, b].map((version) => version.split(".").map(Number));
  const at = x.findIndex((n, i) => n !== y[i]);
  return at >= 0 && x[at] > y[at];
}

// Runs `work` while holding the lock of every app.
const withLocks = (apps, work) => apps.reduceRight((inner, app) => () => appStore(app.path).withLock(inner), work)();

// `install --auto`: "Install updates automatically" is on and nobody clicked Update, maybe while
// agents run in T3 Code. The same install, but one that gives way:
//   - An app that was reverted stays as it is, and without the background job nothing is installed.
//   - A version that would lose a feature the app has now is not installed; the user can still do it.
//   - The background job is stopped only while no run holds an app's lock. Stopping it in the middle
//     of a restart would leave T3 Code closed.
//   - Everything slow happens before the first change, at low priority. If the app can't be written,
//     the installed copy and the background job stay on the old version too.
// Replacing app.asar under a running T3 Code is safe: it is a rename, and T3 Code keeps the old file
// open until it quits. A helper it starts afterwards reads the new, complete file.
async function installUnattended() {
  const stop = (code, reason) => {
    console.error(reason);
    return code;
  };
  const apps = macos.findApps();
  if (apps.length === 0) throw new Error("T3 Code Nightly was not found in /Applications or ~/Applications");
  const installed = installedVersion();
  if (installed && isNewer(installed, build.version)) {
    console.log(`Version ${installed} is installed, which is newer than ${build.version}.`);
    return 0;
  }
  if (!launchAgent.isLoaded()) return stop(UNATTENDED_EXIT.paused, "the background job isn't running");
  const isPaused = (app) => appStore(app.path).load().disabled === true;
  const targets = apps.filter((app) => !isPaused(app));
  if (targets.length === 0) return stop(UNATTENDED_EXIT.paused, "the extras were reverted");
  try {
    os.setPriority(10);
  } catch {
    // only slower for everything else meanwhile
  }
  const prebuilt = new Map();
  try {
    await withLocks(targets, () => {}); // nothing is built while another run works on an app
    for (const app of targets) {
      const result = await prebuild(app, features);
      if (result.lost.length) {
        const names = result.lost.map(
          (id) =>
            features
              .find((feature) => feature.id === id)
              ?.title.split(/[:(]/)[0]
              .trim() ?? id,
        );
        return stop(
          UNATTENDED_EXIT.blocked,
          `it can't add this to your T3 Code version: ${[...new Set(names)].join(", ")}`,
        );
      }
      prebuilt.set(app.path, result);
    }
    const reverted = await withLocks(targets, () => {
      if (targets.some(isPaused)) return true;
      launchAgent.stop();
      return false;
    });
    if (reverted) return stop(UNATTENDED_EXIT.paused, "the extras were reverted");
  } catch (error) {
    if (error.code !== "LOCKED") throw error;
    return stop(UNATTENDED_EXIT.busy, "another run is working on T3 Code");
  }
  try {
    const code = await applyAll(targets, { auto: false, respectPause: true, prebuilt });
    if (!targets.some((app) => inspect(app.asar).current))
      return targets.some(isPaused) ? stop(UNATTENDED_EXIT.paused, "the extras were reverted") : code || 1;
    await installJob(installedScript(), apps, console.log);
    // Noted here, not by T3 Code, which may have quit: the notice and the Updates tab show it.
    const note = path.join(homeDir(), "auto-install.json");
    fs.writeFileSync(`${note}.tmp`, JSON.stringify({ installed: { version: build.version, at: Date.now() } }));
    fs.renameSync(`${note}.tmp`, note);
    fs.appendFileSync(
      path.join(homeDir(), "apply.log"),
      `[${timestamp()}] t3code-extras ${build.version} was installed automatically\n`,
    );
    // Automatically and Ask first get their restart, or the question, from the background job.
    if (code === 0 && restartOptions(readToolConfig()).mode === "never")
      macos.notify("T3 Code Extras", `Version ${build.version} is installed. It loads the next time T3 Code starts.`);
    return code;
  } finally {
    launchAgent.start(); // does nothing when it runs already
  }
}

const commands = {
  // The launch agent re-applies to the Nightly apps it finds, so install takes no --app.
  async install(options) {
    // T3 Code runs this for the update notice and may quit meanwhile, which closes these pipes. Without
    // a listener the next line printed would end the install, maybe while the background job is stopped.
    for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
    if (options.auto) return installUnattended();
    const apps = macos.findApps();
    if (apps.length === 0) throw new Error("T3 Code Nightly was not found in /Applications or ~/Applications");
    // When updating, the running launch agent would re-apply its older copy as soon as this one
    // writes the app (and notify the user); so it is stopped first, and the new copy put in place.
    launchAgent.uninstall();
    const script = installedScript();
    const code = await applyAll(apps, options);
    const plist = await installJob(script, apps, console.log);
    console.log(`Automatic re-apply after T3 Code updates is on (${plist}).`);
    return code;
  },

  // Restores every app this tool has patched (also ones patched with --app) and removes its files.
  // An app that can't be found or restored keeps its backups, and so does state that can't be read.
  async uninstall() {
    launchAgent.uninstall();
    console.log("The launch agent is removed.");
    const known = knownApps();
    const paths = [
      ...new Set([...macos.findApps().map((a) => a.path), ...known.filter((k) => k.appPath).map((k) => k.appPath)]),
    ];
    let kept = 0;
    for (const { dir } of known.filter((k) => !k.appPath)) {
      kept++;
      console.log(`${dir}: its state can't be read; left in place (it may hold backups)`);
    }
    for (const appPath of paths) {
      const app = macos.describeApp(appPath);
      if (!app) {
        kept++;
        console.log(`${appPath}: not found; its backups stay in ${appStore(appPath).dir}`);
        continue;
      }
      try {
        const result = await revert(app);
        const what = result.status === "reverted" ? "original restored" : "was not patched";
        console.log(`${app.name}: ${what}.${result.running ? " Restart it to load it." : ""}`);
        fs.rmSync(appStore(app.path).dir, { recursive: true, force: true });
      } catch (error) {
        kept++;
        console.error(`${app.name}: ${error.message}; its backups stay in ${appStore(app.path).dir}`);
      }
    }
    if (kept) return 1;
    fs.rmSync(homeDir(), { recursive: true, force: true });
    console.log("t3code-extras is uninstalled.");
    return 0;
  },

  async apply(options) {
    if (!options.auto) return applyAll(selectApps(options), options);
    const trySandbox = startedByLaunchd(homeDir(), {
      log: (line) => console.log(`[${timestamp()}] ${line}`),
      notify: (text) => macos.notify("T3 Code Extras", text),
    });
    const apps = selectApps(options);
    const outcomes = new Map();
    const code = await applyAll(apps, { ...options, outcomes });
    const looks = apps.map((app) =>
      nextLook({ status: "error", ...outcomes.get(app.path), changed: changedSinceApply(app) }),
    );
    // An app that was just being moved into place when this run started.
    const appeared = !options.app && macos.findApps().some((app) => !apps.some((seen) => seen.path === app.path));
    if (trySandbox || appeared) looks.push("soon");
    // Last: until here the file says that this run is going on. A run that dies leaves it like that.
    setLookAgain(
      homeDir(),
      ["soon", "later"].find((when) => looks.includes(when)),
    );
    return code;
  },

  // Not in the usage: install runs this in the background job's sandbox (see sandbox-check.mjs).
  async "check-sandbox"() {
    console.log(JSON.stringify(await insideReport()));
    return 0;
  },

  revert(options) {
    return forEachApp(
      selectApps(options),
      async (app) => {
        const result = await revert(app);
        const what = result.status === "reverted" ? "original restored" : "was not patched";
        console.log(`${app.name}: ${what}. Automatic re-apply is paused until you run apply.`);
      },
      console.error,
    );
  },

  plan(options) {
    return forEachApp(
      selectApps(options),
      async (app) => {
        const current = inspect(app.asar);
        const source = current.patched ? appStore(app.path).backup(current.version).archive : app.asar;
        if (!fs.existsSync(source)) throw new Error("it is patched and its backup is missing");
        const { built, skipped, notNeeded } = await buildFeatures(source, features);
        console.log(`${app.name} ${current.version} (${source})`);
        for (const b of built) {
          const lines = [...b.warnings.map((w) => `WARNING: ${w}`), ...b.report];
          const how = b.warnings.length ? "works only in part" : "ok";
          console.log(`  ${b.feature.id}: ${how} (${b.relPath})${lines.map((line) => `\n    ${line}`).join("")}`);
        }
        for (const s of skipped) console.log(`  ${s.feature.id}: skipped (${s.reason})`);
        for (const n of notNeeded) console.log(`  ${n.feature.id}: not needed (${n.reason})`);
      },
      console.error,
    );
  },

  async status(options) {
    const apps = selectApps(options);
    if (apps.length === 0) console.log("T3 Code Nightly was not found.");
    const agentLoaded = launchAgent.isLoaded();
    const sandbox = agentLoaded ? launchAgent.sandboxStatus() : null;
    const watched = new Set(macos.findApps().map((a) => a.path));
    const code = await forEachApp(
      apps,
      (app) => {
        const state = appStore(app.path).load();
        const current = inspect(app.asar);
        const running = macos.runningProcesses(app);
        const stale = running.some((p) => p.startedAt < fs.statSync(app.asar).mtimeMs);
        const autoApply = !agentLoaded
          ? "off (not installed: run install)"
          : !watched.has(app.path)
            ? "off (only for T3 Code Nightly in /Applications or ~/Applications)"
            : state.disabled
              ? "paused (revert was run; apply turns it back on)"
              : `on, ${sandbox}`;
        const skipped = (current.patched && state.skipped) || [];
        const patch = !current.patched
          ? "not applied"
          : current.current
            ? skipped.length
              ? "applied in part (some features don't fit this T3 Code build)"
              : "applied"
            : "applied by an older version (run apply)";
        console.log(`${app.name} ${current.version}`);
        console.log(`  patch        ${patch}`);
        if (current.patched) console.log(`  features     ${current.features.join(", ")}`);
        for (const line of skipped) console.log(`  skipped      ${line}`);
        // Only this version's own list: an older one that patched since leaves it as it was.
        if (current.current) for (const line of state.notNeeded ?? []) console.log(`  not needed   ${line}`);
        if (current.patched) for (const line of state.warnings ?? []) console.log(`  WARNING      ${line}`);
        console.log(`  auto-apply   ${autoApply}`);
        console.log(
          `  app          ${running.length === 0 ? "not running" : stale ? "running old code: restart it" : "running"}`,
        );
        const integrity = integrityProblem(app);
        if (integrity) console.log(`  PROBLEM      ${integrity}`);
        if (state.lastError) console.log(`  last error   ${state.lastError}`);
      },
      console.error,
    );
    if (agentLoaded) console.log(`background job ${launchAgent.scheduleStatus()}`);
    console.log(`version        ${build.codeHash}`);
    return code;
  },

  help() {
    console.log(USAGE);
    return 0;
  },
};

export async function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(`${error.message}\n\n${USAGE}`);
    return 2;
  }
  const command = Object.hasOwn(commands, options.command) ? commands[options.command] : null;
  if (!command) {
    console.error(`unknown command "${options.command}"\n\n${USAGE}`);
    return 2;
  }
  try {
    return await command(options);
  } catch (error) {
    console.error(options.auto ? `[${timestamp()}] ERROR: ${plainMessage(error)}` : `Error: ${error.message}`);
    return 1;
  }
}
