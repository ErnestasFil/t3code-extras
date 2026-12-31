// A small app without a window, for tests that open one for real. Like T3 Code it has a main process that
// quits on SIGTERM and a "server" as its child. Each start tells in a file of its own what it may do: reads
// `secret`, asks `url`, and shows the variables that T3 Code must not be started with. It ends after 40 seconds.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const LSREGISTER =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

export function createHarmlessApp(dir, { secret, url }) {
  const bundle = path.join(dir, "Harmless Test.app");
  const script = path.join(bundle, "Contents/MacOS/harmless");
  const server = path.join(bundle, "Contents/Resources/apps/server/dist/bin.mjs");
  for (const file of [script, server]) fs.mkdirSync(path.dirname(file), { recursive: true });
  const plist = path.join(bundle, "Contents/Info.plist");
  execFileSync("/usr/bin/plutil", ["-create", "xml1", plist]);
  for (const [key, type, value] of [
    ["CFBundleIdentifier", "-string", `dev.t3code-extras.test-${process.pid}`],
    ["CFBundleExecutable", "-string", "harmless"],
    ["CFBundlePackageType", "-string", "APPL"],
    ["LSUIElement", "-bool", "YES"],
    ["LSBackgroundOnly", "-bool", "YES"],
  ])
    execFileSync("/usr/bin/plutil", ["-insert", key, type, value, plist]);
  fs.writeFileSync(server, "sleep 40\n:\n");
  fs.writeFileSync(
    script,
    `#!/bin/sh
out='${dir}'/started-$$
{ cat '${secret}'; echo; /usr/bin/curl -s -m 5 '${url}'; echo; echo "[$T3CODE_EXTRAS_SANDBOX$ELECTRON_RUN_AS_NODE]"; } >"$out.part" 2>&1
mv "$out.part" "$out"
/bin/sh '${server}' & child=$!
trap 'kill $child; exit 0' TERM
wait
`,
    { mode: 0o755 },
  );

  const seen = new Set();
  return {
    // As `ps` shows its main process.
    app: { path: bundle, executable: `/bin/sh ${script}` },
    // The next start that wasn't returned yet: { pid, lines }, or null after ten seconds.
    async nextStart() {
      for (let i = 0; i < 100; i++) {
        const name = fs.readdirSync(dir).find((file) => /^started-\d+$/.test(file) && !seen.has(file));
        if (name) {
          seen.add(name);
          const lines = fs.readFileSync(path.join(dir, name), "utf8").trim().split("\n");
          return { pid: Number(name.slice("started-".length)), lines };
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return null;
    },
    // Ends it, and lets macOS forget the app.
    end(pid) {
      try {
        if (pid) process.kill(pid, "SIGTERM");
      } catch {
        // it has ended already
      }
      spawnSync(LSREGISTER, ["-u", bundle]);
    },
  };
}
