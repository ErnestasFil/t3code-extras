// Finds the patch sites in T3 Code's server for "usage-projects-service" (see src/ast.mjs for the
// approach, and service.js for what each hook does). The server's bundle keeps the names of T3's own
// functions; each place is also found by its shape, so one renamed function doesn't lose it.
import {
  afterImports,
  getProperty,
  isFunction,
  isIdentifier,
  isMember,
  parseModule,
  propertyKey,
  stringValue,
  walk,
} from "../../ast.mjs";
import { SERVER_DIST } from "../assets.mjs";
import { agree } from "../lookups.mjs";

export const SERVICE = "__t3xUsageShares";
// A model name no provider has: asking T3 to leave it out marks a request as ours.
export const MARKER = "t3code-extras:shares";
export const VERSION = 1;
const COUNTER_ERROR = "Hourly usage aggregation requires exact time bounds";

export function findUsageServer(archive, notes) {
  // Each of the server's files is read once.
  const clues = ["UsageService.readSummary", "UsageService.scanSummary", COUNTER_ERROR];
  const found = clues.map(() => []);
  for (const name of archive.list(SERVER_DIST).filter((file) => /\.m?js$/.test(file))) {
    const source = archive.readText(`${SERVER_DIST}/${name}`);
    clues.forEach((clue, at) => source.includes(clue) && found[at].push(`${SERVER_DIST}/${name}`));
  }
  return agree(
    "the server file that counts usage",
    {
      "its readSummary": found[0],
      "its scanSummary": found[1],
      "its counter": found[2],
    },
    notes,
  );
}

const has = (node, ...keys) => keys.every((key) => getProperty(node, key));

export function planUsageServer(source, { notes } = {}) {
  const ast = parseModule(source);
  const text = (node) => source.slice(node.start, node.end);
  const edits = [];
  const insert = (at, value) => edits.push({ start: at, end: at, text: value });

  // ---- what the lookups need, collected in one pass
  const counters = { name: [], shape: [] };
  const rollups = { name: [], shape: [] };
  const remembers = [];
  const readers = { name: [], key: [] };
  const promises = { volume: [], files: [] };
  walk.full(ast, (node) => {
    if (node.type === "NewExpression" && isIdentifier(node.callee)) {
      const [options] = node.arguments;
      if (node.callee.name === "UsageAggregator") counters.name.push(node);
      if (has(options, "resolution", "rates", "priceOverrides", "modelAliases")) counters.shape.push(node);
    }
    if (node.type === "Property" && propertyKey(node) === "readSummary" && isGeneratorCall(node.value))
      readers.key.push(node.value);
    if (node.type !== "CallExpression") return;
    const [first, second] = node.arguments;
    if (isIdentifier(node.callee, "preAggregateFileRecords")) rollups.name.push(node);
    if (isIdentifier(node.callee) && has(second, "rates", "priceOverrides", "modelAliases")) rollups.shape.push(node);
    if (isGeneratorCall(node) && stringValue(node.callee.arguments?.[0]) === "UsageService.readSummary")
      readers.name.push(node);
    // Where T3 keeps finished summaries: f(key(request, …), summary, …). A marked one isn't kept.
    if (
      node.callee.type === "Identifier" &&
      /^remember(Persisted)?Summary$/.test(node.callee.name) &&
      first?.type === "CallExpression" &&
      isIdentifier(first.arguments[0])
    )
      remembers.push({ call: node, request: first.arguments[0].name });
    // Effect.promise: f(() => readDirectoryVolumeId(dir))
    const [run] = node.arguments;
    const body = run?.type === "ArrowFunctionExpression" && run.params.length === 0 ? run.body : null;
    if (isIdentifier(node.callee) && node.arguments.length === 1 && body?.type === "CallExpression") {
      const place = {
        readDirectoryVolumeId: promises.volume,
        listTranscriptFiles: promises.files,
      }[body.callee.name];
      place?.push(node.callee.name);
    }
  });

  const counter = agree("T3's usage counter", { "its name": counters.name, "its options": counters.shape }, notes);
  edits.push({
    start: counter.start,
    end: counter.arguments[0].start,
    text: `${SERVICE}.aggregator(${text(counter.callee)},`,
  });

  const rollup = agree("T3's sums per file", { "its name": rollups.name, "its options": rollups.shape }, notes);
  edits.push({
    start: rollup.start,
    end: rollup.arguments[0].start,
    text: `${SERVICE}.preAggregate(${text(rollup.callee)},[`,
  });
  insert(rollup.end - 1, "]");

  const reader = agree(
    "T3's usage request",
    { "its span": readers.name, "its key next to refreshRates": readers.key },
    notes,
  );
  const promise = agree(
    "Effect.promise",
    { "of a folder's volume": promises.volume, "of a folder's files": promises.files },
    notes,
  );
  // The database's path: T3's server config, the object whose stateDir the usage service reads.
  const enclosing = enclosingFunctions(ast, reader).at(-1);
  const configs = new Set();
  walk.simple(enclosing, {
    MemberExpression(node) {
      if (isMember(node, "stateDir") && isIdentifier(node.object)) configs.add(node.object.name);
    },
  });
  const config = agree("T3's server config", {
    "its stateDir": configs,
    "declared there": ownNames(enclosing, configs),
  });
  const generator = reader.arguments[0];
  insert(generator.start, `function*(__t3xInput){let __t3xAsked=${SERVICE}.request(__t3xInput),__t3xSummary=yield*(`);
  insert(
    generator.end,
    `)(__t3xAsked.input);return __t3xAsked.marked?yield*${promise}(()=>${SERVICE}.attach(__t3xSummary,()=>${config}.dbPath)):__t3xSummary}`,
  );

  // T3 keeps few summaries, in memory and on disk: ours must not push the page's own out.
  for (const { call, request } of remembers) {
    insert(call.start, `(${SERVICE}.isMarked(${request})||`);
    insert(call.end, ")");
  }
  if (remembers.length !== 2) notes?.push(`usage: T3's kept summaries found ${remembers.length}x (expected 2)`);
  return { ast, edits, at: afterImports(ast), kept: remembers.length };
}

// f("name")(function* () { … }) or f(function* () { … })
function isGeneratorCall(node) {
  const [body] = node?.type === "CallExpression" ? node.arguments : [];
  return node?.arguments?.length === 1 && isFunction(body) && body.generator === true;
}

// The functions around `target`, outermost first.
function enclosingFunctions(ast, target) {
  let found = [];
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    if (node === target) found = ancestors.filter((a) => a !== node && isFunction(a));
  });
  return found;
}

// Which of `names` the function declares itself.
function ownNames(fn, names) {
  const own = new Set();
  walk.recursive(fn.body, null, {
    Function() {},
    VariableDeclarator(node) {
      if (isIdentifier(node.id) && names.has(node.id.name)) own.add(node.id.name);
    },
  });
  return own;
}

// The hooks' object, before the rest of the module. Node's worker is loaded on the first marked request.
export const serverPrelude = (serviceSource) =>
  `\nvar ${SERVICE}=(${serviceSource})({marker:${JSON.stringify(MARKER)},version:${VERSION},` +
  `loadModules:()=>import("node:worker_threads")});\n`;
