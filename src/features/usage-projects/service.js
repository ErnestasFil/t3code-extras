// Usage by project, inside T3 Code's server. Injected with Function.prototype.toString, so it must stay
// self-contained: Node's modules come in through `import()`.
//
// T3's usage summary has no threads in it: its counter adds the records of every session up per day,
// provider, model and source folder. Our page asks for the split with T3's own usage request, marked with
// a model to leave out that doesn't exist (`modelFilter.exclude: [{ model: "t3code-extras:shares…" }]`).
// Only for a marked request
//   - T3's counter runs together with a second one, T3's own class too, whose source folder also
//     carries the session. So the scan, the prices and what counts as a copy of a request are T3's, and
//     the split of each of T3's buckets adds up to it
//   - the sessions are matched to threads and projects in T3's database, read-only and in a worker
//   - the split goes back in the reply, as the message of one more (empty) source
// Any other request gets exactly what T3 answers. A T3 Code without this (another machine) ignores the
// mark and answers without the split, which the page tells the user.
//
// Nothing leaves the machine but the answer to T3's own page.
export function createUsageShares({ marker, version, loadModules }) {
  const SESSION = "\u0001"; // source folder + SESSION + session id: a source of the second counter
  const isMark = (selector) => typeof selector?.model === "string" && selector.model.startsWith(marker);
  const isMarked = (request) =>
    Array.isArray(request?.modelFilter?.exclude) && request.modelFilter.exclude.some(isMark);

  // The request without the mark; the same object when it has none.
  function withoutMark(options) {
    if (!isMarked(options)) return options;
    const { modelFilter, ...rest } = options;
    const exclude = modelFilter.exclude.filter((selector) => !isMark(selector));
    const filter = { ...modelFilter };
    if (exclude.length) filter.exclude = exclude;
    else delete filter.exclude;
    return Object.keys(filter).length ? { ...rest, modelFilter: filter } : rest;
  }

  // ---------------------------------------------------------------- counting per session
  const splits = new WeakMap(); // T3's buckets array -> [[bucket index, session id, cost, tokens]]
  const parts = new WeakMap(); // a file's bucket with several sessions -> its buckets per session
  const tokensOf = (totals) =>
    totals.uncachedInputTokens + totals.cachedInputTokens + totals.cacheCreationTokens + totals.outputTokens;
  const bucketKey = (bucket, source) =>
    JSON.stringify([bucket.day, bucket.hourStart ?? null, bucket.provider, bucket.model, source]);

  function splitOf(buckets, perSession) {
    const indexes = new Map(buckets.map((bucket, index) => [bucketKey(bucket, bucket.sourcePath ?? ""), index]));
    return perSession.map((bucket) => {
      const source = bucket.sourcePath ?? "";
      const at = source.indexOf(SESSION);
      const index = indexes.get(bucketKey(bucket, source.slice(0, at)));
      if (at < 0 || index === undefined) throw new Error("a session's usage fits none of T3's buckets");
      return [index, source.slice(at + 1), bucket.costUsd, tokensOf(bucket.totals)];
    });
  }

  // In place of `new UsageAggregator(options)`.
  function aggregator(Aggregator, options) {
    if (!isMarked(options)) return new Aggregator(options);
    const clean = withoutMark(options);
    const counter = new Aggregator(clean);
    const perSession = new Aggregator(clean);
    const sourceOf = (folder, session) => `${folder ?? ""}${SESSION}${session ?? ""}`;
    return {
      add(record, folder, session = record.sessionId) {
        perSession.add(record, sourceOf(folder, session), session);
        return counter.add(record, folder, session);
      },
      addCopy: (key, session) => counter.addCopy?.(key, session),
      addPreAggregated(bucket, folder) {
        for (const part of parts.get(bucket) ?? [bucket])
          perSession.addPreAggregated(part, sourceOf(folder, part.sessionIds[0]));
        return counter.addPreAggregated(bucket, folder);
      },
      finish() {
        const result = counter.finish();
        try {
          splits.set(result.buckets, splitOf(result.buckets, perSession.finish().buckets));
        } catch (error) {
          splits.set(result.buckets, { error: String(error?.message ?? error) });
        }
        return result;
      },
    };
  }

  // In place of `preAggregateFileRecords(records, options, dayOf, sessionId)`: T3 adds a file up once and
  // keeps that per filter. A marked request takes the page's sums over instead of adding up again.
  const kept = new WeakMap(); // a file's records -> { rates, key, result }
  const keys = new WeakMap(); // a price or alias table -> its text
  const textOf = (table) => {
    if (table === null || typeof table !== "object") return "";
    if (!keys.has(table)) keys.set(table, JSON.stringify([...table]));
    return keys.get(table);
  };
  function preAggregate(original, [records, options, ...rest]) {
    const marked = isMarked(options);
    const clean = withoutMark(options);
    const key = JSON.stringify([
      clean.timeZone,
      clean.modelFilter ?? null,
      textOf(clean.priceOverrides),
      textOf(clean.modelAliases),
      rest[1] ?? null,
    ]);
    const before = kept.get(records);
    const same = marked && before?.key === key && before.rates === clean.rates;
    const result = same ? before.result : original(records, clean, ...rest);
    if (!same) kept.set(records, { rates: clean.rates, key, result });
    if (marked && result.buckets.some((bucket) => bucket.sessionIds.length > 1 && !parts.has(bucket)))
      splitFile(original, records, clean, rest, result);
    return result;
  }
  // A file with several sessions: each session's records added up on their own.
  function splitFile(original, records, options, [dayOf], result) {
    const bySession = new Map();
    for (const record of records) {
      if (!bySession.has(record.sessionId)) bySession.set(record.sessionId, []);
      bySession.get(record.sessionId).push(record);
    }
    const found = new Map(result.buckets.map((bucket) => [bucketKey(bucket, ""), []]));
    for (const own of bySession.values())
      for (const bucket of original(own, options, dayOf).buckets) found.get(bucketKey(bucket, ""))?.push(bucket);
    for (const bucket of result.buckets) parts.set(bucket, found.get(bucketKey(bucket, "")));
  }

  // ---------------------------------------------------------------- sessions, threads and projects
  // Reads which thread every provider session belongs to, and what is known about the threads. Runs in
  // the worker (injected as text), so it is self-contained too. Only the fields needed are read.
  //   sessions   { native session id: thread id }
  //   threads    { id: [title, project id, facts] }, facts only when there are any:
  //              { deleted, review: opened by T3 to review a pull request, agent: started by an agent
  //                through T3's tools, helper: a provider's own subagent, parent, starts: how many
  //                threads its agent started, without its helpers, prs: [url], built: made or linked a pull request itself,
  //                release: all of those are releases }
  //   projects   { id: [title, deleted] }
  function readThreads(database) {
    const columnsOf = (table) =>
      new Set(
        database
          .prepare(`PRAGMA table_info(${table})`)
          .all()
          .map((c) => c.name),
      );
    const rows = (sql) => database.prepare(sql).all();
    const threads = {};
    const starts = new Map();
    const parse = (text) => {
      try {
        return text ? JSON.parse(text) : null;
      } catch {
        return null;
      }
    };
    for (const row of rows(`
      SELECT thread_id AS id, project_id AS project, substr(title, 1, 200) AS title, deleted_at AS deleted,
        json_extract(payload_json, '$.creationSource') AS source,
        COALESCE(json_extract(payload_json, '$.lineage.parentThreadId'),
          json_extract(payload_json, '$.delegatedFrom.threadId'),
          json_extract(payload_json, '$.launchedFrom.threadId')) AS parent,
        json_extract(payload_json, '$.lineage.relationshipToParent') AS relation,
        CASE WHEN json_array_length(payload_json, '$.pullRequests') > 0
          THEN json_extract(payload_json, '$.pullRequests') END AS links
      FROM orchestration_v2_projection_threads`)) {
      const facts = {};
      if (row.deleted) facts.deleted = true;
      const byAgent = row.source === "mcp";
      if (byAgent) facts.agent = true;
      else if (row.relation === "subagent") facts.helper = true;
      if (row.parent) {
        facts.parent = row.parent;
        // A helper an agent asked for a review or a check is still its own work.
        if (byAgent && row.relation !== "subagent") starts.set(row.parent, (starts.get(row.parent) ?? 0) + 1);
      }
      const links = parse(row.links);
      if (Array.isArray(links)) {
        const prs = [];
        let others = false;
        for (const link of links) {
          if (!link || link.source === "stack-dismissed") continue;
          if (link.reviewTarget === true) {
            facts.review = true;
            continue;
          }
          if (typeof link.url === "string") prs.push(link.url);
          if (!["created", "agent", "stack"].includes(link.source)) continue;
          facts.built = true;
          const { title, headBranch } = link.snapshot ?? {};
          if (/^release\b/i.test(title ?? "") || /^release[-/]/i.test(headBranch ?? "")) facts.release = true;
          else others = true;
        }
        if (others) delete facts.release;
        if (prs.length) facts.prs = [...new Set(prs)];
      }
      threads[row.id] = [row.title, row.project, facts];
    }
    for (const [id, count] of starts) if (threads[id]) threads[id][2].starts = count;

    // The first source that knows a session decides. A session several threads share (a fork that went
    // on in the same one) counts for the one that was there first.
    const sessions = {};
    const note = (session, thread) => {
      if (typeof session !== "string" || !session || !thread) return;
      if (!Object.hasOwn(sessions, session)) sessions[session] = thread;
      // Pi's native id is its session file; its usage goes by the id in that name.
      const file = /(?:^|[\\/])[^\\/_]*_([^\\/]+)\.jsonl$/.exec(session);
      if (file && !Object.hasOwn(sessions, file[1])) sessions[file[1]] = thread;
    };
    const owner = columnsOf("orchestration_v2_projection_subagents").has("child_thread_id")
      ? `COALESCE(p.thread_id, (SELECT COALESCE(s.child_thread_id, s.thread_id)
          FROM orchestration_v2_projection_subagents AS s WHERE s.provider_thread_id = p.provider_thread_id LIMIT 1))`
      : "p.thread_id";
    const own = rows(`
      SELECT ${owner} AS thread, json_extract(p.payload_json, '$.nativeThreadRef.nativeId') AS session,
        json_extract(p.payload_json, '$.nativeConversationHeadRef.nativeId') AS head
      FROM orchestration_v2_projection_provider_threads AS p
      LEFT JOIN orchestration_v2_projection_threads AS t ON t.thread_id = p.thread_id
      ORDER BY COALESCE(t.created_at, '9'), p.updated_at`);
    for (const row of own) note(row.session, row.thread);
    // A thread that moved on to a new session only names the last one. Its attempts keep the rest.
    for (const row of rows(`
      SELECT DISTINCT thread_id AS thread, json_extract(payload_json, '$.nativeThreadId') AS session
      FROM orchestration_v2_projection_run_attempts
      WHERE json_extract(payload_json, '$.nativeThreadId') IS NOT NULL`))
      note(row.session, row.thread);
    for (const row of own) note(row.head, row.thread);

    const projects = {};
    for (const row of rows("SELECT project_id AS id, title, deleted_at AS deleted FROM projection_projects"))
      projects[row.id] = [row.title, Boolean(row.deleted)];
    return { sessions, threads, projects };
  }

  // One read at a time, in a worker so T3's server never waits for it, kept for a short time.
  const KEEP_MS = 30_000;
  const TIMEOUT_MS = 60_000;
  let last = null; // { path, at, promise, missing: sessions it was read again for }
  async function readInWorker(path) {
    const { Worker } = await loadModules();
    const code = `const { parentPort, workerData } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");
const database = new DatabaseSync(workerData, { readOnly: true });
database.exec("PRAGMA busy_timeout = 5000");
try { parentPort.postMessage((${readThreads.toString()})(database)); } finally { database.close(); }`;
    return await new Promise((resolve, reject) => {
      const worker = new Worker(code, { eval: true, workerData: path, execArgv: ["--no-warnings"] });
      const timer = setTimeout(() => {
        reject(new Error("T3 Code's database took too long to answer"));
        void worker.terminate();
      }, TIMEOUT_MS);
      timer.unref?.();
      worker.once("message", resolve);
      worker.once("error", reject);
      worker.once("exit", () => {
        clearTimeout(timer);
        reject(new Error("T3 Code's database could not be read"));
      });
    });
  }
  function read(path, again) {
    if (!again && last?.path === path && Date.now() - last.at < KEEP_MS) return last.promise;
    const promise = readInWorker(path);
    const entry = { path, at: Date.now(), promise, missing: new Set() };
    last = entry;
    promise.catch(() => {
      if (last === entry) last = null;
    });
    return promise;
  }
  // The sessions' threads. A session that isn't in the kept answer may be newer than it: read once more.
  async function lookUp(path, sessions) {
    const kept = last;
    const answer = await read(path, false);
    const missing = [...sessions].filter((id) => id && !Object.hasOwn(answer.sessions, id));
    if (kept === null || kept !== last || missing.every((id) => kept.missing.has(id))) {
      if (last) for (const id of missing) last.missing.add(id);
      return answer;
    }
    const next = await read(path, true);
    if (last) for (const id of missing) if (!Object.hasOwn(next.sessions, id)) last.missing.add(id);
    return next;
  }

  // ---------------------------------------------------------------- the reply
  const round = (value, digits) => Math.round(value * digits) / digits;
  // {
  //   v, projects: [[id, title, deleted]], threads: [[id, title, project index, facts]] (facts.parent an
  //   index too), rows: [[bucket index, thread index or -1, cost, tokens]] on the reply's own buckets,
  //   sources: [[provider, folder]], sessions: [[thread index or -1, source index, how many]]
  // }
  function shareRows(buckets, split, known) {
    const projects = [];
    const projectIndex = new Map();
    const threads = [];
    const threadIndex = new Map();
    const indexOfProject = (id) => {
      if (!projectIndex.has(id)) {
        projectIndex.set(id, projects.length);
        const [title, deleted] = known.projects[id] ?? ["", true];
        projects.push([id, title, deleted]);
      }
      return projectIndex.get(id);
    };
    const indexOfThread = (id) => {
      if (id === undefined || !known.threads[id]) return -1;
      if (!threadIndex.has(id)) {
        const [title, project, facts] = known.threads[id];
        threadIndex.set(id, threads.length);
        const entry = [id, title, indexOfProject(project), facts];
        threads.push(entry);
        if (facts.parent) entry[3] = { ...facts, parent: indexOfThread(facts.parent) };
      }
      return threadIndex.get(id);
    };
    const rows = new Map();
    const sources = [];
    const sourceIndex = new Map();
    const counted = new Map(); // thread + source -> its sessions
    for (const [bucket, session, cost, tokens] of split) {
      const thread = indexOfThread(Object.hasOwn(known.sessions, session) ? known.sessions[session] : undefined);
      const key = `${bucket}:${thread}`;
      const row = rows.get(key);
      if (row) {
        row[2] += cost;
        row[3] += tokens;
      } else rows.set(key, [bucket, thread, cost, tokens]);
      if (!session) continue;
      const { provider, sourcePath = "" } = buckets[bucket];
      const source = JSON.stringify([provider, sourcePath]);
      if (!sourceIndex.has(source)) {
        sourceIndex.set(source, sources.length);
        sources.push([provider, sourcePath]);
      }
      const place = `${thread}:${sourceIndex.get(source)}`;
      if (!counted.has(place)) counted.set(place, new Set());
      counted.get(place).add(session);
    }
    return {
      v: version,
      projects,
      threads,
      rows: [...rows.values()].map(([bucket, thread, cost, tokens]) => [bucket, thread, round(cost, 1e9), tokens]),
      sources,
      sessions: [...counted].map(([place, sessions]) => [...place.split(":").map(Number), sessions.size]),
    };
  }

  // The summary with the split added; never throws: what went wrong is in the split instead.
  async function attach(summary, databasePath) {
    let shares;
    try {
      const split = splits.get(summary?.buckets);
      if (split === undefined) throw new Error("T3 Code's counter was not split");
      if (!Array.isArray(split)) throw new Error(split.error);
      const known = await lookUp(databasePath(), new Set(split.map(([, session]) => session)));
      shares = shareRows(summary.buckets, split, known);
    } catch (error) {
      shares = { v: version, error: String(error?.message ?? error) };
    }
    const provider = summary?.sources?.[0]?.fingerprint?.provider ?? "claude";
    const source = {
      fingerprint: { hostId: marker, provider, resolvedHomePath: marker, volumeId: "" },
      status: "missing",
      scannedFiles: 0,
      skippedFiles: 0,
      malformedRecords: 0,
      distinctSessions: 0,
      message: JSON.stringify(shares),
    };
    return { ...summary, sources: [...(summary?.sources ?? []), source] };
  }

  // What to ask T3 for a marked request: its final answer, whole.
  function request(input) {
    if (!isMarked(input)) return { marked: false, input };
    const { ifRevision, provisional, ...rest } = input;
    return { marked: true, input: rest };
  }

  return {
    aggregator,
    preAggregate,
    request,
    attach,
    isMarked,
    internals: { readThreads, shareRows, withoutMark, splitFor: (buckets) => splits.get(buckets) },
  };
}
