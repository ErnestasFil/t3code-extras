// Self-test of the patched Labs chunk. `apply` writes nothing unless it passes.
//
// Runs the emitted client with stand-ins for React and T3's section, row and switch, and checks that
// every feature gets a row whose switch reads and writes that feature's flag, and that the restart
// row reads and saves its setting through the main process (a stand-in for fetch).
import assert from "node:assert/strict";
import { checkInsertedProps, evaluatePrelude } from "../emitted-code.mjs";
import { elements } from "../review-reminders/selftest.mjs";
import { CLIENT } from "./locate.mjs";

const STORAGE_KEY = "t3code-extras:features:v1";

const jsx = (type, props, key) => ({ type, props, key });
const component = (name) => Object.defineProperty(function () {}, "name", { value: name });

export const fakeReact = {
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  useEffect: () => {},
  Component: class {
    constructor(props) {
      this.props = props;
    }
  },
};

export function pageStubs(bindings) {
  return new Map([
    [bindings.jsx, { jsx, jsxs: jsx, Fragment: "Fragment" }],
    [bindings.React, fakeReact],
    [bindings.Section, component("Section")],
    [bindings.Row, component("Row")],
    [bindings.Switch, component("Switch")],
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
export function fakeSettingsService(initial = { autoRestart: false }) {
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

export async function selfTest(
  patchedSource,
  plan,
  switches,
  { restartAvailable = true, reviewsAvailable = false, about = null, updateAvailable = false } = {},
) {
  const report = [];
  const inserted = checkInsertedProps(patchedSource, CLIENT);
  assert.equal(inserted, 1, "one section on the Labs page");
  report.push(`emitted code: ${inserted} inserted section wired correctly`);

  withStorage((storage) => {
    const client = evaluatePrelude(patchedSource, CLIENT, pageStubs(plan.bindings));
    const section = client.internals.Extras();
    assert.equal(section.type.name, "Section", "T3's settings section");
    const titleText =
      typeof section.props.title === "string" ? section.props.title : section.props.title.props.children[0];
    assert.equal(titleText, "T3 Code Extras");
    const switchRows = (children) => children.slice(0, -1).filter((row) => row.key !== "review-options");
    const rows = switchRows(section.props.children);
    assert.deepEqual(
      rows.map((row) => row.key),
      switches.map((item) => item.id),
      "a row per feature",
    );
    assert.equal(section.props.children.at(-1).key, "auto-restart", "then the restart row");
    for (const [index, row] of rows.entries()) {
      const item = switches[index];
      assert.equal(row.type.name, "Row", "T3's settings row");
      assert.ok(row.props.title && row.props.description, `${item.id}: a title and a description`);
      const control = switchOf(row);
      assert.equal(control.type.name, "Switch", "T3's switch");
      assert.equal(control.props.checked, item.available, `${item.id}: on by default when available`);
      assert.equal(control.props.disabled, !item.available);
      assert.equal(Boolean(row.props.status), !item.available, `${item.id}: a note only when unavailable`);
    }
    report.push(`rows: ${rows.length} switches`);

    // Turning one off saves its flag and the row follows; the other switches stay on.
    const index = switches.findIndex((item) => item.available);
    if (index >= 0) {
      const { id } = switches[index];
      switchOf(switchRows(client.internals.Extras().props.children)[index]).props.onCheckedChange(false);
      assert.equal(JSON.parse(storage.get(STORAGE_KEY))[id], false, "the flag is saved");
      const after = switchRows(client.internals.Extras().props.children);
      assert.equal(switchOf(after[index]).props.checked, false, "the switch shows it");
      for (const [i, row] of after.entries())
        if (i !== index) assert.equal(switchOf(row).props.checked, switches[i].available, "others unchanged");
      switchOf(after[index]).props.onCheckedChange(true);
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
    const { RestartRow, loadTool, saveAutoRestart } = client.internals;
    assert.equal(switchOf(RestartRow()).props.disabled, true, "disabled until the main process answered");
    await loadTool();
    assert.equal(switchOf(RestartRow()).props.checked, false, "off by default");
    await saveAutoRestart(true);
    assert.equal(service.saved.autoRestart, true, "saved by the main process");
    assert.equal(switchOf(RestartRow()).props.checked, true);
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

// The review reminders' options under their switch: saved in the review settings, the projects and
// working hours from the review service (a stand-in for fetch).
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
  await withFetch(fetch, () =>
    withStorageAsync(async (storage) => {
      const client = evaluatePrelude(patchedSource, CLIENT, pageStubs(plan.bindings));
      const children = client.internals.Extras().props.children;
      const at = children.findIndex((row) => row.key === "review-options");
      assert.equal(children[at - 1]?.key, "review-reminders", "the options come right under their switch");
      await client.internals.loadReviewStatus();
      const { ReviewOptions } = client.internals;
      const options = ReviewOptions();
      const rows = options.props.children.filter((child) => child.type?.name === "Row");
      const byKey = Object.fromEntries(rows.map((row) => [row.key, row]));
      for (const key of [
        "projects",
        "style",
        "team",
        "mine",
        "popups",
        "popupsReviews",
        "popupsMine",
        "warnMinutes",
        "hours",
        "intervalMinutes",
        "others",
        "mineWaiting",
      ])
        assert.ok(byKey[key], `a ${key} row`);
      assert.match(
        byKey.projects.props.description,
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
      assert.equal(JSON.parse(storage.get("t3code-extras:reviews:settings:v1")).style, "pill");
      const prefsNow = () => JSON.parse(storage.get("t3code-extras:reviews:settings:v1") ?? "{}");
      // Two typed intervals: checked as typed, an inline error, saved only when valid.
      const fields = byKey.intervalMinutes.props.children.props.children.map((span) => span.props.children[1]);
      assert.deepEqual(
        fields.map((f) => [f.props.field, f.props.value]),
        [
          ["intervalMinutes", 5],
          ["otherIntervalMinutes", 15],
        ],
        "5 minutes with review time, 15 for the others",
      );
      const { editMinutes, getMinuteDrafts, ProjectRow, projectEffective } = client.internals;
      for (const bad of ["0", "121", "abc", "2.5", ""]) {
        assert.equal(editMinutes("intervalMinutes", bad, fields[0].props.save), false, `"${bad}" is refused`);
        assert.ok(getMinuteDrafts().intervalMinutes.error, `"${bad}" shows an error`);
      }
      assert.equal(prefsNow().intervalMinutes, 5, "nothing saved while invalid");
      assert.equal(editMinutes("intervalMinutes", "7", fields[0].props.save), true);
      assert.equal(getMinuteDrafts().intervalMinutes, undefined, "the error goes");
      assert.equal(prefsNow().intervalMinutes, 7);
      editMinutes("otherIntervalMinutes", "30", fields[1].props.save);
      assert.equal(prefsNow().otherIntervalMinutes, 30);
      // "Include projects without worky.json" comes first: the default for the rows below.
      const order = ReviewOptions().props.children.map((c) => c?.key);
      assert.ok(order.indexOf("others") < order.indexOf("projects"), "the default above the list");
      assert.match(byKey.others.props.description, /The default for repositories without review time/);
      assert.equal(order.indexOf("mineWaiting"), order.indexOf("mine") + 1, "under Show my PRs");
      assert.equal(switchOf(byKey.mineWaiting).props.checked, false, "off by default");
      // "New thread provider": T3 default, then T3's provider instances as the sidebar lists them; a
      // saved choice that is gone shows as unavailable. Nothing is left on this globalThis.
      assert.ok(byKey.newThreadModel, "a newThreadModel row");
      const hadProviders = Object.hasOwn(globalThis, "__t3xReviewProviders");
      const savedProviders = globalThis.__t3xReviewProviders;
      try {
        globalThis.__t3xReviewProviders = () => [
          { instanceId: "codex", name: "Codex", available: true, models: [{ slug: "gpt-5", name: "GPT-5" }] },
          { instanceId: "claude-work", name: "Claude Work", available: true, models: [{ slug: "opus", name: "Opus" }] },
        ];
        const select = () => {
          const control = ReviewOptions().props.children.find((c) => c?.key === "newThreadModel").props.control;
          return control.type(control.props);
        };
        let picker = select();
        assert.equal(picker.props.value, "", "T3 default");
        assert.deepEqual(
          picker.props.children.map((o) => o.props.label ?? o.props.children),
          ["T3 default", "Codex", "Claude Work"],
        );
        assert.equal(picker.props.children[2].props.children[0].props.children, "Claude Work · Opus");
        picker.props.onChange({ target: { value: picker.props.children[2].props.children[0].props.value } });
        assert.deepEqual(prefsNow().newThreadModel, { instanceId: "claude-work", model: "opus" });
        picker = select();
        assert.equal(picker.props["data-t3code-extras-review-provider"], "chosen");
        globalThis.__t3xReviewProviders = () => [];
        picker = select();
        assert.equal(picker.props["data-t3code-extras-review-provider"], "unavailable");
        assert.match(picker.props.children[1].props.children, /claude-work · opus \(unavailable\)/);
        assert.match(
          ReviewOptions().props.children.find((c) => c?.key === "newThreadModel").props.description,
          /gets T3's default/,
        );
        picker.props.onChange({ target: { value: "" } });
        assert.equal(prefsNow().newThreadModel, null, "back to T3 default");
      } finally {
        if (hadProviders) globalThis.__t3xReviewProviders = savedProviders;
        else delete globalThis.__t3xReviewProviders;
      }
      // One row per GitHub repository (the worktree project joins its repository's row): titled
      // columns, timed first, its source, and its own switches.
      const list = ReviewOptions().props.children.find((c) => c?.key === "projects").props.children.props.children;
      assert.equal(list[0].type.name, "ProjectHeader");
      assert.deepEqual(
        elements(client.internals.ProjectHeader())
          .map((e) => e.props.children)
          .filter((c) => typeof c === "string"),
        ["Project", "Check every", "My PRs", "Show"],
      );
      const rowsOf = list.slice(1);
      assert.deepEqual(
        rowsOf.map((row) => row.props.project.repo),
        ["acme/storefront", "acme/docs"],
      );
      const storefront = ProjectRow(rowsOf[0].props);
      assert.equal(storefront.props["data-t3code-extras-review-project"], "acme/storefront");
      assert.match(
        JSON.stringify(storefront),
        /acme\/storefront · worky\.json · 8h from origin\/development · 2 T3 projects/,
      );
      assert.match(JSON.stringify(ProjectRow(rowsOf[1].props)), /acme\/docs · no review time/);
      const [, , minutesCell, mineCell, showCell] = storefront.props.children;
      const minutes = minutesCell.props.children;
      const mine = mineCell.props.children;
      const show = showCell.props.children;
      assert.equal(minutes.props.placeholder, "7", "the default's minutes, next to min");
      assert.match(minutes.props.label, /Check acme\/storefront every/);
      assert.equal(mine.props["aria-label"], "My PRs for acme/storefront");
      assert.equal(mineCell.props.title, "My PRs for acme/storefront", "a tooltip too");
      assert.equal(show.props["aria-label"], "Show acme/storefront in Reviews and My PRs");
      minutes.props.save(3);
      assert.equal(prefsNow().projects["acme/storefront"].intervalMinutes, 3);
      assert.equal(projectEffective(status.projects[0], prefsNow()).intervalMinutes, 3, "its own beats the default");
      assert.equal(projectEffective(status.projects[2], prefsNow()).intervalMinutes, 3, "for every T3 project of it");
      minutes.props.save(null);
      assert.equal(prefsNow().projects["acme/storefront"], undefined, "empty: the default again");
      mine.props.onCheckedChange(false);
      assert.equal(prefsNow().projects["acme/storefront"].mine, false);
      show.props.onCheckedChange(false);
      assert.equal(prefsNow().projects["acme/storefront"].enabled, false);
      const hidden = ProjectRow({ project: rowsOf[0].props.project, prefs: prefsNow() });
      assert.match(hidden.props.className, /t3x-rr-prow-off/, "greyed out");
      assert.match(JSON.stringify(hidden), / · hidden"/);
      assert.equal(hidden.props.children[2].props.children.props.disabled, true, "its interval can't be changed");
      assert.equal(hidden.props.children[3].props.children.props.disabled, true, "nor My PRs");
      assert.equal(hidden.props.children[4].props.children.props.disabled, false, "Show still can");
      // Projects without worky.json follow "Include projects without worky.json".
      assert.equal(projectEffective(status.projects[1], prefsNow()).enabled, true);
      assert.equal(projectEffective(status.projects[1], prefsNow()).intervalMinutes, 30);
      switchOf(byKey.others).props.onCheckedChange(false);
      assert.equal(projectEffective(status.projects[1], prefsNow()).enabled, false, "others off: not checked");
      // Working hours set here: checked as typed, saved when every field is valid, then in use.
      const saved = () => JSON.parse(storage.get("t3code-extras:reviews:settings:v1")).hours;
      const { editHours, resetHours, getDraft, effectiveHours } = client.internals;
      const base = effectiveHours(JSON.parse(storage.get("t3code-extras:reviews:settings:v1")), {
        hours: status.hours,
      });
      assert.deepEqual(base.workingHours.monday, "09:00-17:00");
      assert.equal(base.workingHours.wednesday, "", "a day Worky doesn't name is a day off");
      editHours(base, "friday", "9-5");
      assert.match(getDraft().errors.friday, /Friday: "9-5" is not a time range like 09:00-17:00/);
      assert.equal(saved(), null, "not saved while invalid");
      editHours(base, "friday", "09:00-12:00, 13:00-15:00");
      assert.deepEqual(getDraft().errors, {});
      assert.equal(saved().workingHours.friday, "09:00-12:00, 13:00-15:00");
      assert.equal(saved().timeZone, "Europe/London");
      editHours(base, "timeZone", "Mars/Olympus");
      assert.match(getDraft().errors.timeZone, /not a time zone/);
      editHours(base, "timeZone", "Asia/Tokyo");
      assert.equal(saved().timeZone, "Asia/Tokyo");
      const labs = Object.fromEntries(
        ReviewOptions()
          .props.children.filter((child) => child.type?.name === "Row")
          .map((row) => [row.key, row]),
      ).hours;
      assert.equal(labs.props["data-t3code-extras-hours-source"], "labs");
      assert.match(labs.props.description, /Fri 09:00–12:00, 13:00–15:00 · Asia\/Tokyo\. In use: set here/);
      const editor = labs.props.children;
      assert.equal(editor.type.name, "HoursEditor");
      resetHours();
      assert.equal(saved(), null, "reset: Worky's settings again");
      assert.equal(getDraft(), null);
      switchOf(byKey.mine).props.onCheckedChange(false);
      assert.equal(JSON.parse(storage.get("t3code-extras:reviews:settings:v1")).mine, false);
      // Review reminders switched off: no options.
      storage.set(STORAGE_KEY, JSON.stringify({ "review-reminders": false }));
      const off = evaluatePrelude(patchedSource, CLIENT, pageStubs(plan.bindings));
      assert.equal(off.internals.ReviewOptions(), null);
    }),
  );
  report.push("review reminders' options: ok");
  return report;
}
