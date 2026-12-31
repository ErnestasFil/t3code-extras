// The job under launchd itself: the real job file and the real shell, with a job of its own, a shorter throttle,
// shorter pauses, and a script in place of the tool.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { plistXml } from "../../src/launch-agent.mjs";
import { lookAgainFile } from "../../src/look-again.mjs";
import { launchCommand } from "../../src/sandbox.mjs";
import { tempDir } from "../helpers/fake-app.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const gui = `gui/${process.getuid()}`;
const noLaunchd = spawnSync("/bin/launchctl", ["print", gui], { stdio: "ignore" }).status !== 0;
const label = `dev.t3code-extras.test-look-again-${process.pid}`;
const bootOut = () => spawnSync("/bin/launchctl", ["bootout", `${gui}/${label}`], { stdio: "ignore" });
const interrupted = () => process.exit(1); // which runs bootOut
process.on("exit", bootOut);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, interrupted);
after(() => {
  bootOut();
  assert.notEqual(spawnSync("/bin/launchctl", ["print", `${gui}/${label}`]).status, 0, "no job is left behind");
});

test(
  "launchd: starts on every replaced bundle, keeps starting only while something waits",
  { skip: noLaunchd && "no launchd session for this user", timeout: 90_000 },
  async () => {
    const dir = fs.realpathSync(tempDir());
    const home = path.join(dir, "home");
    fs.mkdirSync(path.join(home, "apps"), { recursive: true });
    const app = path.join(dir, "X.app");
    const asar = (bundle) => path.join(bundle, "Contents/Resources/app.asar");
    const makeApp = (bundle) => {
      fs.mkdirSync(path.dirname(asar(bundle)), { recursive: true });
      fs.writeFileSync(asar(bundle), "x");
    };
    makeApp(app);
    const log = path.join(dir, "runs");
    const outcome = path.join(dir, "outcome");
    const script = path.join(dir, "tool.sh");
    const again = lookAgainFile(home);
    // Ends like a run does: "later", "none", or "dies". Should this test be killed, the job removes itself.
    fs.writeFileSync(
      script,
      `echo run >>'${log}'
kill -0 ${process.pid} || /bin/launchctl bootout ${gui}/${label}
case "$(cat '${outcome}')" in
  later) echo later >'${again}' ;;
  none) rm -f '${again}' ;;
esac
`,
    );
    const runs = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").length - 1 : 0);
    const until = async (count, what) => {
      for (let i = 0; i < 100 && runs() < count; i++) await sleep(100);
      assert.ok(runs() >= count, `${what}: ${runs()} runs, not ${count}`);
    };
    // Waits until no run came for two seconds, and returns how many there were.
    const quiet = async (what) => {
      for (let i = 0; i < 8; i++) {
        const seen = runs();
        await sleep(2000);
        if (runs() === seen) return seen;
      }
      assert.fail(`${what}: it keeps starting`);
    };
    const xml = plistXml({
      command: launchCommand({ spec: null, home, watched: [app], command: ["/bin/sh", script] }).map((arg) =>
        arg.replace("n=9;", "n=2;").replace("/bin/sleep 10;", "/bin/sleep 0.5;"),
      ),
      watchPaths: [asar(app)],
      againFile: again,
      logFile: path.join(dir, "log"),
      label,
      throttle: 1,
    });
    const plist = path.join(dir, "job.plist");
    fs.writeFileSync(plist, xml);
    fs.writeFileSync(outcome, "none");
    const loaded = spawnSync("/bin/launchctl", ["bootstrap", gui, plist], { encoding: "utf8" });
    assert.equal(loaded.status, 0, loaded.stderr);
    await until(1, "at login");
    let seen = await quiet("nothing waits");

    for (let i = 1; i <= 3; i++) {
      makeApp(path.join(dir, `new${i}.app`));
      fs.renameSync(app, path.join(dir, `old${i}.app`));
      fs.renameSync(path.join(dir, `new${i}.app`), app);
      await until(seen + 1, `replacement ${i}`);
      seen = await quiet(`replacement ${i}`);
    }

    fs.writeFileSync(outcome, "later");
    fs.writeFileSync(asar(app), "y");
    await until(seen + 4, "something waits");
    fs.writeFileSync(outcome, "none");
    seen = await quiet("nothing waits any more");

    fs.writeFileSync(outcome, "dies");
    fs.writeFileSync(asar(app), "z");
    await until(seen + 2, "a run that dies is tried again");
    await quiet("a run that always dies");
  },
);
