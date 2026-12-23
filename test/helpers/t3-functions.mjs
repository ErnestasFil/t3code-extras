// Runs T3 Code's own functions, copied out of its real chunks: a declaration with everything it uses,
// through the chunks it imports. For the tests that compare the extras with what T3 itself does.
import { declarationClosure, parseModule, topLevelDeclarations } from "../../src/ast.mjs";
import { CLIENT_ASSETS } from "../../src/features/assets.mjs";

export function t3Functions(archive) {
  const chunks = new Map();
  const fileOf = (from) => String(from).split("/").at(-1);
  const chunkOf = (file) => {
    if (!chunks.has(file)) {
      const source = archive.readText(`${CLIENT_ASSETS}/${file}`);
      const ast = parseModule(source);
      const imports = new Map();
      const exports = new Map();
      for (const node of ast.body) {
        if (node.type === "ImportDeclaration")
          for (const s of node.specifiers)
            if (s.type === "ImportSpecifier")
              imports.set(s.local.name, { name: s.imported.name, file: fileOf(node.source.value) });
        if (node.type === "ExportNamedDeclaration" && !node.source)
          for (const s of node.specifiers) exports.set(s.exported.name, s.local.name);
      }
      const declarations = topLevelDeclarations(ast, source);
      // `var { a: x, b: y } = f()`: `var`, as the copy has it once per name used.
      for (const node of ast.body)
        for (const d of node.type === "VariableDeclaration" ? node.declarations : [])
          for (const p of d.id.type === "ObjectPattern" ? d.id.properties : [])
            if (p.value?.type === "Identifier")
              declarations.set(p.value.name, { node: d, code: `var ${source.slice(d.start, d.end)};` });
      chunks.set(file, { ast, imports, exports, declarations, values: new Map() });
    }
    return chunks.get(file);
  };
  // The value of the top-level name `local` in the chunk `file`.
  const valueOf = (file, local) => {
    const chunk = chunkOf(file);
    const from = chunk.imports.get(local);
    if (from) return valueOf(from.file, chunkOf(from.file).exports.get(from.name));
    if (!chunk.values.has(local)) {
      const closure = declarationClosure(chunk.ast, chunk.declarations, [local], new Set(chunk.imports.keys()));
      const names = [...closure.imports];
      const body = closure.names.map((name) => chunk.declarations.get(name).code).join("\n");
      const make = new Function(...names, `${body}\nreturn ${local};`);
      chunk.values.set(local, make(...names.map((name) => valueOf(file, name))));
    }
    return chunk.values.get(local);
  };
  // The one top-level function of a chunk whose source has `text`: { file, name }.
  const find = (text) => {
    const found = archive
      .findScripts(CLIENT_ASSETS, (source) => source.includes(text))
      .flatMap((relPath) => {
        const file = fileOf(relPath);
        return [...chunkOf(file).declarations]
          .filter(([, d]) => d.node.type === "FunctionDeclaration" && d.code.includes(text))
          .map(([name]) => ({ file, name }));
      });
    if (found.length !== 1) throw new Error(`${text} found in ${found.length} functions (need 1)`);
    return found[0];
  };
  return { valueOf, find };
}
