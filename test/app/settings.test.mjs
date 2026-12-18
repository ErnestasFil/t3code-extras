// The "T3 Code Extras" section against the real T3 Code Nightly Labs chunk (skipped without the app).
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSettingsPatch, settingsFeature } from "../../src/features/settings/index.mjs";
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
