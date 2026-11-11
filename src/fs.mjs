// The file system module to use everywhere in the tool.
//
// The launch agent can run this tool with T3 Code's own Electron binary (ELECTRON_RUN_AS_NODE=1),
// so no separate Node.js install is needed. Electron's `fs` treats `.asar` files as folders even in
// that mode, which would make raw archive reads and writes go wrong. Electron ships the plain
// version as `original-fs`; under Node, `node:fs` already is the plain version.
import { createRequire } from "node:module";
import nodeFs from "node:fs";

const require = createRequire(import.meta.url);

export default process.versions.electron ? require("original-fs") : nodeFs;
