// Command line interface (see USAGE).
import fs from "./fs.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "./build-info.mjs";
import { features } from "./features/index.mjs";
import * as launchAgent from "./launch-agent.mjs";
import * as macos from "./macos.mjs";
import { apply, buildFeatures, inspect, integrityProblem, revert } from "./patcher.mjs";
import { afterApply, readToolConfig, restartOptions } from "./restart.mjs";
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
  if (options.auto && options.command !== "apply") throw new UsageError("--auto is only for apply");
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

// Runs `work` for every app; one app failing does not stop the others. Returns the exit code.
async function forEachApp(apps, work, log) {
  let failed = 0;
  for (const app of apps) {
    try {
      if ((await work(app)) === false) failed++;
    } catch (error) {
      failed++;
      log(`${app.name}: ${error.message}`);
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

function applyAll(apps, { auto }) {
  // The launch agent logs to a file: lines get a time, and it stays quiet when nothing changed.
  const log = (line) => console.log(auto ? `[${timestamp()}] ${line}` : line);
  return forEachApp(
    apps,
    async (app) => {
      const result = await apply(app, features, { auto, log });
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
      if (result.status === "applied") {
        const ids = (list) => list.map((entry) => entry.feature.id).join(", ");
        const missing = result.skipped.length ? `; NOT applied: ${ids(result.skipped)} (skipped, see above)` : "";
        log(`${app.name} ${result.version}: applied ${ids(result.built)}${missing}`);
        if (result.running && restart !== "restart") log(`${app.name} is running: restart it to load the changes.`);
        const notice = auto ? appliedNotice(result, restart, restartOptions(config).mode) : null;
        if (notice) macos.notify("T3 Code Extras", notice);
      } else if (!auto) log(`${app.name}${result.version ? ` ${result.version}` : ""}: already up to date.`);
      return true;
    },
    log,
  );
}

const commands = {
  // The launch agent re-applies to the Nightly apps it finds, so install takes no --app.
  async install(options) {
    const apps = macos.findApps();
    if (apps.length === 0) throw new Error("T3 Code Nightly was not found in /Applications or ~/Applications");
    // When updating, the running launch agent would re-apply its older copy as soon as this one
    // writes the app (and notify the user); so it is stopped first, and the new copy put in place.
    launchAgent.uninstall();
    const script = installedScript();
    const code = await applyAll(apps, options);
    const plist = launchAgent.install({ script, apps });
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

  apply: (options) => applyAll(selectApps(options), options),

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
        const { built, skipped } = await buildFeatures(source, features);
        console.log(`${app.name} ${current.version} (${source})`);
        for (const b of built) {
          const lines = [...b.warnings.map((w) => `WARNING: ${w}`), ...b.report];
          const how = b.warnings.length ? "works only in part" : "ok";
          console.log(`  ${b.feature.id}: ${how} (${b.relPath})${lines.map((line) => `\n    ${line}`).join("")}`);
        }
        for (const s of skipped) console.log(`  ${s.feature.id}: skipped (${s.reason})`);
      },
      console.error,
    );
  },

  async status(options) {
    const apps = selectApps(options);
    if (apps.length === 0) console.log("T3 Code Nightly was not found.");
    const agentLoaded = launchAgent.isLoaded();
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
              : "on";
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
    console.error(options.auto ? `[${timestamp()}] ERROR: ${error.message}` : `Error: ${error.message}`);
    return 1;
  }
}
