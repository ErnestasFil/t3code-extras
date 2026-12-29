// T3 Code's real, patched Usage page in headless Chrome, with made-up machines whose answers arrive when
// the test says so, and a log of what is on the page in every frame. For test/app/usage-projects-frames
// and for the pictures in the docs.
//
// The page is T3's own route component with T3's React, chart, styles and stores. Made up are only the
// list of machines and their answers: the two stores the page reads them from are replaced in the served
// copy of the chunk. Nothing of T3's app starts, no window opens, and Chrome gets a throwaway profile.
import { applyEdits, isIdentifier, isMember, parseModule, walk } from "../../src/ast.mjs";
import { usageFeature } from "../../src/features/usage/index.mjs";
import { buildUsageProjectsPatch } from "../../src/features/usage-projects/index.mjs";
import { MARKER, VERSION } from "../../src/features/usage-projects/locate-service.mjs";
import { madeUpUsage } from "./made-up-usage.js";
import { hasChrome, openPage, stylesheets } from "./t3-page.mjs";

export { hasChrome };

// The feature "usage" reads T3's settings through this: the accounts of a provider are there.
function withMadeUpSettings(code) {
  const changed = code.replace(
    /get useSettings\(\)\{return ([\w$]+)\}/,
    "get useSettings(){return globalThis.__madeUp.useSettings??=globalThis.__madeUp.settings($1)}",
  );
  if (changed === code) throw new Error("test page: the settings not found");
  return changed;
}

// The chunk with the page's stores replaced: `import { x as B }` becomes `import { x as B$ }` and
// `var B = globalThis.__madeUp.server(B$, tools)`.
function withMadeUpStores(code) {
  const ast = parseModule(code);
  const objectOf = (property) => {
    const names = new Set();
    walk.full(ast, (node) => {
      if (isMember(node, property) && isIdentifier(node.object)) names.add(node.object.name);
    });
    const imported = [...names].filter((name) => specifierOf(name));
    if (imported.length !== 1) throw new Error(`test page: ${property} found on ${imported.join(", ") || "nothing"}`);
    return imported[0];
  };
  const imports = ast.body.filter((node) => node.type === "ImportDeclaration");
  const specifierOf = (name) => imports.flatMap((node) => node.specifiers).find((s) => s.local.name === name);
  // family((key) => make((get) => { ... get(X.presentationsAtom) ... }))
  let make = null;
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    if (!isMember(node, "presentationsAtom")) return;
    const call = ancestors.findLast(
      (a) =>
        a.type === "CallExpression" && isIdentifier(a.callee) && a.arguments[0]?.type === "ArrowFunctionExpression",
    );
    if (call && specifierOf(call.callee.name)) make = call.callee.name;
  });
  if (!make) throw new Error("test page: Atom.make not found");
  const stores = {
    server: objectOf("usageModelFilterAtom"),
    presentations: objectOf("presentationsAtom"),
    sessions: objectOf("sessionStateAtom"),
  };
  const edits = Object.values(stores).map((name) => {
    const { local } = specifierOf(name);
    return { start: local.start, end: local.end, text: `${name}$real` };
  });
  const at = imports.at(-1).end;
  const text = Object.entries(stores)
    .map(([kind, name]) => `var ${name}=globalThis.__madeUp.${kind}(${name}$real,${make});`)
    .join("");
  return applyEdits(code, [...edits, { start: at, end: at, text: `\n${text}\n` }]);
}

export function patchedPage(archive) {
  const file = usageFeature.findTarget(archive);
  const usage = usageFeature.build(archive.readText(file), { archive }).code;
  return { file, code: buildUsageProjectsPatch(usage).code };
}

export async function openUsagePage(
  archive,
  {
    page = patchedPage(archive),
    dark = false,
    width = 1280,
    height = 1500,
    scale = 1,
    stored = {},
    machines = null,
  } = {},
) {
  const chunk = page.file.split("/").at(-1);
  const scripts = new Map([[page.file, withMadeUpSettings(withMadeUpStores(page.code))]]);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
${stylesheets(archive)}
<style>html,body,#root{height:100%;margin:0}</style></head><body><div id="root"></div>
<script>for (const [key, value] of Object.entries(${JSON.stringify(stored)})) localStorage.setItem(key, value);</script>
<script>(${madeUpUsage.toString()})(${JSON.stringify({ marker: MARKER, version: VERSION })})</script>
<script type="module">
import { component } from "/assets/${chunk}";
${machines ? `globalThis.__madeUp.setMachines(${JSON.stringify(machines)});` : ""}
globalThis.__madeUp.draw(component);
</script></body></html>`;
  const { evaluate, ...rest } = await openPage(archive, {
    html,
    scripts,
    isDrawn: "globalThis.__madeUp?.isDrawn?.()",
    dark,
    width,
    height,
    scale,
  });
  // Calls a function of made-up-usage.js in the page.
  const call = (name, ...args) =>
    evaluate(`globalThis.__madeUp.${name}(${args.map((a) => JSON.stringify(a)).join(",")})`);
  return { ...rest, evaluate, call };
}
