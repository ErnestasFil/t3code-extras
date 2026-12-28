// Runs in the page of usage-page.mjs (injected with Function.prototype.toString, so self-contained): the
// made-up machines behind T3's Usage page, when each answers, and the log of every frame.
export function madeUpUsage({ marker, version }) {
  const DAY = 86_400_000;
  const HOUR = 3_600_000;
  const PROJECTS = [
    ["Acme Shop", 8],
    ["Field Notes", 3],
    ["Bookings", 2.6],
    ["Recipe Box", 2.2],
    ["Weather Board", 1.5],
    ["Photo Map", 1.1],
    ["Garden Log", 0.7],
  ];
  const THREADS = [34, 21, 17, 24, 12, 15, 9]; // per project
  const firstThread = THREADS.map((_, at) => THREADS.slice(0, at).reduce((sum, n) => sum + n, 0));
  const TITLES = [
    "Add discount codes",
    "Plan the summer sale",
    "Review the checkout",
    "Calendar on small screens",
    "Compare two search designs",
  ];
  const SOURCES = [
    ["claude", "/Users/me/.claude/projects", "claude-opus-5-6", 5],
    ["claude", "/Users/me/.claude_work/projects", "claude-sonnet-5-6", 1],
    ["codex", "/Users/me/.codex/sessions", "gpt-6.3-astra", 0.6],
  ];
  // For `accounts: "many"`: seven accounts in three providers.
  const MANY = [
    ...SOURCES,
    ["claude", "/Users/me/.claude_studio/projects", "claude-haiku-5-5", 0.4],
    ["codex", "/Users/me/.codex_work/sessions", "gpt-6.3-astra", 0.3],
    ["codex", "/Users/me/.codex_studio/sessions", "gpt-6.3-astra", 0.2],
    ["opencode", "/Users/me/.local/share/opencode", "kimi-k3", 0.3],
  ];
  // Those accounts in T3's settings, by their folders.
  const account = (driver, displayName, homePath) => ({ driver, displayName, enabled: true, config: { homePath } });
  const providerInstances = {
    claudeAgent: account("claudeAgent", "Personal", ""),
    claude_work: account("claudeAgent", "Work", "~/.claude_work"),
    claude_studio: account("claudeAgent", "Studio", "~/.claude_studio"),
    codex: account("codex", "Personal", ""),
    codex_work: account("codex", "Work", "~/.codex_work"),
    codex_studio: account("codex", "Studio", "~/.codex_studio"),
  };
  const sourcesOf = ({ accounts }) => (accounts === "one" ? SOURCES.slice(0, 1) : accounts === "many" ? MANY : SOURCES);
  // The same numbers every time: a value between 0 and 1 for a text.
  const random = (text) => {
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
    hash = Math.imul(hash ^ (hash >>> 15), 2246822507);
    return ((hash ^ (hash >>> 13)) >>> 0) / 2 ** 32;
  };
  const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

  // What T3's server answers a request with, and the split for a marked one. `more`: usage that came since.
  function answer(machine, input, { isMarked = false, more = 0, part = 1 } = {}) {
    const hourly = input.resolution === "hour";
    const known = sourcesOf(machine);
    const first = Math.max(Date.parse(input.sinceDay), Date.now() - 140 * DAY);
    const from = hourly ? Date.parse(input.sinceTime) : Date.parse(dayOf(first));
    const to = hourly ? Date.parse(input.untilTime) : Date.parse(input.untilDay) + 1;
    const buckets = [];
    const rows = [];
    for (let time = from; time < to; time += hourly ? HOUR : DAY)
      for (const [provider, sourcePath, model, weight] of known) {
        const stamp = new Date(time).toISOString(); // T3's hours start at the minute of the range's start
        const seed = new Date(Math.floor(time / HOUR) * HOUR).toISOString();
        const pieces = PROJECTS.flatMap(([title, size], project) => {
          const value = random(`${machine.id}${seed}${model}${title}`);
          const peak = value > 0.85 ? 4 : value > 0.35 ? 1 : 0;
          const cost = (Math.round(value * size * weight * peak * 100) / 100 / (hourly ? 6 : 1)) * (machine.size ?? 1);
          return cost > 0 ? [[firstThread[project] + (Math.floor(value * 1e4) % THREADS[project]), cost * part]] : [];
        });
        pieces.push([-1, 0.1 + more]);
        const costUsd = pieces.reduce((sum, [, cost]) => sum + cost, 0);
        const tokens = pieces.map(([, cost]) => Math.round(cost * 1e6));
        const all = tokens.reduce((sum, n) => sum + n, 0);
        const [fresh, written, output] = [0.02, 0.05, 0.01].map((part) => Math.round(all * part));
        pieces.forEach(([thread, cost], at) => rows.push([buckets.length, thread, cost, tokens[at]]));
        buckets.push({
          day: stamp.slice(0, 10),
          ...(hourly ? { hourStart: stamp } : {}),
          provider,
          model,
          sourcePath,
          totals: {
            uncachedInputTokens: fresh,
            cachedInputTokens: all - fresh - written - output,
            cacheCreationTokens: written,
            outputTokens: output,
            reasoningTokens: 0,
          },
          costUsd,
          records: pieces.length,
          unpricedRecords: 0,
          cacheSavingsUsd: costUsd * 2,
          costSource: "modelPriced",
          categoryCostUsd: {
            input: costUsd / 5,
            cacheRead: costUsd / 2,
            cacheWrite: costUsd / 5,
            output: costUsd / 10,
          },
        });
      }
    const sources = known.map(([provider, resolvedHomePath], at) => ({
      fingerprint: { hostId: machine.id, provider, resolvedHomePath, volumeId: "v1" },
      status: "ok",
      scannedFiles: 1,
      skippedFiles: 0,
      malformedRecords: 0,
      distinctSessions: Math.ceil(buckets.length / (at + 0.5)),
      message: null,
    }));
    if (isMarked && machine.split !== "unsupported") {
      const threads = PROJECTS.flatMap((_, project) =>
        Array.from({ length: THREADS[project] }, (__, n) => [
          `thread-${project}-${n}`,
          TITLES[(project + n) % TITLES.length],
          project,
          n % 3 ? { built: true, prs: [`https://github.com/acme/app-${project}/pull/${n}`] } : {},
        ]),
      );
      const message = JSON.stringify({
        v: version,
        projects: PROJECTS.map(([title], at) => [`project-${at}`, title, title === "Garden Log"]),
        threads,
        rows,
        sources: known.map(([provider, folder]) => [provider, folder]),
        sessions: [...threads.map((_, at) => [at, at % known.length, 1 + (at % 3)]), [-1, 0, 6]],
      });
      sources.push({ fingerprint: { hostId: marker }, message });
    }
    return {
      contractVersion: 6,
      readAt: new Date().toISOString(),
      timeZone: "UTC",
      sinceDay: input.sinceDay,
      untilDay: input.untilDay,
      buckets,
      sources,
      pricing: {},
      scanDurationMs: 1,
    };
  }

  // ---------------------------------------------------------------- T3's stores
  // Per machine: when T3's own answer comes (`own`, ms), a first one before it that isn't complete
  // (`early`), when the marked one comes (`marked`), and `split`: "ready", "unsupported" or "failed".
  // `accounts`: "one" or "many" instead of the usual three.
  const MACHINE = { id: "one", label: "Studio Mac", own: 20, marked: 20, early: null, split: "ready" };
  let machines = [MACHINE];
  const entries = new Map(); // a request -> what the page's store of it holds, as T3 keeps it for a while
  const watchers = new Set();
  const tell = (set) => [...set].forEach((run) => run());
  const atomOf = (make, read, set) =>
    make((get) => {
      const run = () => get.refreshSelf();
      set.add(run);
      get.addFinalizer(() => set.delete(run));
      return read();
    });
  const success = (value, waiting = false) => ({ _tag: "Success", value, waiting, timestamp: Date.now() });

  function fetch(entry) {
    const { id, input, isMarked } = entry;
    const machine = machines.find((m) => m.id === id);
    const run = ++entry.run;
    const later = (ms, result) =>
      setTimeout(() => {
        if (entry.run !== run) return;
        entry.result = result();
        tell(entry.watchers);
      }, ms);
    const more = entry.more;
    if (!isMarked && machine.early !== null && entry.result._tag === "Initial")
      later(machine.early, () => success(answer(machine, input, { part: 0.4 }), true));
    if (isMarked && machine.split === "failed")
      later(machine.marked, () => ({
        _tag: "Failure",
        waiting: false,
        cause: null,
        previousSuccess: { _tag: "None" },
      }));
    else if (!(isMarked && machine.marked === null))
      later(isMarked ? machine.marked : machine.own, () => success(answer(machine, input, { isMarked, more })));
  }
  const presentation = ({ id, label }) => [
    id,
    { connection: { phase: "connected" }, serverConfig: null, entry: { target: { label }, pinned: false } },
  ];
  const session = { authenticated: true, permissions: ["diagnostics:read"] };

  const madeUp = {
    server(real, make) {
      const usageSummary = ({ environmentId: id, input }) => {
        const isMarked = JSON.stringify(input).includes(marker);
        const key = JSON.stringify([id, input]);
        if (!entries.has(key)) {
          const entry = { id, input, isMarked, run: 0, more: 0, watchers: new Set() };
          entry.result = { _tag: "Initial", waiting: true };
          entry.atom = atomOf(
            make,
            () => {
              if (entry.run === 0) fetch(entry);
              return entry.result;
            },
            entry.watchers,
          );
          entries.set(key, entry);
        }
        return entries.get(key).atom;
      };
      const nothing = make(() => undefined);
      return Object.assign(Object.create(real), { usageSummary, usageModelFilterAtom: () => nothing });
    },
    presentations(real, make) {
      const atom = atomOf(make, () => new Map(machines.map(presentation)), watchers);
      return Object.assign(Object.create(real), { presentationsAtom: atom, presentationsWithProvidersAtom: atom });
    },
    sessions(real, make) {
      const atom = make(() => success(session));
      return Object.assign(Object.create(real), { sessionStateAtom: () => atom });
    },
    // Around the hook that reads T3's settings.
    settings: (useSettings) => (select) => {
      const own = useSettings(select);
      return machines.some(({ accounts }) => accounts === "many") ? select({ providerInstances }) : own;
    },
    // In place of the start of T3's app.
    root(ReactDOM, element) {
      madeUp.React = { ReactDOM, element };
      madeUp.show?.();
    },
    draw(component) {
      // T3's own shell (texts, router), with the Usage page alone in place of the routes.
      const inPlace = (element, children) => ({ ...element, props: { ...element.props, children } });
      madeUp.show = () => {
        const { ReactDOM, element } = madeUp.React;
        const app = element.props.children;
        const page = { ...element, type: component, props: {} };
        function Shell() {
          const outer = app.type(app.props);
          const inner = outer.props.children;
          const [, routes] = inner.props.children;
          return inPlace(outer, inPlace(inner, inPlace(routes.type(routes.props), page)));
        }
        ReactDOM.createRoot(document.getElementById("root")).render({ ...element, type: Shell, props: {} });
      };
      if (madeUp.React) madeUp.show();
    },
    isDrawn: () => document.querySelector("header button") !== null,

    // -------------------------------------------------------------- for the test
    setMachines(list) {
      machines = list.map((machine) => ({ ...MACHINE, ...machine }));
      tell(watchers);
    },
    // As T3 does some minutes later: kept numbers stay, but are asked for again when they are looked at.
    // `more`: usage that came since.
    age(more = 0) {
      for (const entry of [...entries.values()]) {
        if (entry.isMarked || entry.result._tag !== "Success") continue;
        entry.more += more;
        entry.result = { ...entry.result, waiting: true };
        entry.run = 0;
        if (entry.watchers.size) tell(entry.watchers);
      }
    },
    click(text) {
      const buttons = [...document.querySelectorAll("button, [role=radio], [role=button]")];
      const button = buttons.find((b) => b.getClientRects().length > 0 && b.innerText.trim() === text);
      if (!button) throw new Error(`no button "${text}"`);
      button.click();
      return true;
    },
    openRow(title) {
      const row = [...document.querySelectorAll(".t3x-up-row")].find((r) => r.innerText.startsWith(title));
      if (!row) throw new Error(`no row "${title}"`);
      row.click();
      return true;
    },

    // What is on the page now.
    state() {
      const text = (selector) => document.querySelector(selector)?.innerText.replace(/\s+/g, " ").trim() ?? null;
      const opacity = (element) => {
        let value = 1;
        for (let e = element; e && e !== document.body; e = e.parentElement) value *= +getComputedStyle(e).opacity;
        return Math.round(value * 100) / 100;
      };
      const of = (element, read) => (element ? read(element) : null);
      const total = document.querySelector("p.text-4xl");
      const list = document.querySelector(
        '[data-t3code-extras="usage-projects"], [data-t3code-extras="usage-threads"]',
      );
      const headings = [...document.querySelectorAll("h2")];
      const chart = headings.find((h) => /^(Daily|Hourly) /.test(h.innerText));
      const drawing = [...document.querySelectorAll("svg")].sort(
        (a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width,
      )[0];
      const lines = [...(drawing?.querySelectorAll("path") ?? [])].map((p) => p.getAttribute("d")).join("");
      const page = headings[0]?.closest(".flex-col.gap-6");
      const projects = headings.find((h) => h.innerText === "Projects")?.closest("section");
      const date = [...document.querySelectorAll("header span")].map((s) => s.innerText).find((t) => / to /.test(t));
      return {
        total: total?.innerText ?? null,
        totalOpacity: of(total, opacity),
        dates: date ?? null,
        chartTitle: chart?.innerText ?? null,
        legend: text(".t3x-up-legend"),
        lines: lines ? `${lines.length}:${Math.floor(random(lines) * 1e6)}` : "none",
        counts: text('[data-t3code-extras="usage-counts"]'),
        countsOpacity: of(document.querySelector('[data-t3code-extras="usage-counts"] dd'), opacity),
        list: of(list, (l) => l.innerText.replace(/\s+/g, " ")),
        listOpacity: of(list, opacity),
        listHeight: of(projects, (s) => Math.round(s.getBoundingClientRect().height)),
        spinner: document.querySelector(".t3x-up-spin") !== null,
        notice: text(".t3x-up-notice"),
        switch: [...document.querySelectorAll("button, [role=radio]")].some((b) => b.innerText === "By project"),
        menu: text(".t3x-up-menu .t3x-pk-trigger"),
        height: of(page, (p) => Math.round(p.getBoundingClientRect().height)),
        sections: headings.map((h) => h.innerText).filter((t) => t),
      };
    },

    // Every frame from now on until `stop`: [{ at, ...state }], only those that differ from the one before.
    record() {
      const start = performance.now();
      const frames = [];
      let last = "";
      madeUp.frames = frames;
      madeUp.isRecording = true;
      const look = () => {
        if (madeUp.frames !== frames || !madeUp.isRecording) return;
        const state = madeUp.state();
        const now = JSON.stringify(state);
        if (now !== last) frames.push({ at: Math.round(performance.now() - start), ...state });
        last = now;
        requestAnimationFrame(look);
      };
      look();
      return true;
    },
    hasChanged: () => madeUp.frames.some((frame) => frame.total !== madeUp.frames[0].total),
    stop() {
      madeUp.isRecording = false;
      return madeUp.frames;
    },
  };
  globalThis.__madeUp = madeUp;
}
