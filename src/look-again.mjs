// The background job starts when something happens (see launch-agent.mjs). A run that leaves something for later,
// such as a restart that has to wait, leaves this file behind: while it is there, launchd starts the job again.
//
//   not there    nothing waits
//   "later"      look again in two minutes, or as soon as T3 Code or a setting changes
//   "soon"       look again as soon as launchd starts the job (half a minute after its last start)
//   "started"    a run is going on, or it never got to its end (see START in sandbox.mjs)
//
// It can't keep the job going by itself: every start removes it first, and only a run that got to its end, or the
// first one after such a run, makes it again. In apps/, because the job's sandbox lets it write nowhere else.
import path from "node:path";
import fs from "./fs.mjs";

export const lookAgainFile = (home) => path.join(home, "apps", "look-again");

// when: "soon", "later", or null when nothing waits.
export function setLookAgain(home, when) {
  const file = lookAgainFile(home);
  if (!when) return fs.rmSync(file, { force: true });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${when}\n`);
}

// Does something wait right now? (For `status`.) The job's shell can remove the file at any moment.
export function isWaiting(home) {
  try {
    return fs.readFileSync(lookAgainFile(home), "utf8") !== "started\n";
  } catch {
    return false;
  }
}

// When the job has to look at an app again. `status`: apply's, or "error" when it threw (another run holds the
// lock, the archive kept changing, half of the app was there, …). `restart`: what afterApply did. `changed`: the
// app isn't the one this run dealt with; launchd forgets a change that comes while the job runs.
export function nextLook({ status, restart = "none", changed = false }) {
  if (status === "disabled") return null;
  // Never "soon" after a failure: what keeps failing isn't tried every half a minute.
  if (["error", "failed", "failed-before"].includes(status)) return changed || status === "error" ? "later" : null;
  if (changed) return "soon";
  return restart === "wait" || restart === "later" ? "later" : null;
}
