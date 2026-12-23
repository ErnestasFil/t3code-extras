// The tool's own settings, kept in ~/.t3code-extras/config.json: the ones the launch agent needs.
// The agent runs outside T3 Code, so it can't read T3's localStorage, where the feature switches live.
//
//   restartMode          how T3 Code is restarted after the extras were applied:
//                        "auto" (by itself), "ask" (a dialog: Restart now / Later) or "never"
//   restartIdleMinutes   auto: how long you must be away before it restarts (3, 5, 10 or 30)
//   restartWindow        auto: when it may restart: "any", "outside-working-hours" or "custom"
//   restartWindowFrom    custom window, local time "HH:MM" (a window may cross midnight)
//   restartWindowTo
//   restartWorkingHours  outside-working-hours: a copy of Review reminders' working hours
//                        ({ timeZone, workingHours } in Worky's format), or null for the default
//   restartGiveUpHours   auto: how long it keeps trying before it gives up and asks (1, 4 or 24)
//   autoInstall          whether a newer t3code-extras release is installed without a click (off by
//                        default; see src/features/update-notice/service.js)
//   autoRestart          the old on/off switch, kept in step (restartMode === "auto") for older
//                        versions; a file without restartMode gets it from here (on: "auto", off:
//                        "never"), so nothing changes for anyone who never touches the new options
//
// Read by the CLI (apply --auto), and read and written by T3 Code's main process for the options in
// Settings (see src/features/update-notice/service.js). This function is also injected there with
// Function.prototype.toString, so it must be self-contained: Node's fs and the file come in as
// arguments.
export function createToolConfig(fs, file) {
  const DEFAULTS = {
    autoInstall: false,
    autoRestart: false,
    restartMode: "never",
    restartIdleMinutes: 3,
    restartWindow: "any",
    restartWindowFrom: "18:00",
    restartWindowTo: "08:00",
    restartWorkingHours: null,
    restartGiveUpHours: 1,
  };
  const CHOICES = {
    restartMode: ["auto", "ask", "never"],
    restartIdleMinutes: [3, 5, 10, 30],
    restartWindow: ["any", "outside-working-hours", "custom"],
    restartGiveUpHours: [1, 4, 24],
  };
  const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
  const WEEK = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

  const isHours = (value) =>
    value === null ||
    (Boolean(value) &&
      typeof value === "object" &&
      typeof value.timeZone === "string" &&
      value.timeZone.length <= 100 &&
      Boolean(value.workingHours) &&
      typeof value.workingHours === "object" &&
      WEEK.every((day) => typeof value.workingHours[day] === "string" && value.workingHours[day].length <= 200));

  function valid(key, value) {
    if (!Object.hasOwn(DEFAULTS, key)) return false;
    if (Object.hasOwn(CHOICES, key)) return CHOICES[key].includes(value);
    if (key === "restartWindowFrom" || key === "restartWindowTo") return typeof value === "string" && CLOCK.test(value);
    if (key === "restartWorkingHours") return isHours(value);
    return typeof value === typeof DEFAULTS[key];
  }

  const copyHours = (value) =>
    value && {
      timeZone: value.timeZone,
      workingHours: Object.fromEntries(WEEK.map((d) => [d, value.workingHours[d]])),
    };

  // Only known keys with a valid value are kept; anything else (a damaged or edited file, an
  // unknown key, a wrong type) falls back to the default, so a bad file can never turn a setting on.
  function clean(value) {
    const out = { ...DEFAULTS };
    const given = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    for (const key of Object.keys(DEFAULTS))
      if (Object.hasOwn(given, key) && valid(key, given[key]))
        out[key] = key === "restartWorkingHours" ? copyHours(given[key]) : given[key];
    // A file written before the mode existed: the switch decides.
    if (!(Object.hasOwn(given, "restartMode") && valid("restartMode", given.restartMode)))
      out.restartMode = out.autoRestart ? "auto" : "never";
    out.autoRestart = out.restartMode === "auto";
    return out;
  }

  // The file as written, or {} (no file, not JSON, not an object).
  function rawFile() {
    try {
      const value = JSON.parse(fs.readFileSync(file, "utf8"));
      return value && typeof value === "object" && !Array.isArray(value) ? value : {};
    } catch {
      return {};
    }
  }

  function read() {
    try {
      return clean(JSON.parse(fs.readFileSync(file, "utf8")));
    } catch {
      return clean({}); // no file yet, or not JSON
    }
  }

  // Applies `changes` (only known keys with a valid value; throws otherwise) and returns the result.
  function write(changes) {
    if (!changes || typeof changes !== "object" || Array.isArray(changes))
      throw new Error("settings must be an object");
    for (const [key, value] of Object.entries(changes))
      // hasOwn, not `in`: keys like __proto__ or toString must not pass.
      if (!valid(key, value)) throw new Error(`invalid setting: ${key}`);
    const next = { ...read(), ...changes };
    // The old switch alone (an older extras settings page): on is "auto", off is "never".
    if (Object.hasOwn(changes, "autoRestart") && !Object.hasOwn(changes, "restartMode"))
      next.restartMode = changes.autoRestart ? "auto" : "never";
    const saved = clean(next);
    // Keys this version doesn't know (written by a newer one) stay in the file, untouched; they are
    // never read here. (An older version's own write keeps only the keys it knows: see
    // docs/features/labs-settings.md.)
    const kept = {};
    for (const [key, value] of Object.entries(rawFile()))
      if (!Object.hasOwn(DEFAULTS, key) && !["__proto__", "constructor", "prototype"].includes(key)) kept[key] = value;
    const dir = file.slice(0, file.lastIndexOf("/"));
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ ...kept, ...saved }, null, 2)}\n`);
    fs.renameSync(tmp, file); // never a half-written file
    return saved;
  }

  return { read, write, DEFAULTS, CHOICES };
}
