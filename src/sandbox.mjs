// The macOS sandbox the background job runs in (see launch-agent.mjs). It limits what a mistake in this tool,
// or in a package it was built with, can do: no network, nothing of the user's read, and nothing written but
// T3 Code's app files and the job's own state. docs/how-it-works.md says what it does not protect from.
//
// The profile is handed to /usr/bin/sandbox-exec as text (-p), inside the launch agent's file, not as a file of
// its own: there is one file less that something could change or that could go missing, and the job can't write
// the folder that file is in. Paths never become part of that text. They are parameters (-D NAME=path), which
// sandbox-exec takes literally, so a path with spaces, quotes or parentheses needs no quoting and can't add a rule.
//
// The kernel compares real paths, so every path is resolved first (/tmp is /private/tmp, a home folder may be a
// link). Child processes inherit the sandbox. T3 Code, opened with `open`, does not: macOS starts it, not the job.
//
// What it can't close, because a feature needs it:
//   - `open` can open anything, not only T3 Code: macOS has no rule for what it is given.
//   - osascript can run any AppleScript. In here it can't reach other apps, the network or files either.
//   - Other macOS services stay reachable, except the ones listed below: which ones a dialog or a
//     notification needs differs between macOS versions, and a missing one would silently lose the question.
//   - SIGTERM can go to any process of the user, not only to T3 Code.
import path from "node:path";
import fs from "./fs.mjs";
import { lookAgainFile } from "./look-again.mjs";

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
// The programs the job starts (macos.mjs, restart.mjs), besides the one that runs the tool.
export const PROGRAMS = {
  plutil: "/usr/bin/plutil",
  osascript: "/usr/bin/osascript",
  open: "/usr/bin/open",
  lsappinfo: "/usr/bin/lsappinfo",
  ioreg: "/usr/sbin/ioreg",
  ps: "/bin/ps",
};

// In the job's environment: "on"; "off: <why>", as install found; or "failed": the last start in the sandbox never
// got as far as the tool (see launchCommand).
export const SANDBOX_ENV = "T3CODE_EXTRAS_SANDBOX";
export const isSandboxed = (env = process.env) => env[SANDBOX_ENV] === "on";

// The real path of something that may not exist (yet): of the part that does, plus the rest.
export function realPath(file) {
  const full = path.resolve(file);
  try {
    return fs.realpathSync.native(full);
  } catch {
    const parent = path.dirname(full);
    return parent === full ? full : path.join(realPath(parent), path.basename(full));
  }
}

// runtime    the program that runs the tool
// tool       the files the tool consists of
// home       ~/.t3code-extras
// appDirs    where T3 Code Nightly is looked for
// apps       the T3 Code apps found now (they may be links to somewhere else)
// databases  T3 Code's state databases
// marker     see launchCommand; the job can remove it, but not make it
// Returns { profile, params: { NAME: path } }.
export function sandboxProfile({ runtime, tool, home, appDirs, apps, databases, marker }) {
  const params = {};
  const names = (prefix, files) =>
    [...new Set(files.map(realPath))].map((file, i) => {
      params[`${prefix}_${i}`] = file;
      return `(param "${prefix}_${i}")`;
    });
  const each = (list, rule) => list.map(rule).join(" ");
  const [homeParam] = names("EXTRAS_HOME", [home]);
  const [stateParam] = names("STATE", [path.join(home, "apps")]);
  const [configParam] = names("CONFIG", [path.join(home, "config.json")]);

  const dirs = names("APP_DIR", appDirs);
  const found = names("APP", apps);
  const program = realPath(runtime);
  // T3 Code Nightly in the folders it is looked for: also one that is installed after this was written.
  const inApps = (rest) =>
    [
      ...dirs.map((dir) => `(require-all (subpath ${dir}) (regex #"/T3 Code[^/]*Nightly[^/]*\\.app${rest}"))`),
      ...found.map((app) => `(require-all (subpath ${app}) (regex #"\\.app${rest}"))`),
    ].join("\n  ");
  // What that program loads: the rest of its app, or for Node.js its folder and Homebrew's libraries.
  const bundle = program.match(/^(.*\.app)\/Contents\/MacOS\/[^/]+$/)?.[1];
  const loads = names(
    "RUNTIME_DIR",
    bundle ? [bundle] : [path.dirname(path.dirname(program)), "/opt/homebrew", "/usr/local"],
  );
  const [runtimeParam] = names("RUNTIME", [program]);
  const [markerParam] = names("MARKER", [marker]);
  const toolFiles = names("TOOL", tool);
  const data = names(
    "DATABASE",
    databases.flatMap((file) => [realPath(file), `${realPath(file)}-wal`, `${realPath(file)}-shm`]),
  );
  const profile = `(version 1)
(deny default)
; Where things are and how big, not what is in them: resolving a path needs that for every folder on the way.
(allow file-read-metadata)
(allow file-read* (literal "/") (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/usr/bin") (subpath "/usr/sbin") (subpath "/bin") (subpath "/sbin") (subpath "/Library/Apple") (subpath "/private/var/db/timezone") (literal "/private/etc/localtime"))
(allow file-read* file-write-data file-ioctl (literal "/dev/null") (literal "/dev/zero") (literal "/dev/random") (literal "/dev/urandom") (literal "/dev/dtracehelper") (literal "/dev/tty") (subpath "/dev/fd"))
; The tool, its settings and the job's own state (and that alone can be written).
(allow file-read* (literal ${homeParam}) ${each(toolFiles, (f) => `(subpath ${f})`)} (literal ${configParam}))
(allow file-read* file-write* (subpath ${stateParam}))
(allow file-write-unlink (literal ${markerParam}))
; What T3 Code's threads are doing, read only.
(allow file-read* ${each(data, (f) => `(literal ${f})`)})
; T3 Code: read all of it, replace the two files that are patched (with their temporary names).
(allow file-read* ${each(dirs, (d) => `(literal ${d})`)}
  ${inApps("(/|$)")})
(allow file-write*
  ${inApps("/Contents/Resources/(app\\.asar|\\.app\\.asar\\.t3code-extras-[^/]+|\\.t3code-extras-probe-[0-9]+)$")}
  ${inApps("/Contents/(Info\\.plist|\\.Info\\.plist\\.t3code-extras-[^/]+)$")})
; The self-tests' throw-away folders, and their stand-ins for git and gh (looked at, and limited like the job if run).
(allow file-read* file-write* (regex #"^/private/(var/folders/[^/]+/[^/]+/T|tmp)/t3code-extras-([a-z-]+-)?selftest-"))
(allow process-exec* (regex #"^/private/(var/folders/[^/]+/[^/]+/T|tmp)/t3code-extras-([a-z-]+-)?selftest-[^/]+/bin/(git|gh)$"))
; Programs: these, by full path. ps belongs to root, and macOS refuses to start such a program in a sandbox.
(allow process-fork)
(allow process-exec* (literal ${runtimeParam}) ${each(
    Object.values(PROGRAMS).filter((p) => p !== PROGRAMS.ps),
    (p) => `(literal "${p}")`,
  )})
(allow process-exec* (with no-sandbox) (literal "${PROGRAMS.ps}"))
(allow file-read* file-map-executable ${each(loads, (d) => `(subpath ${d})`)})
(allow file-map-executable (subpath "/System") (subpath "/usr/lib") (subpath "/usr/bin") (subpath "/usr/sbin") (subpath "/Library/Apple"))
; Quit T3 Code, and see whether a process is still there. Nothing can be killed.
(allow signal (target self))
(allow signal (signal-number 0) (signal-number SIGTERM))
(allow lsopen)
(allow process-info* process-codesigning-status* sysctl-read iokit-get-properties iokit-open user-preference-read)
(allow ipc-posix-shm* ipc-posix-sem* mach-register mach-task-name dynamic-code-generation)
; macOS services, but not the ones that hold passwords, fetch from the network for others, search files or
; know the clipboard.
(allow mach-lookup)
(deny mach-lookup
  (global-name-regex #"^com\\.apple\\.(securityd|secd|SecurityServer|security\\.(octagon|ckks|sos|cloudkeychain|keychain)|nsurlsessiond|nsurlstoraged|dnssd|networkserviceproxy|pasteboard|metadata\\.mds|CoreAuthentication|accountsd|WebKit)"))
`;
  return { profile, params };
}

// The command that runs `command` in the sandbox: sandbox-exec, which becomes `command` (the same process).
export const sandboxed = ({ profile, params }, command) => [
  SANDBOX_EXEC,
  ...Object.entries(params).flatMap(([name, value]) => ["-D", `${name}=${value}`]),
  "-p",
  profile,
  "--",
  ...command,
];

// What launchd starts. A program of an app that dies while it starts makes macOS show "T3 Code cannot be opened
// because of a problem". If a T3 Code or macOS update ever needs something the profile refuses, that would come up
// again and again. So before each start the shell makes a marker, which the tool removes as the first thing it does.
// When it is still there the next time, that start failed, and the tool runs without the sandbox from then on
// (startedByLaunchd says so, once).
//
// The shell also spaces the runs while something waits (see look-again.mjs). launchd starts the job again half a
// minute after its last start (ThrottleInterval) while that file is there, and forgets changes that come while the job
// runs, the shell included. So the shell waits the rest of the two minutes and looks for changes itself: an app
// moved into place, a file in it or the settings replaced, all have a newer change time than the file. (Their
// modification times may be old: an update keeps them.) It counts and doesn't look at the clock, which can be set back.
//
// It then removes the file and writes "started" into a new one for the run that starts: a run that dies is tried
// again once. When that one dies too, the file is gone, and the next change or the hourly run is next.
//
// `exec` keeps it one process from launchd to T3 Code's program, so macOS's App Management permission is
// still decided by T3 Code's own signature. Everything variable is an argument, nothing is pasted into the script.
const START = `marker=$1; again=$2; program=$3; shift 3
changed() {
  for file; do
    [ "$file" = -- ] && return 1
    [ "$(/usr/bin/find "$file" -maxdepth 0 -newercm "$again" 2>/dev/null)" ] && return 0
  done
}
left=; [ -e "$again" ] && read -r left <"$again"
n=9; [ "$left" = later ] || n=0
while [ $n -gt 0 ] && ! changed "$@"; do /bin/sleep 10; n=$((n - 1)); done
/bin/rm -f "$again"
while [ "$1" != -- ]; do shift; done; shift
[ -x "$program" ] || /bin/sleep 5 # T3 Code is just being replaced
[ -x "$program" ] || exit 0
[ "$left" = started ] || echo started >"$again"
[ "$marker" ] || exec "$@"
if [ -e "$marker" ]; then
  while [ "$1" != -- ]; do shift; done; shift
  ${SANDBOX_ENV}=failed exec "$@"
fi
true >"$marker" || { echo "t3code-extras: cannot write $marker; not started"; exit 1; }
${SANDBOX_ENV}=on exec "$@"`;
// spec: the sandbox (see sandboxProfile), or null to run without it. watched: see launch-agent.mjs.
export const launchCommand = ({ spec, home, watched, command }) => [
  "/bin/sh",
  "-c",
  START,
  "t3code-extras",
  spec ? markerFile(home) : "",
  lookAgainFile(home),
  command[0],
  ...watched,
  "--",
  ...(spec ? sandboxed(spec, command) : command),
];

// ---- a start that failed
export const markerFile = (home) => path.join(home, "sandbox-starting");
const failureFile = (home) => path.join(home, "sandbox-failed.json");
// After this many failed starts only a new install tries the sandbox again.
const MAX_FAILURES = 2;

export function readFailure(home) {
  if (!fs.existsSync(markerFile(home))) return null;
  try {
    return JSON.parse(fs.readFileSync(failureFile(home), "utf8"));
  } catch {
    return { failures: 1, at: null };
  }
}

export function forgetFailures(home) {
  for (const file of [markerFile(home), failureFile(home)]) fs.rmSync(file, { force: true });
}

// The first thing the job does. In the sandbox: it started, so the marker goes. After a failed start: notes and
// tells it once. A start can also fail because T3 Code was just being replaced, so after its next update the
// sandbox gets one more try. Returns true when that is due: the next run should come soon.
export function startedByLaunchd(home, { log, notify, runtime = process.execPath, env = process.env }) {
  if (isSandboxed(env)) fs.rmSync(markerFile(home), { force: true });
  if (env[SANDBOX_ENV] !== "failed") return false;
  const { ino, mtimeMs } = fs.statSync(runtime);
  const program = `${ino}:${mtimeMs}`;
  let note = null;
  try {
    note = JSON.parse(fs.readFileSync(failureFile(home), "utf8"));
  } catch {
    // the first failure
  }
  const noted = fs.statSync(markerFile(home)).size > 0;
  if (noted) {
    if (note && note.failures < MAX_FAILURES && note.program !== program) {
      fs.rmSync(markerFile(home), { force: true });
      log("T3 Code was updated: the background job tries its sandbox again on the next run");
      return true;
    }
    return false;
  }
  const failures = (note?.failures ?? 0) + 1;
  fs.writeFileSync(failureFile(home), JSON.stringify({ failures, program, at: new Date().toISOString() }));
  fs.writeFileSync(markerFile(home), "failed\n");
  log("the background job could not start in its sandbox; it goes on without it (install again to retry)");
  notify("The background job could not start in its sandbox and now runs without it. The extras keep working.");
  return false;
}

// ---- something the sandbox blocked
const refused = (error) => ["EPERM", "EACCES"].includes(error?.code);
const reported = new Set();

// Says in the log (once per run) what the sandbox kept the job from doing. Nothing outside the sandbox.
export function reportBlocked(what, error, { env = process.env, print = console.error } = {}) {
  if (!isSandboxed(env) || !refused(error) || reported.has(what)) return;
  reported.add(what);
  print(`[${new Date().toISOString()}] blocked by the background job's sandbox: ${what} (${error.code})`);
}

const DOING = {
  open: "opening",
  copyfile: "copying",
  rename: "renaming",
  unlink: "deleting",
  mkdir: "making the folder",
};
// An error's message, in plain words when the sandbox may be behind it.
export function plainMessage(error, env = process.env) {
  if (!isSandboxed(env) || !refused(error) || !error.path) return error.message;
  const inApp = /\.app\/Contents\//.test(error.dest ?? error.path);
  return `${DOING[error.syscall] ?? error.syscall} ${error.path} was blocked by the background job's sandbox${inApp ? " or by System Settings > Privacy & Security > App Management" : ""} (${error.code})`;
}
