// "Usage by project" on T3 Code's Usage page. Injected with Function.prototype.toString, so it must stay
// self-contained: everything from the page comes in through `getPage()` (bindings found by locate.mjs),
// the switches through `flags`, and the numbers and rules through `split` (split.js) and `kinds`
// (kinds.js). It runs in the Usage chunk after the client of the feature "usage" (`page.usage.shared`),
// whose chart lines and time ranges it uses.
//
// T3's page stays as it is: this adds a switch to T3's chart, counts under it, a list of
// projects and a project menu in its header. With one project chosen, that project's own view is drawn in
// place of T3's.
export function createUsageProjectsClient(getPage, flags, split, kinds, picker) {
  const ID = "usage-projects";
  const MAX_LINES = 5;
  const TOP_THREADS = 5;
  const OTHER = "t3code-extras:other";
  const MINUTE = 60_000;

  let page = null;
  const bindings = () => (page ??= getPage());
  const shared = () => bindings().usage.shared;
  const isOn = () => flags.isEnabled(ID);
  const format = (kind, value) => shared().format(kind, value);
  const plural = (count, one, many) => `${format("count", count)} ${count === 1 ? one : many}`;
  const warn = (...details) => console.warn("[t3code-extras usage-projects]", ...details);

  function readStored(key, fallback) {
    try {
      return JSON.parse(globalThis.localStorage?.getItem(key) ?? "null") ?? fallback;
    } catch {
      return fallback;
    }
  }
  function store(key, value) {
    try {
      globalThis.localStorage?.setItem(key, JSON.stringify(value));
    } catch {
      // not kept: it still applies until the app reloads
    }
  }

  // ---------------------------------------------------------------- the split of T3's numbers
  // In place of the page's (and feature "usage"'s) read of an environment's usage, inside T3's atom.
  // T3's answer always comes first; the split is asked for after it and added as `t3xSplit`:
  //   { status: "ready", split } | { status: "loading" | "failed", retry } |
  //   { status: "unsupported", retry, partial: T3's own first answer isn't complete yet }
  // What was found is kept per machine and range, so a range seen before shows at once, also while T3
  // counts it again.
  const MAX_KNOWN = 24;
  const known = new Map(); // machine and requests -> { answers, split }, or { split: null }: complete, no split
  const without = new Map(); // environment -> until when it isn't asked: it is known to have no split
  const attempts = new Map(); // environment -> how often "Try again" was pressed
  const NO_SPLIT_MS = 10 * MINUTE;
  function remember(key, found) {
    known.delete(key); // the last ones used stay
    known.set(key, found);
    if (known.size > MAX_KNOWN) known.delete(known.keys().next().value);
  }

  function readSummary(get, server, request) {
    const result = bindings().usage.readSummary(get, server, request);
    try {
      const on = isOn();
      // A changed switch shows without a reload.
      get.addFinalizer?.(flags.subscribe(() => isOn() !== on && get.refreshSelf()));
      if (!on || result?._tag !== "Success") return result;
      const t3xSplit = readSplit(get, server, request, result);
      const value = { ...result.value, t3xSplit };
      return Object.assign(Object.create(Object.getPrototypeOf(result)), result, { value });
    } catch (error) {
      warn(error);
      return result;
    }
  }

  function readSplit(get, server, { environmentId, input, ...rest }, result) {
    const { requestsFor, sessionsRequestFor, isJoinedWindow, ALL_TIME } = shared();
    const joined = isJoinedWindow(input) && input.sinceTime !== ALL_TIME;
    const requests = (part) => (joined ? [...requestsFor(part), sessionsRequestFor(part)] : requestsFor(part));
    const key = JSON.stringify([environmentId, requests(input)]);
    const last = known.get(key);
    if (last) remember(key, last);
    const retry = () => {
      without.delete(environmentId);
      attempts.set(environmentId, (attempts.get(environmentId) ?? 0) + 1);
      get.refreshSelf();
    };
    const unsupported = () => {
      if (!result.waiting && last?.split !== null) remember(key, { split: null });
      return { status: "unsupported", retry, partial: result.waiting === true && !last };
    };
    // Until there is an answer: what is known already.
    const loading = () =>
      last?.split
        ? { status: "ready", split: last.split }
        : without.has(environmentId)
          ? unsupported()
          : { status: "loading" };
    if ((without.get(environmentId) ?? 0) > Date.now()) return unsupported();
    if (result.waiting) return loading(); // T3 is still counting

    const tag = `${split.signature(result.value)}:${attempts.get(environmentId) ?? 0}`;
    const answers = requests(split.mark(input, tag)).map((part) =>
      get(server.usageSummary({ ...rest, environmentId, input: split.notKept(part) })),
    );
    if (answers.some((answer) => answer?._tag === "Failure")) return { status: "failed", retry };
    if (answers.some((answer) => answer?._tag !== "Success")) return loading();

    const values = answers.map((answer) => answer.value);
    if (last?.split && values.every((value, at) => value === last.answers[at]))
      return { status: "ready", split: last.split };
    const parts = values.map((value) => ({ buckets: value.buckets, shares: split.sharesOf(value) }));
    if (parts.some(({ shares }) => shares === null)) {
      without.set(environmentId, Date.now() + NO_SPLIT_MS);
      return unsupported();
    }
    without.delete(environmentId);
    const failed = parts.find(({ shares }) => shares.error);
    if (failed) {
      warn(failed.shares.error);
      return { status: "failed", retry };
    }
    const sessions = joined ? parts.pop() : parts[0];
    const combined = split.combine(parts, sessions);
    remember(key, { answers: values, split: combined });
    return { status: "ready", split: combined };
  }

  // ---------------------------------------------------------------- one change per range
  // T3 keeps the last range's numbers on the page, dimmed, until a machine answers for the new one, and
  // shows each answer as it comes. The split comes later still. So that the page doesn't change in steps
  // (T3's total, another machine's, then our chart and list), the numbers kept by T3 stay until all of the
  // new ones are there: `useSettled` is around T3's hook that says what is shown, in T3's page component.
  // T3 then dims and changes everything on the page together, its own parts and ours.
  //   result.shown  { window, merged, environments }: the numbers on the page; T3 dims them when `window`
  //                 isn't the chosen one
  // A machine that takes long must not keep T3's numbers away: after WAIT_MS the page shows what is there,
  // and the next ranges wait less until the page was complete again.
  const WAIT_MS = 10_000;
  const NEXT_WAIT_MS = 1500;
  const environmentsOf = new WeakMap(); // merged numbers -> the environments they are from
  const overdue = new WeakSet(); // merged numbers shown although a machine hasn't answered
  const sameSet = (a, b) => a === b || (!!a && !!b && a.size === b.size && [...a].every((item) => b.has(item)));

  function isSettled(shown, window, environments) {
    if (!shown || shown.window !== window) return false;
    // "All time" starts at the oldest day known. A new oldest day gives another window right after this one.
    const older = ({ buckets }) =>
      window.sinceTime === shared().ALL_TIME && buckets.some(({ day }) => day < window.sinceDay);
    return environments.every(({ summary, isPending, isConnected }) =>
      summary
        ? summary.t3xSplit?.status !== "loading" && !summary.t3xSplit?.partial && !older(summary)
        : !(isPending && isConnected),
    );
  }

  function useSettled(result, [window, selection, hidden]) {
    const { React } = bindings();
    const on = shared().useFlag(ID);
    const onPage = React.useRef(null); // { shown, settled, selection, hidden } as last drawn
    const [late, setLate] = React.useState(null); // the window that was waited for long enough
    const { shown, selectedEnvironments } = result;
    const settled = !on || isSettled(shown, window, selectedEnvironments);
    React.useEffect(() => {
      if (settled) return void setLate(null);
      const timer = setTimeout(() => setLate(window), onPage.current?.settled === false ? NEXT_WAIT_MS : WAIT_MS);
      return () => clearTimeout(timer);
    }, [settled, window]);

    const last = onPage.current;
    // Other machines or providers: the last numbers are not of these. T3 drops its own then too.
    const sameChoice = last !== null && sameSet(last.selection, selection) && sameSet(last.hidden, hidden);
    // The first numbers of a page just opened aren't kept back: nothing is replaced, T3 counts on.
    const canKeep = sameChoice && (last.settled || last.shown.window !== window);
    const isLate = late === window && shown?.window === window;
    if (!settled && canKeep && !isLate) return { ...result, shown: last.shown };
    if (shown) {
      environmentsOf.set(shown.merged, shown.environments);
      if (!settled && isLate) overdue.add(shown.merged);
    }
    onPage.current = on && shown ? { shown, settled, selection, hidden } : null;
    return result;
  }

  // ---------------------------------------------------------------- what is chosen
  // Shared by the header and the page, which T3 draws apart from each other. `menu`: the project menu's
  // choices while the page shows usage, null while it doesn't (T3's Limits, nothing to show yet). `trying`:
  // the numbers on the page when "Try again" was pressed.
  const BY_KEY = "t3code-extras:usage-projects:chart:v1";
  let view = {
    project: null,
    by: readStored(BY_KEY, "account") === "project" ? "project" : "account",
    menu: null,
    trying: null,
  };
  const viewListeners = new Set();
  function setView(changes) {
    view = { ...view, ...changes };
    if (changes.by) store(BY_KEY, changes.by);
    for (const listener of [...viewListeners]) listener();
  }
  const subscribeView = (listener) => {
    viewListeners.add(listener);
    return () => viewListeners.delete(listener);
  };
  const useView = () => bindings().React.useSyncExternalStore(subscribeView, () => view);
  const openProject = ({ key, title, label }) => setView({ project: { key, title, label } });
  const openAll = () => setView({ project: null });

  // ---------------------------------------------------------------- colours
  // A project's line and bar keep their colour whatever the range, the filter or its rank: it gets one of
  // the eight the first time it is a line and keeps it on this device. Two lines with one colour (more
  // than eight projects over time) can't be told apart, so then the smaller one borrows a free one.
  const COLORS_KEY = "t3code-extras:usage-projects:colors:v1";
  const COLORS = 8;
  const MUTED = "var(--muted-foreground)";
  const colorOf = (at) => `var(--t3x-up-${at + 1})`;
  let colors = null;
  function lineColors(keys) {
    colors ??= readStored(COLORS_KEY, {});
    const used = new Set();
    const result = new Map();
    let changed = false;
    // One no project has yet first, so nothing changes until there are more than eight.
    const free = () => {
      const open = [...Array(COLORS).keys()].filter((at) => !used.has(at));
      return open.find((at) => !Object.values(colors).includes(at)) ?? open[0];
    };
    for (const key of keys)
      if (Number.isInteger(colors[key]) && !used.has(colors[key])) {
        used.add(colors[key]);
        result.set(key, colorOf(colors[key]));
      }
    for (const key of keys) {
      if (result.has(key)) continue;
      const at = free();
      used.add(at);
      result.set(key, colorOf(at));
      if (Number.isInteger(colors[key])) continue;
      colors[key] = at;
      changed = true;
    }
    if (changed) store(COLORS_KEY, colors);
    return result;
  }
  const KIND = {
    building: { label: "Building", color: colorOf(1) },
    planning: { label: "Planning", color: colorOf(2) },
    reviews: { label: "Reviews", color: colorOf(0) },
    releases: { label: "Releases", color: colorOf(3) },
    unknown: { label: "Not known", color: MUTED },
  };

  // The lines of T3's chart: it looks a series' label and colour up by its key.
  const seriesOfProject = (key) => `t3code-extras:project:${key}`;
  const seriesOfKind = (kind) => `t3code-extras:kind:${kind}`;
  const register = (key, label, color) => shared().extraSeries.set(key, { label, color, driverKind: null });
  const isOwnSeries = (key) => shared().extraSeries.has(key);

  // ---------------------------------------------------------------- the page around T3's page
  const REVIEWS_KEY = "t3code-extras:review-threads:v1"; // written by the feature "review-reminders"
  const valueOf = (item, metric) => (metric === "tokens" ? item.totalTokens : item.costUsd);
  const amount = (item, metric) => format(metric === "tokens" ? "tokens" : "cost", valueOf(item, metric));
  const share = (item, all, metric) => (valueOf(all, metric) > 0 ? valueOf(item, metric) / valueOf(all, metric) : 0);
  const bySize = (metric) => (a, b) => valueOf(b, metric) - valueOf(a, metric);
  const isUsed = (item) => item.costUsd > 0 || item.totalTokens > 0;

  let Context = null;
  const context = () => (Context ??= bindings().React.createContext(null));
  const useData = () => bindings().React.useContext(context());

  // The page's numbers (T3's props) divided by project; null when T3's own numbers can't be told apart.
  function analyse({ selectedEnvironments, hiddenProviders, merged, shownWindow }) {
    const reviews = new Set(readStored(REVIEWS_KEY, []));
    return split.analyse({
      environments: selectedEnvironments,
      hidden: hiddenProviders,
      merged,
      hourly: shownWindow.resolution === "hour",
      countedBuckets: shared().countedBuckets,
      kindsOf: kinds.kindsOf,
      isOwnReview: (id) => reviews.has(id),
    });
  }

  // In place of T3's component for the page's content, with T3's own props.
  function Body(props) {
    const { jsx, Body: T3Body } = bindings();
    const plain = () => jsx(T3Body, props);
    return shared().useFlag(ID) ? shared().safely(ProjectsBody, props, plain) : plain();
  }

  function ProjectsBody(props) {
    const { React, jsx, jsxs, Body: T3Body } = bindings();
    const { merged, shownWindow, showingKept, metric, selectedEnvironments, hiddenProviders } = props;
    const { project } = useView();
    // The numbers on the page can be older than `selectedEnvironments`.
    const environments = environmentsOf.get(merged) ?? (showingKept ? null : selectedEnvironments);
    const hourly = shownWindow.resolution === "hour";
    const data = React.useMemo(() => {
      if (environments === null) return { status: "loading" };
      const analysis = analyse({ ...props, selectedEnvironments: environments });
      if (analysis === null) return { status: "failed", retry: null };
      const { unsplit } = analysis;
      const answered = environments.filter((e) => e.summary).length > unsplit.length;
      if (unsplit.some(({ status }) => status === "loading") && !(answered && overdue.has(merged)))
        return { status: "loading" };
      if (!answered && unsplit.length > 0)
        return { status: unsplit.some((e) => e.status === "failed") ? "failed" : "unsupported", unsplit };
      return { status: "ready", analysis };
    }, [environments, hiddenProviders, merged, hourly]);

    const analysis = data.analysis ?? null;
    const projects = React.useMemo(() => {
      if (!analysis) return null;
      const list = analysis.projects.filter(isUsed).sort(bySize(metric));
      const colors = lineColors(list.slice(0, MAX_LINES).map(({ key }) => key));
      return list.map((item) => ({ ...item, color: colors.get(item.key) ?? MUTED }));
    }, [analysis, metric]);

    const value = { ...data, projects, props, hourly };
    // The menu keeps its choices while there are no new ones.
    React.useEffect(() => {
      setView({ menu: projects ?? view.menu ?? [] });
    }, [projects]);
    React.useEffect(() => () => setView({ menu: null }), []);

    return jsxs(context().Provider, {
      value,
      children: [jsx("style", { children: CSS }), project ? jsx(ProjectView, { project }) : jsx(T3Body, props)],
    });
  }

  // Parts inside T3's page. T3's compiler keeps the elements around them, so they take what they show from
  // the context; outside of ours (the switch is off) there is none and they draw nothing.
  const inPage = (Component) =>
    function InPage(props) {
      const data = useData();
      return data ? shared().safely(Component, { ...props, data }) : null;
    };

  // ---------------------------------------------------------------- small pieces
  const icon = (paths, className) =>
    bindings().jsx("svg", {
      className,
      viewBox: "0 0 16 16",
      width: 14,
      height: 14,
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 1.8,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": true,
      children: bindings().jsx("path", { d: paths }),
    });
  const backButton = () =>
    button([icon("M10 3.5 5.5 8l4.5 4.5"), "All projects"], openAll, { "data-t3code-extras": "usage-all-projects" });
  const spinner = () => icon("M8 2a6 6 0 1 0 6 6", "t3x-up-spin");
  const heading = (text) =>
    bindings().jsx("h2", { className: "text-sm font-medium text-foreground", children: text }, "heading");
  const swatch = (color) =>
    bindings().jsx("span", { "aria-hidden": true, className: "t3x-up-swatch", style: { background: color } });
  const button = (label, onClick, props = {}) =>
    bindings().jsx("button", { type: "button", className: "t3x-up-button", onClick, ...props, children: label });

  // "Threads 12" and so on, one under the other.
  function countList(items) {
    const { jsx, jsxs } = bindings();
    return jsx("dl", {
      className: "t3x-up-counts",
      "data-t3code-extras": "usage-counts",
      children: items.map(([label, text]) =>
        jsxs("div", { children: [jsx("dt", { children: label }), jsx("dd", { children: text })] }, label),
      ),
    });
  }
  // The same in one row, or two by two in a narrow column, as T3's Totals: there too only the values dim.
  function countRow(items, isDimmed) {
    const { jsx, jsxs } = bindings();
    return jsx("div", {
      className: "t3x-up-countrow",
      "data-t3code-extras": "usage-counts",
      children: jsx("dl", {
        children: items.map(([label, text]) =>
          jsxs(
            "div",
            {
              className: "flex min-w-0 flex-col gap-0.5",
              children: [
                jsx("dt", { className: "text-xs text-muted-foreground", children: label }),
                jsx("dd", {
                  className: `text-base font-medium text-foreground tabular-nums${dimmed(isDimmed)}`,
                  children: text,
                }),
              ],
            },
            label,
          ),
        ),
      }),
    });
  }
  function averages({ threads, periods, hourly, metric, ...totals }) {
    const per = (count) =>
      count > 0 ? amount({ costUsd: totals.costUsd / count, totalTokens: totals.totalTokens / count }, metric) : "–";
    return [
      ["Per thread", per(threads)],
      [hourly ? "Per hour" : "Per day", per(periods)],
    ];
  }

  // One line of a list: name and details, a bar, the share and the amount. `onOpen` makes it a button.
  function listRow({ key, title, details, color, part, text, onOpen, openLabel }) {
    const { jsx, jsxs } = bindings();
    const percent = format("percent", part);
    return jsxs(
      onOpen ? "button" : "div",
      {
        className: "t3x-up-row",
        ...(onOpen ? { type: "button", onClick: onOpen, title: openLabel } : {}),
        children: [
          jsxs("span", {
            className: "t3x-up-name",
            children: [
              jsx("span", { className: "t3x-up-title", children: title }),
              details ? jsx("span", { className: "t3x-up-details", children: details }) : null,
            ],
          }),
          jsx("span", {
            className: "t3x-up-bar",
            "aria-hidden": true,
            children: jsx("i", { style: { width: `${Math.min(100, part * 100)}%`, background: color } }),
          }),
          jsx("span", { className: "t3x-up-share", children: percent }),
          jsx("span", { className: "t3x-up-amount", children: text }),
        ],
      },
      key,
    );
  }
  const listOf = (rows, name) =>
    bindings().jsx("div", { className: "t3x-up-list", "data-t3code-extras": name, children: rows }, name);
  const section = (title, name, rows) =>
    bindings().jsxs(
      "section",
      { className: "flex min-w-0 flex-col gap-2", children: [heading(title), listOf(rows, name)] },
      name,
    );

  // `label`: the machine's name, null when it is the only one.
  const cantSplit = ({ status, label }) =>
    status === "failed"
      ? label
        ? `${label} could not split its usage.`
        : "This usage could not be split by project."
      : `${label ?? "This T3 Code"} can't split its usage by project: it has no T3 Code Extras with this feature.`;
  // Loading, failed or not possible, for what stands in place of the numbers.
  // While it is tried again the numbers stay, and with them this.
  function notice({ status, unsplit = [], retry, props: { merged } }) {
    const { jsxs } = bindings();
    if (status === "loading")
      return jsxs("p", {
        className: "t3x-up-notice",
        role: "status",
        children: [spinner(), "Splitting the usage by project…"],
      });
    const again = unsplit.map((e) => e.retry).filter(Boolean);
    const tryAgain = again.length
      ? () => {
          setView({ trying: merged });
          again.forEach((run) => run());
        }
      : retry;
    const trying = view.trying === merged;
    return jsxs("p", {
      className: "t3x-up-notice",
      role: "status",
      children: [
        unsplit.length ? unsplit.map(cantSplit).join(" ") : "This usage could not be split by project.",
        tryAgain ? button(trying ? "Trying again…" : "Try again", tryAgain, { disabled: trying }) : null,
      ],
    });
  }

  // ---------------------------------------------------------------- all projects
  // T3's own look for numbers of the last range.
  const dimmed = (on) => ` t3x-up-part${on ? " t3x-up-kept" : ""}`;
  const kept = ({ props }) => dimmed(props.showingKept);
  const Counts = inPage(({ data }) => {
    const { analysis, props, hourly, status } = data;
    // The row has its place before the first numbers are there, so that nothing below it moves then.
    if (status === "loading" && isUsed(props.merged))
      return countRow(
        ["Threads", "Pull requests", "Per thread", hourly ? "Per hour" : "Per day"].map((label) => [label, "–"]),
        true,
      );
    if (!analysis || !isUsed(analysis) || analysis.threads === 0) return null;
    // Per thread: only what belongs to threads.
    const inThreads = analysis.projects.reduce(
      (sum, p) => ({ costUsd: sum.costUsd + p.costUsd, totalTokens: sum.totalTokens + p.totalTokens }),
      { costUsd: 0, totalTokens: 0 },
    );
    const { metric } = props;
    const [perThread] = averages({ ...inThreads, threads: analysis.threads, periods: 0, hourly, metric });
    const [, perPeriod] = averages({ ...analysis, periods: periodsOf(data), hourly, metric });
    return countRow(
      [
        ["Threads", format("count", analysis.threads)],
        ["Pull requests", format("count", analysis.pullRequests)],
        perThread,
        perPeriod,
      ],
      props.showingKept,
    );
  });
  const periodsOf = ({ props, hourly }) => (hourly ? props.hours : props.days).length;

  const projectDetails = (item) =>
    [
      item.deleted ? "Deleted project" : null,
      item.label,
      plural(item.threads, "thread", "threads"),
      item.pullRequests ? plural(item.pullRequests, "pull request", "pull requests") : null,
    ]
      .filter(Boolean)
      .join(" · ");

  const ProjectList = inPage(({ data }) => {
    const { jsxs } = bindings();
    const { status, analysis, projects, props } = data;
    const { metric } = props;
    const wrap = (children) =>
      jsxs("section", {
        className: `flex flex-col gap-2${kept(data)}`,
        "aria-busy": props.showingKept || status === "loading",
        children: [heading("Projects"), ...children],
      });
    if (status !== "ready") return wrap([notice(data)]);
    if (!isUsed(analysis)) return null; // T3's page says so itself
    const row = (item, more) =>
      listRow({ color: MUTED, part: share(item, analysis, metric), text: amount(item, metric), ...more });
    const rows = projects.map((item) =>
      row(item, {
        key: item.key,
        title: item.title,
        details: projectDetails(item),
        color: item.color,
        onOpen: () => openProject(item),
        openLabel: `Show only ${item.title}`,
      }),
    );
    const { unmatched, unsplit } = analysis;
    if (unmatched && isUsed(unmatched))
      rows.push(
        row(unmatched, {
          key: "unmatched",
          title: "Not matched",
          details: `Belongs to no T3 thread · ${plural(unmatched.sessions, "session", "sessions")}`,
        }),
      );
    for (const machine of unsplit)
      rows.push(
        row(machine, {
          key: `machine:${machine.environmentId}`,
          title: machine.label,
          details: machine.status === "loading" ? "Still splitting its usage" : "Not split by project",
        }),
      );
    const cant = unsplit.filter((machine) => machine.status !== "loading");
    return wrap([
      listOf(rows, "usage-projects"),
      cant.length ? notice({ status: "failed", unsplit: cant, props }) : null,
    ]);
  });

  // The lines of the chart by project: the five biggest projects, then everything else in one (also usage
  // of no thread and of machines that can't split theirs, so the lines add up to T3's total).
  function projectLines({ analysis, projects, hourly }) {
    const lines = projects.slice(0, MAX_LINES);
    const keys = new Set(lines.map(({ key }) => key));
    for (const { key, title, color } of lines) register(seriesOfProject(key), title, color);
    const rest = analysis.rows.some((row) => !keys.has(row.project) && isUsed(row));
    if (rest) register(OTHER, "Other", MUTED);
    const data = split.chartData(analysis.rows, hourly, ({ project }) =>
      keys.has(project) ? seriesOfProject(project) : OTHER,
    );
    return { providers: [...lines.map(({ key }) => seriesOfProject(key)), ...(rest ? [OTHER] : [])], data };
  }

  function legend(keys) {
    const { jsx, jsxs } = bindings();
    return jsx("ul", {
      className: "t3x-up-legend",
      children: keys.map((key) => {
        const { label, color } = shared().extraSeries.get(key);
        return jsxs("li", { children: [swatch(color), jsx("span", { children: label })] }, key);
      }),
    });
  }

  const chartTitle = ({ hourly, props }, by) =>
    `${hourly ? "Hourly" : "Daily"} ${props.metric === "tokens" ? "processed tokens" : "cost"} by ${by}`;

  // Can the chart show projects now?
  const byProject = (data, by) => by === "project" && data.status === "ready" && data.projects.length > 0;

  // T3's title above its chart, with the switch.
  function ChartHeader({ title }) {
    const data = useData();
    return data ? shared().safely(ProjectChartHeader, { title, data }, () => title) : title;
  }
  function ProjectChartHeader({ title, data }) {
    const { jsx, jsxs, Segmented, SegmentedItem } = bindings();
    const { by } = useView();
    const possible = byProject(data, "project");
    const on = byProject(data, by);
    const options = [
      ["account", "By account"],
      ["project", "By project"],
    ];
    return jsxs("div", {
      className: "flex flex-col gap-2",
      children: [
        jsxs("div", {
          className: "t3x-up-charthead",
          children: [
            on ? heading(chartTitle(data, "project")) : title,
            possible
              ? jsx(Segmented, {
                  "aria-label": "Chart lines",
                  variant: "segmented",
                  value: [on ? "project" : "account"],
                  onValueChange: ([next]) => next && setView({ by: next }),
                  children: options.map(([value, label]) => jsx(SegmentedItem, { value, children: label }, value)),
                })
              : null,
          ],
        }),
        on ? legend(projectLines(data).providers) : null,
      ],
    });
  }

  // In place of T3's chart in its page.
  function Chart(props) {
    const { jsx, Chart: T3Chart } = bindings();
    const data = useData();
    const plain = () => jsx(T3Chart, props);
    return data ? shared().safely(ProjectChart, { props, data }, plain) : plain();
  }
  function ProjectChart({ props, data }) {
    const { React, jsx, Chart: T3Chart } = bindings();
    const { by } = useView();
    const on = byProject(data, by);
    const lines = React.useMemo(() => (on ? projectLines(data) : null), [on, data.analysis, data.projects]);
    return jsx(T3Chart, lines ? ownChart(props, lines, data.hourly) : props);
  }
  const ownChart = (props, { providers, data }, hourly) => ({
    ...props,
    providers,
    loadingProviders: props.loadingProviders?.size ? new Set(providers) : undefined,
    daily: hourly ? [] : data,
    hourly: hourly ? data : [],
  });

  // ---------------------------------------------------------------- one project
  function ProjectView({ project }) {
    const { React, jsx, jsxs, Chart: T3Chart } = bindings();
    const data = useData();
    const { analysis, props, hourly, status } = data;
    const { metric, shownWindow } = props;
    const parts = React.useMemo(
      () => (analysis ? split.projectOf(analysis, project.key) : null),
      [analysis, project.key],
    );
    if (status !== "ready")
      return jsxs("div", {
        className: "flex flex-col gap-6",
        children: [jsx("div", { children: backButton() }), notice(data)],
      });

    const found = analysis.projects.find(({ key }) => key === project.key);
    const own = found ?? { ...project, costUsd: 0, totalTokens: 0, threads: 0, pullRequests: 0, sessions: 0 };
    const used = isUsed(own);
    const usedKinds = kinds.KINDS.filter((kind) => {
      const item = parts.kinds.get(kind);
      return item && isUsed(item);
    });
    for (const kind of usedKinds) register(seriesOfKind(kind), KIND[kind].label, KIND[kind].color);
    const providers = usedKinds.map(seriesOfKind);
    const chart = split.chartData(
      analysis.rows.filter((row) => row.project === project.key),
      hourly,
      (row) => (row.thread ? seriesOfKind(row.thread.kind) : null),
    );
    const partOfAll = `${format("percent", share(own, analysis, metric))} of all usage`;

    const summary = jsxs("div", {
      className: "flex min-w-0 flex-col gap-5",
      children: [
        jsxs("div", {
          className: "flex flex-col gap-1",
          children: [
            jsx("h2", { className: "t3x-up-project", children: own.title }),
            jsx("p", {
              className: "text-4xl font-semibold text-foreground tabular-nums",
              "data-t3code-extras": "usage-project-total",
              children: amount(own, metric),
            }),
            jsx("p", {
              className: "text-xs text-muted-foreground",
              children: [partOfAll, metric === "cost" ? "API estimate" : null, own.deleted ? "deleted project" : null]
                .filter(Boolean)
                .join(" · "),
            }),
          ],
        }),
        countList([
          ["Threads", format("count", own.threads)],
          ["Sessions", format("count", own.sessions)],
          ["Pull requests", format("count", own.pullRequests)],
          ...averages({ ...own, periods: periodsOf(data), hourly, metric }),
        ]),
      ],
    });
    const top = jsxs(
      "section",
      {
        className: "grid gap-6 lg:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]",
        "aria-label": chartTitle(data, "kind of work"),
        children: [
          summary,
          jsxs("div", {
            className: "flex min-w-0 flex-col gap-3",
            children: [
              jsxs("div", {
                className: "t3x-up-charthead",
                children: [heading(chartTitle(data, "kind of work")), legend(providers)],
              }),
              used
                ? jsx(T3Chart, {
                    ...ownChart({}, { providers, data: chart }, hourly),
                    days: props.days,
                    hours: props.hours,
                    metric,
                    referenceTime: shownWindow.untilTime,
                    resolution: hourly ? "hour" : "day",
                    timeZone: shownWindow.timeZone,
                    hour12: props.hour12,
                  })
                : jsx("p", { className: "t3x-up-notice", children: "No usage of this project in this time range." }),
            ],
          }),
        ],
      },
      "top",
    );
    const rowOf = (item, more) =>
      listRow({ part: share(item, own, metric), text: amount(item, metric), color: MUTED, ...more });
    const kindRows = usedKinds.map((kind) =>
      rowOf(parts.kinds.get(kind), { key: kind, title: KIND[kind].label, color: KIND[kind].color }),
    );
    const modelRows = parts.models
      .filter(isUsed)
      .sort(bySize(metric))
      .map((item) =>
        rowOf(item, { key: `${item.provider}:${item.model}`, title: item.model, color: "var(--foreground)" }),
      );
    const threads = parts.threads.filter(isUsed).sort(bySize(metric));
    const rest = threads.slice(TOP_THREADS);
    const threadRows = threads.slice(0, TOP_THREADS).map((item) => {
      const { thread } = item;
      const { label, color } = KIND[thread.kind];
      const canOpen = !thread.deleted && typeof globalThis.__TSR_ROUTER__?.navigate === "function";
      return rowOf(item, {
        key: thread.key,
        title: thread.title || "Untitled thread",
        details: thread.deleted ? `${label} · deleted` : label,
        color,
        onOpen: canOpen ? () => openThread(thread) : undefined,
        openLabel: "Open this thread",
      });
    });
    if (rest.length)
      threadRows.push(
        rowOf(
          rest.reduce(
            (sum, t) => ({ costUsd: sum.costUsd + t.costUsd, totalTokens: sum.totalTokens + t.totalTokens }),
            { costUsd: 0, totalTokens: 0 },
          ),
          { key: "rest", title: "All other threads", details: plural(rest.length, "thread", "threads") },
        ),
      );
    return jsxs("div", {
      className: `flex flex-col gap-6${kept(data)}`,
      "aria-busy": props.showingKept,
      "data-t3code-extras": "usage-project",
      children: [
        jsx("div", { children: backButton() }, "back"),
        top,
        used
          ? jsxs(
              "div",
              {
                className: "grid gap-x-12 gap-y-8 lg:grid-cols-2",
                children: [
                  section("Kind of work", "usage-kinds", kindRows),
                  section("Models", "usage-models", modelRows),
                ],
              },
              "parts",
            )
          : null,
        used ? section("Threads that used the most", "usage-threads", threadRows) : null,
      ],
    });
  }

  // T3's Usage page is a route over the app: going to the thread's route leaves it.
  function openThread({ environmentId, id }) {
    void globalThis.__TSR_ROUTER__.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: id },
    });
  }

  // ---------------------------------------------------------------- the menu in T3's header
  let Picker = null;
  function Menu(props) {
    return shared().useFlag(ID) ? shared().safely(ProjectMenu, props) : null;
  }
  function ProjectMenu({ compact }) {
    const { jsx, jsxs } = bindings();
    const { project, menu } = useView();
    if (menu === null || (menu.length === 0 && !project)) return null;
    Picker ??= picker.make(bindings);
    const listed = menu.some(({ key }) => key === project?.key) || !project ? menu : [project, ...menu];
    const options = [
      { value: "", label: "All projects" },
      ...listed.map(({ key, title, label }) => ({ value: key, label: title, hint: label ?? undefined })),
    ];
    return jsxs("div", {
      className: `t3x-up-menu${compact ? " t3x-up-compact" : ""}`,
      children: [
        jsx("style", { children: picker.CSS + CSS }),
        jsx(Picker, {
          value: project?.key ?? "",
          options,
          label: "Project",
          placeholder: "Search projects…",
          onChange: (key) => (key ? openProject(listed.find((item) => item.key === key)) : openAll()),
        }),
      ],
    });
  }

  const CSS = `
:root{--t3x-up-1:#257de0;--t3x-up-2:#f47230;--t3x-up-3:#00b894;--t3x-up-4:#f2a600;--t3x-up-5:#ee7fac;--t3x-up-6:#008a17;--t3x-up-7:#6a4ce2;--t3x-up-8:#ec4647}
.dark{--t3x-up-1:#338ced;--t3x-up-2:#e76624;--t3x-up-3:#00a888;--t3x-up-4:#d28e05;--t3x-up-5:#e24d8b;--t3x-up-6:#0aac23;--t3x-up-7:#9887ef;--t3x-up-8:#eb6263}
.t3x-up-menu{display:flex;min-width:0}
.t3x-up-menu .t3x-pk{min-width:0}
.t3x-up-menu .t3x-pk-trigger{max-width:14rem}
.t3x-up-compact .t3x-pk-trigger{min-width:0;max-width:10rem;border-color:transparent;background:transparent;box-shadow:none;color:var(--muted-foreground);font-size:14px}
@container usage-header (max-width:560px){.t3x-up-compact{display:none}}
.t3x-up-button{display:inline-flex;align-items:center;gap:4px;flex:none;min-height:28px;padding:3px 9px;border:1px solid var(--border);border-radius:var(--radius-lg,8px);background:transparent;color:var(--foreground);font:inherit;font-size:13px;line-height:1.3;white-space:nowrap;cursor:pointer;outline:none}
.t3x-up-button:hover{background:var(--secondary)}
.t3x-up-button:focus-visible{border-color:var(--ring);box-shadow:0 0 0 3px color-mix(in srgb,var(--ring) 24%,transparent)}
.t3x-up-counts{margin:0;font-size:13px}
.t3x-up-counts>div{display:flex;justify-content:space-between;gap:12px;padding:7px 0;border-top:1px solid var(--border)}
.t3x-up-counts dt{color:var(--muted-foreground)}
.t3x-up-counts dd{margin:0;color:var(--foreground);font-variant-numeric:tabular-nums}
.t3x-up-countrow{container-type:inline-size}
.t3x-up-countrow dl{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px 24px;margin:0;padding:12px 0 4px}
.t3x-up-countrow dd{margin:0}
@container (max-width:460px){.t3x-up-countrow dl{grid-template-columns:repeat(2,minmax(0,1fr))}}
.t3x-up-project{margin:0;font-size:14px;font-weight:500;color:var(--foreground);overflow-wrap:anywhere}
.t3x-up-charthead{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px 14px;min-height:28px}
.t3x-up-legend{display:flex;flex-wrap:wrap;gap:4px 14px;margin:0;padding:0;list-style:none;font-size:12px;color:var(--foreground)}
.t3x-up-legend li{display:inline-flex;align-items:center;gap:6px;min-width:0;max-width:14rem}
.t3x-up-legend li span:last-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.t3x-up-swatch{flex:none;width:8px;height:8px;border-radius:50%}
.t3x-up-list{container-type:inline-size;font-size:13px;border-bottom:1px solid var(--border)}
.t3x-up-row{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(40px,1fr) 48px minmax(68px,auto);align-items:center;gap:12px;box-sizing:border-box;width:100%;min-height:44px;margin:0;padding:7px 6px;border:0;border-top:1px solid var(--border);background:transparent;color:var(--foreground);font:inherit;text-align:left}
button.t3x-up-row{cursor:pointer;outline:none}
button.t3x-up-row:hover{background:color-mix(in srgb,var(--foreground) 4%,transparent)}
button.t3x-up-row:focus-visible{box-shadow:inset 0 0 0 2px var(--ring);border-radius:6px}
.t3x-up-name{display:flex;flex-direction:column;min-width:0}
.t3x-up-title,.t3x-up-details{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.t3x-up-details{font-size:12px;color:var(--muted-foreground)}
.t3x-up-bar{height:6px;border-radius:3px;background:color-mix(in srgb,var(--foreground) 8%,transparent);overflow:hidden}
.t3x-up-bar i{display:block;height:100%;min-width:2px;border-radius:3px}
.t3x-up-share,.t3x-up-amount{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
.t3x-up-amount{color:var(--muted-foreground)}
@container (max-width:420px){.t3x-up-row{grid-template-columns:minmax(0,1fr) 48px minmax(68px,auto)}.t3x-up-bar{display:none}}
.t3x-up-notice{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:0;padding:8px 0;font-size:13px;color:var(--muted-foreground)}
.t3x-up-part{transition:opacity .15s cubic-bezier(.4,0,.2,1)}
.t3x-up-kept{opacity:.4;transition-delay:.15s}
.t3x-up-button:disabled{opacity:.6;cursor:default}
.t3x-up-spin{animation:t3x-up-spin 1s linear infinite}
@keyframes t3x-up-spin{to{transform:rotate(1turn)}}
@media (prefers-reduced-motion:reduce){.t3x-up-spin{animation:none}}
`;

  return {
    readSummary,
    useSettled,
    Body,
    Chart,
    ChartHeader,
    Counts,
    ProjectList,
    Menu,
    isOwnSeries,
    // for tests
    internals: {
      flags,
      analyse,
      lineColors,
      setView,
      getView: () => view,
      openProject,
      openAll,
      CSS,
      without,
      known,
      isSettled,
      WAIT_MS,
      NEXT_WAIT_MS,
      MAX_KNOWN,
    },
  };
}
