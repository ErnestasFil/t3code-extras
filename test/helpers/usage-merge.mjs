// A small stand-in for the Usage page's merge function (the real one lives in T3 Code's minified
// chunk and is covered by test/app). Same input and output shape: summaries of all environments
// in, totals per provider, model, day and hour out.
export function fakeUsageMerge(environments) {
  const totals = () => ({ costUsd: 0, totalTokens: 0, records: 0, unpricedRecords: 0 });
  const result = { ...totals(), sessions: 0 };
  const providers = new Map();
  const models = new Map();
  const days = new Map();
  const hours = new Map();
  const addTo = (target, bucket, tokens) => {
    target.costUsd += bucket.costUsd;
    target.totalTokens += tokens;
    target.records += bucket.records;
    target.unpricedRecords += bucket.unpricedRecords ?? 0;
  };
  const addToPeriod = (index, key, bucket, tokens) => {
    const entry = index.get(key) ?? { costUsd: 0, totalTokens: 0, byProvider: new Map() };
    entry.costUsd += bucket.costUsd;
    entry.totalTokens += tokens;
    const byProvider = entry.byProvider.get(bucket.provider) ?? { costUsd: 0, totalTokens: 0 };
    entry.byProvider.set(bucket.provider, {
      costUsd: byProvider.costUsd + bucket.costUsd,
      totalTokens: byProvider.totalTokens + tokens,
    });
    index.set(key, entry);
  };
  for (const { summary } of environments) {
    if (!summary) continue;
    for (const source of summary.sources ?? []) {
      const provider = providers.get(source.fingerprint.provider) ?? {
        provider: source.fingerprint.provider,
        ...totals(),
        sessions: 0,
      };
      provider.sessions += source.distinctSessions ?? 0;
      result.sessions += source.distinctSessions ?? 0;
      providers.set(provider.provider, provider);
    }
    for (const bucket of summary.buckets ?? []) {
      const tokens = Object.values(bucket.totals).reduce((sum, n) => sum + n, 0);
      addTo(result, bucket, tokens);
      const provider = providers.get(bucket.provider) ?? { provider: bucket.provider, ...totals(), sessions: 0 };
      addTo(provider, bucket, tokens);
      providers.set(bucket.provider, provider);
      const modelKey = `${bucket.provider}:${bucket.model}`;
      const model = models.get(modelKey) ?? { provider: bucket.provider, model: bucket.model, ...totals() };
      addTo(model, bucket, tokens);
      models.set(modelKey, model);
      addToPeriod(days, bucket.day, bucket, tokens);
      if (bucket.hourStart) addToPeriod(hours, bucket.hourStart, bucket, tokens);
    }
  }
  const share = (row) => ({
    ...row,
    costShare: result.costUsd === 0 ? 0 : row.costUsd / result.costUsd,
    tokenShare: result.totalTokens === 0 ? 0 : row.totalTokens / result.totalTokens,
  });
  return {
    ...result,
    providers: [...providers.values()].filter((p) => p.records > 0 || p.sessions > 0).map(share),
    models: [...models.values()],
    daily: [...days].sort(([a], [b]) => a.localeCompare(b)).map(([day, entry]) => ({ day, ...entry })),
    hourly: [...hours].sort(([a], [b]) => a.localeCompare(b)).map(([hourStart, entry]) => ({ hourStart, ...entry })),
  };
}
