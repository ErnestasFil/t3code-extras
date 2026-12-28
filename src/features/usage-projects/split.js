// The numbers behind "usage by project": what to ask T3's server, and what its answer (service.js) and
// T3's own numbers make together. No page code in here. Injected with Function.prototype.toString, so it
// must stay self-contained.
//
// T3's numbers are the truth: every bucket the page counts is divided as the server split it, so all parts
// always add up to T3's total, also in the moment between new numbers and their split.
export function createUsageSplit({ marker, version }) {
  const NO_THREAD = null;
  const tokensOf = (totals) =>
    totals.uncachedInputTokens + totals.cachedInputTokens + totals.cacheCreationTokens + totals.outputTokens;
  const bucketKey = (b) => JSON.stringify([b.day, b.hourStart ?? null, b.provider, b.model, b.sourcePath ?? ""]);

  // ---------------------------------------------------------------- asking
  // Changes whenever T3's numbers do, so new numbers get a split of their own.
  function signature(summary) {
    let hash = 5381;
    const add = (text) => {
      for (let i = 0; i < text.length; i++) hash = (hash * 33 + text.charCodeAt(i)) | 0;
    };
    for (const b of summary?.buckets ?? []) add(`${b.day}${b.model}${b.costUsd}|${tokensOf(b.totals)}`);
    return `${(hash >>> 0).toString(36)}${(summary?.buckets ?? []).length}`;
  }

  // T3's request, marked for service.js by a model to leave out that doesn't exist. T3 keeps the answers
  // to requests on this device, except hourly ones, which it knows by the text `"resolution":"hour"`: ours
  // has thread titles in it, so it says so too (the server ignores what it doesn't know).
  function mark(input, tag) {
    const filter = input.modelFilter ?? {};
    return {
      ...input,
      modelFilter: { ...filter, exclude: [...(filter.exclude ?? []), { model: `${marker}:${tag}` }] },
    };
  }
  const notKept = (input) => ({ ...input, t3codeExtras: { resolution: "hour" } });

  // ---------------------------------------------------------------- the answer
  // The split in a marked answer; null from a T3 Code without service.js (or with another version of it).
  function sharesOf(summary) {
    const source = summary?.sources?.find((s) => s.fingerprint?.hostId === marker);
    if (!source) return null;
    const shares = JSON.parse(source.message);
    return shares.v === version ? shares : null;
  }

  // One split of the answers to a window's requests. `sessions`: the answer whose sessions count.
  //   threads   thread id -> { id, title, project, projectTitle, projectDeleted, facts }
  //   byBucket  bucket key -> [[thread id or null, cost, tokens]]
  //   sessions  [[thread id or null, provider, folder, how many]]
  function combine(answers, sessionsAnswer = answers[0]) {
    const threads = new Map();
    const byBucket = new Map();
    const idAt = (shares, index) => (index < 0 ? NO_THREAD : shares.threads[index][0]);
    const note = (shares) => {
      for (const [id, title, projectAt, facts] of shares.threads) {
        const [project, projectTitle, projectDeleted] = shares.projects[projectAt];
        const parent = facts.parent === undefined ? undefined : (idAt(shares, facts.parent) ?? undefined);
        threads.set(id, { id, title, project, projectTitle, projectDeleted, facts: { ...facts, parent } });
      }
    };
    for (const { buckets, shares } of answers) {
      note(shares);
      for (const [bucketAt, threadAt, cost, tokens] of shares.rows) {
        const key = bucketKey(buckets[bucketAt]);
        if (!byBucket.has(key)) byBucket.set(key, []);
        byBucket.get(key).push([idAt(shares, threadAt), cost, tokens]);
      }
    }
    const { shares } = sessionsAnswer;
    note(shares);
    const sessions = shares.sessions.map(([threadAt, sourceAt, count]) => [
      idAt(shares, threadAt),
      ...shares.sources[sourceAt],
      count,
    ]);
    return { threads, byBucket, sessions };
  }

  // ---------------------------------------------------------------- the page's numbers, divided
  const sum = (list, field) => list.reduce((total, item) => total + item[field], 0);
  const close = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
  function addTo(map, key, make, cost, tokens) {
    let entry = map.get(key);
    if (!entry) map.set(key, (entry = { ...make(), costUsd: 0, totalTokens: 0 }));
    entry.costUsd += cost;
    entry.totalTokens += tokens;
    return entry;
  }

  // `environments`: the page's ({ environmentId, label, summary }), `summary.t3xSplit` what readSummary
  // found: { status: "ready", split } | { status: "loading" | "unsupported" | "failed", ... }.
  // Returns null when T3's own numbers can't be told apart (never expected; the page then says so), else
  //   projects   [{ key, title, deleted, label, costUsd, totalTokens, threads, pullRequests, sessions }]
  //   unmatched  usage of no T3 thread, or null; the same fields
  //   unsplit    [{ environmentId, label, status, costUsd, totalTokens }] machines that gave no split
  //   rows       every piece: { project (key, or "machine:…" for an unsplit one), thread, period, provider, model, costUsd, totalTokens }
  function analyse({ environments, hidden, merged, hourly, countedBuckets, kindsOf, isOwnReview }) {
    const visible = environments
      .filter((e) => e.summary)
      .map((e) => ({
        environmentId: e.environmentId,
        label: e.label,
        split: e.summary.t3xSplit ?? { status: "failed" },
        summary: {
          ...e.summary,
          sources: e.summary.sources.filter((s) => !hidden.has(s.fingerprint.provider)),
          buckets: e.summary.buckets.filter((b) => !hidden.has(b.provider)),
        },
      }));
    const page = countedBuckets(visible);
    const own = [...(page?.counted ?? [])];
    const known =
      page &&
      close(sum(own, "costUsd"), merged.costUsd) &&
      close(
        own.reduce((total, b) => total + tokensOf(b.totals), 0),
        merged.totalTokens,
      );
    if (!known) return null;

    const rows = [];
    const unsplit = [];
    const threads = new Map(); // environment + thread id -> the thread
    const sessions = new Map(); // project key, or "" -> sessions
    const several = visible.length > 1;
    for (const { environmentId, label, split: state, summary } of visible) {
      const buckets = summary.buckets.filter((b) => page.counted.has(b));
      if (state.status !== "ready") {
        unsplit.push({
          environmentId,
          label: several ? label : null,
          status: state.status,
          retry: state.retry,
          costUsd: sum(buckets, "costUsd"),
          totalTokens: buckets.reduce((total, b) => total + tokensOf(b.totals), 0),
        });
        for (const bucket of buckets)
          rows.push({
            thread: null,
            project: `machine:${environmentId}`,
            period: hourly ? bucket.hourStart : bucket.day,
            provider: bucket.provider,
            model: bucket.model,
            costUsd: bucket.costUsd,
            totalTokens: tokensOf(bucket.totals),
          });
        continue;
      }
      const { split } = state;
      const kindOf = kindsOf(split.threads, isOwnReview);
      const threadOf = (id) => {
        const found = id === NO_THREAD ? null : split.threads.get(id);
        if (!found) return null;
        const key = `${environmentId}:${id}`;
        if (!threads.has(key))
          threads.set(key, {
            key,
            id,
            environmentId,
            title: found.title,
            deleted: found.facts.deleted === true,
            pullRequests: found.facts.prs ?? [],
            kind: kindOf(id),
            project: `${environmentId}:${found.project}`,
            projectTitle: found.projectTitle,
            projectDeleted: found.projectDeleted,
            label: several ? label : null,
          });
        return threads.get(key);
      };
      const folders = new Set();
      for (const bucket of buckets) {
        folders.add(JSON.stringify([bucket.provider, bucket.sourcePath ?? ""]));
        const period = hourly ? bucket.hourStart : bucket.day;
        const bucketTokens = tokensOf(bucket.totals);
        const pieces = split.byBucket.get(bucketKey(bucket)) ?? [];
        const cost = pieces.reduce((total, piece) => total + piece[1], 0);
        const tokens = pieces.reduce((total, piece) => total + piece[2], 0);
        const piece = (id, costUsd, totalTokens) =>
          rows.push({
            thread: threadOf(id),
            project: threadOf(id)?.project ?? "",
            period,
            provider: bucket.provider,
            model: bucket.model,
            costUsd,
            totalTokens,
          });
        if (cost + tokens === 0) {
          piece(NO_THREAD, bucket.costUsd, bucketTokens);
          continue;
        }
        for (const [id, pieceCost, pieceTokens] of pieces) {
          const byCost = cost > 0 ? pieceCost / cost : pieceTokens / tokens;
          const byTokens = tokens > 0 ? pieceTokens / tokens : byCost;
          piece(id, bucket.costUsd * byCost, bucketTokens * byTokens);
        }
      }
      for (const [id, provider, folder, count] of split.sessions) {
        if (!folders.has(JSON.stringify([provider, folder]))) continue;
        const key = threadOf(id)?.project ?? "";
        sessions.set(key, (sessions.get(key) ?? 0) + count);
      }
    }

    const machines = new Set(unsplit.map(({ environmentId }) => `machine:${environmentId}`));
    const groups = new Map(); // project key, or "" for no thread
    for (const row of rows) {
      const { thread } = row;
      if (machines.has(row.project)) continue;
      const group = addTo(
        groups,
        row.project,
        () => ({
          key: row.project,
          title: thread?.projectTitle || "Deleted project",
          deleted: thread?.projectDeleted === true,
          label: thread?.label ?? null,
          threadKeys: new Set(),
          urls: new Set(),
        }),
        row.costUsd,
        row.totalTokens,
      );
      if (!thread || group.threadKeys.has(thread.key)) continue;
      group.threadKeys.add(thread.key);
      for (const url of thread.pullRequests) group.urls.add(url);
    }
    const finished = [...groups.values()].map(({ threadKeys, urls, ...group }) => ({
      ...group,
      threads: threadKeys.size,
      pullRequests: urls.size,
      sessions: sessions.get(group.key) ?? 0,
    }));
    const urls = new Set();
    const threadKeys = new Set();
    for (const { thread } of rows) {
      if (!thread || threadKeys.has(thread.key)) continue;
      threadKeys.add(thread.key);
      for (const url of thread.pullRequests) urls.add(url);
    }
    return {
      projects: finished.filter((group) => group.key !== ""),
      unmatched: finished.find((group) => group.key === "") ?? null,
      unsplit,
      rows,
      threads: threadKeys.size,
      pullRequests: urls.size,
      costUsd: merged.costUsd,
      totalTokens: merged.totalTokens,
    };
  }

  // One project's kinds of work, models and threads.
  function projectOf(analysis, key) {
    const kinds = new Map();
    const models = new Map();
    const threads = new Map();
    for (const row of analysis.rows) {
      if (row.project !== key || !row.thread) continue;
      const { thread, provider, model, costUsd, totalTokens } = row;
      addTo(kinds, thread.kind, () => ({ kind: thread.kind }), costUsd, totalTokens);
      addTo(models, `${provider}:${model}`, () => ({ provider, model }), costUsd, totalTokens);
      addTo(threads, thread.key, () => ({ thread }), costUsd, totalTokens);
    }
    return { kinds, models: [...models.values()], threads: [...threads.values()] };
  }

  // T3's chart data (`daily` or `hourly`) with a series per `seriesOf(row)` (null: not in the chart).
  function chartData(rows, hourly, seriesOf) {
    const periods = new Map();
    for (const row of rows) {
      const series = seriesOf(row);
      if (series === null) continue;
      if (!periods.has(row.period)) periods.set(row.period, new Map());
      addTo(periods.get(row.period), series, () => ({}), row.costUsd, row.totalTokens);
    }
    return [...periods].map(([period, byProvider]) => ({ [hourly ? "hourStart" : "day"]: period, byProvider }));
  }

  return { signature, mark, notKept, sharesOf, combine, analyse, projectOf, chartData, tokensOf };
}
