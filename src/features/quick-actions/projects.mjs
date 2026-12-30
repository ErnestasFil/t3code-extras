// T3 Code's hook with every project (of every connected environment), for the thread panel and the
// settings: the function `() => J(X.projectsAtom)` in a shared chunk. It is exported there, and
// imported into `source` under a name of our own: next to what the chunk already takes from there, or on
// its own when the shared chunk is only loaded through others (T3's Labs chunk since
// 0.1.19-nightly.20261230.7032).
// Each project is { id, environmentId, title, repositoryIdentity: { canonicalKey, displayName } | null,
// archivedAt, isScratch, ... }.
//
// Returns { edits, useProjects }. Throws "locate: ..." when it can't be found: Quick actions then
// works with all-projects actions only.
import { afterImports, isIdentifier, isMember, moduleBindings, parseModule } from "../../ast.mjs";
import { CLIENT_ASSETS } from "../assets.mjs";

export const USE_PROJECTS = "__t3xProjects";

const fail = (message) => {
  throw new Error(`locate: ${message}`);
};

// The names of functions `function f() { return J(X.projectsAtom) }` in a module.
function projectHooks(ast) {
  return ast.body
    .filter((n) => n.type === "FunctionDeclaration" && n.params.length === 0 && n.body.body.length === 1)
    .filter((n) => {
      const [statement] = n.body.body;
      const call = statement.type === "ReturnStatement" ? statement.argument : null;
      return (
        call?.type === "CallExpression" &&
        isIdentifier(call.callee) &&
        call.arguments.length === 1 &&
        isMember(call.arguments[0], "projectsAtom")
      );
    })
    .map((n) => n.id.name);
}

// Where the hook is exported: [{ file, name }]. Kept per archive: several features ask for it, and
// the chunk is one of T3's largest.
const exportsByArchive = new WeakMap();
const HOOK = /\(\)\s*\{\s*return\s+[\w$]+\([\w$]+\.projectsAtom\)/;
function hookExports(archive) {
  if (exportsByArchive.has(archive)) return exportsByArchive.get(archive);
  const found = [];
  for (const relPath of archive.findScripts(CLIENT_ASSETS, (text) => HOOK.test(text))) {
    const ast = parseModule(archive.readText(relPath));
    const hooks = new Set(projectHooks(ast));
    for (const node of ast.body)
      if (node.type === "ExportNamedDeclaration" && !node.source)
        for (const spec of node.specifiers)
          if (hooks.has(spec.local.name))
            found.push({ file: relPath.split("/").at(-1), name: spec.exported.name ?? spec.exported.value });
  }
  exportsByArchive.set(archive, found);
  return found;
}

// Whether a chunk's own imports load `file`, directly or through other chunks. Then it has run before the
// chunk, and importing from it as well loads nothing and changes no order.
const IMPORTED = /\b(?:from|import)\s*["'`]\.\/([^"'`]+)["'`]/g;
function loads(archive, source, file) {
  const seen = new Set();
  const next = [source];
  while (next.length) {
    for (const [, name] of (next.pop() ?? "").matchAll(IMPORTED)) {
      if (name === file) return true;
      if (seen.has(name)) continue;
      seen.add(name);
      next.push(archive.readText(`${CLIENT_ASSETS}/${name}`));
    }
  }
  return false;
}

export function planProjects(archive, source) {
  if (!archive) fail("T3's list of projects wasn't looked for");
  const found = hookExports(archive);
  if (found.length !== 1) fail(`T3's list of projects (projectsAtom) found ${found.length}x (need 1)`);
  const [{ file, name }] = found;
  const ast = parseModule(source);
  if (moduleBindings(ast).has(USE_PROJECTS)) fail("our import name for T3's projects is taken");
  const target = ast.body.find(
    (node) =>
      node.type === "ImportDeclaration" &&
      String(node.source.value).split("/").at(-1) === file &&
      node.specifiers.length > 0 &&
      node.specifiers.every((spec) => spec.type === "ImportSpecifier"),
  );
  if (!target) {
    if (!loads(archive, source, file)) fail(`the chunk doesn't load ${file}, which has T3's list of projects`);
    const end = afterImports(ast);
    const text = `\nimport{${name} as ${USE_PROJECTS}}from"./${file}";\n`;
    return { edits: [{ start: end, end, text }], useProjects: USE_PROJECTS };
  }
  const at = target.specifiers.at(-1).end;
  return { edits: [{ start: at, end: at, text: `,${name} as ${USE_PROJECTS}` }], useProjects: USE_PROJECTS };
}
