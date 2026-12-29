// The saved quick actions and the projects they belong to, shared by the thread panel (client.js)
// and Settings > T3 Code Extras (settings/client.js). Injected with Function.prototype.toString, so
// it must stay self-contained.
//
// Saved in localStorage under STORAGE_KEY: { actions: [{ id, label, prompt, projects?, except? }] },
// or nothing while the defaults are used. An action without `projects` is for all projects: that is
// what every list saved before actions had projects holds, so those need no migration. `projects`,
// [{ key, name }], limits it to those projects. `except`, the same kind of list, is only on actions for
// all projects: those they are hidden in. Older builds ignore both fields and still read the list.
//
// A project's key is its repository ("repo:github.com/owner/name"), so worktree projects and several
// T3 projects of one repository count as one, as in Review reminders. A project without a git remote
// is its T3 project ("project:<environment>:<id>"). `name` is what the project was called when the
// action was saved, so its actions can still be listed once T3 no longer has the project.
//
// A change is announced to the other patched chunks with a window event and reaches other windows
// through the "storage" event.
export function createQuickActionsStore() {
  const STORAGE_KEY = "t3code-extras:quick-actions:v1";
  const CHANGE_EVENT = "t3code-extras:quick-actions:changed";
  const DEFAULT_ACTIONS = [
    {
      id: "implement",
      label: "Implement",
      prompt:
        "Read the task and anything linked to it (issue, comments, earlier messages in this thread). Make a plan, then implement it the way the rest of this codebase is written: same structure, naming and style, using the project's own scripts and tools. Keep the change focused on this task. Run the relevant checks before you finish, then summarize what you changed and anything left open.",
    },
    {
      id: "review",
      label: "Review",
      prompt:
        "Review the changes on this branch like a careful senior reviewer: correctness, edge cases, security, tests, and whether it fits how the rest of the codebase is written. Do not change any files. List your findings by severity, each with the file and line and a suggested fix.",
    },
    {
      id: "open-pr",
      label: "Open PR",
      prompt:
        "Commit the changes that belong to this task with a clear message in this repository's commit style, push the branch, and open a pull request that follows the repository's PR template. Leave out unrelated files. Reply with the PR link.",
    },
    {
      id: "address-comments",
      label: "Address PR comments",
      prompt:
        "Read the open review comments on this branch's pull request. Fix the ones that are right, then reply to each comment saying what changed, or why it was not changed. Commit and push, and reply here with a short summary.",
    },
  ];

  // ---------------------------------------------------------------- the saved list
  const cleanProjects = (value) =>
    value
      .filter((p) => p && typeof p.key === "string" && p.key !== "")
      .map((p) => ({ key: p.key, name: typeof p.name === "string" && p.name ? p.name : p.key.replace(/^\w+:/, "") }));
  const isAction = (a) => a && typeof a.id === "string" && typeof a.label === "string" && typeof a.prompt === "string";
  function cleanAction({ id, label, prompt, projects, except }) {
    // A list with no usable project stays a project's action: it must not appear everywhere.
    if (Array.isArray(projects)) return { id, label, prompt, projects: cleanProjects(projects) };
    const hiddenIn = Array.isArray(except) ? cleanProjects(except) : [];
    return { id, label, prompt, ...(hiddenIn.length ? { except: hiddenIn } : {}) };
  }

  let cached; // the saved list, null for the defaults, undefined when not read yet
  let unsaved = false; // the last write failed: this window's list is the newest
  const listeners = new Set();

  function read() {
    if (cached === undefined) {
      let saved = null;
      try {
        saved = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? "null");
      } catch {
        // unreadable: show the defaults
      }
      cached = Array.isArray(saved?.actions) ? saved.actions.filter(isAction).map(cleanAction) : null;
    }
    return cached;
  }

  function changed() {
    if (!unsaved) cached = undefined;
    for (const listener of [...listeners]) listener();
  }
  globalThis.window?.addEventListener?.(CHANGE_EVENT, changed);
  globalThis.window?.addEventListener?.("storage", (event) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    unsaved = false;
    changed();
  });

  function write(next) {
    cached = next;
    try {
      if (next === null) globalThis.localStorage?.removeItem(STORAGE_KEY);
      else globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify({ actions: next }));
      unsaved = false;
    } catch (error) {
      unsaved = true;
      console.warn("[t3code-extras quick actions] could not save the actions", error);
    }
    const win = globalThis.window;
    if (typeof win?.dispatchEvent === "function" && typeof globalThis.Event === "function")
      win.dispatchEvent(new globalThis.Event(CHANGE_EVENT));
    else changed();
  }

  const actions = () => read() ?? DEFAULT_ACTIONS;
  // For a change: what is saved now, which another window may have changed a moment ago.
  const latest = () => {
    if (!unsaved) cached = undefined;
    return [...actions()];
  };
  const defaultOf = (id) => DEFAULT_ACTIONS.find((a) => a.id === id);
  const isGlobal = (action) => !Array.isArray(action.projects);

  // Exceptions are changed, never replaced: { add: [{ key, name }], remove: [key] } on top of what is
  // saved now, so that an exception made in another window in the meantime isn't lost.
  function changedExcept(except = [], { add = [], remove = [] } = {}) {
    const left = except.filter((p) => !remove.includes(p.key));
    return [...left, ...add.filter((p) => !left.some((other) => other.key === p.key))];
  }

  // Adds the action, or replaces the one with the same id. `exceptChanges`: see changedExcept.
  function saveAction({ id, label, prompt, projects, exceptChanges }) {
    const list = latest();
    const index = list.findIndex((a) => a.id === id);
    const except = changedExcept(list[index]?.except, exceptChanges);
    const action = cleanAction({ id, label: label.trim() || "Untitled", prompt, projects, except });
    if (index < 0) list.push(action);
    else list[index] = action;
    write(list);
  }

  // The defaults as they are need no saved list.
  const writeUnlessDefault = (list) => write(JSON.stringify(list) === JSON.stringify(DEFAULT_ACTIONS) ? null : list);

  // Moves an action to the place of `targetId`, which makes way for it, like the thread panel's own
  // sections. Both must be for all projects, or have a project in common. The saved list has one order for
  // all projects, so between the two of them only what has to move does: an action in between is passed
  // when it shows together with one that is passed (their order would change otherwise), and stays where
  // it is when it doesn't, as other projects' actions do.
  function moveAction(id, targetId, entries) {
    const list = latest();
    const from = list.findIndex((a) => a.id === id);
    const to = list.findIndex((a) => a.id === targetId);
    if (from < 0 || to < 0 || from === to) return;
    const start = Math.min(from, to);
    const part = list.slice(start, Math.max(from, to) + 1);
    const keys = new Map(part.map((a) => [a, isGlobal(a) ? ["all"] : projectsOf(a, entries).map((p) => p.key)]));
    const together = (a, b) => keys.get(a).some((key) => keys.get(b).includes(key));
    if (!together(list[from], list[to])) return;
    // From the target back to the action; upwards is the same, mirrored.
    if (from < to) part.reverse();
    const [target, ...between] = part.slice(0, -1);
    const passed = [target];
    const staying = [];
    for (const a of between) (passed.some((b) => together(a, b)) ? passed : staying).push(a);
    const moved = [...staying, list[from], ...passed];
    list.splice(start, moved.length, ...(from < to ? moved.reverse() : moved));
    writeUnlessDefault(list);
  }

  const removeAction = (id) => write(latest().filter((a) => a.id !== id));

  // Hides an all-projects action in one project (an entry of projectEntries), or shows it there again.
  function setHidden(id, entry, hidden) {
    const remove = [...entry.keys];
    const add = hidden ? [{ key: entry.key, name: entry.name }] : [];
    const list = latest().map((action) =>
      action.id === id && isGlobal(action)
        ? cleanAction({ ...action, except: changedExcept(action.except, { add, remove }) })
        : action,
    );
    writeUnlessDefault(list);
  }

  // The all-projects actions become the defaults; those of projects stay as they are. A default
  // moved to a project comes back for all projects, so the project's one gets an id of its own.
  function restoreDefaults() {
    const own = latest().filter((a) => !isGlobal(a));
    const taken = new Set([...DEFAULT_ACTIONS, ...own].map((a) => a.id));
    const kept = own.map((action) => {
      if (!defaultOf(action.id)) return action;
      let n = 1;
      while (taken.has(`${action.id}-${n}`)) n++;
      taken.add(`${action.id}-${n}`);
      return { ...action, id: `${action.id}-${n}` };
    });
    write(kept.length ? [...DEFAULT_ACTIONS, ...kept] : null);
  }

  // Would restoring change anything?
  function globalsChanged() {
    const globals = actions().filter(isGlobal);
    return (
      globals.length !== DEFAULT_ACTIONS.length ||
      globals.some((a, i) => a.except || ["id", "label", "prompt"].some((key) => a[key] !== DEFAULT_ACTIONS[i][key]))
    );
  }

  // Asks, then restores. True when it did.
  function askToRestore() {
    const list = actions();
    const own = list.filter((a) => isGlobal(a) && !defaultOf(a.id)).map((a) => `"${a.label}"`);
    const question = [
      'Replace the "All projects" actions with the default ones?',
      own.length ? `This removes ${own.join(", ")}.` : null,
      list.some((a) => defaultOf(a.id) && a.except) ? "Default actions hidden in a project show there again." : null,
      list.some((a) => !isGlobal(a)) ? "Actions of single projects stay as they are." : null,
    ];
    if (globalThis.confirm?.(question.filter(Boolean).join("\n\n")) === false) return false;
    restoreDefaults();
    return true;
  }

  // ---------------------------------------------------------------- projects
  const repositoryKey = (project) => {
    const key = project?.repositoryIdentity?.canonicalKey;
    return typeof key === "string" && key ? `repo:${key.toLowerCase()}` : null;
  };
  const ownKey = (project) => `project:${project.environmentId ?? ""}:${project.id}`;

  // T3's projects, one entry per repository (or per project without one): { key, name, titles,
  // keys, usable }. keys: every key that means this entry (an action saved before the project got a
  // remote has its project key). usable: false for archived and scratch projects only.
  function projectEntries(projects) {
    const byKey = new Map();
    for (const project of Array.isArray(projects) ? projects : []) {
      if (typeof project?.id !== "string") continue;
      const repository = repositoryKey(project);
      const key = repository ?? ownKey(project);
      const title = project.title || project.name || project.id;
      const identity = project.repositoryIdentity;
      const name = repository ? identity.displayName || identity.canonicalKey.split("/").slice(1).join("/") : title;
      const entry = byKey.get(key) ?? { key, name: name || title, titles: [], keys: new Set([key]), usable: false };
      entry.keys.add(ownKey(project));
      if (!entry.titles.includes(title)) entry.titles.push(title);
      if (!project.archivedAt && !project.deletedAt && !project.isScratch) entry.usable = true;
      byKey.set(key, entry);
    }
    return [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
  }

  // The entry of a thread's (or draft's) project, or null when it has none T3 knows.
  const entryOf = (entries, environmentId, projectId) =>
    projectId ? (entries.find((e) => e.keys.has(ownKey({ environmentId, id: projectId }))) ?? null) : null;

  // The actions a project shows, those for all projects first, each in their saved order: the one place
  // with this rule. Without an entry (a project T3 doesn't know) that is every action for all projects.
  function shownIn(entry) {
    const has = (projects) => Boolean(entry) && (projects ?? []).some((p) => entry.keys.has(p.key));
    const list = actions();
    return [
      ...list.filter((action) => isGlobal(action) && !has(action.except)),
      ...list.filter((action) => !isGlobal(action) && has(action.projects)),
    ];
  }

  // The projects of a list (an action's `projects` or `except`) as they are called now:
  // [{ key, name, known }]. known: T3 has it.
  function named(list, entries) {
    const out = new Map();
    for (const saved of list ?? []) {
      const entry = entries.find((e) => e.keys.has(saved.key));
      const key = entry?.key ?? saved.key;
      if (!out.has(key)) out.set(key, { key, name: entry?.name ?? saved.name, known: Boolean(entry) });
    }
    return [...out.values()];
  }
  const projectsOf = (action, entries) => named(action.projects, entries);
  const exceptionsOf = (action, entries) => named(action.except, entries);

  // Every action by where it shows: { global: [action], projects: [{ key, name, known, actions }],
  // nowhere: [action] }. An action of two projects is in both; `nowhere` has no project left.
  function grouped(entries) {
    const list = actions();
    const groups = new Map();
    for (const action of list)
      for (const project of isGlobal(action) ? [] : projectsOf(action, entries)) {
        if (!groups.has(project.key)) groups.set(project.key, { ...project, actions: [] });
        groups.get(project.key).actions.push(action);
      }
    return {
      global: list.filter(isGlobal),
      projects: [...groups.values()].sort((a, b) => b.known - a.known || a.name.localeCompare(b.name)),
      nowhere: list.filter((a) => !isGlobal(a) && a.projects.length === 0),
    };
  }

  return {
    STORAGE_KEY,
    DEFAULT_ACTIONS,
    // For React's useSyncExternalStore: the same value until something changes.
    get: read,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    actions,
    defaultOf,
    isGlobal,
    saveAction,
    changedExcept,
    removeAction,
    setHidden,
    moveAction,
    restoreDefaults,
    globalsChanged,
    askToRestore,
    projectEntries,
    entryOf,
    shownIn,
    projectsOf,
    exceptionsOf,
    grouped,
  };
}
