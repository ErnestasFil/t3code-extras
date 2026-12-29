// "Reviews" and "My PRs" at the top of T3 Code's sidebar, running inside T3 Code. Injected with
// Function.prototype.toString, so it must stay self-contained: T3's bindings come in through
// `getPage()` (found by locate.mjs), the on/off switch through `flags`, the user's choices through
// `settings` (settings-store.js), the review-time rules through `rules` (rules.js), the row looks
// through `views` (views.js), the app-protocol route through `config` ({ route }) and the setup lock
// store's factory through `makeLockStore` (setup-lock-store.js).
//
// What it shows comes from T3's main process (service.js): the page sends T3's project roots and
// the threads' worktree folders, the main process reads worky.json, the branches and Worky's working
// hours, and asks GitHub through gh. The countdowns are worked out here, so they tick between checks.
//
// Clicking a row opens the PR's thread; without one it opens a new, empty thread on a worktree of
// the PR's head branch, the way T3's own "check out pull request" does (T3's server makes the
// worktree and runs the project's setup script for the thread). The thread opens at once, locked
// until that script is done (T3's terminal metadata says when; "Use now" unlocks it early). Nothing
// is sent to an agent. The thread is remembered, so the next click opens it again. Without T3's
// checkout the thread gets a worktree from the head branch, on a branch T3 names.
//
// Local state (localStorage, shared by the windows): which PRs were seen, opened, hidden or
// snoozed, which thread a click made, which pop-ups fired, and which lists are collapsed.
export function createReviewRemindersClient(getPage, flags, settings, rules, views, config, makeLockStore) {
  const FEATURE = "review-reminders";
  const STATE_KEY = "t3code-extras:reviews:state:v1";
  const MINUTE = 60 * 1000;
  const TICK_MS = 60 * 1000;
  const BACKGROUND_MS = 15 * MINUTE;
  const SNOOZE_MS = 60 * MINUTE;
  const KEEP_MS = 45 * 24 * 60 * MINUTE;
  const MAX_POPUPS = 3;
  const MAX_PROJECTS = 200; // per check
  const TITLE_MAX = 100; // T3's own thread titles stop at 100 characters
  const TITLE_KEEP_MS = 7 * 24 * 60 * MINUTE; // a draft never sent: forgotten after a week
  const TITLE_WATCH_MS = 10 * MINUTE; // after the rename, T3's first title may still land
  const TITLE_SETTLE_MS = 15 * 1000; // a rename reaches the sidebar's threads within this

  let page = null;
  const bindings = () => (page ??= getPage());

  // ---------------------------------------------------------------- the main process's answer
  // { answer, checking, error }
  let state = { answer: null, checking: false, error: null };
  const listeners = new Set();
  const setState = (changes) => {
    state = { ...state, ...changes };
    for (const listener of [...listeners]) listener();
  };
  const subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const getState = () => state;

  async function request(action, method, body) {
    const response = await globalThis.fetch(config.route + action, {
      method,
      cache: "no-store",
      headers: { "x-t3code-extras": "1", ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!(response.headers.get("content-type") ?? "").includes("application/json")) return null;
    const answer = await response.json();
    return answer?.t3codeExtrasReviews === 1 ? answer : null;
  }

  // ---------------------------------------------------------------- local state
  // baselines: { "reviews:<repo>" | "mine:<repo>": ms } when that list's pop-ups started, so a
  // project added (or My PRs turned on) later doesn't burst its old events as pop-ups.
  const EMPTY = {
    seen: {},
    firstSeen: {},
    opened: {},
    hidden: {},
    snoozed: {},
    fired: {},
    collapsed: {},
    baselines: {},
    // "<environmentId>|<threadId>": { title, at, tracked, renamedAt, regenerated, tries }: the pull
    // request's title for a thread made from a row, until T3 has it (see applyTitles).
    titles: {},
    // <pull request url>: { environmentId, threadId, draftId, branch, worktreePath, checkedOut, at }:
    // the thread a click made for it (see remember).
    made: {},
  };
  let local = null;
  const localListeners = new Set();
  function getLocal() {
    if (local === null) {
      let saved = null;
      try {
        saved = JSON.parse(globalThis.localStorage?.getItem(STATE_KEY) ?? "null");
      } catch {
        // unreadable: start over
      }
      local = { ...EMPTY };
      if (saved && typeof saved === "object")
        for (const key of Object.keys(EMPTY))
          if (saved[key] && typeof saved[key] === "object") local[key] = { ...saved[key] };
    }
    return local;
  }
  // The pull requests of the last answer: what they fired or hid is kept while they are open.
  let liveUrls = new Set();
  const urlOf = (key) => /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+/.exec(key)?.[0] ?? key;
  function setLocal(update) {
    const next = { ...getLocal() };
    update(next);
    // Old entries go, so the stored state stays small; those of open pull requests stay.
    const now = Date.now();
    const cutoff = now - KEEP_MS;
    const keep = ([key, at]) => at > cutoff || liveUrls.has(urlOf(key));
    for (const key of ["seen", "firstSeen", "opened", "fired", "hidden"])
      next[key] = Object.fromEntries(Object.entries(next[key]).filter(keep));
    next.snoozed = Object.fromEntries(Object.entries(next.snoozed).filter(([, until]) => until > now));
    next.titles = Object.fromEntries(Object.entries(next.titles).filter(([, w]) => w?.at > now - TITLE_KEEP_MS));
    next.made = Object.fromEntries(Object.entries(next.made).filter(([url, m]) => keep([url, m?.at])));
    local = next;
    try {
      globalThis.localStorage?.setItem(STATE_KEY, JSON.stringify(next));
    } catch {
      // full or blocked: kept until the app reloads
    }
    for (const listener of [...localListeners]) listener();
  }
  const subscribeLocal = (listener) => {
    localListeners.add(listener);
    return () => localListeners.delete(listener);
  };
  globalThis.window?.addEventListener("storage", (event) => {
    if (event.key !== STATE_KEY) return;
    local = null;
    for (const listener of [...localListeners]) listener();
  });

  // ---------------------------------------------------------------- what the sidebar gave us
  // The newest props, for the poller (it runs outside React).
  const latest = { projects: [], threads: [] };

  // The sidebar's threads as of its last render. T3's sidebar is compiled: the element our section
  // is in is only made again when T3's own list looks different, so its `threads` prop can be old
  // while a thread started or finished. The sidebar's component does run on every change of a
  // thread, and hands them over here (locate.mjs, `sync`); the section subscribes to them. Told
  // after the render, never during it. null: a T3 build without that place, the prop is used.
  let liveThreads = null;
  let liveQueued = false;
  const liveListeners = new Set();
  function syncThreads(threads) {
    if (!Array.isArray(threads)) return;
    if (liveThreads?.length === threads.length && threads.every((t, i) => t === liveThreads[i])) return;
    liveThreads = threads;
    if (liveQueued) return;
    liveQueued = true;
    globalThis.queueMicrotask(() => {
      liveQueued = false;
      for (const listener of [...liveListeners]) listener();
    });
  }
  const subscribeThreads = (listener) => {
    liveListeners.add(listener);
    return () => liveListeners.delete(listener);
  };
  const getLiveThreads = () => liveThreads;

  const rootOf = (project) => (typeof project?.workspaceRoot === "string" ? project.workspaceRoot : null);
  const projectKey = (project) => `${project.environmentId ?? ""}:${project.id ?? ""}`;
  // Threads that count: not archived or deleted, not a subagent's or a side chat (forks count).
  const usableThread = (t) =>
    t &&
    typeof t.id === "string" &&
    !t.archivedAt &&
    !t.deletedAt &&
    !["subagent", "sideChat"].includes(t.lineage?.relationshipToParent ?? t.relationshipToParent) &&
    t.lineage?.sideChat !== true;

  // A project's own settings from Labs (settings.projects, keyed "<repo>|<root>"), found by its
  // folder: the repo is only known once the main process answered.
  // T3's own idea of a project's repository ("github.com/owner/name"), when it has one.
  const identityOf = (p) =>
    typeof p?.repositoryIdentity?.canonicalKey === "string" ? p.repositoryIdentity.canonicalKey : null;

  function checkBody(reason = "tick") {
    const prefs = settings.get();
    const projects = (latest.projects ?? []).filter((p) => rootOf(p)).slice(0, MAX_PROJECTS);
    const paths = new Set(projects.map(rootOf));
    for (const t of latest.threads ?? [])
      if (usableThread(t) && typeof t.worktreePath === "string") paths.add(t.worktreePath);
    return {
      projects: projects.map((p) => ({
        key: projectKey(p),
        root: rootOf(p),
        title: p.title ?? p.name ?? null,
        identity: identityOf(p),
      })),
      // Per repository, shared by every T3 project of it (worktree projects included).
      repoSettings: Object.fromEntries(
        Object.entries(prefs.projects ?? {}).map(([repo, own]) => [
          repo,
          { enabled: own.enabled, intervalMinutes: own.intervalMinutes, mine: own.mine },
        ]),
      ),
      defaults: {
        timedMinutes: prefs.intervalMinutes,
        otherMinutes: prefs.otherIntervalMinutes,
        others: prefs.others,
        mine: prefs.mine,
      },
      paths: [...paths].slice(0, 500),
      reason,
    };
  }

  // ---------------------------------------------------------------- polling
  // One shared one-minute tick per window. The main process decides which repositories are due
  // (each project's own interval) and makes at most one gh call a minute for all windows. While T3
  // is in the background or the sidebar is hidden, only one check every 15 minutes goes out (so
  // pop-ups still come); coming back to the front checks at once.
  let inflight = null;
  let timer = null;
  let deferred = null;
  let mounted = 0;
  let lastSent = 0;

  const visible = () => {
    const doc = globalThis.document;
    if (!doc) return true;
    return doc.visibilityState !== "hidden" && (typeof doc.hasFocus !== "function" || doc.hasFocus());
  };

  function schedule() {
    globalThis.clearTimeout(timer);
    timer = null;
    if (mounted === 0) return;
    timer = globalThis.setTimeout(tick, TICK_MS);
    timer?.unref?.();
  }

  function tick() {
    if (visible() || Date.now() - lastSent >= BACKGROUND_MS) void refresh();
    else schedule();
  }

  function refresh({ force = false, reason = force ? "force" : "tick" } = {}) {
    if (inflight) return inflight;
    lastSent = Date.now();
    setState({ checking: true });
    const body = checkBody(reason);
    askedRoots = new Set(body.projects.map((p) => p.root));
    inflight = request("check", "POST", body)
      .then((answer) => {
        if (!answer) throw new Error("No answer from T3 Code's main process.");
        liveUrls = new Set(
          Object.values(answer.byRepo ?? {}).flatMap((data) =>
            [...(data.requests ?? []), ...(data.mine ?? [])].map((pr) => pr.url),
          ),
        );
        setState({ answer, checking: false, error: null });
        settings.touchProjects?.((answer.projects ?? []).filter((p) => p.repo).map((p) => p.repo));
        notifyChanges();
        // ⟳ inside the one-minute floor: asked again once the floor is over.
        globalThis.clearTimeout(deferred);
        deferred = null;
        if (reason === "force" && answer.nextCheckAt > Date.now() && mounted > 0) {
          deferred = globalThis.setTimeout(() => void refresh({ force: true }), answer.nextCheckAt - Date.now() + 500);
          deferred?.unref?.();
        }
      })
      .catch((error) => setState({ checking: false, error: String(error?.message ?? error) }))
      .finally(() => {
        inflight = null;
        schedule();
        checkNewProjects();
      });
    return inflight;
  }

  // Projects the last check didn't have: T3 draws its sidebar before its projects are loaded, so the
  // check at the start may find none, and the section would stay away until the next one. Asked at
  // once, or right after the check under way.
  let askedRoots = new Set();
  const rootsOf = (projects) => (projects ?? []).map(rootOf).filter(Boolean).slice(0, MAX_PROJECTS);
  function checkNewProjects() {
    if (mounted === 0 || inflight) return;
    if (rootsOf(latest.projects).some((root) => !askedRoots.has(root))) void refresh();
  }

  // Back to the front: a "focus" check (every repository at least half way to due) only after
  // being away for at least the shortest interval in use; a quick look elsewhere is a plain tick.
  let awaySince = null;
  function focusReason(now, away, answer) {
    if (!answer) return "focus";
    const minutes = (answer.projects ?? [])
      .filter((p) => p.enabled !== false && p.repo && Number.isFinite(p.intervalMinutes))
      .map((p) => p.intervalMinutes);
    const shortest = (minutes.length ? Math.min(...minutes) : 5) * MINUTE;
    return away !== null && now - away >= shortest ? "focus" : "tick";
  }
  const onFocus = () => {
    const reason = focusReason(Date.now(), awaySince, state.answer);
    awaySince = null;
    void refresh({ reason });
  };
  const onBlur = () => void (awaySince ??= Date.now());
  const onVisibility = () => (globalThis.document?.visibilityState === "visible" ? onFocus() : onBlur());

  // One poll per window, however many sections are mounted.
  function start() {
    mounted++;
    if (mounted > 1) return;
    globalThis.window?.addEventListener("focus", onFocus);
    globalThis.window?.addEventListener("blur", onBlur);
    globalThis.document?.addEventListener?.("visibilitychange", onVisibility);
    watchDrafts();
    void refresh({ reason: "focus" });
  }
  function stop() {
    mounted = Math.max(0, mounted - 1);
    if (mounted > 0) return;
    globalThis.window?.removeEventListener("focus", onFocus);
    globalThis.window?.removeEventListener("blur", onBlur);
    globalThis.document?.removeEventListener?.("visibilitychange", onVisibility);
    unwatchDrafts?.();
    unwatchDrafts = null;
    globalThis.clearTimeout(timer);
    globalThis.clearTimeout(deferred);
    timer = deferred = null;
  }

  // HH:MM on this Mac's clock.
  const clockText = (time) =>
    new Date(time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

  // ---------------------------------------------------------------- the lists
  const basename = (p) =>
    String(p ?? "")
      .split("/")
      .filter(Boolean)
      .at(-1) ?? "";
  const timeOf = (iso) => {
    const t = Date.parse(iso ?? "");
    return Number.isFinite(t) ? t : 0;
  };

  function threadUrls(t) {
    const urls = [];
    for (const link of [
      t.linkedPullRequest,
      t.branchPullRequest,
      ...(Array.isArray(t.pullRequests) ? t.pullRequests : []),
    ])
      if (typeof link?.url === "string") urls.push(link.url);
    return urls;
  }

  // The thread for a pull request: a usable thread of one of the repository's projects that is
  // linked to the pull request, or whose worktree (or, without one, the project folder) or branch
  // is the pull request's head branch. The most recently updated one. A branch says nothing for a
  // pull request from a fork (its `main` is not ours) or one whose head is the default branch
  // (every thread on the project folder would match): those match by their link only. The thread a
  // click made for the pull request (`made`) always counts: T3 may have put it on a branch of its own.
  function findThread(pr, group, threads, rootByProject, branches, made) {
    const own = made?.[pr.url];
    const head = pr.headRefName;
    const byBranch = Boolean(head) && !pr.crossRepository && head !== group.defaultBranch;
    const matches = [];
    for (const t of threads ?? []) {
      if (!usableThread(t)) continue;
      if (own && t.id === own.threadId && t.environmentId === own.environmentId) {
        matches.push(t);
        continue;
      }
      const root = rootByProject.get(`${t.environmentId ?? ""}:${t.projectId ?? ""}`);
      if (!root || !group.roots.includes(root)) continue;
      const folder = typeof t.worktreePath === "string" && t.worktreePath ? t.worktreePath : root;
      if (threadUrls(t).includes(pr.url) || (byBranch && (branches?.[folder] === head || t.branch === head)))
        matches.push(t);
    }
    matches.sort((a, b) => timeOf(b.updatedAt ?? b.createdAt) - timeOf(a.updatedAt ?? a.createdAt));
    return matches[0] ?? null;
  }

  // What the pull request's thread is doing, for its row: { state, note }. `state` is one of
  // views.THREAD_STATES, or null for the plain "thread"; `note` says it in the hover card.
  // The status is T3's own: the function its sidebar rows get theirs from (locate.mjs,
  // threadStatus), so a turn, a queued one, a subagent or background work count here as they do
  // there. T3 forgets a failure once the thread was visited after it, and marks a finished thread
  // only until then; the row keeps both until the next turn, so it's asked as if never visited.
  // T3's "ready" is anything at rest: the last run's own status tells done from stopped or never run.
  const THREAD_NOTES = {
    preparing: ["working", "Working: the thread is being set up"],
    working: ["working", "Working: a turn is running or queued"],
    waiting: ["working", "Working: waits for background work or another thread"],
    approval: ["needs", "Needs you: it asks for your approval"],
    input: ["needs", "Needs you: it has a question for you"],
    action: ["needs", "Needs you: it waits for something only you can do"],
    request: ["needs", "Needs you: a guest's message waits for your OK"],
    failed: ["failed", "Failed: the last turn stopped with an error"],
    limited: ["failed", "Failed: the last turn stopped at a usage limit"],
    connecting: [null, "T3 Code is connecting to it"],
    reconnecting: [null, "T3 Code is connecting to it"],
    offline: [null, "T3 Code isn't connected to it now"],
  };
  const RUN_NOTES = {
    completed: ["done", "Done: the thread's last turn finished. It says nothing about the pull request"],
    failed: THREAD_NOTES.failed,
    interrupted: [null, "The last turn was stopped"],
    cancelled: [null, "The last turn was stopped"],
  };
  // A result from before the review was asked for says nothing about what is asked now, so it gives
  // way to that. `askedSince` (rules.js, for the row's pull request and reviewer) tells for the time the
  // last turn started; My PRs has none. Working and needs you are about now: they always stay.
  const ASKED_NOTES = {
    again: ["again", "Requested again after this thread's last turn"],
    requested: [null, "The review was requested after this thread's last turn"],
    ready: [null, "Marked ready for review after this thread's last turn"],
  };
  const RESULTS = [...Object.values(RUN_NOTES), THREAD_NOTES.limited];
  function threadStateOf(thread, askedSince = null) {
    let status = null;
    try {
      status = thread ? bindings().threadStatus?.({ ...thread, lastVisitedAt: undefined }) : null;
    } catch {
      // Not the fields T3's function reads: the plain "thread".
    }
    const known = (notes, key) => (typeof key === "string" && Object.hasOwn(notes, key) ? notes[key] : null);
    const found =
      status === "ready"
        ? thread.latestRun === null
          ? [null, "Nothing has run in it yet"]
          : known(RUN_NOTES, thread.latestRun?.status)
        : known(THREAD_NOTES, status);
    const run = thread?.latestRun;
    const asked = RESULTS.includes(found) ? askedSince?.(run?.startedAt ?? run?.requestedAt) : null;
    const [state, note] = ASKED_NOTES[asked] ?? found ?? [];
    return { state: state ?? null, note: note ?? null };
  }

  // The working hours: set in Labs, else Worky's VS Code settings when there are any, else the default.
  function scheduleOf(answer, prefs) {
    if (prefs?.hours) return rules.schedule(prefs.hours, "labs");
    const hours = answer?.hours;
    return hours?.found
      ? rules.schedule({ workingHours: hours.workingHours, timeZone: hours.timeZone })
      : rules.schedule({});
  }

  // Everything the section shows, from the last answer. Pure apart from `now` (a whole minute:
  // the countdowns change once a minute, and the model is cached for that minute).
  //   reviewGroups: projects with review time first (by their most urgent pull request), then the
  //   others (by their oldest request).
  let cached = null;
  function build(answer, projects, threads, prefs, store, now) {
    if (!answer) return null;
    const minute = Math.floor(now / MINUTE) * MINUTE;
    const c = cached;
    if (
      c &&
      c.answer === answer &&
      c.projects === projects &&
      c.threads === threads &&
      c.prefs === prefs &&
      c.store === store &&
      c.minute === minute
    )
      return c.model;
    const model = compute(answer, projects, threads, prefs, store, minute);
    cached = { answer, projects, threads, prefs, store, minute, model };
    return model;
  }

  function compute(answer, projects, threads, prefs, store, now) {
    const s = scheduleOf(answer, prefs);
    const viewer = answer.viewer ?? null;
    const t3ByRoot = new Map();
    const rootByProject = new Map();
    for (const p of projects ?? []) {
      const root = rootOf(p);
      if (!root) continue;
      if (!t3ByRoot.has(root)) t3ByRoot.set(root, p);
      rootByProject.set(projectKey(p), root);
    }
    const groups = new Map();
    const problems = [];
    // One group per repository (T3 may have several projects of one: worktree projects); the main
    // checkout first, so it gives the group its name, icon and review time.
    const ordered = [...(answer.projects ?? [])].sort(
      (a, b) => Boolean(a.worktree) - Boolean(b.worktree) || String(a.root).length - String(b.root).length,
    );
    const extraRoots = [];
    for (const p of ordered) {
      const t3 = t3ByRoot.get(p.root) ?? null;
      const name = p.repo ?? t3?.title ?? t3?.name ?? basename(p.root);
      if (p.error) {
        problems.push({ key: p.root, name, message: p.error.message, file: p.error.file ?? null, root: p.root });
        // Still one of the repository's folders: its threads count for the repository's PRs.
        if (p.repo) extraRoots.push([p.repo.toLowerCase(), p.root]);
        continue;
      }
      if (!p.repo || p.enabled === false) continue;
      const group = groups.get(p.repo.toLowerCase());
      if (group) {
        group.roots.push(p.root);
        group.mineOn ||= p.mine !== false;
        group.defaultBranch ??= p.defaultBranch ?? null;
        // Two folders of one repository: the one with review time sets it.
        if (!group.config && p.config) group.config = p.config;
      } else
        groups.set(p.repo.toLowerCase(), {
          repo: p.repo,
          name,
          t3,
          roots: [p.root],
          config: p.config ?? null,
          defaultBranch: p.defaultBranch ?? null,
          mineOn: p.mine !== false,
          items: [],
          team: [],
          mine: [],
        });
    }
    for (const [repo, root] of extraRoots) groups.get(repo)?.roots.push(root);
    const warnMinutes = prefs.warnMinutes;
    for (const group of groups.values()) {
      const data = answer.byRepo?.[group.repo];
      if (!data) continue;
      for (const pr of data.requests ?? []) {
        if (rules.sameLogin(pr.author, viewer) || pr.isDraft) continue;
        const direct = (pr.requested ?? []).some((r) => rules.sameLogin(r.login, viewer));
        const item = rules.review(pr, { config: group.config, viewer, schedule: s, now, warnMinutes, team: !direct });
        const start = rules.requestStart(pr, viewer);
        if (store.hidden[pr.url] !== undefined && store.hidden[pr.url] >= start) continue;
        if ((store.snoozed[pr.url] ?? 0) > now) continue;
        const entry = {
          pr,
          item,
          start,
          thread: findThread(pr, group, threads, rootByProject, answer.branches, store.made),
          askedSince: (at) => rules.askedSince(pr, direct ? viewer : null, at),
          group,
        };
        (direct ? group.items : group.team).push(entry);
      }
      group.items.sort((a, b) => rules.urgencyKey(a.item) - rules.urgencyKey(b.item));
      if (prefs.mine && group.mineOn)
        for (const pr of data.mine ?? []) {
          if (pr.merged === true || pr.state === "MERGED" || pr.state === "CLOSED") continue; // never listed
          const seenAt = store.seen[pr.url] ?? store.firstSeen[pr.url] ?? now;
          const status = rules.mine(pr, { viewer, seenAt, config: group.config, schedule: s, now, warnMinutes });
          // Only what needs the user: waiting ones when asked for, an approved one until it's been
          // opened or seen (back when something new happens: a new approval, comment, CI, conflict).
          if (!status.attention && !prefs.mineWaiting) continue;
          if (status.status === "approved" && status.settledAt) {
            const looked = Math.max(store.opened[pr.url] ?? 0, store.seen[pr.url] ?? 0);
            if (looked >= status.settledAt) continue;
          }
          const activity = Math.max(timeOf(pr.updatedAt), ...(pr.comments ?? []).map((c) => timeOf(c.at)));
          group.mine.push({
            pr,
            status,
            activity,
            thread: findThread(pr, group, threads, rootByProject, answer.branches, store.made),
            group,
          });
        }
      group.mine.sort((a, b) => b.activity - a.activity);
    }
    const all = [...groups.values()];
    const best = (g) => (g.items.length ? rules.urgencyKey(g.items[0].item) : Number.MAX_SAFE_INTEGER);
    const reviewGroups = all
      .filter((g) => g.items.length || (prefs.team !== "hide" && g.team.length))
      .sort((a, b) => Boolean(b.config) - Boolean(a.config) || best(a) - best(b));
    const mineGroups = all.filter((g) => g.mine.length).sort((a, b) => b.mine[0].activity - a.mine[0].activity);
    // Every open pull request of the user's (shown or not): their comments count as new from when
    // they were first seen.
    const allMine = prefs.mine
      ? all.filter((g) => g.mineOn).flatMap((g) => (answer.byRepo?.[g.repo]?.mine ?? []).map((pr) => pr.url))
      : [];
    const mineFetched = prefs.mine && all.some((g) => g.mineOn && answer.byRepo?.[g.repo]?.mineFetched);
    const items = reviewGroups.flatMap((g) => g.items);
    return {
      schedule: s,
      viewer,
      reviewGroups,
      mineGroups,
      problems,
      items,
      count: items.length,
      teamCount: all.reduce((n, g) => n + g.team.length, 0),
      mineCount: mineGroups.reduce((n, g) => n + g.mine.length, 0),
      allMine,
      mineFetched,
      mineNew: mineGroups.reduce((n, g) => n + g.mine.filter((m) => m.status.unseen > 0).length, 0),
      projectCount: (answer.projects ?? []).filter((p) => p.enabled !== false).length,
      repos: all.map((g) => g.repo),
    };
  }

  // T3's mutation that checks a pull request out for a thread, made once (null when this T3 build
  // has none). Whether it exists never changes, so the hook using it is called on every render or never.
  let mutation;
  function prepareMutation() {
    if (mutation === undefined)
      try {
        mutation = bindings().makePrepareMutation?.() ?? null;
      } catch (error) {
        console.warn("[t3code-extras reviews] T3's pull request checkout is not available", error);
        mutation = null;
      }
    return mutation;
  }

  // T3's thread command for "Rename thread" (null without it). Fixed per build, as above.
  let renameCommandValue;
  function renameMutation() {
    if (renameCommandValue === undefined)
      try {
        renameCommandValue = bindings().threadCommands?.updateMetadata ?? null;
      } catch {
        renameCommandValue = null;
      }
    return renameCommandValue;
  }

  // ---------------------------------------------------------------- the open thread
  // What T3 shows now, from its router: "thread:<environment>|<thread>" or "draft:<draft>", null on
  // any other page. A string, so a render only follows when it changed.
  function openKeyOf(router) {
    let params = null;
    try {
      params = router?.state?.matches?.at?.(-1)?.params;
    } catch {
      // a router of another shape: no row is marked
    }
    if (typeof params?.draftId === "string") return `draft:${params.draftId}`;
    if (typeof params?.threadId !== "string") return null;
    return `thread:${params.environmentId ?? ""}|${params.threadId}`;
  }
  // A click, T3's list, the keyboard and a link all end in the router's "onResolved".
  let routeSource = { router: null, subscribe: null, get: null };
  function openRoute(router) {
    if (routeSource.router !== router || !routeSource.get)
      routeSource = {
        router,
        subscribe: (listener) => {
          try {
            return router?.subscribe?.("onResolved", listener) ?? (() => {});
          } catch {
            return () => {};
          }
        },
        get: () => openKeyOf(router),
      };
    return routeSource;
  }
  // T3 reuses a project's unsent draft: a checkout under way in it comes before what was remembered.
  function draftUrl(draftId) {
    const owns = ([, made]) => made?.draftId === draftId;
    return ([...checkingOut].find(owns) ?? Object.entries(getLocal().made).find(owns))?.[0] ?? null;
  }
  function isOpen({ pr, thread }, openKey) {
    if (!openKey) return false;
    if (openKey.startsWith("draft:")) return draftUrl(openKey.slice("draft:".length)) === pr.url;
    return Boolean(thread) && openKey === `thread:${thread.environmentId ?? ""}|${thread.id}`;
  }

  // T3 scrolls the row of a newly opened thread into view in its list. It has a way to leave the list
  // where it is, for a draft that just became a thread; a click on a row of ours asks for the same
  // (locate.mjs, `inPlace`). T3 asks on every render, with the key of what is open:
  // "<environment>:<thread>", "draft:<draft>", "page:<page>" or null. Only the opening the click leads
  // to is answered: not a later one, nor one after something else was opened or IN_PLACE_MS passed.
  const IN_PLACE_MS = 5000;
  let routeKey; // what T3 showed at its last render
  let awaited = null; // { from, until, matches }
  function stayInPlace({ pr, thread }) {
    const matches = thread && !isPending(pr) ? (key) => key.endsWith(thread.id) : (key) => key.startsWith("draft:");
    awaited = { from: routeKey, until: Date.now() + IN_PLACE_MS, matches };
  }
  function inPlace(key, t3Value) {
    routeKey = key;
    if (!awaited || (key === awaited.from && Date.now() <= awaited.until)) return t3Value;
    const ours = Date.now() <= awaited.until && typeof key === "string" && awaited.matches(key);
    awaited = null;
    return ours || t3Value;
  }

  // ---------------------------------------------------------------- actions
  // Set on every render of the section: T3's hooks only work inside React.
  const actions = { handleNewThread: null, navigate: null, prepare: null, rename: null };

  function openExternal(url) {
    if (typeof url !== "string" || !/^https:\/\/github\.com\//.test(url)) return;
    const bridge = globalThis.window?.desktopBridge;
    if (bridge?.openExternal) void Promise.resolve(bridge.openExternal(url)).catch(() => {});
    else globalThis.window?.open?.(url, "_blank", "noopener");
  }

  function toast(options) {
    try {
      return bindings().toasts?.add?.(options) ?? null;
    } catch {
      return null;
    }
  }
  function updateToast(id, options) {
    try {
      if (id !== null && bindings().toasts?.update) bindings().toasts.update(id, options);
      else toast(options);
    } catch {
      // the toast is gone
    }
  }

  function openThread(thread, pr) {
    if (!thread || !actions.navigate) return false;
    if (pr) setLocal((s) => void (s.opened[pr.url] = Date.now()));
    try {
      void actions.navigate?.({
        to: "/$environmentId/$threadId",
        params: { environmentId: thread.environmentId, threadId: thread.id },
      });
      return true;
    } catch (error) {
      console.warn("[t3code-extras reviews] could not open the thread", error);
      return false;
    }
  }

  // A new, empty thread on a worktree of the pull request's head branch. With T3's pull request
  // checkout available (its preparePullRequestThread, as in its own "check out" action), T3's server
  // checks the branch out into a worktree and starts the project's setup script in the thread's
  // terminal; the draft thread is then pointed at it. Without it, the draft asks for a worktree of
  // that branch, which T3 creates (and sets up) when the first message is sent.
  // The thread opens at once, locked (see the lock store below) until the checkout is done and,
  // when the project has a setup script, until that has finished (see waitForSetup); meanwhile the
  // row says so. One checkout per pull request at a time: a second click while it runs opens the
  // thread it is making.
  const checkingOut = new Map(); // pr.url -> { text: what the row shows, draftId }
  const pendingListeners = new Set();
  const setPending = (url, text, draftId) => {
    if (text) checkingOut.set(url, { text, draftId: draftId ?? checkingOut.get(url)?.draftId ?? null });
    else checkingOut.delete(url);
    for (const listener of [...pendingListeners]) listener();
  };
  let pendingVersion = 0;
  pendingListeners.add(() => (pendingVersion += 1));
  const subscribePending = (listener) => {
    pendingListeners.add(listener);
    return () => pendingListeners.delete(listener);
  };
  const getPendingVersion = () => pendingVersion;
  const isPending = (pr) => checkingOut.has(pr?.url);
  const pendingText = (pr) => checkingOut.get(pr?.url)?.text ?? null;
  // A second click while the checkout runs: the thread being made, without making another.
  function openPending(pr) {
    const draftId = checkingOut.get(pr?.url)?.draftId;
    if (!draftId) return;
    try {
      void Promise.resolve(actions.navigate?.({ to: "/draft/$draftId", params: { draftId } })).catch(() => {});
    } catch (error) {
      console.warn("[t3code-extras reviews] could not open the thread", error);
    }
  }

  // The threads locked while their setup runs (setup-lock-store.js), shared with the chat chunk,
  // where the composer and Quick actions read it (setup-lock.js). In memory only: a reload of T3
  // Code unlocks everything. Without the chat chunk's patch nothing reads it, and the thread is
  // simply open, with the row and the toast saying the setup runs.
  const LOCK_TEXT = "Running setup… You can type once it's done.";
  let lockStoreValue;
  function lockStore() {
    if (lockStoreValue === undefined)
      try {
        lockStoreValue =
          globalThis.__t3xSetupLockStore ??
          (typeof makeLockStore === "function" ? (globalThis.__t3xSetupLockStore = makeLockStore()) : null);
      } catch {
        lockStoreValue = null;
      }
    return lockStoreValue;
  }

  async function newThread(group, pr) {
    if (checkingOut.has(pr.url)) return openPending(pr);
    setPending(pr.url, "Preparing…");
    try {
      await newThreadNow(group, pr);
    } finally {
      setPending(pr.url, null);
    }
  }
  // One checkout at a time per folder (T3's own concurrency does the same when it was found; this
  // also covers builds where it wasn't): a chain of promises per environment + folder. A checkout
  // that never settles holds its folder for `limitMs` at most (T3's call is left running).
  const LANE_MS = 3 * MINUTE;
  const lanes = new Map();
  function serially(key, run, limitMs = LANE_MS) {
    const next = (lanes.get(key) ?? Promise.resolve()).then(run);
    let timeout;
    const held = Promise.race([
      next.catch(() => {}),
      new Promise((resolve) => {
        timeout = globalThis.setTimeout(resolve, limitMs);
        timeout?.unref?.();
      }),
    ]).finally(() => {
      globalThis.clearTimeout(timeout);
      if (lanes.get(key) === held) lanes.delete(key);
    });
    lanes.set(key, held);
    return next;
  }

  // Whether the new thread's setup script is done, from T3's terminal metadata: T3 runs it in the
  // thread's terminal "setup-<script id>", and its metadata says whether that terminal runs a command
  // (hasRunningSubprocess, from the process tree). T3's pull request checkout starts the script and
  // returns without waiting, so this watches it, the way T3's own terminal list shows it running.
  //   - no setup terminal shortly after the checkout: no setup script, done;
  //   - the command ran and the terminal has been idle for SETTLE_MS: done;
  //   - the terminal exited or is gone: done (a failure shows in the thread's terminal);
  //   - nothing ran within QUIET_MS (a script quicker than T3's check): done;
  //   - SETUP_MS at most in all.
  //   - "Use now" pressed (limits.abort settles): "used".
  // Without T3's terminal metadata (another build), done right away.
  const SETUP_MS = 3 * MINUTE;
  // The lock's limit counts from the moment the thread is locked, so a slow checkout (or one
  // queued behind another in the same folder) is within it too. Changeable for the tests.
  const timing = { setupMs: SETUP_MS };
  const APPEAR_MS = 1500;
  const SETTLE_MS = 1500;
  const QUIET_MS = 10 * 1000;
  function watchTerminals(environmentId) {
    let registry = null;
    let atom = null;
    try {
      registry = bindings().atomRegistry;
      atom = bindings().terminals?.metadata?.({ environmentId, input: null }) ?? null;
    } catch {
      atom = null;
    }
    if (!atom || typeof registry?.subscribe !== "function") return null;
    let list = [];
    const listeners = new Set();
    let unsubscribe = null;
    try {
      unsubscribe = registry.subscribe(
        atom,
        (result) => {
          if (result?._tag === "Success" && Array.isArray(result.value)) list = result.value;
          for (const listener of [...listeners]) listener();
        },
        { immediate: true },
      );
    } catch (error) {
      console.warn("[t3code-extras reviews] T3's terminal metadata is not available", error);
      return null;
    }
    return {
      list: () => list,
      onChange: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
      close: () => {
        try {
          unsubscribe?.();
        } catch {
          // gone already
        }
      },
    };
  }
  // Resolves "none" (no setup script), "done", "exited", "timeout" or "used".
  function waitForSetup(watch, threadId, limits = {}) {
    const {
      appearMs = APPEAR_MS,
      settleMs = SETTLE_MS,
      quietMs = QUIET_MS,
      limitMs = SETUP_MS,
      startedAt,
      onRunning,
      abort,
    } = limits;
    if (!watch) return Promise.resolve("none");
    return new Promise((resolve) => {
      let finished = false;
      const started = startedAt ?? Date.now();
      let seen = null; // when the setup terminal was first seen
      let ran = false;
      let idleSince = null;
      let timer = null;
      let stop = null;
      const finish = (how) => {
        if (finished) return;
        finished = true;
        globalThis.clearTimeout(timer);
        stop?.();
        resolve(how);
      };
      void abort?.then(() => finish("used"));
      const terminal = () =>
        watch
          .list()
          .find((t) => t?.threadId === threadId && typeof t.terminalId === "string" && /^setup-/.test(t.terminalId));
      const check = () => {
        if (finished) return;
        const now = Date.now();
        if (now - started >= limitMs) return finish("timeout");
        const t = terminal();
        if (!t) {
          if (seen !== null) return finish("exited");
          if (now - started >= appearMs) return finish("none");
          return schedule(appearMs - (now - started));
        }
        if (seen === null) {
          seen = now;
          onRunning?.(t);
        }
        if (t.status === "exited" || t.status === "error") return finish("exited");
        if (t.hasRunningSubprocess) {
          ran = true;
          idleSince = null;
          return schedule(limitMs - (now - started));
        }
        idleSince ??= now;
        if (ran && now - idleSince >= settleMs) return finish("done");
        if (!ran && now - seen >= quietMs) return finish("done");
        return schedule(
          Math.min(ran ? settleMs - (now - idleSince) : quietMs - (now - seen), limitMs - (now - started)),
        );
      };
      const schedule = (ms) => {
        globalThis.clearTimeout(timer);
        timer = globalThis.setTimeout(check, Math.max(0, ms) + 10);
      };
      stop = watch.onChange(check);
      check();
    });
  }

  // ---------------------------------------------------------------- the new thread's provider
  // Labs' "New thread provider": the repository's own (settings.projects[repo].model: { instanceId,
  // model }, or "t3" for T3's default), else the global one (settings.newThreadModel, null for T3's
  // default). A draft made from a row gets it through T3's draft store, as T3's model picker sets
  // it. Checked against T3's provider instances of the project's environment (providersOf): a
  // choice whose instance or model is gone, or an instance that is off, is passed over silently
  // (the repository's -> the global one -> T3's default).
  function providersOf(environmentId) {
    let list = null;
    try {
      list = bindings().providersOf?.(environmentId) ?? null;
    } catch {
      list = null;
    }
    return Array.isArray(list) ? list : [];
  }
  const usable = (p) => p.enabled !== false && p.installed !== false && p.availability !== "unavailable";
  // For Labs: T3's provider instances of the environments of T3's projects, first seen first.
  // [{ instanceId, name, available, models: [{ slug, name }] }]
  function providerChoices() {
    const environments = [
      ...new Set(latest.projects.map((p) => p?.environmentId).filter((e) => typeof e === "string")),
    ];
    const out = new Map();
    for (const environmentId of environments)
      for (const p of providersOf(environmentId)) {
        if (typeof p?.instanceId !== "string" || out.has(p.instanceId)) continue;
        const models = (Array.isArray(p.models) ? p.models : [])
          .filter((m) => typeof m?.slug === "string")
          .map((m) => ({ slug: m.slug, name: typeof m.name === "string" && m.name.trim() ? m.name : m.slug }));
        const name = typeof p.displayName === "string" && p.displayName.trim() ? p.displayName : p.instanceId;
        out.set(p.instanceId, { instanceId: p.instanceId, name, available: usable(p), models });
      }
    return [...out.values()];
  }
  function chosenModel(environmentId, repo) {
    const prefs = settings.get();
    const providers = providersOf(environmentId);
    const check = (want) => {
      if (!want || typeof want !== "object") return null;
      const p = providers.find((x) => x?.instanceId === want.instanceId);
      if (!p || !usable(p) || !(Array.isArray(p.models) && p.models.some((m) => m?.slug === want.model))) return null;
      return { instanceId: want.instanceId, model: want.model };
    };
    const own = repo ? settings.projectOf?.(repo, prefs)?.model : undefined;
    if (own === "t3") return null;
    return check(own) ?? check(prefs.newThreadModel);
  }
  // True when the draft got the chosen provider; false leaves T3's default (or the user's pick).
  function applyModel(environmentId, draftId, repo) {
    if (!draftId) return false;
    const selection = chosenModel(environmentId, repo);
    if (!selection) return false;
    try {
      const state = bindings().draftStore?.getState?.();
      if (typeof state?.setModelSelection !== "function") return false;
      // T3 reuses the project's unsent draft. If the user picked a model in it themselves (T3's
      // own new-thread code never marks the choice explicit), theirs is kept.
      if (state.getComposerDraft?.(draftId)?.modelSelectionExplicit === true) return false;
      state.setModelSelection(draftId, selection, { explicit: true });
      return true;
    } catch (error) {
      console.warn("[t3code-extras reviews] could not set the new thread's provider", error);
      return false;
    }
  }

  // ---------------------------------------------------------------- the thread a click made
  // Remembered per pull request in the local state (so after a restart too), for the next click on
  // the row. T3's own links aren't enough: without its pull request checkout, T3 puts the thread on
  // a branch of its own, and links the pull request only once the first message is sent. `branch`
  // and `worktreePath` are what its draft was given; `checkedOut` false asks for the checkout again on the next click.
  function remember(pr, environmentId, draft, { branch = null, worktreePath = null, checkedOut = false } = {}) {
    if (!environmentId || !draft?.threadId) return;
    const { threadId, draftId = null } = draft;
    const viewer = state.answer?.viewer ?? null;
    markReview(threadId, viewer && !rules.sameLogin(pr.author, viewer) ? threadId : null);
    setLocal((s) => {
      // T3 reuses a project's unsent draft: it is the last pull request's, and no longer another's.
      s.made = Object.fromEntries(Object.entries(s.made).filter(([, m]) => m.threadId !== threadId));
      s.made[pr.url] = { environmentId, threadId, draftId, branch, worktreePath, checkedOut, at: Date.now() };
    });
  }
  // The threads opened to review someone else's pull request, for "usage by project" (kinds.js): it counts
  // them as reviews. Kept longer than `made`, as usage goes back months. `next` null: `threadId` is none.
  const REVIEW_THREADS_KEY = "t3code-extras:review-threads:v1";
  const MAX_REVIEW_THREADS = 5000;
  function reviewThreads() {
    try {
      const saved = JSON.parse(globalThis.localStorage?.getItem(REVIEW_THREADS_KEY) ?? "[]");
      return Array.isArray(saved) ? saved : [];
    } catch {
      return [];
    }
  }
  function markReview(threadId, next) {
    try {
      const others = reviewThreads().filter((id) => id !== threadId && id !== next);
      const ids = (next ? [...others, next] : others).slice(-MAX_REVIEW_THREADS);
      globalThis.localStorage?.setItem(REVIEW_THREADS_KEY, JSON.stringify(ids));
    } catch {
      // full or blocked: such a thread's kind comes from what T3 knows about it
    }
  }
  const draftSession = (draftId) => {
    try {
      return (draftId && bindings().draftStore?.getState?.().getDraftSession?.(draftId)) || null;
    } catch {
      return null;
    }
  };
  const isDraftOf = (session, m) => session?.threadId === m.threadId && session.promotedTo == null;
  // Is the unsent draft still on what it was given: the worktree checked out for it (T3 may follow a
  // branch change in there), or the branch to make one from? Unknown counts as yes.
  const isOurs = (session, m) =>
    m.worktreePath
      ? session.worktreePath === undefined || session.worktreePath === m.worktreePath
      : !m.branch || session.branch === undefined || session.branch === m.branch;
  // Keeps what is remembered in step with T3's unsent drafts. One taken for something else (T3's "New
  // thread" reuses it and takes the branch off, or the user picks another one) is no longer the pull
  // request's: neither its thread nor its name. One whose first message failed gets a new thread id.
  function checkDrafts() {
    const changes = [];
    for (const [url, m] of Object.entries(getLocal().made)) {
      const session = draftSession(m.draftId);
      if (!session || session.promotedTo != null) continue;
      if (!isOurs(session, m)) changes.push([url, m, null]);
      else if (typeof session.threadId === "string" && session.threadId !== m.threadId)
        changes.push([url, m, session.threadId]);
    }
    if (!changes.length) return;
    setLocal((s) => {
      s.made = { ...s.made };
      s.titles = { ...s.titles };
      for (const [url, m, threadId] of changes) {
        const title = s.titles[titleKey(m.environmentId, m.threadId)];
        delete s.titles[titleKey(m.environmentId, m.threadId)];
        delete s.made[url];
        if (!threadId) {
          markReview(m.threadId, null);
          continue;
        }
        if (reviewThreads().includes(m.threadId)) markReview(m.threadId, threadId);
        s.made[url] = { ...m, threadId };
        if (title) s.titles[titleKey(m.environmentId, threadId)] = title;
      }
    });
  }
  let unwatchDrafts = null;
  function watchDrafts() {
    try {
      checkDrafts();
      unwatchDrafts ??= bindings().draftStore?.subscribe?.(checkDrafts) ?? null;
    } catch (error) {
      console.warn("[t3code-extras reviews] T3's drafts can't be watched", error);
    }
  }
  // The pull request's unsent draft, opened again. Not when its checkout failed and can be retried.
  function openDraft(pr) {
    checkDrafts();
    const m = getLocal().made[pr.url];
    if (!m || !actions.navigate || !isDraftOf(draftSession(m.draftId), m)) return false;
    if (!m.checkedOut && actions.prepare) return false;
    setLocal((s) => void (s.opened[pr.url] = Date.now()));
    try {
      void Promise.resolve(actions.navigate({ to: "/draft/$draftId", params: { draftId: m.draftId } })).catch(() => {});
      return true;
    } catch (error) {
      console.warn("[t3code-extras reviews] could not open the thread", error);
      return false;
    }
  }

  const fallbackOptions = (pr) =>
    pr.headRefName && !pr.crossRepository ? { branch: pr.headRefName, envMode: "worktree" } : undefined;
  // Without T3's checkout: the draft asks T3 for a worktree of the head branch, made when the first
  // message is sent (T3 names that worktree's branch itself). `checkoutPullRequest` makes T3 link the
  // pull request to the thread then, as after its own checkout. A fork's branch isn't in this
  // repository: that draft stays on the project folder. True when the draft asks for the worktree.
  function fallBack(pr, environmentId, draft) {
    const branch = pr.headRefName && !pr.crossRepository ? pr.headRefName : null;
    const state = bindings().draftStore?.getState?.();
    const asks = Boolean(branch && draft?.draftId && state?.setDraftThreadContext);
    remember(pr, environmentId, draft, { branch: asks ? branch : null });
    if (asks)
      state.setDraftThreadContext(draft.draftId, {
        branch,
        worktreePath: null,
        envMode: "worktree",
        workspaceExplicit: true,
        checkoutPullRequest: { url: pr.url, branch },
      });
    return asks;
  }

  async function newThreadNow(group, pr) {
    const project = group?.t3;
    setLocal((s) => void (s.opened[pr.url] = Date.now()));
    if (!project || !actions.handleNewThread) {
      openExternal(pr.url);
      return;
    }
    const ref = { environmentId: project.environmentId, projectId: project.id };
    const store = bindings().draftStore;
    if (!actions.prepare) {
      const made = await actions.handleNewThread(ref, fallbackOptions(pr));
      applyModel(project.environmentId, made?.draftId, group?.repo);
      wantTitle(project.environmentId, made?.threadId, pr);
      fallBack(pr, project.environmentId, made);
      return;
    }
    const id = toast({ type: "loading", title: `Checking out #${pr.number} in a worktree…`, description: pr.title });
    let draft = null;
    // The lock, from the moment the thread opens until its setup is done. "Use now" in the thread
    // (the store's release) ends it early: `used` settles, and the wait below stops.
    const locks = lockStore();
    let locked = false;
    let usedEarly = false;
    let timedOut = false;
    let lockedAt = null;
    let capTimer = null;
    let markUsed = () => {};
    const used = new Promise((resolve) => (markUsed = resolve));
    const owner = {}; // this click's own token: it ends only its own lock
    const unlock = () => {
      globalThis.clearTimeout(capTimer);
      if (locked && draft?.threadId) locks?.delete(draft.threadId, owner);
      locked = false;
    };
    // Watched from before the checkout, so the setup terminal T3 opens during it is seen at once.
    const watch = watchTerminals(project.environmentId);
    try {
      // T3's own "new thread": the draft opens right away.
      draft = await actions.handleNewThread(ref);
      if (!draft?.threadId) throw new Error("T3 Code did not open a thread");
      // T3 reuses the project's new-thread draft. If another pull request is still being set up
      // in it, this one waits its turn instead of sharing (and unlocking) that draft.
      if (locks?.get(draft.threadId)) {
        updateToast(id, {
          type: "error",
          title: `#${pr.number} not checked out yet`,
          description:
            "Another pull request is still being set up in this project's new thread. Try again once it's done.",
        });
        return;
      }
      setPending(pr.url, "Preparing…", draft.draftId);
      applyModel(project.environmentId, draft.draftId, group?.repo);
      wantTitle(project.environmentId, draft.threadId, pr);
      if (locks)
        try {
          locks.set({
            threadId: draft.threadId,
            draftId: draft.draftId ?? null,
            environmentId: project.environmentId,
            text: LOCK_TEXT,
            owner,
            onRelease: () => {
              locked = false;
              usedEarly = true;
              markUsed();
            },
          });
          locked = true;
          lockedAt = Date.now();
          capTimer = globalThis.setTimeout(() => {
            if (!locked) return;
            timedOut = true;
            unlock();
            markUsed();
          }, timing.setupMs);
        } catch (error) {
          console.warn("[t3code-extras reviews] could not lock the new thread", error);
        }
      const prepare = actions.prepare;
      const result = await serially(`${project.environmentId}|${rootOf(project)}`, () =>
        prepare({
          environmentId: project.environmentId,
          input: { cwd: rootOf(project), reference: pr.url, mode: "worktree", threadId: draft.threadId },
        }),
      );
      if (result?._tag !== "Success")
        throw new Error(result?.failure?.message ?? result?.cause?.message ?? "the checkout failed");
      const { branch, worktreePath } = result.value ?? {};
      remember(pr, project.environmentId, draft, { branch, worktreePath, checkedOut: true });
      store?.getState?.().setDraftThreadContext?.(draft.draftId, {
        branch,
        worktreePath,
        envMode: worktreePath ? "worktree" : "local",
        workspaceExplicit: true,
        checkoutPullRequest: { url: pr.url, branch },
      });
      const waited = locked
        ? await waitForSetup(watch, draft.threadId, {
            abort: used,
            startedAt: lockedAt ?? undefined,
            limitMs: timing.setupMs,
            onRunning: () => {
              setPending(pr.url, "Running setup…");
              updateToast(id, {
                type: "loading",
                title: `Running the setup script for #${pr.number}…`,
                description: "The new thread is locked until it's done.",
              });
            },
          })
        : timedOut
          ? "timeout"
          : usedEarly
            ? "used"
            : "none";
      // The limit's own timer and the wait's can both fire at the 3-minute mark: it's a timeout.
      const setup = timedOut ? "timeout" : waited;
      unlock();
      updateToast(id, {
        type: "success",
        title: `Checked out #${pr.number}`,
        description:
          setup === "timeout"
            ? "The setup script is still running after 3 minutes (see the thread's terminal). The thread is unlocked."
            : setup === "used"
              ? "The thread is unlocked; its setup script may still be running (see the thread's terminal)."
              : setup === "none"
                ? "It is in its own worktree, with a new thread open on it."
                : "It is in its own worktree, set up, with a new thread open on it.",
      });
    } catch (error) {
      // Unlocked at once, so the error can be read and acted on in the thread.
      unlock();
      let fallback = false;
      try {
        if (!draft && fallbackOptions(pr)) {
          draft = await actions.handleNewThread(ref, fallbackOptions(pr));
          applyModel(project.environmentId, draft?.draftId, group?.repo);
          wantTitle(project.environmentId, draft?.threadId, pr);
        }
        fallback = fallBack(pr, project.environmentId, draft);
      } catch {
        fallback = false;
      }
      updateToast(id, {
        type: "error",
        title: `Could not check out #${pr.number}`,
        description: `${String(error?.message ?? error)}. ${
          fallback
            ? `The new thread will get a worktree from ${pr.headRefName}, on a branch of its own, when you send the first message.`
            : "The new thread is on the project folder."
        }`,
      });
    } finally {
      unlock();
      watch?.close();
    }
  }

  // A thread made from a row is named after the pull request, as the row shows it: "#123 Title".
  // The draft has no title of its own: T3 names the thread when its first message is sent (from
  // that message, or from the label of a terminal it refers to, such as the setup script's
  // "pnpm"), then lets its title model rename it. So the title is set once the thread exists,
  // through T3's "Rename thread" (which marks it renamed, so T3's naming leaves it alone), and
  // after T3's own title generation is done (its result would replace a title set before). If
  // T3's generation still lands afterwards, it is set again (TITLE_WATCH_MS, 3 times at most). A
  // rename by the user is left alone.
  function threadTitleOf(pr) {
    const text = `#${pr.number} ${String(pr.title ?? "")
      .replace(/\s+/g, " ")
      .trim()}`.trim();
    const chars = [...text];
    return chars.length <= TITLE_MAX
      ? text
      : `${chars
          .slice(0, TITLE_MAX - 1)
          .join("")
          .trimEnd()}…`;
  }
  const titleKey = (environmentId, threadId) => `${environmentId}|${threadId}`;
  function wantTitle(environmentId, threadId, pr) {
    if (!environmentId || !threadId) return;
    setLocal((s) => {
      s.titles = {
        ...s.titles,
        [titleKey(environmentId, threadId)]: { title: threadTitleOf(pr), at: Date.now(), tracked: true },
      };
    });
  }
  const renaming = new Set();
  function changeTitle(key, change) {
    setLocal((s) => {
      const titles = { ...s.titles };
      if (change === null) delete titles[key];
      else if (titles[key]) titles[key] = { ...titles[key], ...change };
      s.titles = titles;
    });
  }
  async function applyTitles(threads = latest.threads, now = Date.now()) {
    const wanted = getLocal().titles;
    if (!actions.rename) return;
    for (const [key, want] of Object.entries(wanted)) {
      if (renaming.has(key)) continue;
      const [environmentId, threadId] = key.split("|");
      const thread = threads.find((t) => t?.id === threadId && (t.environmentId ?? environmentId) === environmentId);
      if (!thread) continue; // still a draft
      // Left by a version that could not rename on this T3 build and didn't watch its drafts: by now
      // the thread may have the user's own name, or never have been the pull request's.
      if (!want.tracked && !want.renamedAt) {
        changeTitle(key, null);
        continue;
      }
      if (thread.titleRegeneration != null) {
        if (want.renamedAt && !want.regenerated) changeTitle(key, { regenerated: true });
        continue; // T3 is naming it: after that
      }
      if (want.renamedAt) {
        // Set already: again only if T3's own naming replaced it since.
        if (thread.title === want.title || now - want.renamedAt > TITLE_WATCH_MS) {
          if (now - want.renamedAt > TITLE_WATCH_MS) changeTitle(key, null);
          continue;
        }
        // Not shown yet: the sidebar hears of the rename a moment later.
        if (!want.regenerated && now - want.renamedAt < TITLE_SETTLE_MS) continue;
        if (!want.regenerated || (want.tries ?? 0) >= 3) {
          changeTitle(key, null); // renamed by the user, or given up
          continue;
        }
      } else if (thread.title === want.title) {
        changeTitle(key, { renamedAt: now, regenerated: false, tries: 0 });
        continue;
      }
      renaming.add(key);
      try {
        const result = await actions.rename({ environmentId, input: { threadId, title: want.title } });
        const ok = result?._tag !== "Failure";
        changeTitle(key, { renamedAt: Date.now(), regenerated: false, tries: (want.tries ?? 0) + 1 });
        if (!ok) console.warn("[t3code-extras reviews] could not name the thread", result);
      } catch (error) {
        console.warn("[t3code-extras reviews] could not name the thread", error);
        changeTitle(key, { tries: (want.tries ?? 0) + 1 });
        if ((want.tries ?? 0) + 1 >= 3) changeTitle(key, null);
      } finally {
        renaming.delete(key);
      }
    }
  }
  // The draft shows that title at once, before T3 has the thread. T3's draft has no title of its
  // own: its sidebar row shows the composer's first line, else the label of a terminal of the
  // thread (the setup script's, "setup-<script id>"), and its chat header shows "New thread". Two
  // small patches ask here (draft-title.mjs): the row through useDraftTitle (this chunk), the
  // header through draftTitle (globalThis.__t3xReviewDraftTitle, from the chunk that makes a
  // draft's thread). The title is the one waiting above, so it shows until applyTitles has set it
  // on the thread.
  function draftTitle(environmentId, threadId) {
    if (typeof environmentId !== "string" || typeof threadId !== "string") return null;
    const title = getLocal().titles[titleKey(environmentId, threadId)]?.title;
    return typeof title === "string" && title.length > 0 ? title : null;
  }
  function draftTitleById(draftId) {
    try {
      const session = draftSession(draftId);
      if (!session || session.promotedTo != null) return null;
      return draftTitle(session.environmentId, session.threadId);
    } catch {
      return null;
    }
  }
  // A hook, called on every render of T3's draft row: subscribed to the titles, so the row shows
  // one as soon as a click sets it. T3's label when there is none.
  function useDraftTitle(draftId, label) {
    let React = null;
    try {
      React = bindings().React;
    } catch {
      React = null;
    }
    if (typeof React?.useSyncExternalStore === "function")
      React.useSyncExternalStore(subscribeLocal, getLocal, getLocal);
    return draftTitleById(draftId) ?? label;
  }
  let titlesTimer = null;
  function scheduleTitles() {
    if (titlesTimer !== null || !Object.keys(getLocal().titles).length) return;
    titlesTimer = globalThis.setTimeout(() => {
      titlesTimer = null;
      void applyTitles();
    }, 0);
  }

  function openOrCreate(entry) {
    if (isPending(entry.pr)) return openPending(entry.pr);
    if (openThread(entry.thread, entry.pr) || openDraft(entry.pr)) return;
    void newThread(entry.group, entry.pr);
  }

  // A click on a row, and what its menu opens. Pop-ups open threads too, but not from the sidebar.
  function openFromRow(entry) {
    stayInPlace(entry);
    openOrCreate(entry);
  }
  function newFromRow(entry) {
    stayInPlace({ pr: entry.pr, thread: null });
    void newThread(entry.group, entry.pr);
  }

  function snooze(pr) {
    setLocal((s) => void (s.snoozed[pr.url] = Date.now() + SNOOZE_MS));
  }
  // Hidden until it is requested again.
  function hide(entry) {
    setLocal((s) => void (s.hidden[entry.pr.url] = entry.start));
  }
  function markSeen(pr) {
    setLocal((s) => {
      s.seen[pr.url] = Date.now();
      s.opened[pr.url] = Date.now();
    });
  }

  // The reviewers' comments as a draft for the agent: never sent from here.
  function reviewCommentsText(pr, viewer) {
    const lines = [`Review comments on #${pr.number} ${pr.title} (${pr.url}):`, ""];
    const comments = (pr.comments ?? [])
      .filter((c) => !rules.sameLogin(c.author, viewer) && c.body.trim() && !c.summary)
      .sort((a, b) => timeOf(a.at) - timeOf(b.at));
    for (const c of comments) {
      const where = c.path ? ` on ${c.path}${c.line ? `:${c.line}` : ""}` : c.review ? " (review)" : "";
      lines.push(`- ${c.author}${where}: ${c.body.trim().replace(/\n+/g, "\n  ")}`);
    }
    return comments.length ? lines.join("\n") : null;
  }

  // The pull request's comments in full (every review thread), else those polled.
  async function fullComments(pr) {
    try {
      const answer = await request("comments", "POST", { repo: pr.repo || repoOfUrl(pr), number: pr.number });
      if (Array.isArray(answer?.comments)) return { ...pr, comments: answer.comments };
    } catch {
      // the polled ones then
    }
    return pr;
  }
  const repoOfUrl = (pr) => /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(pr.url ?? "")?.[1] ?? "";

  async function sendComments(entry, viewer) {
    entry = { ...entry, pr: await fullComments(entry.pr) };
    const text = reviewCommentsText(entry.pr, viewer);
    if (!text) {
      toast({
        type: "info",
        title: "No review comments to send",
        description: `#${entry.pr.number} has no comments from reviewers.`,
      });
      return;
    }
    const store = bindings().draftStore;
    if (!entry.thread || !store?.getState?.().setPrompt) {
      void globalThis.navigator?.clipboard?.writeText?.(text);
      toast({
        type: "info",
        title: "Review comments copied",
        description: "There's no thread to put them in; paste them where you need them.",
      });
      return;
    }
    const target = { environmentId: entry.thread.environmentId, threadId: entry.thread.id };
    const current = store.getState().getComposerDraft?.(target)?.prompt ?? "";
    // Added below whatever is in the composer already; the user sends it (or not).
    store.getState().setPrompt(target, current.trim() ? `${current.replace(/\s+$/, "")}\n\n${text}` : text);
    markSeen(entry.pr);
    stayInPlace(entry);
    openThread(entry.thread, entry.pr);
    toast({ type: "success", title: "Review comments are in the composer", description: "Read them over, then send." });
  }

  // The native context menu (T3's own), or a small menu in the page outside the desktop app.
  let menu = null; // { x, y, items, onPick }
  const menuListeners = new Set();
  const setMenu = (next) => {
    menu = next;
    for (const listener of [...menuListeners]) listener();
  };
  async function showMenu(event, items, onPick) {
    event.preventDefault?.();
    const bridge = globalThis.window?.desktopBridge;
    const position = { x: Math.round(event.clientX ?? 0), y: Math.round(event.clientY ?? 0) };
    if (bridge?.showContextMenu) {
      try {
        const picked = await bridge.showContextMenu(
          items.map(({ id, label }) => ({ id, label })),
          position,
        );
        const id = typeof picked === "string" ? picked : (picked?.value ?? picked?.id ?? null);
        if (id) onPick(id);
        return;
      } catch {
        // fall back to the page's own menu
      }
    }
    setMenu({ ...position, items, onPick });
  }

  function reviewMenu(event, entry) {
    void showMenu(
      event,
      [
        { id: "new", label: "New thread" },
        { id: "github", label: "Open on GitHub" },
        { id: "snooze", label: "Snooze 1h" },
        { id: "hide", label: "Hide this PR" },
      ],
      (id) => {
        if (id === "new") newFromRow(entry);
        if (id === "github") openExternal(entry.pr.url);
        if (id === "snooze") snooze(entry.pr);
        if (id === "hide") hide(entry);
      },
    );
  }

  function mineMenu(event, entry, viewer) {
    const items = [entry.thread ? { id: "open", label: "Open thread" } : { id: "new", label: "New thread" }];
    if (entry.thread) items.push({ id: "send", label: "Send review comments to thread" });
    items.push({ id: "github", label: "Open on GitHub" }, { id: "seen", label: "Mark as seen" });
    void showMenu(event, items, (id) => {
      if (id === "open") {
        stayInPlace(entry);
        openThread(entry.thread, entry.pr);
      }
      if (id === "new") newFromRow(entry);
      if (id === "send") void sendComments(entry, viewer);
      if (id === "github") openExternal(entry.pr.url);
      if (id === "seen") markSeen(entry.pr);
    });
  }

  // ---------------------------------------------------------------- pop-ups
  // A toast in T3, and a macOS notification while T3 is in the background. Once per pull request and
  // event (kept in the local state). The first answer after the feature is turned on only takes
  // note of what is there, so it doesn't open with a burst of pop-ups.
  function popup({ key, type, title, description, primary, secondary }) {
    toast({
      type,
      title,
      description,
      ...(primary ? { actionProps: { children: primary.label, onClick: primary.run } } : {}),
      ...(secondary ? { data: { secondaryActionProps: { children: secondary.label, onClick: secondary.run } } } : {}),
    });
    const doc = globalThis.document;
    const Notice = globalThis.Notification;
    if (
      doc &&
      typeof doc.hasFocus === "function" &&
      !doc.hasFocus() &&
      typeof Notice === "function" &&
      Notice.permission !== "denied"
    ) {
      try {
        const notice = new Notice(title, { body: description, tag: `t3code-extras-review:${key}` });
        notice.onclick = () => {
          globalThis.window?.focus?.();
          primary?.run();
        };
      } catch {
        // notifications blocked
      }
    }
  }

  function events(model, now) {
    const out = [];
    const later = { label: "Later", run: () => {} };
    for (const entry of model.items) {
      const { pr, item, start, thread } = entry;
      const repo = entry.group.repo;
      const timer = rules.timerText(item, model.schedule);
      const open = { label: thread ? "Open thread" : "New thread", run: () => openOrCreate(entry) };
      const base = `${pr.url}@${start}`;
      out.push({
        kind: "reviews",
        key: `${base}:requested`,
        type: "info",
        title: `New review request · #${pr.number}`,
        repo,
        description: `${pr.title} · ${repo}${item.limit ? ` · ${rules.hoursText(item.limit.hours)}` : ""}`,
        primary: open,
        secondary: later,
      });
      if (item.urgency === "warn" || item.urgency === "late")
        out.push({
          kind: "reviews",
          key: `${base}:warn`,
          type: "warning",
          repo,
          title: `${timer.short} left · #${pr.number} ${pr.title}`,
          description: [entry.group.repo, item.limit?.label].filter(Boolean).join(" · "),
          primary: open,
          secondary: later,
          skip: item.urgency === "late",
        });
      if (item.urgency === "late")
        out.push({
          kind: "reviews",
          key: `${base}:late`,
          type: "error",
          repo,
          title: `Review overdue · #${pr.number}`,
          description: `${pr.title} · by ${timer.short.slice(1)}`,
          primary: open,
          secondary: { label: "Snooze 1h", run: () => snooze(pr) },
        });
    }
    for (const group of model.mineGroups)
      for (const entry of group.mine) {
        const { pr, status, thread } = entry;
        const open = thread
          ? { label: "Open thread", run: () => openThread(thread, pr) }
          : { label: "Open on GitHub", run: () => openExternal(pr.url) };
        for (const review of pr.latestReviews ?? []) {
          if (rules.sameLogin(review.author, model.viewer) || !["APPROVED", "CHANGES_REQUESTED"].includes(review.state))
            continue;
          const approved = review.state === "APPROVED";
          out.push({
            kind: "mine",
            repo: group.repo,
            key: `${pr.url}:review:${review.author}:${review.at}`,
            type: approved ? "success" : "warning",
            title: `${approved ? "Approved" : "Changes requested"} · #${pr.number} ${pr.title}`,
            description: approved ? status.detail : `${review.author} · ${status.badge ?? 0} comments`,
            primary: approved ? { label: "Open on GitHub", run: () => openExternal(pr.url) } : open,
            secondary: approved ? later : { label: "GitHub", run: () => openExternal(pr.url) },
          });
        }
        const newest = [...rules.unseenComments(pr, model.viewer, 0)]
          .filter((c) => !c.summary)
          .sort((a, b) => timeOf(a.at) - timeOf(b.at))
          .slice(-5);
        for (const comment of newest)
          out.push({
            kind: "mine",
            repo: group.repo,
            key: `${pr.url}:comment:${comment.author}:${comment.at}`,
            type: "info",
            title: `New comment · #${pr.number}`,
            description: `${comment.author}: "${comment.body.trim().slice(0, 90)}${comment.body.trim().length > 90 ? "…" : ""}"`,
            primary: open,
            secondary: later,
          });
      }
    const unseen = (model.allMine ?? []).filter((url) => !(url in getLocal().firstSeen));
    if (unseen.length) setLocal((s) => void unseen.forEach((url) => (s.firstSeen[url] = now)));
    return out;
  }

  // Pop-ups for what's new since the last answer, once per event. The first answer that has a
  // list (a repository's reviews, or its My PRs) only takes note of what is in it: turning the
  // feature on, adding a project or turning My PRs on later doesn't pop up old events.
  function notifyChanges(now = Date.now()) {
    const { answer } = state;
    if (!flags.isEnabled(FEATURE) || answer?.status !== "ok") return;
    const prefs = settings.get();
    const model = build(answer, latest.projects, latest.threads, prefs, getLocal(), now);
    if (!model) return;
    const all = events(model, now);
    const store = getLocal();
    const lists = [];
    for (const repo of model.repos) {
      const data = answer.byRepo?.[repo];
      if (!data) continue;
      lists.push(`reviews:${repo}`);
      if (prefs.mine && data.mineFetched) lists.push(`mine:${repo}`);
    }
    const newLists = lists.filter((key) => !(key in store.baselines));
    const fresh = all.filter((e) => !(e.key in store.fired));
    if (fresh.length === 0 && newLists.length === 0) return;
    const quiet = new Set(newLists);
    setLocal((s) => {
      for (const e of fresh) s.fired[e.key] = now;
      s.baselines = { ...s.baselines };
      for (const key of newLists) s.baselines[key] = now;
    });
    if (!prefs.popups) return;
    const wanted = fresh.filter(
      (e) =>
        !e.skip && !quiet.has(`${e.kind}:${e.repo}`) && (e.kind === "reviews" ? prefs.popupsReviews : prefs.popupsMine),
    );
    for (const e of wanted.slice(0, MAX_POPUPS)) popup(e);
    if (wanted.length > MAX_POPUPS)
      toast({
        type: "info",
        title: `${wanted.length - MAX_POPUPS} more review updates`,
        description: "See Reviews and My PRs in the sidebar.",
      });
  }

  // ---------------------------------------------------------------- UI
  let Boundary = null;
  function safely(Component, props, fallback = null) {
    const { React, jsx } = bindings();
    Boundary ??= class extends React.Component {
      constructor(boundaryProps) {
        super(boundaryProps);
        this.state = { failed: false };
      }
      static getDerivedStateFromError() {
        return { failed: true };
      }
      // An error hides this part; the rest of the sidebar keeps working.
      componentDidCatch(error) {
        console.warn("[t3code-extras reviews]", error);
      }
      render() {
        return this.state.failed ? this.props.fallback : jsx(this.props.component, this.props.props);
      }
    };
    return jsx(Boundary, { component: Component, props, fallback });
  }

  const initials = (name) =>
    String(name ?? "")
      .split(/[/\s_-]+/)
      .filter(Boolean)
      .slice(-2)
      .map((w) => w[0].toUpperCase())
      .join("")
      .slice(0, 2);

  function ProjectIcon({ group }) {
    const { jsx, ProjectIcon: T3Icon } = bindings();
    const badge = jsx("span", { className: "t3x-rr-ic", children: initials(group.repo.split("/").at(-1)) });
    if (!T3Icon || !group.t3) return badge;
    return safely(T3Icon, { project: group.t3, fallbackProjects: [], className: "size-4" }, badge);
  }

  // An answer from a main process still on an older version has names only: no color.
  const labelColorOf = (pr, name) => pr.labelColors?.[(pr.labels ?? []).indexOf(name)] ?? null;

  // The row model views.row() draws.
  function reviewModel(entry, s, now, openKey) {
    const { pr, item } = entry;
    const timer = rules.timerText(item, s);
    const c = item.countdown;
    return {
      key: pr.url,
      tone: item.urgency,
      number: pr.number,
      title: pr.title,
      timer,
      label: item.limit?.label ?? null,
      labelColor: labelColorOf(pr, item.limit?.label),
      teams: (pr.requestedTeams ?? []).map((t) => `@${t}`).join(", ") || "team",
      author: pr.author,
      thread: Boolean(entry.thread),
      threadState: threadStateOf(entry.thread, entry.askedSince).state,
      fraction: c?.fraction ?? 0,
      due: c?.due ? rules.dueText(c.due, now, s.timeZone) : "",
      dueSub: !c?.due ? "" : c.overdueMinutes > 0 ? `${timer.short.slice(1)} ago` : `in ${timer.short}`,
      limitText: item.limit ? `${rules.hoursText(item.limit.hours)} limit` : "no review time",
      pending: pendingText(pr),
      open: isOpen(entry, openKey),
    };
  }

  function hoverLines(entry, s, now) {
    const { pr, item } = entry;
    const lines = [{ strong: `#${pr.number} ${pr.title}` }];
    if (pr.labels?.length) lines.push({ labels: pr.labels.map((name) => ({ name, color: labelColorOf(pr, name) })) });
    if (item.kind === "team")
      lines.push({
        text: `Requested from ${(pr.requestedTeams ?? []).map((t) => `@${t}`).join(", ") || "a team"} · by ${pr.author}`,
      });
    else if (item.kind === "untimed")
      lines.push({
        parts: [
          ["Requested", ` ${rules.dueText(item.start, now, s.timeZone)} (${rules.timerText(item, s).short})`],
          ["", " · no review time for this project"],
        ],
      });
    else {
      const c = item.countdown;
      lines.push({
        parts: [
          ["Requested", ` ${rules.dueText(c.start, now, s.timeZone)} · `],
          [
            "due",
            ` ${c.due ? rules.dueText(c.due, now, s.timeZone) : "—"} (${rules.hoursText(item.limit.hours)} working time${item.limit.label ? `, ${item.limit.label}` : ""})`,
          ],
        ],
      });
      lines.push({
        parts: [
          [c.overdueMinutes > 0 ? "Overdue by" : "Left", ` ${rules.duration(c.overdueMinutes || c.leftMinutes, s)}`],
        ],
      });
    }
    lines.push(...threadLines(entry));
    return lines;
  }

  // The thread's name and, in words, what the row's mark means.
  function threadLines({ thread, pr, askedSince }) {
    const title = thread ? thread.title || "untitled" : "none yet: click for a new one";
    const { state, note } = isPending(pr) ? {} : threadStateOf(thread, askedSince);
    return [
      { parts: [["Thread", ` ${title}`]] },
      ...(note ? [{ state, tone: views.THREAD_STATES[state]?.tone, text: note }] : []),
    ];
  }

  function mineHoverLines(entry, viewer, now) {
    const { pr, status } = entry;
    const lines = [{ strong: `#${pr.number} ${pr.title}` }];
    for (const r of (pr.latestReviews ?? []).filter((r) => !rules.sameLogin(r.author, viewer)))
      lines.push({
        icon: r.state === "APPROVED" ? "check" : r.state === "CHANGES_REQUESTED" ? "x" : "dot",
        tone: r.state === "APPROVED" ? "ok" : r.state === "CHANGES_REQUESTED" ? "late" : "none",
        text: `${r.author} ${
          r.state === "APPROVED" ? "approved" : r.state === "CHANGES_REQUESTED" ? "requested changes" : "commented"
        } ${rules.ago(r.at, now)}`,
      });
    for (const r of pr.requested ?? [])
      if (!rules.sameLogin(r.login, viewer))
        lines.push({ icon: "circle", tone: "none", text: `${r.login} hasn't reviewed yet` });
    if (status.ciText)
      lines.push({
        icon: "dot",
        tone:
          status.ci?.state === "SUCCESS"
            ? "ok"
            : status.ci?.state === "FAILURE" || status.ci?.state === "ERROR"
              ? "late"
              : "warn",
        text: `${status.ciText}${status.ci.total ? ` (${status.ci.total} checks)` : ""}`,
      });
    if (status.latestComment)
      lines.push({
        icon: "reply",
        tone: "none",
        text: `"${status.latestComment.body.trim().slice(0, 120)}"${status.latestComment.path ? ` ${status.latestComment.path}${status.latestComment.line ? `:${status.latestComment.line}` : ""}` : ""}`,
      });
    if (entry.thread) lines.push(...threadLines(entry));
    return lines;
  }

  // A hover card next to the row; drawn into document.body when T3's ReactDOM is at hand.
  // The lines are made when it's drawn, from the row's last render: an open card follows its thread.
  let hover = null; // { key, rect }
  const hoverSources = new Map(); // key -> () => lines
  const hoverListeners = new Set();
  let hoverTimer = null;
  const setHover = (next) => {
    hover = next;
    for (const listener of [...hoverListeners]) listener();
  };
  const hoverHandlers = (key, lines) => (
    hoverSources.set(key, lines),
    {
      onMouseEnter: (event) => {
        const rect = event.currentTarget?.getBoundingClientRect?.();
        globalThis.clearTimeout(hoverTimer);
        hoverTimer = globalThis.setTimeout(() => setHover({ key, rect }), 350);
      },
      onMouseLeave: () => {
        globalThis.clearTimeout(hoverTimer);
        if (hover) setHover(null);
      },
    }
  );

  function Floating() {
    const { React, jsx, jsxs, ReactDOM } = bindings();
    const h = React.useSyncExternalStore(
      (l) => (hoverListeners.add(l), () => hoverListeners.delete(l)),
      () => hover,
      () => hover,
    );
    const m = React.useSyncExternalStore(
      (l) => (menuListeners.add(l), () => menuListeners.delete(l)),
      () => menu,
      () => menu,
    );
    React.useEffect(() => {
      if (!m) return undefined;
      const close = () => setMenu(null);
      globalThis.window?.addEventListener("click", close);
      globalThis.window?.addEventListener("blur", close);
      return () => {
        globalThis.window?.removeEventListener("click", close);
        globalThis.window?.removeEventListener("blur", close);
      };
    }, [m]);
    const out = [];
    const lines = h?.rect ? hoverSources.get(h.key)?.() : null;
    if (lines) {
      const left = Math.min(h.rect.right + 8, (globalThis.window?.innerWidth ?? 1200) - 330);
      out.push(
        jsx(
          "div",
          {
            className: "t3x-rr t3x-rr-tip",
            role: "tooltip",
            style: { left: Math.max(8, left), top: Math.max(8, h.rect.top) },
            children: lines.map((line, i) =>
              line.strong
                ? jsx("div", { children: jsx("b", { children: line.strong }) }, i)
                : line.labels
                  ? jsx(
                      "div",
                      {
                        className: "t3x-rr-labs",
                        children: line.labels.map((l) => views.label({ jsx, jsxs }, l.name, l.color)),
                      },
                      i,
                    )
                  : line.parts
                    ? jsx(
                        "div",
                        {
                          children: line.parts.map(([k, v], j) =>
                            jsxs("span", { children: [jsx("span", { className: "t3x-rr-k", children: k }), v] }, j),
                          ),
                        },
                        i,
                      )
                    : line.icon || line.state
                      ? jsxs(
                          "div",
                          {
                            className: "t3x-rr-tline",
                            children: [
                              jsx("span", {
                                className: `t3x-rr-tico t3x-rr-${line.tone ?? "none"}`,
                                children: line.state
                                  ? views.threadIcon({ jsx, jsxs }, line.state)
                                  : svgIcon(ICONS[line.icon]),
                              }),
                              jsx("span", { children: line.text }),
                            ],
                          },
                          i,
                        )
                      : jsx("div", { children: line.text }, i),
            ),
          },
          "tip",
        ),
      );
    }
    if (m)
      out.push(
        jsx(
          "div",
          {
            className: "t3x-rr t3x-rr-menu",
            role: "menu",
            style: { left: m.x, top: m.y },
            children: m.items.map((item) =>
              jsx(
                "button",
                {
                  type: "button",
                  role: "menuitem",
                  onClick: () => {
                    setMenu(null);
                    m.onPick(item.id);
                  },
                  children: item.label,
                },
                item.id,
              ),
            ),
          },
          "menu",
        ),
      );
    if (out.length === 0) return null;
    const body = globalThis.document?.body;
    return ReactDOM?.createPortal && body
      ? ReactDOM.createPortal(out, body)
      : jsx(bindings().Fragment, { children: out });
  }

  // Small line icons at T3's sidebar size (design.md: SVG icons, never text symbols).
  const ICONS = {
    check: ["M20 6 9 17l-5-5"],
    x: ["M18 6 6 18", "M6 6l12 12"],
    refresh: ["M21 12a9 9 0 1 1-2.64-6.36", "M21 3v6h-6"],
    chevron: ["M9 5l7 7-7 7"],
    circle: ["M12 5a7 7 0 1 0 0 14a7 7 0 1 0 0-14z"],
    dot: ["M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8z"],
    reply: ["M15 10l5 5-5 5", "M4 4v7a4 4 0 0 0 4 4h12"],
  };
  function svgIcon(paths, extra = "", size = 12) {
    const { jsx } = bindings();
    const filled = paths === ICONS.dot;
    return jsx("svg", {
      className: `t3x-rr-ico${extra}`,
      viewBox: "0 0 24 24",
      width: size,
      height: size,
      "aria-hidden": true,
      fill: filled ? "currentColor" : "none",
      stroke: "currentColor",
      strokeWidth: 2.2,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      children: paths.map((d, i) => jsx("path", { d }, i)),
    });
  }

  function header({ title, collapsed, onToggle, right }) {
    const { jsx, jsxs } = bindings();
    return jsxs("div", {
      role: "button",
      tabIndex: 0,
      "aria-expanded": !collapsed,
      className: `t3x-rr-sec${collapsed ? " t3x-rr-sec-collapsed" : ""}`,
      onClick: onToggle,
      onKeyDown: (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onToggle()),
      children: [
        // A chevron: right when collapsed, down when open.
        svgIcon(ICONS.chevron, " t3x-rr-chev"),
        jsx("span", { children: title }),
        jsx("span", { className: "t3x-rr-sp" }),
        ...right,
      ],
    });
  }

  const sinceText = (checkedAt, now) => {
    if (!checkedAt) return "";
    const minutes = Math.floor((now - checkedAt) / MINUTE);
    return minutes < 1 ? "now" : `${minutes}m`;
  };

  function Reviews(props) {
    const { React, jsx, jsxs, Fragment, useNewThread, useRouter, useMutation } = bindings();
    const on = React.useSyncExternalStore(
      flags.subscribe,
      () => flags.isEnabled(FEATURE),
      () => flags.isEnabled(FEATURE),
    );
    const prefs = React.useSyncExternalStore(settings.subscribe, settings.get, settings.get);
    const s = React.useSyncExternalStore(subscribe, getState, getState);
    const store = React.useSyncExternalStore(subscribeLocal, getLocal, getLocal);
    const live = React.useSyncExternalStore(subscribeThreads, getLiveThreads, getLiveThreads);
    // Rows with a checkout or setup under way say so.
    React.useSyncExternalStore(subscribePending, getPendingVersion, getPendingVersion);
    // T3's own hooks, called on every render in the same order (which ones exist is fixed per build).
    const newThreadApi = useNewThread ? useNewThread() : null;
    const router = useRouter ? useRouter() : null;
    // The row of the open thread is marked.
    const route = openRoute(router);
    const openKey = React.useSyncExternalStore(route.subscribe, route.get, route.get);
    const mutation = prepareMutation();
    const prepare = useMutation && mutation ? useMutation(mutation, { reportFailure: false }) : null;
    // T3's "Rename thread", the same way its sidebar makes it (with or without its checkout).
    const renameCommand = useMutation ? renameMutation() : null;
    const rename = renameCommand ? useMutation(renameCommand, { reportFailure: false }) : null;
    actions.handleNewThread = typeof newThreadApi?.handleNewThread === "function" ? newThreadApi.handleNewThread : null;
    actions.navigate = typeof router?.navigate === "function" ? router.navigate.bind(router) : null;
    actions.prepare = typeof prepare === "function" ? prepare : null;
    actions.rename = typeof rename === "function" ? rename : null;
    latest.projects = Array.isArray(props.projects) ? props.projects : [];
    latest.threads = live ?? (Array.isArray(props.threads) ? props.threads : []);
    scheduleTitles();
    // Redrawn once a minute, on the minute: the countdowns are whole minutes, from cached due times.
    const [, setTick] = React.useState(0);
    React.useEffect(() => {
      if (!on) return undefined;
      start();
      let redraw = null;
      const next = () => {
        redraw = globalThis.setTimeout(
          () => {
            setTick((n) => n + 1);
            notifyChanges();
            next();
          },
          MINUTE - (Date.now() % MINUTE) + 50,
        );
      };
      next();
      return () => {
        globalThis.clearTimeout(redraw);
        globalThis.clearTimeout(hoverTimer);
        hoverTimer = null;
        stop();
      };
    }, [on]);
    const roots = rootsOf(latest.projects).join("\n");
    React.useEffect(() => {
      if (on) checkNewProjects();
    }, [on, roots]);
    if (!on) return null;

    const now = Date.now();
    const answer = s.answer;
    const model = build(answer, latest.projects, latest.threads, prefs, store, now);
    // No project with review time: nothing in the sidebar (Labs says why).
    if (answer && model && model.projectCount === 0) return null;
    if (!answer && !s.checking && !s.error) return null;

    const collapsed = store.collapsed.reviews === true;
    const toggle = (key) => () => setLocal((st) => void (st.collapsed[key] = !(st.collapsed[key] === true)));
    const h = { jsx, jsxs };
    hoverSources.clear();
    const children = [jsx("style", { children: views.CSS }, "css")];
    const allClear = (key, text = "all clear", title = "No reviews waiting") =>
      jsxs("span", { className: "t3x-rr-clear", title, children: [svgIcon(ICONS.check), text] }, key);
    const refreshButton = jsx(
      "button",
      {
        type: "button",
        className: "t3x-rr-icon-btn t3x-rr-n",
        title: "Check GitHub now",
        "aria-label": "Check GitHub now",
        onClick: (e) => {
          e.stopPropagation();
          void refresh({ force: true });
        },
        children: s.checking
          ? [svgIcon(ICONS.refresh, " t3x-rr-spin"), "checking…"]
          : [svgIcon(ICONS.refresh), sinceText(answer?.checkedAt, now)],
      },
      "refresh",
    );

    // ---- Reviews
    const status = answer?.status;
    const right = [];
    if (model && collapsed) {
      for (const entry of model.items.filter((e) => e.item.urgency !== "ok").slice(0, 2))
        right.push(
          jsx(
            "span",
            {
              className: `t3x-rr-num t3x-rr-${entry.item.urgency}`,
              style: { fontSize: 11 },
              children: rules.timerText(entry.item, model.schedule).short,
            },
            entry.pr.url,
          ),
        );
      right.push(jsx("span", { className: "t3x-rr-n", children: model.count ? `· ${model.count}` : "" }, "count"));
      if (!model.count && status === "ok") right.push(allClear("clear"));
    } else if (model && status === "ok" && model.count === 0 && !(prefs.team !== "hide" && model.teamCount)) {
      right.push(allClear("clear"));
    } else if (model?.count) right.push(jsx("span", { className: "t3x-rr-n", children: String(model.count) }, "count"));
    right.push(refreshButton);
    children.push(header({ title: "Reviews", collapsed, onToggle: toggle("reviews"), right }));

    if (!collapsed) {
      const stateLine = (key, content, error = false) =>
        jsx("div", { className: `t3x-rr-state${error ? " t3x-rr-err" : ""}`, children: content }, key);
      const retry = jsx("button", {
        type: "button",
        className: "t3x-rr-link",
        onClick: () => void refresh({ force: true }),
        children: "Retry",
      });
      if (!answer && s.checking) children.push(stateLine("checking", "Looking for review requests…"));
      if (s.error && !answer) children.push(stateLine("error", ["Can't reach T3 Code's main process. ", retry], true));
      if (status === "auth")
        children.push(
          stateLine(
            "auth",
            ["GitHub CLI isn't signed in. Run ", jsx("code", { children: "gh auth login" }), " in a terminal. ", retry],
            true,
          ),
        );
      if (status === "missing")
        children.push(
          stateLine(
            "missing",
            [
              "The GitHub CLI (",
              jsx("code", { children: "gh" }),
              ") isn't installed. Install it and run ",
              jsx("code", { children: "gh auth login" }),
              ". ",
              retry,
            ],
            true,
          ),
        );
      if (status === "limited") {
        // A Retry now only queues: it runs when GitHub's limit resets.
        const at = answer.pausedUntil ? clockText(answer.pausedUntil) : null;
        children.push(
          stateLine(
            "limited",
            [
              `${answer.error ?? "GitHub's rate limit is used up"}; checking again ${at ? `at ${at}` : "later"}. `,
              at
                ? jsx("button", {
                    ...retry.props,
                    children: `Retry at ${at}`,
                    title: `Runs at ${at}, when GitHub's limit resets`,
                  })
                : null,
            ],
            true,
          ),
        );
      }
      if (status === "error")
        children.push(
          stateLine("gh-error", [`GitHub couldn't be asked: ${answer.error ?? "unknown error"}. `, retry], true),
        );
      for (const problem of model?.problems ?? [])
        children.push(
          stateLine(
            `problem:${problem.key}`,
            [
              `${problem.name}: ${problem.message}. Other projects still work.`,
              problem.file
                ? [
                    " ",
                    jsx(
                      "button",
                      {
                        type: "button",
                        className: "t3x-rr-link",
                        onClick: () => void request("open-file", "POST", { root: problem.root }).catch(() => {}),
                        children: "Open file",
                      },
                      "open",
                    ),
                  ]
                : null,
            ],
            true,
          ),
        );
      for (const group of model?.reviewGroups ?? []) {
        const total = group.items.length + (prefs.team === "rows" ? group.team.length : 0);
        children.push(
          jsxs(
            "div",
            {
              className: "t3x-rr-proj",
              children: [
                jsx(ProjectIcon, { group }),
                jsx("span", { className: "t3x-rr-proj-name", children: group.name }),
                jsx("span", { className: "t3x-rr-sp" }),
                jsx("span", {
                  className: "t3x-rr-cnt",
                  children: `${group.config ? rules.hoursText(group.config.reviewTimeHours) : "no review time"} · ${total}`,
                }),
              ],
            },
            `proj:${group.repo}`,
          ),
        );
        const drawn = [
          ...group.items,
          ...(prefs.team === "rows" || store.collapsed[`team:${group.repo}`] === false ? group.team : []),
        ];
        for (const entry of drawn)
          children.push(
            jsx(
              Fragment,
              {
                children: views.row(h, reviewModel(entry, model.schedule, now, openKey), prefs.style, {
                  onClick: () => openFromRow(entry),
                  onKeyDown: (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), openFromRow(entry)),
                  onContextMenu: (e) => reviewMenu(e, entry),
                  ...hoverHandlers(entry.pr.url, () => hoverLines(entry, model.schedule, now)),
                }),
              },
              entry.pr.url,
            ),
          );
        if (prefs.team === "folded" && group.team.length) {
          const open = store.collapsed[`team:${group.repo}`] === false;
          children.push(
            jsx(
              "button",
              {
                type: "button",
                className: "t3x-rr-fold",
                onClick: () => setLocal((st) => void (st.collapsed[`team:${group.repo}`] = open)),
                "aria-expanded": open,
                children: [
                  svgIcon(ICONS.chevron, open ? " t3x-rr-chev" : " t3x-rr-chev t3x-rr-chev-closed"),
                  `${group.team.length} team request${group.team.length === 1 ? "" : "s"}`,
                ],
              },
              `fold:${group.repo}`,
            ),
          );
        }
      }
    }

    // ---- My PRs
    if (prefs.mine && model && (model.mineCount > 0 || (model.mineFetched && status === "ok"))) {
      const mineCollapsed = store.collapsed.mine === true;
      children.push(
        header({
          title: "My PRs",
          collapsed: mineCollapsed,
          onToggle: toggle("mine"),
          right: [
            model.mineCount
              ? jsx(
                  "span",
                  {
                    className: "t3x-rr-n",
                    children: `${model.mineCount}${model.mineNew ? ` · ${model.mineNew} new` : ""}`,
                  },
                  "n",
                )
              : allClear("n", "nothing to do", "None of your pull requests need you"),
          ],
        }),
      );
      if (!mineCollapsed)
        for (const group of model.mineGroups) {
          children.push(
            jsxs(
              "div",
              {
                className: "t3x-rr-proj",
                children: [
                  jsx(ProjectIcon, { group }),
                  jsx("span", { className: "t3x-rr-proj-name", children: group.name }),
                  jsx("span", { className: "t3x-rr-sp" }),
                  jsx("span", { className: "t3x-rr-cnt", children: String(group.mine.length) }),
                ],
              },
              `mine:${group.repo}`,
            ),
          );
          for (const entry of group.mine) {
            const st = entry.status;
            const rowModel = {
              key: entry.pr.url,
              tone: st.tone,
              number: entry.pr.number,
              title: entry.pr.title,
              status: st.label,
              badge: st.badge,
              detail: st.detail,
              thread: Boolean(entry.thread),
              threadState: threadStateOf(entry.thread).state,
              pending: pendingText(entry.pr),
              open: isOpen(entry, openKey),
            };
            children.push(
              jsx(
                Fragment,
                {
                  children: views.row(h, rowModel, "stripe", {
                    onClick: () => {
                      markSeen(entry.pr);
                      openFromRow(entry);
                    },
                    onContextMenu: (e) => mineMenu(e, entry, model.viewer),
                    ...hoverHandlers(entry.pr.url, () => mineHoverLines(entry, model.viewer, now)),
                  }),
                },
                `mine:${entry.pr.url}`,
              ),
            );
          }
        }
    }
    children.push(jsx(Floating, {}, "floating"));
    return jsxs("div", { className: "t3x-rr t3x-rr-sidebar", "data-t3code-extras-reviews": "", children });
  }

  return {
    Section: (props) => safely(Reviews, props),
    sync: syncThreads,
    inPlace,
    useDraftTitle,
    draftTitle,
    providerChoices,
    internals: {
      chosenModel,
      applyModel,
      settings,
      Reviews,
      build,
      events,
      notifyChanges,
      findThread,
      threadStateOf,
      hoverLines,
      mineHoverLines,
      reviewCommentsText,
      sendComments,
      newThread,
      openThread,
      openOrCreate,
      checkDrafts,
      waitForSetup,
      watchTerminals,
      isPending,
      lockStore,
      timing,
      applyTitles,
      threadTitleOf,
      wantTitle,
      refresh,
      checkBody,
      focusReason,
      serially,
      setState,
      getState,
      getLocal,
      setLocal,
      start,
      stop,
      actions,
      latest,
      isPolling: () => timer !== null || inflight !== null,
    },
  };
}
