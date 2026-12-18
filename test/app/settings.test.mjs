// The "T3 Code Extras" settings against the real T3 Code Nightly chunks (skipped without the app).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildSettingsPatch,
  settingsFeature,
  settingsNavigationFeature,
  settingsRouteFeature,
} from "../../src/features/settings/index.mjs";
import { buildFeatures } from "../../src/patcher.mjs";
import { features } from "../../src/features/index.mjs";
import { CLIENT, planHeader, planSettings } from "../../src/features/settings/locate.mjs";
import { aboutOf, pageStubs, withFetch, withStorageAsync } from "../../src/features/settings/selftest.mjs";
import { elements } from "../../src/features/update-notice/selftest.mjs";
import { evaluatePrelude } from "../../src/features/emitted-code.mjs";
import { CLIENT_ASSETS } from "../../src/features/assets.mjs";
import { archive, skipWithoutApp } from "../helpers/t3-app.mjs";
import { renameAll } from "../helpers/rename.mjs";

const labs = archive ? archive.readText(settingsFeature.findTarget(archive)) : "";
const ALL = ["usage", "quick-actions", "update-service", "update-notice", "review-service", "review-reminders"];

test("T3's settings section, row and plain switch are found; the self-test passes", skipWithoutApp, async () => {
  const { plan, report } = await buildSettingsPatch(labs, { built: ALL });
  assert.equal(plan.bindings.scopedSwitch, false, "T3's plain switch, not its scoped one");
  assert.ok(report.includes("switching: ok"), report.join("\n"));
});

test("the section follows T3's own Beta section on the Labs page", skipWithoutApp, async () => {
  const { code } = await buildSettingsPatch(labs, { built: ALL });
  assert.match(
    code,
    /\(0,[\w$]+\.jsxs\)\([\w$]+\.Fragment,\{children:\[\(0,[\w$]+\.jsxs\)\([\w$]+,\{id:`beta`,[^\]]+\]\}\),\(0,[\w$]+\.jsx\)\(__t3xSettings\.Section,\{\}\)\]\}\)/,
  );
});

test("a future build with every identifier renamed is still patched", skipWithoutApp, async () => {
  const { plan } = await buildSettingsPatch(renameAll(labs), { built: ALL });
  assert.notEqual(plan.bindings.Row, planSettings(labs).bindings.Row);
});

// ---- the header: version and links
const RELEASE = { bundled: true, version: "0.4.0", codeHash: "0123456789ab" };
const relPath = archive ? settingsFeature.findTarget(archive) : "";

test("the header goes into T3's titleAction, right after the section's title", skipWithoutApp, async () => {
  const header = planHeader(labs, planSettings(labs).bindings.Section, { archive, relPath });
  assert.deepEqual(header, { slot: "titleAction", reason: null });
  const { report } = await buildSettingsPatch(labs, { built: ALL, buildInfo: RELEASE, archive, relPath });
  assert.ok(report.includes("header: v0.4.0 after the title (T3's titleAction)"), report.join("\n"));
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
  ])
    assert.ok(report.includes(line), `${line}\n${report.join("\n")}`);
});

test("the entry goes right after Labs in T3's last sidebar group", skipWithoutApp, async () => {
  const relPath = settingsNavigationFeature.findTarget(archive);
  const { code } = await settingsNavigationFeature.build(archive.readText(relPath), {
    built: [...ALL, "settings-route"],
    archive,
    relPath,
  });
  assert.match(code, /"\/settings\/labs":[\w$]+,"\/settings\/t3code-extras":__t3xSettingsNav\.Icon/);
  assert.match(code, /__t3xSettingsNav\.paths\([\w$]+\.paths\)\.map\(/);
  const main = archive.readText(settingsRouteFeature.findTarget(archive));
  assert.match(
    main,
    /paths:\[`\/settings\/maintenance`,`\/settings\/labs`,`\/settings\/about`,`\/settings\/archived`\]/,
  );
});

test("the Labs page row's classes are in T3's stylesheet", skipWithoutApp, async () => {
  const css = archive
    .list(CLIENT_ASSETS)
    .filter((name) => name.endsWith(".css"))
    .map((name) => archive.readText(`${CLIENT_ASSETS}/${name}`))
    .join("\n");
  const { code, plan } = await buildSettingsPatch(labs, { built: [...ALL, "settings-route", "settings-nav"] });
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
