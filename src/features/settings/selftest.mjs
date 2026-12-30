// Self-test of the patched Labs chunk. `apply` writes nothing unless it passes.
//
// Runs the emitted client with stand-ins for React and T3's section, row and switch, and checks that
// every feature gets a row whose switch reads and writes that feature's flag, and that the restart
// row reads and saves its setting through the main process (a stand-in for fetch).
import assert from "node:assert/strict";
import { checkInsertedProps, evaluatePrelude } from "../emitted-code.mjs";
import { elements, textOf } from "../review-reminders/selftest.mjs";
import { CLIENT, LABS_ROUTE } from "./locate.mjs";
import { parseModule } from "../../ast.mjs";

const STORAGE_KEY = "t3code-extras:features:v1";

const jsx = (type, props, key) => ({ type, props, key });
const component = (name) => Object.defineProperty(function () {}, "name", { value: name });

export const fakeReact = {
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  useEffect: () => {},
  useLayoutEffect: () => {},
  useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
  useRef: (current = null) => ({ current }),
  useId: () => ":t3x:",
  Component: class {
    constructor(props) {
      this.props = props;
    }
  },
};

export function pageStubs(bindings, { projects = [] } = {}) {
  return new Map([
    [bindings.jsx, { jsx, jsxs: jsx, Fragment: "Fragment" }],
    [bindings.React, fakeReact],
    [bindings.Section, component("Section")],
    [bindings.Row, component("Row")],
    [bindings.Switch, component("Switch")],
    [bindings.PageWrapper, component("PageWrapper")],
    [bindings.useNavigate, () => () => {}],
    [bindings.Link, component("Link")],
    [bindings.useProjects, () => projects],
  ]);
}

// Runs `fn(storage)` with an in-memory localStorage (and no window, so flag changes apply at once).
// For an async `fn`, use withStorageAsync.
export function withStorage(fn) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const data = new Map();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)) },
  });
  try {
    return fn(data);
  } finally {
    if (saved) Object.defineProperty(globalThis, "localStorage", saved);
    else delete globalThis.localStorage;
  }
}

export async function withStorageAsync(fn) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const data = new Map();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)) },
  });
  try {
    return await fn(data);
  } finally {
    if (saved) Object.defineProperty(globalThis, "localStorage", saved);
    else delete globalThis.localStorage;
  }
}

export const switchOf = (row) => row.props.control;

// A main process keeping the restart setting: answers GET and POST like the update service.
export function fakeSettingsService(initial = { restartMode: "never" }) {
  const saved = { ...initial };
  const requests = [];
  const fetch = async (url, options = {}) => {
    requests.push({ url, method: options.method, header: options.headers?.["x-t3code-extras"] });
    if (options.method === "POST") Object.assign(saved, JSON.parse(options.body));
    return new Response(JSON.stringify({ t3codeExtrasSettings: 1, ...saved }), {
      headers: { "content-type": "application/json" },
    });
  };
  return { fetch, saved, requests };
}

export async function withFetch(fetch, fn) {
  const saved = globalThis.fetch;
  globalThis.fetch = fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = saved;
  }
}

// Renders a stand-in tree: calls our function components (and the error boundary) until only T3's
// section, row and switch stand-ins and plain elements are left, every prop included.
// The dropdown (picker.js) is left as it is: its props are what the settings give it. T3's page
// container holds the extras on their own page.
const T3_PARTS = new Set(["Section", "Row", "Switch", "Picker", "PageWrapper", "Link"]);
export function render(node) {
  if (Array.isArray(node)) return node.map(render);
  if (!node || typeof node !== "object" || !("type" in node) || !("props" in node)) return node;
  const { type, props } = node;
  if (typeof type === "function" && !T3_PARTS.has(type.name))
    return render(type.prototype?.render ? new type(props).render() : type(props ?? {}));
  const rendered = {};
  for (const [key, value] of Object.entries(props ?? {})) rendered[key] = render(value);
  return { ...node, props: rendered };
}

// The page on one tab: [{ title, id, rows, section }] for each T3 section under the header.
export function pageOn(client, tab) {
  client.internals.setTab(tab);
  return elements(render(client.internals.Page()))
    .filter((e) => e.type?.name === "Section" && e.props.id !== "t3code-extras")
    .map((section) => ({
      id: section.props.id,
      title: section.props.title,
      section,
      rows: [section.props.children].flat(Infinity).filter((c) => c?.type?.name === "Row"),
    }));
}

// The Quick actions tab lists every action under where it shows, those of a project T3 no longer has
// included, and its buttons change the list the thread panel reads.
const ACTIONS_KEY = "t3code-extras:quick-actions:v1";
function selfTestActions(patchedSource, plan) {
  return withStorage((storage) => {
    const action = (id, projects) => ({ id, label: id, prompt: `prompt of ${id}`, ...(projects ? { projects } : {}) });
    const web = { key: "repo:github.com/acme/web", name: "acme/web" };
    const gone = { key: "repo:github.com/acme/old", name: "acme/old" };
    const list = [{ ...action("deploy"), except: [gone] }, action("migrate", [web, gone])];
    storage.set(ACTIONS_KEY, JSON.stringify({ actions: list }));
    const identity = { canonicalKey: "github.com/acme/web", displayName: "acme/web" };
    const projects = [{ id: "p1", environmentId: "local", title: "web", repositoryIdentity: identity }];
    const client = evaluatePrelude(patchedSource, CLIENT, pageStubs(plan.bindings, { projects }));
    const lists = () =>
      pageOn(client, "quick-actions")
        .slice(1)
        .map((s) => [s.title, s.rows.map((row) => row.props["data-t3code-extras-action"])]);
    assert.deepEqual(
      lists(),
      [
        ["All projects", ["deploy"]],
        // T3's projects first, when this build's list of them was found.
        ...(plan.bindings.useProjects ? ["acme/web", "acme/old"] : ["acme/old", "acme/web"]).map((name) => [
          name,
          ["migrate"],
        ]),
      ],
      "self-test: the settings would not list every quick action",
    );
    const shown = elements(render(client.internals.Page()));
    const buttons = shown.filter((e) => e.type === "button");
    // The panel only hides: this is the way back.
    const chips = { querySelectorAll: () => [], closest: () => null };
    const again = buttons.filter((b) => b.props["aria-label"] === 'Show "deploy" in acme/old again');
    assert.equal(again.length, 1, "self-test: the settings would not say where an action is hidden");
    again[0].props.onClick({ currentTarget: { closest: () => chips } });
    assert.deepEqual(
      JSON.parse(storage.get(ACTIONS_KEY)).actions,
      [action("deploy"), list[1]],
      "self-test: a hidden action could not be shown again",
    );
    buttons.find((b) => b.props["aria-label"] === 'Remove "deploy"').props.onClick();
    assert.deepEqual(JSON.parse(storage.get(ACTIONS_KEY)).actions, [list[1]], "self-test: Remove would not remove it");
    assert.deepEqual(lists()[0], ["All projects", [undefined]], "a row says there are none");
    return "quick actions: listed by scope, removed: ok";
  });
}

const switchRowsOf = (sections) =>
  sections.flatMap((s) => s.rows).filter((row) => row.props["data-t3code-extras-switch"]);
// The switches without options, so without a tab: they are on Overview only.
const NO_TAB = ["new-branch", "pinned-drag"];
const TAB_IDS = ["overview", "reviews", "quick-actions", "usage", "updates"];

export async function selfTest(
  patchedSource,
  plan,
  switches,
  { restartAvailable = true, reviewsAvailable = false, about = null, updateAvailable = false, route = null } = {},
) {
  const report = [];
  if (route) report.push(...selfTestOwnPage(patchedSource, plan, route));
  const inserted = checkInsertedProps(patchedSource, CLIENT);
  assert.equal(inserted, 1, "one section on the Labs page");
  report.push(`emitted code: ${inserted} inserted section wired correctly`);

  if (switches.some((item) => item.id === "quick-actions" && item.available))
    report.push(selfTestActions(patchedSource, plan));

  withStorage((storage) => {
    const client = evaluatePrelude(patchedSource, CLIENT, pageStubs(plan.bindings));
    // The header: T3's section with the title, then a tab bar.
    const section = client.internals.Extras();
    assert.equal(section.type.name, "Section", "T3's settings section");
    const titleText =
      typeof section.props.title === "string" ? section.props.title : section.props.title.props.children[0];
    assert.equal(titleText, "T3 Code Extras");
    const tabs = elements(render(section)).filter((e) => e.props?.["data-t3code-extras-tab"]);
    assert.deepEqual(
      tabs.map((t) => t.props["data-t3code-extras-tab"]),
      TAB_IDS,
      "a tab per part",
    );
    assert.equal(client.internals.getTab(), "overview", "Overview first");
    tabs[3].props.onClick();
    assert.equal(client.internals.getTab(), "usage");
    assert.equal(storage.get("t3code-extras:labs:tab"), "usage", "the tab is remembered");
    assert.equal(render(client.internals.Page()).type, "Fragment", "the header and the tab's sections, side by side");

    // Overview: a row per feature, in T3's row and switch, linking to its tab when it has one.
    const overview = pageOn(client, "overview");
    const rows = switchRowsOf(overview);
    assert.deepEqual(
      rows.map((row) => row.props["data-t3code-extras-switch"]),
      switches.map((item) => item.id),
      "a row per feature",
    );
    for (const [index, row] of rows.entries()) {
      const item = switches[index];
      assert.ok(row.props.title && row.props.description, `${item.id}: a title and a description`);
      const control = switchOf(row);
      if (item.notNeeded) {
        assert.equal(control, null, `${item.id}: no switch for what T3 Code does by itself`);
        assert.match(row.props.status, /T3 Code does this by itself/);
      } else {
        assert.equal(control.type.name, "Switch", "T3's switch");
        assert.equal(control.props.checked, item.available, `${item.id}: on by default when available`);
        assert.equal(control.props.disabled, !item.available);
      }
      assert.equal(Boolean(row.props.status), !item.available, `${item.id}: a note only without a working switch`);
      const link = elements(row.props.description).find((e) => e.props?.["data-t3code-extras-tab-link"]);
      assert.equal(Boolean(link), !NO_TAB.includes(item.id), `${item.id}: a link to its tab`);
    }
    report.push(`overview: ${rows.length} switches`);

    // Every switch with a tab of its own is on it too; the restart setting is on Updates.
    const where = {};
    for (const tab of TAB_IDS.slice(1))
      for (const row of switchRowsOf(pageOn(client, tab))) where[row.props["data-t3code-extras-switch"]] = tab;
    for (const item of switches)
      assert.equal(Boolean(where[item.id]), !NO_TAB.includes(item.id), `${item.id} on a tab`);
    assert.equal(where["auto-restart"], "updates", "the restart setting on Updates");
    assert.equal(where["auto-install"], "updates", "installing by itself, next to it");
    report.push(`tabs: ${TAB_IDS.join(", ")}`);

    // Turning one off saves its flag and every row of it follows; the other switches stay on.
    const index = switches.findIndex((item) => item.available);
    if (index >= 0) {
      const { id } = switches[index];
      switchOf(switchRowsOf(pageOn(client, "overview"))[index]).props.onCheckedChange(false);
      assert.equal(JSON.parse(storage.get(STORAGE_KEY))[id], false, "the flag is saved");
      const after = switchRowsOf(pageOn(client, "overview"));
      assert.equal(switchOf(after[index]).props.checked, false, "the switch shows it");
      for (const [i, row] of after.entries())
        if (i !== index && !switches[i].notNeeded)
          assert.equal(switchOf(row).props.checked, switches[i].available, "others unchanged");
      const onItsTab = switchRowsOf(pageOn(client, where[id])).find(
        (row) => row.props["data-t3code-extras-switch"] === id,
      );
      assert.equal(switchOf(onItsTab).props.checked, false, "on its tab too");
      switchOf(onItsTab).props.onCheckedChange(true);
      assert.equal(JSON.parse(storage.get(STORAGE_KEY))[id], true);
      report.push("switching: ok");
    }
  });

  if (about) report.push(...(await selfTestHeader(patchedSource, plan, about, { updateAvailable })));
  if (reviewsAvailable) report.push(...(await selfTestReviewOptions(patchedSource, plan)));

  // The restart row: read from and saved by the main process (when its service was patched in).
  if (!restartAvailable) return report;
  const service = fakeSettingsService();
  await withFetch(service.fetch, async () => {
    const client = evaluatePrelude(patchedSource, CLIENT, pageStubs(plan.bindings));
    const { AutoInstallRow, RestartRow, loadTool, saveRestart } = client.internals;
    const mode = (row) => row.props.control.props;
    assert.equal(mode(RestartRow()).disabled, true, "disabled until the main process answered");
    await loadTool();
    assert.equal(mode(RestartRow()).value, "never", "never by default");
    assert.equal(mode(RestartRow()).search, false, "the picker's dropdown, without a search");
    assert.equal(RestartRow().props.children, null, "no timing fields unless it restarts by itself");
    if (updateAvailable) {
      assert.equal(switchOf(AutoInstallRow()).props.checked, false, "installing by itself is off by default");
      assert.match(
        AutoInstallRow().props.description,
        /Restart T3 Code on Never/,
        "says what Restart T3 Code does then",
      );
    }
    await saveRestart({ restartMode: "auto" });
    assert.equal(service.saved.restartMode, "auto", "saved by the main process");
    const row = RestartRow();
    assert.equal(mode(row).value, "auto");
    const fields = elements(row.props.children).filter((e) => e.props?.["data-t3code-extras-restart-field"]);
    assert.deepEqual(
      fields.map((e) => e.props["data-t3code-extras-restart-field"]),
      ["idle", "window", "give-up"],
      "idle time, time window and how long to keep trying",
    );
    assert.ok(service.requests.every((r) => r.url.endsWith("/settings") && r.header === "1"));
  });
  report.push("restart setting: ok");
  return report;
}

// The header's version and links, and what follows from it once the update service names a newer
// release. Renders About (the header's part next to the title) from the section, wherever it was put.
export function aboutOf(section) {
  const holder = section.props.titleAction ?? section.props.title?.props?.children?.[1];
  assert.ok(holder?.props?.component, "the header's version part, in its own error boundary");
  return holder.props.component(holder.props.props);
}

const linksOf = (about) => elements(about).filter((e) => e.type === "a");

export async function selfTestHeader(patchedSource, plan, about, { updateAvailable }) {
  const report = [];
  await withStorageAsync(async () => {
    const client = evaluatePrelude(patchedSource, CLIENT, pageStubs(plan.bindings));
    const { allowedLink, loadUpdate, Extras } = client.internals;
    const header = aboutOf(Extras());
    const version = elements(header).find((e) => e.props["data-t3code-extras-version"]);
    assert.equal(version?.props.children, about.label, "the version that made the patch");
    const links = Object.fromEntries(linksOf(header).map((a) => [a.props["data-t3code-extras-link"], a]));
    assert.equal(links.github?.props.href, about.github, "a GitHub link");
    assert.equal(links["release-notes"]?.props.href ?? null, about.releaseNotes, "release notes only for a release");
    for (const a of Object.values(links)) {
      assert.equal(a.props.target, "_blank", "opened outside the app window");
      assert.equal(allowedLink(a.props.href), a.props.href, "only this repository's pages");
    }
    for (const url of [`https://github.com/${about.repository}-fake`, "https://example.com/", "javascript:alert(1)"])
      assert.equal(allowedLink(url), null, `${url} refused`);

    if (!updateAvailable) return;
    const fetch = async (url) => {
      assert.match(String(url), /\/status$/);
      return new Response(JSON.stringify({ t3codeExtrasUpdate: 1, status: "available", latest: "99.0.0" }), {
        headers: { "content-type": "application/json" },
      });
    };
    await withFetch(fetch, loadUpdate);
    const update = linksOf(aboutOf(Extras())).find((a) => a.props["data-t3code-extras-link"] === "update");
    assert.equal(update?.props.children, "v99.0.0 available", "a newer release is named");
    assert.equal(allowedLink(update.props.href), update.props.href);
    // The sidebar's notice answers: the dialog opens and the link isn't followed.
    const saved = { dispatchEvent: globalThis.dispatchEvent };
    let followed = true;
    globalThis.dispatchEvent = (event) => (event.preventDefault(), false);
    try {
      update.props.onClick({ preventDefault: () => (followed = false) });
    } finally {
      if (saved.dispatchEvent) globalThis.dispatchEvent = saved.dispatchEvent;
      else delete globalThis.dispatchEvent;
    }
    assert.equal(followed, false, "the update dialog opens instead of the page");
  });
  report.push(`header: ${about.label}, ${about.releaseNotes ? "GitHub and release notes" : "GitHub"}: ok`);
  if (updateAvailable) report.push("header: a newer release opens the update dialog: ok");
  return report;
}

// The Reviews tab: its switch, then Sidebar, Pop-ups, Schedule and Projects, saved in the review
// settings; the projects and working hours from the review service (a stand-in for fetch).
export async function selfTestReviewOptions(patchedSource, plan) {
  const report = [];
  const status = {
    t3codeExtrasReviews: 1,
    gh: true,
    hours: { found: true, timeZone: "Europe/London", workingHours: { monday: "09:00-17:00", tuesday: "09:00-17:00" } },
    projects: [
      {
        key: "a",
        root: "/work/storefront",
        title: "storefront",
        repo: "acme/storefront",
        error: null,
        source: "origin/development",
        config: { reviewTimeHours: 8 },
      },
      { key: "c", root: "/work/docs", title: "docs", repo: "acme/docs", error: null, source: null, config: null },
      // A second T3 project of acme/storefront: one of its worktrees.
      {
        key: "d",
        root: "/work/.t3/worktrees/storefront/fix-412",
        title: "storefront · fix-412",
        repo: "acme/storefront",
        worktree: true,
        error: null,
        source: null,
        config: null,
      },
      { key: "b", root: "/work/billing", repo: null, error: { message: "worky.json has an error on line 3" } },
    ],
  };
  const fetch = async (url) => {
    assert.match(String(url), /\/reviews\/status$/);
    return new Response(JSON.stringify(status), { headers: { "content-type": "application/json" } });
  };
  const SETTINGS = "t3code-extras:reviews:settings:v1";
  await withFetch(fetch, () =>
    withStorageAsync(async (storage) => {
      const client = evaluatePrelude(patchedSource, CLIENT, pageStubs(plan.bindings));
      await client.internals.loadReviewStatus();
      const prefsNow = () => JSON.parse(storage.get(SETTINGS) ?? "{}");
      const reviews = () => pageOn(client, "reviews");
      const sections = reviews();
      assert.deepEqual(
        sections.map((s) => s.title),
        ["Review reminders", "Sidebar", "Pop-ups", "Schedule", "Projects"],
        "the switch, then a section per group",
      );
      assert.equal(sections[0].rows[0].props["data-t3code-extras-switch"], "review-reminders");
      const optionRows = () =>
        Object.fromEntries(
          reviews()
            .flatMap((s) => s.rows.map((row) => [row.props["data-t3code-extras-review-option"], { row, s: s.title }]))
            .filter(([key]) => key),
        );
      const placed = optionRows();
      const byKey = Object.fromEntries(Object.entries(placed).map(([k, v]) => [k, v.row]));
      const expected = {
        style: "Sidebar",
        team: "Sidebar",
        mine: "Sidebar",
        mineWaiting: "Sidebar",
        popups: "Pop-ups",
        popupsReviews: "Pop-ups",
        popupsMine: "Pop-ups",
        hours: "Schedule",
        warnMinutes: "Schedule",
        intervalMinutes: "Schedule",
        others: "Projects",
        newThreadModel: "Projects",
      };
      for (const [key, title] of Object.entries(expected))
        assert.equal(placed[key]?.s, title, `a ${key} row in ${title}`);
      const projects = sections.find((s) => s.title === "Projects");
      assert.match(
        projects.section.props.description,
        /^1 with review time · 1 without · 1 with a worky\.json error\. One row per GitHub repository\.$/,
      );
      assert.match(byKey.hours.props.description, /Mon–Tue 09:00–17:00 · Europe\/London\. In use: Worky's VS Code/);
      assert.equal(byKey.hours.props["data-t3code-extras-hours-source"], "vscode");
      // Four previews; picking one saves it.
      const previews = byKey.style.props.children.props.children;
      assert.deepEqual(
        previews.map((p) => p.key),
        ["stripe", "deadline", "pill", "bar"],
      );
      previews[2].props.onClick();
      assert.equal(prefsNow().style, "pill");
      // Two typed intervals: checked as typed, an inline error, saved only when valid.
      const { editMinutes, getMinuteDrafts, projectEffective } = client.internals;
      const fieldInputs = elements(byKey.intervalMinutes.props.children).filter((e) => e.type === "input");
      assert.equal(fieldInputs.length, 2, "two intervals");
      assert.deepEqual(
        fieldInputs.map((f) => f.props.value),
        ["5", "15"],
        "5 minutes with review time, 15 for the others",
      );
      for (const bad of ["0", "121", "abc", "2.5", ""]) {
        fieldInputs[0].props.onChange({ target: { value: bad } });
        assert.ok(getMinuteDrafts().intervalMinutes.error, `"${bad}" shows an error`);
      }
      assert.equal(prefsNow().intervalMinutes, 5, "nothing saved while invalid");
      assert.equal(
        editMinutes("intervalMinutes", "0", () => assert.fail("saved")),
        false,
      );
      fieldInputs[0].props.onChange({ target: { value: "7" } });
      assert.equal(getMinuteDrafts().intervalMinutes, undefined, "the error goes");
      assert.equal(prefsNow().intervalMinutes, 7);
      fieldInputs[1].props.onChange({ target: { value: "30" } });
      assert.equal(prefsNow().otherIntervalMinutes, 30);
      // "Include projects without worky.json" comes first in Projects: the default for the rows below.
      const order = projects.rows.map((r) => r.key);
      assert.deepEqual(order.slice(0, 2), ["others", "newThreadModel"], "the defaults above the repositories");
      assert.match(byKey.others.props.description, /The default for repositories without review time/);
      const sidebarOrder = sections.find((s) => s.title === "Sidebar").rows.map((r) => r.key);
      assert.equal(sidebarOrder.indexOf("mineWaiting"), sidebarOrder.indexOf("mine") + 1, "under Show my PRs");
      assert.equal(switchOf(byKey.mineWaiting).props.checked, false, "off by default");

      // One T3 row per GitHub repository (the worktree project joins its repository's): timed first,
      // its source in the description, Show as its switch, its own fields under it.
      const repoRows = () =>
        reviews()
          .find((s) => s.title === "Projects")
          .rows.filter((r) => r.props["data-t3code-extras-review-project"]);
      const fieldsOf = (row) =>
        Object.fromEntries(
          elements(row.props.children)
            .filter((e) => e.props?.["data-t3code-extras-review-field"])
            .map((e) => [e.props["data-t3code-extras-review-field"], e.props.children[1]]),
        );
      let repos = repoRows();
      assert.deepEqual(
        repos.map((row) => row.props["data-t3code-extras-review-project"]),
        ["acme/storefront", "acme/docs"],
      );
      assert.equal(
        repos[0].props.description,
        "acme/storefront · worky.json · 8h from origin/development · 2 T3 projects",
      );
      assert.match(repos[1].props.description, /acme\/docs · no review time/);
      assert.match(textOf(repos[0].props.title), /storefront/);
      let fields = fieldsOf(repos[0]);
      assert.deepEqual(Object.keys(fields), ["interval", "mine", "provider"]);
      // Fixed columns, so the fields start at the same place in every row.
      const fieldBoxes = elements(repos[0].props.children).filter((e) => e.props?.["data-t3code-extras-review-field"]);
      assert.deepEqual(
        fieldBoxes.map((e) => e.props.className),
        ["t3x-x-field t3x-x-col-interval", "t3x-x-field t3x-x-col-mine", "t3x-x-field t3x-x-col-provider"],
      );
      assert.match(repos[0].props.children.props.className, /\bt3x-x-cols\b/);
      const minutes = elements(fields.interval).find((e) => e.type === "input");
      assert.equal(minutes.props.placeholder, "7", "the default's minutes, next to min");
      assert.match(minutes.props["aria-label"], /Check acme\/storefront every/);
      assert.equal(fields.mine.props["aria-label"], "My PRs for acme/storefront");
      assert.equal(switchOf(repos[0]).props["aria-label"], "Show acme/storefront in Reviews and My PRs");
      minutes.props.onChange({ target: { value: "3" } });
      assert.equal(prefsNow().projects["acme/storefront"].intervalMinutes, 3);
      assert.equal(projectEffective(status.projects[0], prefsNow()).intervalMinutes, 3, "its own beats the default");
      assert.equal(projectEffective(status.projects[2], prefsNow()).intervalMinutes, 3, "for every T3 project of it");
      minutes.props.onChange({ target: { value: "" } });
      assert.equal(prefsNow().projects["acme/storefront"], undefined, "empty: the default again");

      // "New thread provider": the global one (T3 default, then T3's provider instances as the
      // sidebar lists them), and each repository's own (Default: the global one; T3 default; an
      // instance). A saved choice that is gone shows as unavailable. Nothing is left on globalThis.
      const hadProviders = Object.hasOwn(globalThis, "__t3xReviewProviders");
      const savedProviders = globalThis.__t3xReviewProviders;
      const madeUp = (instanceId, name, ...models) => ({ instanceId, name, available: true, models });
      const reasoning = (id, other, label) => ({
        id,
        levels: [
          { id: "medium", label: "Medium" },
          { id: "high", label: "High" },
          { id: other, label },
        ],
        byDefault: "medium",
      });
      try {
        globalThis.__t3xReviewProviders = () => [
          madeUp("codex", "Codex", {
            slug: "gpt-5",
            name: "GPT-5",
            reasoning: reasoning("reasoningEffort", "low", "Low"),
          }),
          madeUp("claude-work", "Claude Work", {
            slug: "opus",
            name: "Opus",
            reasoning: reasoning("effort", "max", "Max"),
          }),
          madeUp("other", "Other", { slug: "plain", name: "Plain" }),
        ];
        // The dropdown (picker.js): T3-looking, with a search field; its options are the choices.
        const pickersIn = (node) => elements(node).filter((e) => e.type?.name === "Picker");
        const globalPicker = (i = 0) => pickersIn(optionRows().newThreadModel.row.props.control)[i];
        const repoPicker = (row = 0, i = 0) => pickersIn(fieldsOf(repoRows()[row]).provider)[i];
        const [globalLevel, repoLevel] = [() => globalPicker(1), (row = 0) => repoPicker(row, 1)];
        const labels = (picker) => picker.props.options.map((o) => o.group ?? o.label);
        const valueOf = (picker, group, i = 0) => picker.props.options.find((o) => o.group === group).items[i].value;
        let picker = globalPicker();
        assert.equal(picker.type.name, "Picker", "the searchable dropdown, not a native select");
        assert.equal(picker.props.value, "", "T3 default");
        assert.equal(picker.props.label, "New thread provider");
        assert.deepEqual(labels(picker), ["T3 default", "Codex", "Claude Work", "Other"]);
        assert.equal(picker.props.options[2].items[0].display, "Claude Work · Opus");
        assert.deepEqual(labels(repoPicker()), ["Default (T3 default)", "T3 default", "Codex", "Claude Work", "Other"]);
        assert.deepEqual([globalLevel(), repoLevel()], [undefined, undefined], "no reasoning of T3's default");
        assert.equal(repoPicker().props.title, "Default (T3 default)", "the whole name, as a tooltip");
        // Open, with a search: only what matches (instance or model name, any case) is listed.
        const openRows = (p, query) =>
          elements(render(p.type({ ...p.props, defaultOpen: true, defaultQuery: query }))).filter(
            (e) => e.props.role === "option",
          );
        const shown = (p, query) => openRows(p, query).map((e) => textOf(e));
        assert.deepEqual(shown(picker, ""), ["T3 default", "GPT-5", "Opus", "Plain"], "T3 default, then every model");
        assert.deepEqual(shown(picker, "OPUS"), ["Opus"]);
        assert.deepEqual(shown(picker, "codex"), ["GPT-5"]);
        assert.deepEqual(shown(picker, "claude op"), ["Opus"]);
        assert.equal(openRows(picker, "nothing like it").length, 0);
        picker.props.onChange(valueOf(picker, "Claude Work"));
        assert.deepEqual(prefsNow().newThreadModel, { instanceId: "claude-work", model: "opus" });
        assert.equal(globalPicker().props["data-t3code-extras-review-provider"], "chosen");
        assert.equal(repoPicker().props.value, "", "a repository follows the global choice");
        assert.equal(labels(repoPicker())[0], "Default (Claude Work · Opus)");
        // Too narrow for the whole name: the instance's name is cut, never the model's.
        const keptOn = (p) =>
          elements(render(p.type(p.props))).find((e) => e.props.className === "t3x-pk-keep")?.props.children;
        assert.equal(keptOn(repoPicker()), " · Opus)");
        assert.equal(keptOn(globalPicker()), " · Opus");
        // Its reasoning, by T3's names: the model's default saves nothing.
        assert.deepEqual(labels(globalLevel()), ["Default (Medium)", "Medium", "High", "Max"]);
        assert.deepEqual([globalLevel().props.value, repoLevel()], ["", undefined], "a follower has none of its own");
        const claude = { instanceId: "claude-work", model: "opus" };
        globalLevel().props.onChange("high");
        assert.deepEqual(prefsNow().newThreadModel, { ...claude, options: [{ id: "effort", value: "high" }] });
        assert.equal(repoPicker().props.title, "Default (Claude Work · Opus · High)", "which a follower uses too");
        // Another model keeps the level if it has it.
        globalPicker().props.onChange(valueOf(picker, "Codex"));
        assert.deepEqual(prefsNow().newThreadModel.options, [{ id: "reasoningEffort", value: "high" }]);
        globalLevel().props.onChange("low");
        globalPicker().props.onChange(valueOf(picker, "Claude Work"));
        assert.deepEqual(prefsNow().newThreadModel, claude, "it has no Low: its default");
        globalPicker().props.onChange(valueOf(picker, "Other"));
        assert.equal(globalLevel(), undefined, "a model without reasoning");
        // A saved level that is gone is said, not hidden.
        globalPicker().props.onChange(valueOf(picker, "Claude Work"));
        globalLevel().props.onChange("max");
        const before = globalThis.__t3xReviewProviders;
        globalThis.__t3xReviewProviders = () => [
          madeUp("claude-work", "Claude Work", {
            slug: "opus",
            name: "Opus",
            reasoning: reasoning("effort", "x", "X"),
          }),
        ];
        assert.deepEqual([globalLevel().props.value, globalLevel().props.invalid], ["max", true]);
        assert.match(optionRows().newThreadModel.row.props.description, /Reasoning unavailable: Default \(Medium\) is/);
        globalLevel().props.onChange("");
        globalThis.__t3xReviewProviders = before;
        assert.deepEqual(prefsNow().newThreadModel, claude);
        // One repository with its own: an instance, or T3's default.
        const codex = valueOf(repoPicker(), "Codex");
        repoPicker().props.onChange(codex);
        assert.deepEqual(prefsNow().projects["acme/storefront"].model, { instanceId: "codex", model: "gpt-5" });
        assert.equal(repoPicker().props["data-t3code-extras-review-provider"], "chosen");
        assert.equal(repoPicker().props.title, "Codex · GPT-5");
        repoLevel().props.onChange("low");
        assert.deepEqual(prefsNow().projects["acme/storefront"].model.options, [
          { id: "reasoningEffort", value: "low" },
        ]);
        assert.deepEqual([globalLevel().props.value, repoLevel(1)], ["", undefined], "only this repository's");
        assert.equal(repoPicker(1).props.value, "", "the other repository still follows the global one");
        repoPicker().props.onChange("t3");
        assert.equal(prefsNow().projects["acme/storefront"].model, "t3");
        repoPicker().props.onChange(codex);
        // Gone: shown as unavailable, and a new thread falls back (the repository's -> global -> T3).
        globalThis.__t3xReviewProviders = () => [
          { instanceId: "claude-work", name: "Claude Work", available: true, models: [{ slug: "opus", name: "Opus" }] },
        ];
        assert.equal(repoPicker().props["data-t3code-extras-review-provider"], "unavailable");
        assert.equal(repoPicker().props.invalid, true);
        assert.deepEqual(
          { label: repoPicker().props.options[2].label, hint: repoPicker().props.options[2].hint },
          { label: "codex · gpt-5", hint: "unavailable" },
        );
        assert.match(textOf(repoRows()[0].props.children), /Unavailable: Claude Work · Opus is used/);
        globalThis.__t3xReviewProviders = () => [];
        picker = globalPicker();
        assert.equal(picker.props["data-t3code-extras-review-provider"], "unavailable");
        assert.equal(picker.props.options[1].label, "claude-work · opus");
        assert.match(
          textOf(render(picker.type(picker.props))).replace(/\s+/g, " "),
          /claude-work · opus/,
          "shown on the trigger",
        );
        assert.match(optionRows().newThreadModel.row.props.description, /gets T3's default/);
        assert.match(textOf(repoRows()[0].props.children), /Unavailable: T3 default is used/);
        repoPicker().props.onChange("");
        assert.equal(prefsNow().projects["acme/storefront"], undefined, "Default: nothing of its own");
        picker.props.onChange("");
        assert.equal(prefsNow().newThreadModel, null, "back to T3 default");
      } finally {
        if (hadProviders) globalThis.__t3xReviewProviders = savedProviders;
        else delete globalThis.__t3xReviewProviders;
      }

      // My PRs and Show per repository; hidden greys out its fields.
      fields = fieldsOf(repoRows()[0]);
      fields.mine.props.onCheckedChange(false);
      assert.equal(prefsNow().projects["acme/storefront"].mine, false);
      switchOf(repoRows()[0]).props.onCheckedChange(false);
      assert.equal(prefsNow().projects["acme/storefront"].enabled, false);
      repos = repoRows();
      assert.match(repos[0].props.className, /t3x-x-off/, "greyed out");
      assert.match(repos[0].props.description, / · hidden$/);
      fields = fieldsOf(repos[0]);
      assert.equal(elements(fields.interval).find((e) => e.type === "input").props.disabled, true, "no interval");
      assert.equal(fields.mine.props.disabled, true, "nor My PRs");
      assert.equal(switchOf(repos[0]).props.disabled, false, "Show still can");
      // Projects without worky.json follow "Include projects without worky.json".
      assert.equal(projectEffective(status.projects[1], prefsNow()).enabled, true);
      assert.equal(projectEffective(status.projects[1], prefsNow()).intervalMinutes, 30);
      switchOf(byKey.others).props.onCheckedChange(false);
      assert.equal(projectEffective(status.projects[1], prefsNow()).enabled, false, "others off: not checked");

      // Working hours set here: checked as typed, saved when every field is valid, then in use.
      const saved = () => prefsNow().hours;
      const { editHours, resetHours, getDraft, effectiveHours } = client.internals;
      const base = effectiveHours(prefsNow(), { hours: status.hours });
      assert.deepEqual(base.workingHours.monday, "09:00-17:00");
      assert.equal(base.workingHours.wednesday, "", "a day Worky doesn't name is a day off");
      editHours(base, "friday", "9-5");
      assert.match(getDraft().errors.friday, /Saved as "9-5", which can't be read/);
      assert.equal(saved() ?? null, null, "not saved while invalid");
      editHours(base, "friday", "09:00-12:00, 13:00-15:00");
      assert.deepEqual(getDraft().errors, {});
      assert.equal(saved().workingHours.friday, "09:00-12:00, 13:00-15:00");
      assert.equal(saved().timeZone, "Europe/London");
      editHours(base, "timeZone", "Mars/Olympus");
      assert.match(getDraft().errors.timeZone, /^"Mars\/Olympus" isn't a time zone/);
      editHours(base, "timeZone", "Asia/Tokyo");
      assert.equal(saved().timeZone, "Asia/Tokyo");
      const labs = optionRows().hours.row;
      assert.equal(labs.props["data-t3code-extras-hours-source"], "labs");
      assert.match(labs.props.description, /Fri 09:00–12:00, 13:00–15:00 · Asia\/Tokyo\. In use: set here/);
      assert.ok(labs.props.children.props["data-t3code-extras-hours-editor"] !== undefined, "the editor");
      // The editor: the time zone in the searchable dropdown, a switch and two times per day.
      const editor = elements(render(labs.props.children));
      const zonePicker = editor.find((e) => e.props?.["data-t3code-extras-hours-time-zone"] !== undefined);
      assert.equal(zonePicker?.props.value, "Asia/Tokyo", "the time zone dropdown");
      assert.ok(zonePicker.props.options.length > 1, "zones to choose from");
      const fridayStart = editor.find((e) => e.props?.["data-t3code-extras-hours-time"] === "friday:1:start");
      assert.equal(fridayStart?.props.value, "13:00", "a dropdown per time");
      fridayStart.props.onChange("16:00");
      assert.match(getDraft().errors.friday, /^End must be after start \(16:00\)$/);
      assert.equal(saved().workingHours.friday, "09:00-12:00, 13:00-15:00", "not saved while invalid");
      const sunday = editor.find((e) => e.props?.["aria-label"] === "Sunday: a working day");
      assert.equal(sunday?.props.checked, false, "a day off is switched off");
      resetHours();
      assert.equal(saved(), null, "reset: Worky's settings again");
      assert.equal(getDraft(), null);
      switchOf(byKey.mine).props.onCheckedChange(false);
      assert.equal(prefsNow().mine, false);
      // Review reminders switched off: only its switch.
      storage.set(STORAGE_KEY, JSON.stringify({ "review-reminders": false }));
      const off = evaluatePrelude(patchedSource, CLIENT, pageStubs(plan.bindings));
      assert.deepEqual(
        pageOn(off, "reviews").map((s) => s.title),
        ["Review reminders"],
      );
    }),
  );
  report.push("reviews tab: ok");
  return report;
}

// A page of its own: the Labs route's component draws the extras, in T3's page container, on their
// route and T3's Labs page everywhere else; the Labs page has a row leading to them.
export function selfTestOwnPage(patchedSource, plan, route) {
  const ast = parseModule(patchedSource);
  const exported = ast.body
    .filter((node) => node.type === "ExportNamedDeclaration" && !node.source)
    .flatMap((node) => node.specifiers)
    .find((s) => (s.exported.name ?? s.exported.value) === "component");
  assert.equal(exported?.local.name, LABS_ROUTE, "the Labs route's component is wrapped");
  const wrapper = ast.body.find((node) => node.type === "FunctionDeclaration" && node.id?.name === LABS_ROUTE);
  assert.ok(wrapper, "the wrapper is declared");
  assert.ok(plan.bindings.PageWrapper, "T3's page container");
  assert.ok(
    ast.body.some(
      (node) =>
        (node.type === "FunctionDeclaration" && node.id?.name === route.component) ||
        (node.type === "VariableDeclaration" && node.declarations.some((d) => d.id.name === route.component)),
    ),
    "T3's Labs component is still there",
  );
  const navigations = [];
  const stubs = pageStubs(plan.bindings);
  if (plan.bindings.useNavigate) stubs.set(plan.bindings.useNavigate, () => (to) => navigations.push(to));
  const savedLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
  const at = (hash, pathname = "/") =>
    Object.defineProperty(globalThis, "location", { configurable: true, value: { hash, pathname } });
  withStorage(() => {
    try {
      const client = evaluatePrelude(patchedSource, CLIENT, stubs);
      const Labs = component("Labs");
      const wrapped = new Function(
        CLIENT,
        route.component,
        `${patchedSource.slice(wrapper.start, wrapper.end)}; return ${LABS_ROUTE};`,
      )(client, Labs);
      for (const [hash, pathname, ours] of [
        ["#/settings/t3code-extras", "/index.html", true],
        ["#/settings/t3code-extras?machine=a", "/index.html", true],
        ["#/settings/labs", "/index.html", false],
        ["", "/settings/t3code-extras", true],
        ["", "/settings/labs", false],
        ["#/settings/t3code-extras-other", "/", false],
      ]) {
        at(hash, pathname);
        const drawn = wrapped({});
        if (!ours) {
          assert.equal(drawn.type, Labs, `${hash || pathname}: T3's Labs page`);
          continue;
        }
        assert.equal(drawn.type.name, "PageWrapper", `${hash || pathname}: in T3's page container`);
        assert.deepEqual(Object.keys(drawn.props), ["children"], "nothing of the Labs page's own, like its banner");
        const page = render(drawn);
        const sections = elements(page).filter((e) => e.type?.name === "Section");
        assert.equal(sections[0]?.props.id, "t3code-extras", "the header first");
      }
      // The Labs page: one row leading to the extras' page, none of the extras themselves.
      at("#/settings/labs", "/index.html");
      const onLabs = render(client.Section({}));
      const sections = elements(onLabs).filter((e) => e.type?.name === "Section");
      assert.deepEqual(
        sections.map((e) => e.props.id),
        ["t3code-extras-link"],
        "only a link on the Labs page",
      );
      const { useNavigate, Link } = plan.bindings;
      // A plain link of ours: its address is where the router looks, in the hash or in the path.
      const opens = () => elements(render(client.Section({}))).find((e) => e.type === "a")?.props.href;
      if (useNavigate)
        elements(onLabs)
          .find((e) => e.type === "button")
          .props.onClick({ preventDefault() {} });
      else if (Link) navigations.push({ to: elements(onLabs).find((e) => e.type?.name === "Link")?.props.to });
      else {
        assert.equal(opens(), "#/settings/t3code-extras");
        at("#/settings/labs?machine=a", "/index.html");
        assert.equal(opens(), "#/settings/t3code-extras?machine=a");
        at("", "/settings/labs");
        navigations.push({ to: opens() });
      }
      assert.deepEqual(navigations, [{ to: "/settings/t3code-extras" }], "the row opens the extras' page");
    } finally {
      if (savedLocation) Object.defineProperty(globalThis, "location", savedLocation);
      else delete globalThis.location;
    }
  });
  return [
    "page: the Labs route draws the extras on /settings/t3code-extras, T3's Labs page elsewhere",
    "page: a row on the Labs page leads there",
    ...(plan.bindings.useNavigate || plan.bindings.Link
      ? []
      : ["page: that row has a plain link (T3's Labs page has no link and no navigate hook)"]),
  ];
}
