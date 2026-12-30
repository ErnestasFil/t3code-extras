// The "T3 Code Extras" entry in T3's Settings sidebar and its page, on small stand-ins for T3 Code's
// chunks (the real ones are covered by test/app/settings.test.mjs when the app is installed).
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSettingsPatch, isLabsChunk } from "../../src/features/settings/index.mjs";
import { LABS_ROUTE, planLabsRoute, planSettings } from "../../src/features/settings/locate.mjs";
import {
  EXTRAS_PATH,
  NAV,
  buildSettingsNavPatch,
  buildSettingsRoutePatch,
  planSettingsNav,
  settingsRouteFeatureFor,
  settingsRoutes,
  planSettingsRoute,
} from "../../src/features/settings/sidebar.mjs";
import { selfTestOwnPage } from "../../src/features/settings/selftest.mjs";
import { renameAll } from "../helpers/rename.mjs";

// T3's main chunk in miniature: the sidebar's labels, groups, the Labs file route, its place in the
// tree and the settings layout's children; plus a map keyed by path with plain values (scopes).
const mainChunk = ({ labelsCall = true, update = true } = {}) => `
import { q, H3, U3, W$ } from "./x.js";
var bZ = { "/settings/general": q(\`General\`), "/settings/labs": ${labsCall(labelsCall)}, "/settings/about": q(\`About\`) },
  Bpe = { "/settings/general": \`environment\`, "/settings/labs": null, "/settings/about": null },
  Mpe = [{ heading: q(\`More\`), paths: [\`/settings/labs\`, \`/settings/about\`] }];
var U0e = H3(\`/_chat/settings/labs\`)({ component: U3(() => import(\`./labs.js\`), \`component\`) });
var Fve = ${update ? "U0e.update({ id: `/labs`, path: `/labs`, getParentRoute: () => W$ })" : "U0e"},
  Ive = W$;
var eye = { ChatSettingsGeneralRoute: Ive, ChatSettingsLabsRoute: Fve, ChatSettingsAboutRoute: Ive };
export { bZ, Bpe, Mpe, eye };
`;
function labsCall(call) {
  return call ? "q(`Labs`)" : "`Labs`";
}

// T3's settings layout in miniature: lucide's icon factory (m), the icons by path, the environment
// free paths (Ge) and the sidebar rendering every group's paths.
const layoutChunk = ({ factory = true } = {}) => `
import { j as W } from "./react.js";
import { m, Ge, F, L, je, a, Ee, be, oe, me } from "./x.js";
var et = ${factory ? "m(`snap-shot`, [[`path`, { d: `M8 3H6`, key: `capture-frame` }], [`circle`, { cx: `12`, cy: `12`, r: `1.5`, key: `lens` }]])" : "F"},
  rt = { "/settings/general": F, "/settings/snap-shot": et, "/settings/maintenance": L, "/settings/labs": je, "/settings/about": a, "/settings/archived": Ee };
function Nav({ groups, b }) {
  return groups.map((e) => e.paths.map((e) => {
    let t = rt[e], r = b === e || b.startsWith(\`\${e}/\`);
    return (0, W.jsx)(oe, { children: (0, W.jsxs)(me, { "data-settings-section": e, isActive: r, children: [(0, W.jsx)(t, {}), be[e]] }) }, e);
  }));
}
function Content({ pathname: n, children: r }) {
  if (Ge.has(n) || n === \`/settings/projects\` || n === \`/settings/scheduled-tasks\`) return r;
  return null;
}
export { Nav, Content };
`;

test("the route: one more file route, rendered by the Labs route's component, and a label", () => {
  const { code, report } = buildSettingsRoutePatch(mainChunk());
  assert.match(
    code,
    /Fve = U0e\.update\(\{[^}]+\}\),__t3xExtrasRoute=H3\("\/_chat\/settings\/t3code-extras"\)\(\{component:U0e\.options\.component,remountDeps:\(\)=>\["\/settings\/t3code-extras"\]\}\)\.update\(\{id:"\/t3code-extras",path:"\/t3code-extras",getParentRoute:\(\) => W\$\}\)/,
  );
  assert.ok(code.includes("ChatSettingsLabsRoute: Fve,ChatSettingsT3codeExtrasRoute:__t3xExtrasRoute"));
  assert.ok(code.includes('"/settings/labs": q(`Labs`),"/settings/t3code-extras":"T3 Code Extras"'));
  assert.ok(code.includes('"/settings/labs": null, "/settings/about"'), "the plain maps are left alone");
  assert.ok(report.includes("label: T3 Code Extras"));
});

test("the chunk a settings page's route loads: its options may be long, the next route isn't looked into", () => {
  const long = `beforeLoad:()=>{${"skip();".repeat(200)}throw to({to:\`/settings/general\`})},`;
  const load = (file) => `component:lazy(()=>import(\`./${file}\`))`;
  const source =
    `var a=F(\`/_chat/settings\`)({${long}${load("layout.js")}}),b=F(\`/_chat/settings/labs\`)({${load("labs.js")}}),` +
    `c=F(\`/_chat/settings/storage\`)({}),d=F(\`/made-up\`)({${load("other.js")}});`;
  assert.deepEqual(settingsRoutes(source), [
    { path: "/settings", file: "layout.js" },
    { path: "/settings/labs", file: "labs.js" },
  ]);
});

test("the route is refused when T3's route tree doesn't look as expected", () => {
  assert.throws(
    () => planSettingsRoute(mainChunk({ update: false })),
    /the Labs page's place in the route tree found 0x/,
  );
  const unlabelled = mainChunk({ labelsCall: false }).replace("`Labs`", "null");
  assert.throws(() => planSettingsRoute(unlabelled), /the settings sidebar's labels found 0x/);
  assert.throws(() => planSettingsRoute(buildSettingsRoutePatch(mainChunk()).code), /already there/);
});

test("the entry: a puzzle icon from T3's lucide factory, after Labs, without an environment picker", async () => {
  const { code, plan, report } = await buildSettingsNavPatch(layoutChunk(), { built: ["settings-route"] });
  assert.deepEqual(plan.bindings, { factory: "m", fallback: "je", globalPaths: "Ge" });
  assert.ok(code.includes(`"/settings/labs": je,"/settings/t3code-extras":${NAV}.Icon`));
  assert.ok(code.includes(`${NAV}.paths(e.paths).map(`));
  assert.ok(report.includes("nav: a puzzle icon made with T3's lucide factory"), report.join("\n"));
});

test("without lucide's factory the entry gets the Labs icon", async () => {
  const { plan, report } = await buildSettingsNavPatch(layoutChunk({ factory: false }), { built: ["settings-route"] });
  assert.equal(plan.bindings.factory, null);
  assert.ok(report.includes("nav: lucide's icon factory not found, the Labs icon is used"), report.join("\n"));
});

test("the entry needs the route, and a Labs chunk that can draw the page", async () => {
  await assert.rejects(buildSettingsNavPatch(layoutChunk(), { built: [] }), /settings-route skipped/);
  await assert.rejects(
    buildSettingsNavPatch(layoutChunk(), {
      built: ["settings-route"],
      labsReady: async () => {
        throw new Error("locate: nope");
      },
    }),
    /the extras page can't be drawn: locate: nope/,
  );
});

// Every clue on its own: T3 changes it, the same places are found and the report says what is missing.
test("the route and the entry survive the loss of any one clue", () => {
  const LABS = { path: "/settings/labs", file: "labs.js" };
  const planned = (plan, source, labs = LABS) => {
    const notes = [];
    const { edits } = plan(source, { labs, notes });
    return {
      notes,
      at: edits.map((e) => [
        source
          .slice(e.start - 12, e.start)
          .split(/[\s:]/)
          .at(-1),
        e.text,
      ]),
    };
  };
  const main = mainChunk();
  const layout = layoutChunk().replace(
    "function Content({ pathname: n, children: r }) {",
    "function Content({ pathname: n, children: r }) {\n  let u = Ge.has(n), v = (0, W.jsx)(oe, { deviceOnly: u, children: r });",
  );
  const label = main.replace("import {", "import { q2,");
  assert.deepEqual(planned(planSettingsRoute, main).notes, []);
  assert.deepEqual(planned(planSettingsNav, layout).notes, []);
  for (const [plan, source, from, to, missing] of [
    [planSettingsRoute, main, "ChatSettingsLabsRoute", "ChatSettingsBetaRoute", /its name among/],
    [planSettingsRoute, main, "`/_chat/settings/labs`", "`/_app/settings/labs`", /its route's address/],
    [planSettingsRoute, main, "id: `/labs`, path: `/labs`", "id: `/x`", /its path/],
    [planSettingsRoute, main, "import(`./labs.js`)", "load(1)", /the chunk it loads/],
    [planSettingsRoute, label, "q(`Labs`)", "q(`Laboratory`)", /the label "Labs"/],
    [planSettingsRoute, label, "q(`Labs`)", "`Labs`", /texts to translate/],
    [planSettingsNav, layout, '"data-settings-section"', '"data-section"', /data-settings-section/],
    [planSettingsNav, layout, "e.paths.map", "e.pages.map", /a list of paths/],
    [planSettingsNav, layout, "rt[e]", "icon(e)", /their icons/],
    [planSettingsNav, layout, "{ deviceOnly:", "{ local:", /what switches the picker off/],
    [planSettingsNav, layout, "n === `/settings/projects`", "n === `/settings/repos`", /the paths compared/],
  ]) {
    assert.ok(source.includes(from), from);
    const changed = planned(plan, source.replace(from, to));
    assert.match(changed.notes.join("\n"), missing, from);
    assert.deepEqual(changed.at.length, planned(plan, source).at.length, from);
    for (const [, text] of changed.at)
      assert.ok(
        planned(plan, source).at.some(([, t]) => t === text),
        text,
      );
  }
  // T3 gives its Labs page another address: ours still goes right after it.
  const moved = (source) =>
    source.replaceAll("/settings/labs", "/settings/preview").replaceAll("`/labs`", "`/preview`");
  const preview = { path: "/settings/preview", file: "labs.js" };
  assert.doesNotThrow(() => planSettingsRoute(moved(main), { labs: preview }));
  assert.equal(planSettingsNav(moved(layout), { labs: preview }).after, "/settings/preview");
  // Without the paths that need no environment the entry is still there.
  const bare = layout.replace("{ deviceOnly:", "{ local:").replace("n === `/settings/projects`", "n === `/x`");
  assert.equal(planSettingsNav(bare).bindings.globalPaths, null);
  // Two lists that could be it: skipped, not guessed.
  const twice = layout
    .replace('"data-settings-section"', '"data-section"')
    .replace(
      "function Content(",
      "function Other(g) { return g.map((e) => e.paths.map((p) => rt[p])); }\nfunction Content(",
    );
  assert.throws(() => planSettingsNav(twice), /locate: the settings sidebar's items found 2x/);
});

test("renamed identifiers: the route and the entry are still found", async () => {
  assert.doesNotThrow(() => buildSettingsRoutePatch(renameAll(mainChunk())));
  await buildSettingsNavPatch(renameAll(layoutChunk()), { built: ["settings-route"] });
});

// T3's Labs chunk in miniature: the page (L) around the Beta section, a navigate hook (N) used with
// { to }, and the route component export.
const labsChunk = (exportLine = "export { Page as component };") => `
import { j as K, r as G } from "./react.js";
import { R, B, L } from "./settingsLayout.js";
import { W, N, f } from "./main.js";
function A() {
  const [on, set] = (0, G.useState)(false);
  return (0, K.jsx)(B, { title: \`A\`, description: \`About A\`, control: (0, K.jsx)(W, { checked: on, onCheckedChange: set }) });
}
function Gate() {
  let t = f(), i = N();
  return (0, K.jsx)(\`button\`, { onClick: () => i({ to: \`.\`, hash: \`x\`, replace: !0 }), children: t(\`Go\`) });
}
function Page() {
  return (0, K.jsx)(L, { children: (0, K.jsxs)(R, { id: \`beta\`, title: \`Beta\`, children: [(0, K.jsx)(A, {}), (0, K.jsx)(Gate, {})] }) });
}
${exportLine}
`;

test("the Labs chunk: its page container, navigate hook and route component are found", () => {
  const { bindings } = planSettings(labsChunk());
  assert.equal(bindings.PageWrapper, "L");
  assert.equal(bindings.useNavigate, "N", "the hook called with { to }, not the translator");
  const route = planLabsRoute(labsChunk());
  assert.equal(route.component, "Page");
  assert.throws(() => planLabsRoute(labsChunk("export { Page as other };")), /component export found 0x/);
});

// The Labs chunk since 0.1.18-nightly.20261223.6656: a banner instead of the warning dialog, so it calls no
// hook of React's namespace and doesn't navigate; T3's link (Y) is there. React comes from the module
// the settings layout gets it from.
const LABS_6656 = `
import { i as e } from "./runtime.js";
import { MW as i, x as q } from "./vendor.js";
import { R, B, L } from "./settingsLayout.js";
import { W, Y } from "./main.js";
var K = e(i(), 1);
function A() {
  return (0, K.jsx)(B, { title: \`A\`, description: (0, K.jsx)(Y, { to: \`/settings/access\`, children: \`x\` }), control: (0, K.jsx)(W, { checked: q.labsWarningAccepted, onCheckedChange: q }) });
}
function Page() {
  return (0, K.jsx)(L, { banner: (0, K.jsx)(A, {}), children: (0, K.jsxs)(R, { id: \`beta\`, title: \`Beta\`, children: [(0, K.jsx)(A, {})] }) });
}
export { Page as component };
`;
const neighbours = (layout) => ({
  "runtime.js": "var i=(m)=>m;export{i};",
  "vendor.js": "var a=()=>({}),b=()=>({}),x={};export{a as MW,b as jW,x};",
  "main.js": "function W(){}function Y(){}export{W,Y};",
  "settingsLayout.js": layout,
});
const LAYOUT =
  'import{i as e}from"./runtime.js";import{MW as j,jW as r}from"./vendor.js";var J=e(j(),1),Z=e(r(),1);' +
  "function R(){let[a]=(0,Z.useState)(0);return a}function B(){}function L(){}export{R,B,L};";
const archiveOf = (files) => ({
  readText: (relPath) => files[relPath.split("/").at(-1)],
  findScripts: (_dir, test) => Object.keys(files).filter((name) => test(files[name])),
});

test("the Labs chunk with a banner and without hooks: the page of its own, React from its neighbour", async () => {
  assert.ok(isLabsChunk(LABS_6656), "found without the warning dialog");
  const archive = archiveOf(neighbours(LAYOUT));
  const { code, plan, report } = await buildSettingsPatch(LABS_6656, {
    built: [...ALL, "settings-route", "settings-nav"],
    archive,
    relPath: "assets/labs.js",
  });
  assert.equal(plan.bindings.PageWrapper, "L");
  assert.ok(code.includes("{ MW as i, x as q,jW as __t3xReactLoader } from"), "the loader of React, not of the JSX");
  assert.ok(code.includes("var __t3xReact=__t3xReactLoader();"));
  assert.ok(code.includes("(L, { banner: (0, K.jsx)(A, {}), children: (0,K.jsxs)("), "T3's banner stays on Labs");
  assert.ok(report.includes("page: a row on the Labs page leads there"), report.join("\n"));
});

test("the Labs chunk without hooks is refused when React isn't found next to it", () => {
  assert.throws(() => planSettings(LABS_6656), /React bindings not found/);
  const archive = archiveOf(neighbours("function R(){}function B(){}function L(){}export{R,B,L};"));
  assert.throws(() => planSettings(LABS_6656, { archive }), /React bindings not found \(neither/);
});

test("no route when the Labs chunk can't draw the page", async () => {
  const feature = settingsRouteFeatureFor(async () => {
    throw new Error("locate: nope");
  });
  await assert.rejects(feature.build(mainChunk(), { built: [] }), /the extras page can't be drawn: locate: nope/);
});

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

test("with the entry, the Labs route draws the extras on their path and the Labs page links there", async () => {
  const { code, report } = await buildSettingsPatch(labsChunk(), { built: [...ALL, "settings-route", "settings-nav"] });
  assert.ok(code.includes(`export { ${LABS_ROUTE} as component };`));
  assert.ok(code.includes(`function ${LABS_ROUTE}(props){return __t3xSettings.Route(Page,props)}`));
  assert.ok(report.includes("page: a row on the Labs page leads there"), report.join("\n"));
  assert.ok(report.some((line) => line.startsWith("page: its own, Settings > T3 Code Extras")));
});

// T3's Labs chunk since 0.1.19-nightly.20261230.7032: it navigates nowhere and has no link. The self-test looks
// at the address of ours.
test("without T3's navigate hook and link, the Labs page links there with a plain link", async () => {
  const source = labsChunk().replace("i({ to: `.`, hash: `x`, replace: !0 })", "i(`x`)");
  const { code, plan, report } = await buildSettingsPatch(source, {
    built: [...ALL, "settings-route", "settings-nav"],
  });
  assert.deepEqual([plan.bindings.useNavigate, plan.bindings.Link], [null, null]);
  assert.ok(report.includes("page: a row on the Labs page leads there"), report.join("\n"));
  assert.ok(report.some((line) => line.startsWith("page: that row has a plain link")));
  const broken = [
    ['jsx("a", { href: pageAddress()', 'jsx("a", { href: "#/settings/labs"'],
    ['safely(LabsLink, props, "link")', "null"],
  ];
  for (const [from, to] of broken) {
    assert.ok(code.includes(from), from);
    assert.throws(() => selfTestOwnPage(code.replace(from, to), plan, plan.route), { code: "ERR_ASSERTION" }, to);
  }
});

test("without the entry, the extras stay on the Labs page as before", async () => {
  const { code, report } = await buildSettingsPatch(labsChunk(), { built: ALL });
  assert.ok(code.includes("export { Page as component };"), "T3's component is left alone");
  assert.ok(!code.includes(LABS_ROUTE));
  assert.ok(!code.includes(EXTRAS_PATH));
  assert.ok(report.includes("page: on the Labs page (the Settings sidebar entry wasn't added)"));
});
