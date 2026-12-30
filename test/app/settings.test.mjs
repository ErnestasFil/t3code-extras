// The "T3 Code Extras" settings against the real T3 Code Nightly chunks (skipped without the app).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildSettingsPatch,
  settingsFeature,
  settingsNavigationFeature,
  settingsRouteFeature,
} from "../../src/features/settings/index.mjs";
import {
  applyEdits,
  declarationClosure,
  getProperty,
  parseModule,
  stringValue,
  topLevelDeclarations,
  walk,
} from "../../src/ast.mjs";
import { buildFeatures } from "../../src/patcher.mjs";
import { features } from "../../src/features/index.mjs";
import { CLIENT, OWN_ROW, OWN_SWITCH, REACT, planHeader, planSettings } from "../../src/features/settings/locate.mjs";
import { aboutOf, pageStubs, withFetch, withStorageAsync } from "../../src/features/settings/selftest.mjs";
import { EXTRAS_PATH, LABS_PATH, NAV } from "../../src/features/settings/sidebar.mjs";
import { elements } from "../../src/features/update-notice/selftest.mjs";
import { evaluatePrelude } from "../../src/features/emitted-code.mjs";
import { CLIENT_ASSETS } from "../../src/features/assets.mjs";
import { archive, skipWithoutApp } from "../helpers/t3-app.mjs";
import { labsPage } from "../helpers/labs-page.mjs";
import { renameAll } from "../helpers/rename.mjs";

const relPath = archive ? settingsFeature.findTarget(archive) : "";
const labs = archive ? archive.readText(relPath) : "";
const ALL = [
  "usage",
  "quick-actions",
  "update-service",
  "update-notice",
  "review-service",
  "review-reminders",
  "new-branch",
  "new-branch-service",
  "pinned-drag",
];

test("T3's settings section, row and switch are found; the self-test passes", skipWithoutApp, async () => {
  const { plan, report } = await buildSettingsPatch(labs, { built: ALL, archive, relPath });
  assert.notEqual(plan.bindings.Row, OWN_ROW, "T3's row, not our own");
  assert.notEqual(plan.bindings.Switch, OWN_SWITCH, "T3's switch, not our own");
  assert.ok(report.includes("switching: ok"), report.join("\n"));
});

// Builds whose Labs chunk calls no hook itself (since 0.1.18-nightly.20261223.6656) get React's loader from
// another chunk. The self-test only has a stand-in for it, so the real one is run here.
test("the React imported for the Labs chunk is React", skipWithoutApp, async (t) => {
  const { code, plan } = await buildSettingsPatch(labs, { built: ALL, archive, relPath });
  if (plan.bindings.React !== REACT) return t.skip("this build's Labs chunk uses React itself");
  const spec = parseModule(code)
    .body.filter((node) => node.type === "ImportDeclaration")
    .flatMap((node) => node.specifiers.map((s) => ({ ...s, from: node.source.value })))
    .find((s) => s.local.name === "__t3xReactLoader");
  const source = archive.readText(`${CLIENT_ASSETS}/${spec.from.split("/").at(-1)}`);
  const ast = parseModule(source);
  const exported = ast.body
    .filter((node) => node.type === "ExportNamedDeclaration")
    .flatMap((node) => node.specifiers)
    .find((s) => s.exported.name === spec.imported.name);
  const imports = ast.body.filter((n) => n.type === "ImportDeclaration").flatMap((n) => n.specifiers);
  const declarations = topLevelDeclarations(ast, source);
  const names = new Set(imports.map((s) => s.local.name));
  const closure = declarationClosure(ast, declarations, [exported.local.name], names);
  const commonJs = (load, module) => () => (module || load((module = { exports: {} }).exports, module), module.exports);
  const body = closure.names.map((name) => declarations.get(name).code).join("\n");
  // What it imports is the bundler's CommonJS helper.
  const helpers = [...closure.imports];
  const React = new Function(...helpers, `${body}\nreturn ${exported.local.name}();`)(...helpers.map(() => commonJs));
  for (const name of ["useState", "useEffect", "useSyncExternalStore", "useRef", "useId", "Component"])
    assert.equal(typeof React[name], "function", name);
});

// T3 may draw more on the page than its Beta section (since 0.1.19 build 7019 a section for hidden settings):
// ours goes below all of it.
const assertPlaced = (code, bindings) => {
  const { all, page } = labsPage(code, bindings);
  assert.equal(all, 1, "our section is drawn once");
  assert.ok(page.includes("section"), `T3's own section is on the page: ${page}`);
  assert.equal(page.at(-1), "ours", `our section is on T3's page, below T3's own: ${page}`);
};

test("our section is on T3's Labs page once, below T3's own sections", skipWithoutApp, async () => {
  const { code, plan } = await buildSettingsPatch(labs, { built: ALL, archive, relPath });
  assertPlaced(code, plan.bindings);

  // The check itself: it fails when ours is missing, twice, above T3's or inside T3's section.
  const { places } = labsPage(code, plan.bindings);
  const { call: ours } = places.at(-1);
  const { call: section } = places.find(({ name }) => name === "section");
  // The call with the brackets and the comma around it: `,(0,q.jsx)(...)`.
  const text = code.slice(ours.start, ours.end);
  const cut = { start: code.lastIndexOf(",", ours.start - 1), end: ours.end, text: "" };
  const at = (start, text) => ({ start, end: start, text });
  // Where the list of T3's sections and ours starts.
  const list = "Fragment,{children:[";
  const top = code.lastIndexOf(list, ours.start) + list.length;
  const rows = getProperty(section.arguments[1], "children").value;
  for (const [what, edits, problem] of [
    ["missing", [cut], /drawn once/],
    ["twice", [at(ours.end, `,${text}`)], /drawn once/],
    ["above", [cut, at(top, `${text},`)], /below T3's own/],
    ["inside", [cut, at(rows.start, `[${text},`), at(rows.end, "]")], /below T3's own/],
  ])
    assert.throws(() => assertPlaced(applyEdits(code, edits), plan.bindings), problem, what);
});

test("our section stays there when T3 renames its Beta section", skipWithoutApp, async () => {
  const renamed = labs.replaceAll("`beta`", "`labs`");
  const notes = [];
  const { code, plan } = await buildSettingsPatch(renamed, { built: ALL, archive, relPath, notes });
  const lost = notes.filter((note) => note.includes("T3's settings section on the Labs page"));
  assert.equal(lost.length, 1, notes.join("\n"));
  assert.match(lost[0], /missing: its name "beta"/);
  assertPlaced(code, plan.bindings);
});

test("a future build with every identifier renamed is still patched", skipWithoutApp, async () => {
  const { plan } = await buildSettingsPatch(renameAll(labs), { built: ALL, archive, relPath });
  assert.notEqual(plan.bindings.Row, planSettings(labs, { archive }).bindings.Row);
});

// ---- the header: version and links
const RELEASE = { bundled: true, version: "0.4.0", codeHash: "0123456789ab" };

// In T3's titleAction when its section takes one, else in the title itself: next to the title either way, which
// settings-page.test.mjs looks at.
test("the header goes next to the section's title", skipWithoutApp, async () => {
  const header = planHeader(labs, planSettings(labs, { archive }).bindings.Section, { archive, relPath });
  const { report } = await buildSettingsPatch(labs, { built: ALL, buildInfo: RELEASE, archive, relPath });
  const place =
    header.slot === "titleAction" ? "after the title (T3's titleAction)" : `in the title (${header.reason})`;
  assert.ok(report.includes(`header: v0.4.0 ${place}`), report.join("\n"));
  assert.ok(report.includes("header: a newer release opens the update dialog: ok"), report.join("\n"));
});

test("release and dev build headers render on the real chunk", skipWithoutApp, async () => {
  for (const [buildInfo, label, links] of [
    [RELEASE, "v0.4.0", ["github", "release-notes"]],
    [{ bundled: false, version: "0.4.0", codeHash: "ba9876543210" }, "dev build ba9876543210", ["github"]],
  ]) {
    const { code, plan } = await buildSettingsPatch(labs, { built: ALL, buildInfo, archive, relPath });
    await withStorageAsync(async () => {
      const section = evaluatePrelude(code, CLIENT, pageStubs(plan.bindings)).internals.Extras();
      assert.equal(section.props.title, "T3 Code Extras");
      const about = aboutOf(section);
      assert.equal(elements(about).find((e) => e.props["data-t3code-extras-version"])?.props.children, label);
      assert.deepEqual(
        elements(about)
          .filter((e) => e.type === "a")
          .map((a) => a.props["data-t3code-extras-link"]),
        links,
      );
    });
  }
});

// T3's stylesheet only has the classes T3 itself uses: every class of the header must be one of them.
test("every class the header uses is in T3's stylesheet", skipWithoutApp, async () => {
  const css = archive
    .list(CLIENT_ASSETS)
    .filter((name) => name.endsWith(".css"))
    .map((name) => archive.readText(`${CLIENT_ASSETS}/${name}`))
    .join("\n");
  const { code, plan } = await buildSettingsPatch(labs, { built: ALL, buildInfo: RELEASE, archive, relPath });
  await withStorageAsync(async () => {
    const client = evaluatePrelude(code, CLIENT, pageStubs(plan.bindings));
    const answer = { t3codeExtrasUpdate: 1, status: "available", latest: "0.4.1" };
    const fetch = async () => new Response(JSON.stringify(answer), { headers: { "content-type": "application/json" } });
    await withFetch(fetch, client.internals.loadUpdate);
    const classes = new Set(
      elements(aboutOf(client.internals.Extras())).flatMap((e) => String(e.props.className ?? "").split(/\s+/)),
    );
    classes.delete("");
    assert.ok(classes.has("text-primary"), "the update link is rendered too");
    const escape = (name) => name.replace(/[[\]/.:%()#,]/g, (c) => `\\${c}`);
    const missing = [...classes].filter((name) => !css.includes(`.${escape(name)}`));
    assert.deepEqual(missing, []);
  });
});

// ---- a page of their own: Settings > T3 Code Extras, right under Labs
test("the extras get a Settings sidebar entry under Labs and a page of their own", skipWithoutApp, async () => {
  const { built, skipped } = await buildFeatures(archive.path, features);
  const ids = built.map((b) => b.feature.id);
  assert.deepEqual(
    skipped.filter((s) => s.feature.id.startsWith("settings")),
    [],
    "nothing of the settings skipped",
  );
  for (const id of ["settings-route", "settings-nav", "settings"]) assert.ok(ids.includes(id), id);
  const report = built.flatMap((b) => (b.feature.id.startsWith("settings") ? b.report : []));
  for (const line of [
    "route: /settings/t3code-extras, rendered by the Labs route's component",
    "nav: a puzzle icon made with T3's lucide factory",
    'nav: "T3 Code Extras" after Labs, without an environment picker',
    "page: the Labs route draws the extras on /settings/t3code-extras, T3's Labs page elsewhere",
    "page: a row on the Labs page leads there",
    "quick actions: listed by T3's projects",
  ])
    assert.ok(report.includes(line), `${line}\n${report.join("\n")}`);
});

// T3's sidebar groups are lists of paths; which others are in Labs' group, and where, is T3's business.
// What the sidebar then draws is tested in settings-page.test.mjs, which needs Chrome.
const groupsWithLabs = (source) => {
  const groups = [];
  walk.simple(parseModule(source), {
    ArrayExpression({ elements }) {
      const paths = elements.map((e) => e && stringValue(e));
      if (paths.includes(LABS_PATH) && paths.every((path) => path?.startsWith("/settings/"))) groups.push(paths);
    },
  });
  return groups;
};
const assertUnderLabs = (paths, list) => {
  const listed = paths(list);
  assert.deepEqual(
    listed.filter((path) => path !== EXTRAS_PATH),
    list,
    "T3's own entries as they were",
  );
  assert.equal(listed.length, list.length + 1, "one entry more");
  assert.equal(listed[listed.indexOf(LABS_PATH) + 1], EXTRAS_PATH, "right after Labs");
};

test("the entry goes right after Labs in T3's sidebar group, wherever Labs is", skipWithoutApp, async () => {
  const relPath = settingsNavigationFeature.findTarget(archive);
  const { code, plan } = await settingsNavigationFeature.build(archive.readText(relPath), {
    built: [...ALL, "settings-route"],
    archive,
    relPath,
  });
  const groups = [relPath, settingsRouteFeature.findTarget(archive)].flatMap((file) =>
    groupsWithLabs(archive.readText(file)),
  );
  assert.ok(groups.length > 0, "T3's group with Labs");
  const { paths } = evaluatePrelude(code, NAV, new Map(Object.values(plan.bindings).map((name) => [name, null])));
  for (const list of groups) assertUnderLabs(paths, list);
  // The check itself.
  const [list] = groups;
  for (const [what, wrong] of [
    ["missing", (l) => l],
    ["twice", (l) => paths(l).flatMap((p) => (p === EXTRAS_PATH ? [p, p] : [p]))],
    ["first", (l) => [EXTRAS_PATH, ...l]],
    ["instead of Labs", (l) => paths(l).filter((p) => p !== LABS_PATH)],
  ])
    assert.throws(() => assertUnderLabs(wrong, list), { code: "ERR_ASSERTION" }, what);
});

test("the Labs page row's classes are in T3's stylesheet", skipWithoutApp, async () => {
  const css = archive
    .list(CLIENT_ASSETS)
    .filter((name) => name.endsWith(".css"))
    .map((name) => archive.readText(`${CLIENT_ASSETS}/${name}`))
    .join("\n");
  const { code, plan } = await buildSettingsPatch(labs, {
    built: [...ALL, "settings-route", "settings-nav"],
    archive,
    relPath,
  });
  await withStorageAsync(async () => {
    const client = evaluatePrelude(code, CLIENT, pageStubs(plan.bindings));
    const row = client.internals.LabsLink();
    const classes = elements(row)
      .flatMap((e) => String(e.props?.className ?? "").split(/\s+/))
      .filter(Boolean);
    assert.ok(classes.length > 0);
    const escape = (name) => name.replace(/[[\]/.:%()#,]/g, (c) => `\\${c}`);
    assert.deepEqual(
      classes.filter((name) => !css.includes(`.${escape(name)}`)),
      [],
    );
  });
});
