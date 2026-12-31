// "New branch", running inside T3 Code: the third button in the sidebar's Search row, its dialog, and what
// happens after Create. Injected with Function.prototype.toString, so it must stay self-contained: T3's
// bindings come in through `getPage()` (locate.mjs), and through `parts` the feature switches (flags), the
// rules (rules.js), the saved quick actions (quick-actions/store.js), the searchable picker
// (settings/picker.js), the provider choices (settings/provider-choices.js) with the saved "New thread
// provider" (review-reminders/settings-store.js), and the setup lock store's factory
// (review-reminders/setup-lock-store.js).
//
// Create: the main process fetches the base and looks for the branch (service.js), then T3's server makes
// the worktree and a thread on it (its launchThread, or createWorktree first for a branch that exists) and
// runs the project's setup script. The thread opens at once, locked like a review thread until the script
// is done, then the chosen quick action is sent.
//
// Sending once: a waiting quick action is kept in the local state with ids of its own. T3's server takes a
// command id once, so the same message can't start two turns, whatever is clicked or restarted. It is only
// sent by itself when T3 says that the setup worked; in every other case a toast says why and offers it.
//
// The provider: the thread is made with exactly the account, model and reasoning the dialog shows, and the quick
// action is sent with the same. When that can't be, Create stops and says so.
//
// Local state (localStorage, shared by the windows): the project used last, the quick action and the
// provider used last for each project, and the quick actions still waiting.
export function createNewBranchClient(getPage, parts, config) {
  const { flags, rules, actions: quickActions, picker, makeLockStore, choices, reviewSettings } = parts;
  const FEATURE = "new-branch";
  const LABEL = "New thread on a new branch";
  const STATE_KEY = "t3code-extras:new-branch:v1";
  const MINUTE = 60 * 1000;
  const KEEP_MS = 24 * 60 * MINUTE;
  // Changeable for the tests.
  const timing = {
    checkMs: 250, // after the last key
    refreshMs: MINUTE, // between two fetches of a repository's branches for the dialog
    lockMs: 20 * MINUTE, // the longest a thread stays locked
    appearMs: 5000, // T3's sidebar knows a new thread within this
    aliveMs: 5000, // a waiting quick action is marked this often by the window that waits
    lostMs: 20 * 1000, // without a mark for this long, that window is gone
  };

  let page = null;
  const bindings = () => (page ??= getPage());
  const warn = (what, error) => console.warn(`[t3code-extras new branch] ${what}`, error);

  // ---------------------------------------------------------------- the main process
  async function ask(action, body) {
    let answer = null;
    try {
      const response = await globalThis.fetch(config.route + action, {
        method: "POST",
        cache: "no-store",
        headers: { "x-t3code-extras": "1", "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if ((response.headers.get("content-type") ?? "").includes("application/json")) answer = await response.json();
    } catch (error) {
      warn(action, error);
    }
    if (answer?.t3codeExtrasNewBranch !== 1) throw new Error("T3 Code Extras isn't fully loaded. Restart T3 Code");
    if (answer.error) throw Object.assign(new Error(answer.error.message), { code: answer.error.code });
    return answer;
  }

  // ---------------------------------------------------------------- local state
  // models: { [project]: a choice of the Provider field }
  // jobs: { [id]: { environmentId, threadId, branch, label, text, model, at, aliveAt } }
  const EMPTY = { project: null };
  function getLocal() {
    let saved = null;
    try {
      saved = JSON.parse(globalThis.localStorage?.getItem(STATE_KEY) ?? "null");
    } catch {
      // unreadable: start over
    }
    const object = (value) => (value && typeof value === "object" && !Array.isArray(value) ? { ...value } : {});
    if (!saved || typeof saved !== "object") return { ...EMPTY, send: {}, models: {}, jobs: {} };
    return {
      project: typeof saved.project === "string" ? saved.project : null,
      send: object(saved.send),
      models: object(saved.models),
      jobs: object(saved.jobs),
    };
  }
  // Read again right before every change, as another window may have written.
  function setLocal(update) {
    const next = getLocal();
    update(next);
    next.jobs = Object.fromEntries(Object.entries(next.jobs).filter(([, job]) => job?.at > Date.now() - KEEP_MS));
    try {
      globalThis.localStorage?.setItem(STATE_KEY, JSON.stringify(next));
    } catch {
      // full or blocked: not remembered
    }
  }

  // ---------------------------------------------------------------- what the sidebar gave us
  const latest = { projects: [], threads: [] };
  const threadListeners = new Set();
  let told = false;
  function sync(projects, threads) {
    const before = [latest.projects, latest.threads];
    if (Array.isArray(projects)) latest.projects = projects;
    if (Array.isArray(threads)) latest.threads = threads;
    if (told || (before[0] === latest.projects && before[1] === latest.threads)) return;
    told = true; // after the render, never during it
    globalThis.queueMicrotask(() => {
      told = false;
      for (const listener of [...threadListeners]) listener();
    });
  }
  const onLists = (listener) => (threadListeners.add(listener), () => threadListeners.delete(listener));
  const getProjects = () => latest.projects;

  // T3's hooks, as the button got them on its last render.
  const t3 = { router: null, launch: null, createWorktree: null, startTurn: null, rename: null };

  // ---------------------------------------------------------------- projects
  // One entry per repository, as Quick actions and Review reminders have it. Its `project` is the one on
  // the main checkout: T3 keeps a project per worktree folder too. `folders`: what the main process says.
  let folders = new Map(); // root -> { here, worktree }
  const rootOf = (project) => (typeof project?.workspaceRoot === "string" ? project.workspaceRoot : null);
  const sameProject = (a, environmentId, id) => a?.id === id && (a.environmentId ?? null) === (environmentId ?? null);
  function entries() {
    const list = latest.projects;
    return quickActions
      .projectEntries(list)
      .filter((entry) => entry.usable)
      .map((entry) => {
        const own = list.filter(
          (p) =>
            rootOf(p) &&
            !p.archivedAt &&
            !p.deletedAt &&
            !p.isScratch &&
            entry.keys.has(`project:${p.environmentId ?? ""}:${p.id}`),
        );
        const rank = (p) => {
          const folder = folders.get(rootOf(p));
          return !folder ? 1 : !folder.here ? 3 : folder.worktree ? 2 : 0;
        };
        const project = [...own].sort((a, b) => rank(a) - rank(b))[0] ?? null;
        return {
          key: entry.key,
          keys: entry.keys,
          repository: entry.name,
          title: project?.title || entry.name,
          project,
          own,
        };
      })
      .filter((entry) => entry.project)
      .sort((a, b) => a.title.localeCompare(b.title));
  }
  const entryOf = (key) => entries().find((entry) => entry.key === key) ?? null;

  // The project of the open thread or draft.
  function openProject() {
    const matches = t3.router?.state?.matches;
    const params = Array.isArray(matches) ? (matches.at(-1)?.params ?? {}) : {};
    let of = null;
    if (params.threadId) of = latest.threads.find((t) => t.id === params.threadId);
    else if (params.draftId)
      try {
        of = bindings().draftStore.getState().getDraftSession?.(params.draftId);
      } catch {
        of = null;
      }
    return of ? entries().find((entry) => entry.own.some((p) => sameProject(p, of.environmentId, of.projectId))) : null;
  }

  const actionsFor = (entry) => quickActions.shownIn(entry).filter((action) => action.prompt.trim());

  // ---------------------------------------------------------------- threads
  // Not archived or deleted, not a subagent's or a side chat (as in Review reminders).
  const usableThread = (t) =>
    typeof t?.id === "string" &&
    !t.archivedAt &&
    !t.deletedAt &&
    !["subagent", "sideChat"].includes(t.lineage?.relationshipToParent ?? t.relationshipToParent) &&
    t.lineage?.sideChat !== true;
  // The newest thread on a branch that exists: in its worktree, or on that branch of the repository.
  function threadFor(entry, found) {
    if (!entry || !found || found.state === "new") return null;
    const time = (t) => Date.parse(t.updatedAt ?? t.createdAt ?? "") || 0;
    return (
      latest.threads
        .filter(
          (t) =>
            usableThread(t) &&
            entry.own.some((p) => sameProject(p, t.environmentId, t.projectId)) &&
            (t.branch === found.branch || (found.worktree && !found.isMain && t.worktreePath === found.worktree)),
        )
        .sort((a, b) => time(b) - time(a))[0] ?? null
    );
  }
  function navigate(environmentId, threadId) {
    try {
      const gone = t3.router?.navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });
      void Promise.resolve(gone).catch((error) => warn("could not open the thread", error));
    } catch (error) {
      warn("could not open the thread", error);
    }
  }
  // Until T3's sidebar has the thread, its page would say that there is none.
  function known(environmentId, threadId) {
    const there = () => latest.threads.some((t) => t.id === threadId && t.environmentId === environmentId);
    if (there()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (found) => {
        globalThis.clearTimeout(timer);
        stop();
        resolve(found);
      };
      const timer = globalThis.setTimeout(() => done(false), timing.appearMs);
      const stop = onLists(() => there() && done(true));
    });
  }

  // ---------------------------------------------------------------- the dialog's state
  // What was typed stays until a thread was made from it.
  let ui = {
    open: false,
    key: null, // the project's entry
    text: "", // as typed
    base: null, // null: the project's default
    model: choices.T3, // the Provider field: a model selection of T3's, or "t3" for T3's default
    t3Model: null, // what T3's default is: the model selection T3 gives a new thread of the project
    send: "", // a quick action's id, "" for nothing
    touched: false,
    info: null, // { key, remote, bases, base } | { key, error }
    found: null, // the last check: { key, ...what check says (service.js) }
    offline: null, // why the branches weren't refreshed
    busy: false,
    made: false, // closed by Create: the focus is the thread's
    error: null,
  };
  const uiListeners = new Set();
  const getUi = () => ui;
  const subscribeUi = (listener) => (uiListeners.add(listener), () => uiListeners.delete(listener));
  function setUi(changes) {
    ui = { ...ui, ...changes };
    for (const listener of [...uiListeners]) listener();
  }

  const refreshed = new Map(); // root -> when
  let checkTimer = null;

  async function readInfo(key) {
    const root = rootOf(entryOf(key)?.project);
    try {
      const info = await ask("info", { root });
      if (ui.key === key) setUi({ info: { key, ...info } });
    } catch (error) {
      if (ui.key === key) setUi({ info: { key, error: error.message } });
    }
  }
  function chooseProject(key) {
    const entry = entryOf(key);
    const saved = getLocal().send[key];
    const send = entry && actionsFor(entry).some((action) => action.id === saved) ? saved : "";
    const provider = { model: entry ? firstModel(entry) : choices.T3, t3Model: entry ? t3ModelOf(entry) : null };
    setUi({ key, base: null, send, ...provider, info: null, found: null, offline: null, error: null });
    if (!entry) return;
    void readInfo(key).then(() => refresh(key));
    checkSoon(0);
  }
  // The remote's branches as they are now, once a minute at most; then everything is read again.
  async function refresh(key) {
    const root = rootOf(entryOf(key)?.project);
    if (!ui.info?.remote || ui.key !== key || Date.now() - (refreshed.get(root) ?? 0) < timing.refreshMs) return;
    refreshed.set(root, Date.now());
    const { refreshed: ok, problem, skipped } = await ask("refresh", { root }).catch(() => ({ refreshed: false }));
    if (!ok) refreshed.delete(root);
    if (ui.key !== key || !ui.open || ui.busy) return;
    const why = skipped
      ? "Branches weren't refreshed: this project has its own git settings for reaching the remote. Create still fetches."
      : problem && `${problem}. The branches may be out of date`;
    setUi({ offline: ok ? null : (why ?? null) });
    if (!ok) return;
    await readInfo(key);
    checkSoon(0);
  }
  function checkSoon(ms = timing.checkMs) {
    globalThis.clearTimeout(checkTimer);
    checkTimer = globalThis.setTimeout(async () => {
      const { key, text } = ui;
      const branch = rules.branchOf(text);
      const root = rootOf(entryOf(key)?.project);
      if (!root || rules.branchProblem(branch)) return;
      const found = await ask("check", { root, branch }).catch(() => null);
      if (found && ui.key === key && rules.branchOf(ui.text) === branch && !ui.busy)
        setUi({ found: { key, ...found } });
    }, ms);
  }
  // The last check, if it is about what the dialog shows now.
  const foundNow = () =>
    ui.found && ui.found.key === ui.key && ui.found.branch === rules.branchOf(ui.text) ? ui.found : null;

  function setText(text) {
    // A pasted Linear link turns into its issue code in the field, so it's seen what the branch will be.
    setUi({ text: rules.linearIssue(text) ?? text, touched: true, error: null });
    checkSoon();
  }
  async function openDialog() {
    setUi({ open: true, made: false, error: null, touched: ui.text !== "" });
    try {
      const roots = [...new Set(latest.projects.map(rootOf).filter(Boolean))];
      const answer = await ask("roots", { roots });
      folders = new Map(answer.roots.map((folder) => [folder.root, folder]));
    } catch (error) {
      setUi({ error: error.message });
    }
    const last = getLocal().project;
    const keep = ui.text !== "" && entryOf(ui.key) ? ui.key : null;
    const key = keep ?? (entryOf(last) ? last : null) ?? openProject()?.key ?? entries()[0]?.key ?? null;
    if (!ui.open || ui.busy) return;
    if (!keep) return chooseProject(key);
    setUi({ t3Model: t3ModelOf(entryOf(key)) });
    checkSoon(0);
  }
  function closeDialog() {
    if (ui.busy) return;
    globalThis.clearTimeout(checkTimer);
    setUi({ open: false, error: null });
  }

  // The note under the name: { text, error }.
  function nameNote() {
    const branch = rules.branchOf(ui.text);
    const problem = ui.touched || ui.text ? rules.branchProblem(branch) : null;
    if (problem && ui.text) return { text: problem, error: true };
    const found = foundNow();
    if (found?.missing) return { text: `Its worktree folder is gone: ${found.missing}`, error: true };
    if (found?.foreign)
      return { text: `The worktree listed for it isn't part of this project: ${found.foreign}`, error: true };
    const thread = threadFor(entryOf(ui.key), found);
    if (found?.elsewhere && !thread)
      return { text: `The branch is open in ${found.elsewhere}, which isn't this project's folder`, error: true };
    if (found?.conflict)
      return { text: `The branch ${found.conflict} exists, so git can't make this one`, error: true };
    if (found && found.state !== "new") {
      if (thread) return { text: "Uses the existing branch: opens its thread" };
      if (found.isProject) return { text: "Uses the existing branch, open in the project's folder" };
      if (found.worktree) return { text: "Uses the existing branch and its worktree" };
      return {
        text: found.state === "remote" ? `Uses the existing branch on ${found.remote}` : "Uses the existing branch",
      };
    }
    return { text: "You can also paste a Linear link. The thread gets the same name." };
  }

  // ---------------------------------------------------------------- toasts
  function toast(id, options) {
    try {
      const { toasts } = bindings();
      const all = { description: undefined, actionProps: undefined, ...options };
      if (id !== null && typeof toasts.update === "function") {
        toasts.update(id, all);
        return id;
      }
      return toasts.add(all) ?? null;
    } catch (error) {
      warn("no toast", error);
      return null;
    }
  }
  const button = (label, onClick) => ({ actionProps: { children: label, onClick } });

  // ---------------------------------------------------------------- the provider
  // T3's provider instances where the project is. Empty when T3 doesn't say: then there is only T3's default.
  function providersFor(entry) {
    try {
      return choices.list(bindings().providersOf?.(entry.project.environmentId), bindings().isReasoning);
    } catch (error) {
      warn("T3 Code's providers can't be read", error);
      return [];
    }
  }
  // The field's first value: what was used here last for the project, else its New thread provider (the
  // Reviews settings), else the global one, else T3's default. One that is gone or off is passed over.
  function firstModel(entry) {
    const providers = providersFor(entry);
    const last = getLocal().models[entry.key];
    if (last === choices.T3) return last;
    if (choices.usable(last, providers)) return choices.selectionOf(last, providers);
    const repo = /^repo:github\.com\/([^/]+\/[^/]+)$/i.exec(entry.key)?.[1];
    return choices.fromSettings(reviewSettings, repo, providers) ?? choices.T3;
  }
  // The model selection T3 gives a new thread of the project, or null. T3 works it out into a draft: it is
  // read from there, and the drafts are put back as they were.
  function t3ModelOf({ project }) {
    const { draftStore, applyDefaults } = bindings();
    const ref = { environmentId: project.environmentId, projectId: project.id };
    const draft = { environmentId: project.environmentId, threadId: globalThis.crypto.randomUUID() };
    const before = draftStore.getState().draftsByThreadKey;
    let model = null;
    try {
      applyDefaults(draft, ref);
      const made = draftStore.getState().getComposerDraft(draft);
      model = made?.modelSelectionByProvider?.[made.activeProvider] ?? null;
    } catch (error) {
      warn("T3 Code's default model can't be read", error);
    } finally {
      if (before && draftStore.getState().draftsByThreadKey !== before)
        draftStore.setState({ draftsByThreadKey: before });
    }
    return model ?? project.defaultModelSelection ?? null;
  }
  // The model selection to make the thread with: the one the field shows. Throws when it can't be used now.
  function shownModel(entry) {
    const providers = providersFor(entry);
    let { model } = ui;
    if (model === choices.T3) {
      const shown = ui.t3Model;
      model = t3ModelOf(entry);
      if (!model) throw new Error("T3 Code has no default model for a new thread. Choose a provider");
      if (!shown || choices.valueOf(shown) !== choices.valueOf(model)) {
        setUi({ t3Model: model });
        throw new Error(`T3's default is ${choices.nameOf(model, providers)} now. Press Create again to use it`);
      }
      if (!providers.length) return model; // nothing to check it against
    }
    if (!choices.usable(model, providers))
      throw new Error(`${choices.nameOf(model, providers)} can't be used now. Choose another provider`);
    // T3's default goes with its own options; a reasoning level that is gone is no reason to stop.
    return ui.model === choices.T3 ? model : choices.selectionOf(model, providers);
  }
  // What the dropdown shows, as the settings' New thread provider has it.
  function providerState(entry) {
    const providers = entry ? providersFor(entry) : [];
    const { model, t3Model } = ui;
    const { T3, T3_DEFAULT } = choices;
    const saved = model === T3 ? null : model;
    const first = t3Model
      ? [T3, `${T3_DEFAULT} (${choices.nameOf(t3Model, providers)})`, `${choices.modelPart(t3Model, providers)})`]
      : [T3, `${T3_DEFAULT} (no model)`];
    const missing = saved
      ? !choices.usable(saved, providers)
      : !t3Model || (providers.length > 0 && !choices.usable(t3Model, providers));
    const state = { value: saved ? choices.valueOf(saved) : T3, providers, saved, missing };
    return {
      ...state,
      text: saved ? choices.nameOf(saved, providers) : first[1],
      reasoning: choices.reasoning(saved, providers),
      options: choices.options({ state, first: [first] }),
    };
  }

  // ---------------------------------------------------------------- making it

  const value = (result) => {
    if (result?._tag === "Success") return result.value;
    throw new Error(rules.t3Problem(result));
  };

  // Where the thread works. A branch that exists is checked out as it is: git refuses to check one out
  // twice, and nothing here moves, resets or removes it.
  async function workspaceFor(project, found) {
    const { branch, state, worktree, isProject } = found;
    if (state === "new")
      return { type: "worktree", branch, baseRef: found.baseRef, startFromOrigin: Boolean(found.remote) };
    if (worktree)
      return isProject ? { type: "root", branch } : { type: "existing_worktree", worktreePath: worktree, branch };
    const input = { cwd: rootOf(project), path: null };
    const made = value(
      await t3.createWorktree({
        environmentId: project.environmentId,
        input:
          state === "remote"
            ? { ...input, refName: `${found.remote}/${branch}`, newRefName: branch }
            : { ...input, refName: branch },
      }),
    );
    return { type: "existing_worktree", worktreePath: made.worktree.path, branch };
  }

  async function create() {
    if (ui.busy || !ui.open) return;
    const { key, info } = ui;
    const entry = entryOf(key);
    const branch = rules.branchOf(ui.text);
    if (!entry || rules.branchProblem(branch) || info?.error) return setUi({ touched: true });
    const { project } = entry;
    const { model: choice } = ui;
    const action = actionsFor(entry).find((a) => a.id === ui.send) ?? null;
    const base = ui.base ?? info?.base ?? null;
    const shown = foundNow();
    globalThis.clearTimeout(checkTimer);
    setUi({ busy: true, error: null, touched: true });
    try {
      const { launch } = t3;
      if (!launch || !t3.createWorktree) throw new Error("T3 Code isn't ready yet. Try again");
      // A thread on a branch that is open in another folder can be opened; `prepare` refuses to make one.
      const opens = shown?.elsewhere && threadFor(entry, shown);
      const found = opens ? shown : { key, ...(await ask("prepare", { root: rootOf(project), branch, base })) };
      // Never use an existing branch, or make a new one, when the dialog said something else.
      if (found.state !== (shown?.state ?? "new"))
        return setUi({
          found,
          busy: false,
          error:
            found.state === "new"
              ? `${branch} is not on ${found.remote} any more. Press Create again to make a new branch`
              : `The branch ${branch} exists already. Press Create again to use it`,
        });
      remember(key, action);
      const open = threadFor(entry, found);
      if (open) {
        finished();
        return navigate(open.environmentId, open.id);
      }
      const { environmentId } = project;
      const id = globalThis.crypto.randomUUID();
      const threadId = globalThis.crypto.randomUUID();
      const model = shownModel(entry);
      const settings = bindings().projectSettings({ environmentId, projectId: project.id });
      const strategy = await workspaceFor(project, found);
      const job = {
        id,
        environmentId,
        threadId,
        branch,
        label: action?.label ?? null,
        text: action?.prompt ?? null,
        model,
        key,
        choice,
        base: ui.base,
      };
      // Watched from before T3 starts, so nothing is missed.
      const setup = watchSetup(job, strategy);
      try {
        value(
          await launch({
            environmentId,
            input: {
              commandId: `t3code-extras:new-branch:${id}`,
              creationSource: "web",
              threadId,
              projectId: project.id,
              title: branch,
              modelSelection: model,
              // Without T3's own choice, the mode that asks before it does anything.
              runtimeMode: settings?.defaultRuntimeMode ?? "approval-required",
              interactionMode: "default",
              workspaceStrategy: strategy,
            },
          }),
        );
      } catch (error) {
        setup.stop();
        throw error;
      }
      setLocal((s) => void (s.models[key] = choice));
      finished();
      void follow(job, setup).catch((error) => warn("after the thread was made", error));
    } catch (error) {
      // Create was pressed before the check was back: the note under the name says it then, or that the
      // branch's thread can be opened.
      const found =
        error?.code === "elsewhere" && (await ask("check", { root: rootOf(project), branch }).catch(() => null));
      setUi({ busy: false, ...(found ? { found: { key, ...found } } : { error: String(error?.message ?? error) }) });
    }
  }
  const finished = () =>
    setUi({ busy: false, open: false, made: true, text: "", base: null, found: null, error: null, touched: false });
  const remember = (key, action) =>
    setLocal((s) => {
      s.project = key;
      if (action) s.send[key] = action.id;
      else delete s.send[key];
    });

  // ---------------------------------------------------------------- the setup
  // How the thread's setup ends, once: { how, message }.
  //   "ready"      T3 says that the script worked, or that there is none
  //   "failed"     it didn't; `message` says why
  //   "unmade"     the worktree could not be made; `message` says why
  //   "cancelled"  cancelled in T3's own setup card
  //   "unknown"    it is over, but T3 doesn't say how it went
  //   "used"       "Use now" was pressed; "timeout": locked for too long
  function watchSetup(job, strategy) {
    let settle;
    const ended = new Promise((resolve) => (settle = resolve));
    const stops = [];
    let running = () => {};
    let early = null;
    const setup = {
      ended,
      end: (how, message = null) => settle({ how, message }),
      stop: () => stops.splice(0).forEach((stop) => stop?.()),
      onRunning: (listener) => ((running = listener), early !== null && listener(early)),
    };
    const tellRunning = (name) => ((early = name), running(name));
    if (strategy.type === "root")
      setup.end("ready"); // T3 runs no setup script in the project's folder
    else if (strategy.type === "worktree") stops.push(followWorktree(job, setup, tellRunning));
    else followScript(job, setup, tellRunning, stops);
    return setup;
  }

  // A worktree T3 makes: it reports every step and the script's exit code.
  function followWorktree({ environmentId, threadId }, setup, tellRunning) {
    const { atomRegistry, vcs } = bindings();
    if (typeof atomRegistry?.subscribe !== "function") return void setup.end("unknown");
    try {
      return atomRegistry.subscribe(
        vcs.worktreeSetup({ environmentId, input: { threadId } }),
        (result) => {
          const now = result?._tag === "Success" ? result.value : null;
          if (!now || (now.threadId && now.threadId !== threadId)) return;
          const script = now.stages?.find((stage) => stage.id === "setup-script");
          if (script?.status === "failed")
            return setup.end(
              "failed",
              `The setup script failed${script.detail ? ` (${script.detail})` : ""}. Its output is in the thread's terminal`,
            );
          if (now.phase === "failed") return setup.end("unmade", rules.t3Problem({ message: now.error }));
          if (now.phase === "cancelled") return setup.end("cancelled");
          if (now.phase === "done") return setup.end("ready");
          if (script?.status === "running") tellRunning(now.setupScript?.name ?? null);
        },
        { immediate: true },
      );
    } catch (error) {
      warn("could not follow the setup", error);
      setup.end("unknown");
    }
  }

  // A worktree that was there already: T3 starts the script but doesn't say how it ends. Review reminders
  // waits for it in the same way.
  function followScript({ environmentId, threadId }, setup, tellRunning, stops) {
    const reviews = bindings().reviews?.internals;
    const watch = reviews?.watchTerminals?.(environmentId);
    if (!watch) return setup.end("unknown");
    let abort;
    stops.push(() => abort?.(), watch.close);
    setup.begin = () =>
      reviews
        .waitForSetup(watch, threadId, {
          limitMs: timing.lockMs + MINUTE,
          abort: new Promise((resolve) => (abort = resolve)),
          onRunning: () => tellRunning(null),
        })
        .then((how) => setup.end(how === "none" ? "ready" : "unknown"));
  }

  // The thread is there: open it, lock it, wait for its setup, then send.
  async function follow(job, setup) {
    const { environmentId, threadId, branch, label } = job;
    const open = () => navigate(environmentId, threadId);
    const id = toast(null, {
      type: "loading",
      title: `Making a worktree for ${branch}…`,
      description: "The new thread is locked until it's set up.",
      timeout: 0,
    });
    const release = lock(job, () => setup.end("used"));
    const timer = globalThis.setTimeout(() => setup.end("timeout"), timing.lockMs);
    timer?.unref?.(); // only in the tests' Node
    const forget = label === null ? () => {} : keepWaiting(job);
    let ended;
    try {
      setup.onRunning(() =>
        toast(id, {
          type: "loading",
          title: `Running the setup script for ${branch}…`,
          description:
            label === null
              ? "The new thread is locked until it's done."
              : setup.begin // T3 won't say how it ends
                ? `Then you can send "${label}".`
                : `Then "${label}" is sent.`,
          timeout: 0,
        }),
      );
      setup.begin?.();
      await known(environmentId, threadId);
      open();
      void nameThread(job);
      ended = await setup.ended;
    } finally {
      globalThis.clearTimeout(timer);
      release();
      setup.stop();
    }
    const { how, message } = ended;
    const notSent = label === null ? "" : ` "${label}" was not sent.`;
    const offer = label === null ? button("Open", open) : button("Send now", () => void send(job, null));
    // Kept until T3 has taken it, so a restart in between offers it instead of losing it.
    if (how === "ready" && label !== null) return send(job, id).finally(forget);
    forget();
    if (how === "ready") {
      return void toast(id, {
        type: "success",
        title: `${branch} is ready`,
        description: "It has its own worktree and a thread.",
        ...button("Open", open),
        timeout: 8000,
      });
    }
    // No worktree: what was typed goes back into the dialog, unless something else is in it by now.
    if (how === "unmade") {
      if (!ui.open && !ui.busy && ui.text === "")
        setUi({ text: branch, key: job.key, base: job.base, model: job.choice });
      return void toast(id, {
        type: "error",
        title: `The worktree for ${branch} was not made`,
        description: `${sentence(message)}${notSent}`,
        ...button("Try again", () => void openDialog()),
        timeout: 0,
      });
    }
    const words = {
      failed: { type: "error", title: `${branch} was not set up`, description: `${sentence(message)}${notSent}` },
      cancelled: { type: "info", title: `The setup of ${branch} was cancelled`, description: notSent.trim() },
      used: {
        type: "info",
        title: `${branch} is unlocked`,
        description: `Its setup may still be running.${notSent}`,
      },
      timeout: {
        type: "warning",
        title: `The setup of ${branch} takes long`,
        description: `The thread is unlocked; the script is in its terminal.${notSent}`,
      },
      unknown: {
        type: label === null ? "success" : "info",
        title: `${branch} is ready`,
        description:
          label === null
            ? "Its thread is open."
            : `T3 Code doesn't say if the setup worked, so "${label}" was not sent. Check the thread's terminal.`,
      },
    }[how];
    toast(id, { ...words, ...offer, timeout: label === null ? 10_000 : 0 });
  }
  const sentence = (text) => (text ? `${text.replace(/[.\s]+$/, "")}.` : "");

  // The lock of review threads (setup-lock-store.js), which the composer reads. "Use now" ends it.
  function lock({ environmentId, threadId }, onUsed) {
    const owner = {};
    let store = null;
    try {
      store = globalThis.__t3xSetupLockStore ??= makeLockStore();
      store.set({
        threadId,
        draftId: null,
        environmentId,
        text: "Running setup… You can type once it's done.",
        owner,
        onRelease: onUsed,
      });
    } catch (error) {
      warn("could not lock the thread", error);
    }
    return () => store?.delete(threadId, owner);
  }

  // The branch's name stays the thread's: renamed threads are left alone by T3's own naming.
  async function nameThread({ environmentId, threadId, branch }) {
    try {
      const result = await t3.rename?.({ environmentId, input: { threadId, title: branch } });
      if (result?._tag === "Failure") warn("could not name the thread", result);
    } catch (error) {
      warn("could not name the thread", error);
    }
  }

  // ---------------------------------------------------------------- sending the quick action
  // Kept in the local state while this window waits, marked every few seconds. Returns its end.
  function keepWaiting(job) {
    const mark = () =>
      setLocal((s) => void (s.jobs[job.id] = { ...job, at: s.jobs[job.id]?.at ?? Date.now(), aliveAt: Date.now() }));
    mark();
    const timer = globalThis.setInterval(mark, timing.aliveMs);
    timer?.unref?.();
    return () => {
      globalThis.clearInterval(timer);
      setLocal((s) => void delete s.jobs[job.id]);
    };
  }

  // The command id is made from the job's, so T3's server starts one turn however often this runs.
  const sending = new Set();
  async function send(job, toastId) {
    const { id, environmentId, threadId, branch, label, text, model } = job;
    if (sending.has(id)) return;
    sending.add(id);
    const open = button("Open", () => navigate(environmentId, threadId));
    const shown = toast(toastId, { type: "loading", title: `Sending "${label}" to ${branch}…`, timeout: 0 });
    try {
      if (!t3.startTurn) throw new Error("T3 Code's way to send a message was not found");
      const thread = latest.threads.find((t) => t.id === threadId && t.environmentId === environmentId);
      const project = latest.projects.find((p) => thread && sameProject(p, environmentId, thread.projectId));
      const settings = project ? bindings().projectSettings({ environmentId, projectId: project.id }) : null;
      value(
        await t3.startTurn({
          environmentId,
          input: {
            commandId: `t3code-extras:new-branch:${id}:send`,
            threadId,
            message: { messageId: `t3code-extras:new-branch:${id}:message`, role: "user", text, attachments: [] },
            // What the thread was made with, whatever its composer was changed to since.
            ...(model ? { modelSelection: model } : {}),
            runtimeMode: thread?.runtimeMode ?? settings?.defaultRuntimeMode ?? "approval-required",
            interactionMode: thread?.interactionMode ?? "default",
          },
        }),
      );
      toast(shown, {
        type: "success",
        title: `${branch} is ready`,
        description: `Sent "${label}".`,
        ...open,
        timeout: 8000,
      });
    } catch (error) {
      sending.delete(id); // the same ids again: at most one turn
      toast(shown, {
        type: "error",
        title: `"${label}" was not sent to ${branch}`,
        description: sentence(rules.t3Problem(error)),
        ...button("Try again", () => void send(job, null)),
        timeout: 0,
      });
    }
  }

  // Quick actions whose window went away while it waited (T3 Code was restarted): never sent by itself.
  function offerLost() {
    const lost = Object.entries(getLocal().jobs).filter(([, job]) => !(Date.now() - job?.aliveAt < timing.lostMs));
    if (!lost.length) return;
    setLocal((s) => lost.forEach(([id]) => delete s.jobs[id]));
    for (const [id, saved] of lost) {
      const strings = ["environmentId", "threadId", "branch", "label", "text"];
      if (!saved || strings.some((key) => typeof saved[key] !== "string")) continue;
      const job = { ...saved, id };
      toast(null, {
        type: "info",
        title: `"${job.label}" was not sent to ${job.branch}`,
        description: "T3 Code was closed before the setup was done. Check the thread first.",
        ...button("Send now", () => void send(job, null)),
        timeout: 0,
      });
    }
  }

  // ---------------------------------------------------------------- the button and the dialog
  const CSS = `
.t3x-nb-field{display:flex;flex-direction:column;gap:6px;min-width:0}
.t3x-nb-field>label,.t3x-nb-field>span:first-child{font-size:13px;font-weight:500}
.t3x-nb-two{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:16px 12px}
/* The reasoning is under its provider, and before the quick action for the keyboard. */
.t3x-nb-reasoning{grid-area:2/2}
.t3x-nb-send{grid-area:2/1}
.t3x-nb-send:nth-child(3){grid-column:1/-1}
@media (max-width:460px){.t3x-nb-two{grid-template-columns:minmax(0,1fr)}.t3x-nb-two>*{grid-area:auto}}
.t3x-nb .t3x-pk,.t3x-nb .t3x-pk-trigger{width:100%;max-width:none}
.t3x-nb .t3x-pk-trigger{height:32px;font-size:13px}
`;
  const PLUS_BRANCH = ["M5.5 7.5v9", "M5.5 14c0-3 2-4.500 5.5-4.500", "M17.500 5v8", "M13.500 9h8"];
  function icon(jsx, jsxs) {
    return jsxs("svg", {
      className: "size-4 shrink-0",
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 2,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": true,
      children: [
        jsx("circle", { cx: 5.5, cy: 5, r: 2.5 }, "top"),
        jsx("circle", { cx: 5.5, cy: 19, r: 2.5 }, "end"),
        ...PLUS_BRANCH.map((d) => jsx("path", { d }, d)),
      ],
    });
  }

  let Picker = null;
  const INPUT_ID = "t3code-extras-new-branch-name";

  function Form() {
    const { React, jsx, jsxs, DialogHeader, DialogTitle, DialogDescription, DialogPanel, DialogFooter, Input, Button } =
      bindings();
    Picker ??= picker.make(bindings);
    React.useSyncExternalStore(quickActions.subscribe, quickActions.get, quickActions.get);
    const all = entries();
    const entry = all.find((e) => e.key === ui.key) ?? null;
    const info = ui.info?.key === ui.key ? ui.info : null;
    const note = nameNote();
    const base = ui.base ?? info?.base ?? "";
    const bases = info?.bases ?? [];
    const exists = Boolean(foundNow()) && foundNow().state !== "new";
    const canCreate = entry && !ui.busy && !info?.error && !note.error && ui.text.trim() !== "" && (base || exists);
    const field = (label, control, below, key) =>
      jsxs(
        "div",
        {
          className: `t3x-nb-field t3x-nb-${key}`,
          children: [typeof label === "string" ? jsx("span", { children: label }) : label, control, below],
        },
        key,
      );
    const hint = (text, error, attributes) =>
      text
        ? jsx("p", {
            className: error ? "text-xs text-destructive" : "text-xs text-muted-foreground",
            role: error ? "alert" : "status",
            ...attributes,
            children: text,
          })
        : null;
    const actions = entry ? actionsFor(entry) : [];
    const provider = providerState(entry);
    // The thread that is opened keeps its own.
    const opens = exists && Boolean(threadFor(entry, foundNow()));
    const reasoning = opens ? null : provider.reasoning;
    return jsxs("form", {
      className: "t3x-nb flex min-h-0 flex-col",
      "data-t3code-extras-new-branch": "",
      onSubmit: (event) => {
        event.preventDefault();
        event.stopPropagation();
        void create();
      },
      children: [
        jsx("style", { children: CSS + picker.CSS }, "css"),
        jsxs(
          DialogHeader,
          {
            children: [
              jsx(DialogTitle, { children: "New branch" }, "title"),
              jsx(DialogDescription, { children: "Makes a worktree, runs the setup and opens a thread." }, "text"),
            ],
          },
          "header",
        ),
        jsxs(
          DialogPanel,
          {
            children: [
              field(
                "Project",
                jsx(Picker, {
                  value: ui.key ?? "",
                  label: "Project",
                  placeholder: "Search projects…",
                  emptyText: "No project",
                  disabled: ui.busy || all.length === 0,
                  options: all.map((e) => ({
                    value: e.key,
                    label: e.title,
                    hint: e.repository === e.title ? undefined : e.repository,
                    keywords: [e.repository, ...e.own.map((p) => p.title).filter(Boolean)],
                  })),
                  onChange: chooseProject,
                }),
                hint(info?.error, true),
                "project",
              ),
              field(
                jsx("label", { htmlFor: INPUT_ID, children: "Branch or issue" }),
                jsx(Input, {
                  id: INPUT_ID,
                  value: ui.text,
                  readOnly: ui.busy, // not disabled: it keeps the focus, for another Enter after a problem
                  autoComplete: "off",
                  autoCapitalize: "off",
                  autoCorrect: "off",
                  spellCheck: false,
                  "aria-invalid": note.error || undefined,
                  "aria-describedby": `${INPUT_ID}-note`,
                  onChange: (event) => setText(event.target.value),
                }),
                hint(note.text, note.error, { id: `${INPUT_ID}-note` }),
                "name",
              ),
              jsxs(
                "div",
                {
                  className: "t3x-nb-two",
                  children: [
                    field(
                      "From",
                      jsx(Picker, {
                        value: base,
                        label: "From",
                        placeholder: "Search branches…",
                        emptyText: info ? "No branch" : "Loading…",
                        // An existing branch keeps its own commits.
                        disabled: ui.busy || !info || exists,
                        options: [...new Set([base, ...bases])]
                          .filter(Boolean)
                          .map((name) => ({ value: name, label: name })),
                        onChange: (name) => setUi({ base: name, error: null }),
                      }),
                      null,
                      "from",
                    ),
                    field(
                      "Provider",
                      jsx(Picker, {
                        value: opens ? "" : provider.value,
                        label: "Provider",
                        title: opens ? undefined : provider.text,
                        placeholder: "Search providers and models…",
                        emptyText: "The thread's own",
                        minWidth: 260,
                        invalid: !opens && Boolean(entry) && provider.missing,
                        disabled: ui.busy || !entry || opens,
                        options: provider.options,
                        "data-t3code-extras-new-branch-provider": "",
                        onChange: (value) =>
                          setUi({
                            model: choices.fromValue(value, provider.saved, provider.providers) ?? choices.T3,
                            error: null,
                          }),
                      }),
                      null,
                      "provider",
                    ),
                    reasoning &&
                      field(
                        "Reasoning",
                        jsx(Picker, {
                          value: reasoning.value,
                          label: "Reasoning",
                          title: reasoning.missing ? `Unavailable: ${reasoning.text} is used` : undefined,
                          search: false,
                          minWidth: 180,
                          invalid: reasoning.missing,
                          disabled: ui.busy,
                          options: reasoning.options,
                          onChange: (level) =>
                            setUi({ model: choices.withLevel(provider.saved, level, provider.providers) }),
                        }),
                        null,
                        "reasoning",
                      ),
                    field(
                      "When ready, send",
                      jsx(Picker, {
                        // Hidden or removed while the dialog was open, or closed with a name still in it: nothing.
                        value: actions.some((action) => action.id === ui.send) ? ui.send : "",
                        label: "When ready, send",
                        placeholder: "Search quick actions…",
                        search: actions.length > 5,
                        disabled: ui.busy || !entry,
                        options: [
                          { value: "", label: "Nothing" },
                          ...actions.map((action) => ({ value: action.id, label: action.label })),
                        ],
                        onChange: (send) => setUi({ send }),
                      }),
                      null,
                      "send",
                    ),
                  ].filter(Boolean),
                },
                "two",
              ),
              hint(ui.offline, false),
              hint(ui.error, true, { "data-t3code-extras-new-branch-error": "" }),
            ],
          },
          "panel",
        ),
        jsxs(
          DialogFooter,
          {
            children: [
              jsx(
                Button,
                { type: "button", variant: "outline", disabled: ui.busy, onClick: closeDialog, children: "Cancel" },
                "cancel",
              ),
              jsx(
                Button,
                { type: "submit", disabled: !canCreate, children: ui.busy ? "Creating…" : "Create" },
                "create",
              ),
            ],
          },
          "footer",
        ),
      ],
    });
  }

  let started = false;
  function start() {
    if (started) return;
    started = true;
    offerLost();
    // Another window may still be waiting: looked at again once its mark would be old.
    globalThis.setTimeout(offerLost, timing.lostMs + timing.aliveMs)?.unref?.();
  }

  let launchMutation;
  function Control() {
    const { React, jsx, jsxs, Fragment, IconButton, Dialog, DialogPopup, useRouter, useMutation, threadCommands, vcs } =
      bindings();
    const on = React.useSyncExternalStore(
      flags.subscribe,
      () => flags.isEnabled(FEATURE),
      () => flags.isEnabled(FEATURE),
    );
    const { open } = React.useSyncExternalStore(subscribeUi, getUi, getUi);
    const projects = React.useSyncExternalStore(onLists, getProjects, getProjects);
    // T3's own hooks, on every render in the same order: which ones there are is fixed per build.
    launchMutation ??= bindings().makeLaunch();
    const quiet = { reportFailure: false };
    t3.router = useRouter();
    t3.launch = useMutation(launchMutation, quiet);
    t3.createWorktree = useMutation(vcs.createWorktree, quiet);
    t3.startTurn = threadCommands?.startTurn ? useMutation(threadCommands.startTurn, quiet) : null;
    t3.rename = threadCommands?.updateMetadata ? useMutation(threadCommands.updateMetadata, quiet) : null;
    React.useEffect(() => {
      if (on) start();
    }, [on]);
    if (!on) return null;
    return jsxs(Fragment, {
      children: [
        jsx(
          IconButton,
          {
            label: LABEL,
            tooltip: LABEL,
            disabled: projects.length === 0,
            onClick: () => void openDialog(),
            "data-t3code-extras-new-branch-button": "",
            children: icon(jsx, jsxs),
          },
          "button",
        ),
        jsx(
          Dialog,
          {
            open,
            onOpenChange: (next) => (next ? undefined : closeDialog()),
            children: jsx(DialogPopup, {
              initialFocus: () => globalThis.document?.getElementById(INPUT_ID) ?? true,
              finalFocus: () => !ui.made,
              children: jsx(Form, {}),
            }),
          },
          "dialog",
        ),
      ],
    });
  }

  // An error in here must not take T3's sidebar with it.
  let Boundary = null;
  function Button(props) {
    const { React, jsx } = bindings();
    Boundary ??= class extends React.Component {
      constructor(own) {
        super(own);
        this.state = { failed: false };
      }
      static getDerivedStateFromError() {
        return { failed: true };
      }
      componentDidCatch(error) {
        warn("the button failed", error);
      }
      render() {
        return this.state.failed ? null : this.props.children;
      }
    };
    return jsx(Boundary, { children: jsx(Control, props) });
  }

  return {
    Button,
    sync,
    internals: {
      t3,
      latest,
      timing,
      entries,
      entryOf,
      openProject,
      threadFor,
      actionsFor,
      getUi,
      setUi,
      setText,
      openDialog,
      providerState,
      closeDialog,
      chooseProject,
      create,
      nameNote,
      foundNow,
      offerLost,
      send,
      getLocal,
      setLocal,
      Form,
      Control,
    },
  };
}
