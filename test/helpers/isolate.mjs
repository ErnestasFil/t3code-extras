// Points every outside effect of the tool at temp folders: its home, app search folders, the
// LaunchAgents folder and launchctl (a fake, see fake-launchctl.sh). Call it in beforeEach.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "./fake-app.mjs";

export function isolate() {
  const launchd = tempDir();
  Object.assign(process.env, {
    T3CODE_EXTRAS_HOME: tempDir(),
    T3CODE_EXTRAS_APP_DIRS: tempDir(),
    T3CODE_EXTRAS_LAUNCH_AGENTS_DIR: launchd,
    T3CODE_EXTRAS_LAUNCHCTL: fileURLToPath(new URL("./fake-launchctl.sh", import.meta.url)),
    FAKE_LAUNCHCTL_STATE: path.join(launchd, "loaded"),
    FAKE_LAUNCHCTL_MODE: "",
    T3CODE_EXTRAS_NO_NOTIFY: "1",
  });
}
