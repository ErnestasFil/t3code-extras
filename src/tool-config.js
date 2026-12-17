// The tool's own settings, kept in ~/.t3code-extras/config.json: the ones the launch agent needs.
// The agent runs outside T3 Code, so it can't read T3's localStorage, where the feature switches live.
//
//   autoRestart  restart T3 Code by itself after the extras were applied (default off)
//
// Read by the CLI (apply --auto), and read and written by T3 Code's main process for the switch in
// Settings (see src/features/update-notice/service.js). This function is also injected there with
// Function.prototype.toString, so it must be self-contained: Node's fs and the file come in as
// arguments.
export function createToolConfig(fs, file) {
  const DEFAULTS = { autoRestart: false };

  // Only known keys with the right type are kept; anything else (a damaged or edited file, an
  // unknown key, a wrong type) falls back to the default, so a bad file can never turn a setting on.
  function clean(value) {
    const out = { ...DEFAULTS };
    if (value && typeof value === "object" && !Array.isArray(value))
      for (const key of Object.keys(DEFAULTS))
        if (Object.hasOwn(value, key) && typeof value[key] === typeof DEFAULTS[key]) out[key] = value[key];
    return out;
  }

  function read() {
    try {
      return clean(JSON.parse(fs.readFileSync(file, "utf8")));
    } catch {
      return { ...DEFAULTS }; // no file yet, or not JSON
    }
  }

  // Applies `changes` (only known keys of the right type; throws otherwise) and returns the result.
  function write(changes) {
    if (!changes || typeof changes !== "object" || Array.isArray(changes))
      throw new Error("settings must be an object");
    for (const [key, value] of Object.entries(changes))
      // hasOwn, not `in`: keys like __proto__ or toString must not pass.
      if (!Object.hasOwn(DEFAULTS, key) || typeof value !== typeof DEFAULTS[key])
        throw new Error(`invalid setting: ${key}`);
    const next = { ...read(), ...changes };
    const dir = file.slice(0, file.lastIndexOf("/"));
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
    fs.renameSync(tmp, file); // never a half-written file
    return next;
  }

  return { read, write, DEFAULTS };
}
