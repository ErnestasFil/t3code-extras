// Usage page additions, running inside T3 Code. Injected with Function.prototype.toString, so it must
// stay self-contained: everything from the page comes in through `getPage()` (bindings found by
// locate.mjs) and the switches through `flags`.
//
// Two features, each with its own switch in Settings:
//   usage-accounts  per-account (per provider instance) numbers: sub-rows under each provider, one
//                   chart line per account, an "Account" breakdown tab, accounts under each model
//   usage-ranges    "All time" and "Custom" (date + hour) entries in the period selector
//
// The usage summary T3 Code gets from its server already carries the source folder of every bucket
// (`buckets[].sourcePath`, `sources[].fingerprint.resolvedHomePath`). An account is one such folder,
// matched to a provider instance by its home path (Settings > Providers).
export function createUsageClient(getPage, flags) {
  const ACCOUNTS = "usage-accounts";
  const RANGES = "usage-ranges";
  const accountsOn = () => flags.isEnabled(ACCOUNTS);
  const rangesOn = () => flags.isEnabled(RANGES);
  const SEPARATOR = "\u0000"; // provider + SEPARATOR + source folder: an account key in the data
  const SERIES_SEPARATOR = "\u0001"; // provider + SERIES_SEPARATOR + instance id: a chart series key
  const UNATTRIBUTED = "unattributed"; // usage whose folder is unknown (its own row and line)
  const UNATTRIBUTED_COLOR = "#9ca3af";

  let page = null;
  const bindings = () => (page ??= getPage());

  function warn(...details) {
    try {
      console.warn("[t3code-extras usage]", ...details);
    } catch {
      // console may be unavailable; never let logging break the page
    }
  }

  // A switch as React state, so components re-render when it is flipped in Settings.
  const useFlag = (featureId) =>
    bindings().React.useSyncExternalStore(
      flags.subscribe,
      () => flags.isEnabled(featureId),
      () => flags.isEnabled(featureId),
    );

  // ---------------------------------------------------------------- error boundary
  // Every added component renders inside a boundary that falls back to the page's own UI (or
  // nothing), so a bug here can never break the Usage page.
  let Boundary = null;
  function safely(Component, props, fallback = () => null) {
    const { React, jsx } = bindings();
    Boundary ??= class extends React.Component {
      constructor(boundaryProps) {
        super(boundaryProps);
        this.state = { failed: false };
      }
      static getDerivedStateFromError() {
        return { failed: true };
      }
      componentDidCatch(error) {
        warn(error);
      }
      render() {
        return this.state.failed ? this.props.fallback() : jsx(this.props.component, this.props.props);
      }
    };
    return jsx(Boundary, { component: Component, props, fallback });
  }

  // A component that renders `Component` safely while `featureId` is on, else `fallback`.
  function whenEnabled(featureId, Component, fallback = () => null) {
    return function Switched(props) {
      return useFlag(featureId) ? safely(Component, props, fallback) : fallback();
    };
  }

  // ---------------------------------------------------------------- per-account data
  // The page merges the summaries of all environments with its own merge function. Each account is
  // merged by that same function on a copy of the input holding only that account's sources and
  // buckets, so ownership, dedupe and pricing are exactly the page's. Results are added to the
  // page's result as `providers[].accounts`, `daily[].byAccount` and `hourly[].byAccount`. They are
  // added even while the switch is off (the page ignores them), so turning it on needs no reload.
  function mergeWithAccounts(originalMerge, args) {
    pageMerge = { merge: originalMerge, rest: args.slice(1) };
    const result = originalMerge(...args);
    try {
      return addAccounts(originalMerge, args, result);
    } catch (error) {
      warn(error);
      return result;
    }
  }

  // The buckets the page counts, of those of `environments` ([{ environmentId, label, summary }]): two
  // machines can report the same folder, and the page's merge counts it once. The merge itself says
  // which, by reading a bucket's cost. For "usage by project". Null before the page has merged anything.
  let pageMerge = null;
  function countedBuckets(environments) {
    if (!pageMerge) return null;
    const counted = new Set();
    const watched = environments.map((environment) => ({
      ...environment,
      summary: {
        ...environment.summary,
        buckets: environment.summary.buckets.map((bucket) =>
          Object.defineProperty({ ...bucket }, "costUsd", {
            enumerable: true,
            get() {
              counted.add(bucket);
              return bucket.costUsd;
            },
          }),
        ),
      },
    }));
    const merged = pageMerge.merge(watched, ...pageMerge.rest);
    return { counted, costUsd: merged.costUsd, totalTokens: merged.totalTokens };
  }

  // Buckets of old servers may lack sourcePath; with exactly one source per provider it is that one.
  function bucketFolder(bucket, foldersByProvider) {
    if (typeof bucket.sourcePath === "string") return bucket.sourcePath;
    const folders = foldersByProvider.get(bucket.provider);
    return folders?.length === 1 ? folders[0] : "";
  }

  // The accounts in the summaries. Since 0.1.11 T3 Code counts sources that share a
  // physicalSourceId as one source (only the owning environment's copy counts), even when their
  // folders or hosts differ, e.g. a home folder mounted on two Macs. So folders that share a
  // physicalSourceId are one account. It is named after one of them, chosen the same way whatever
  // the order of the environments: a folder inside a home folder if there is one (only those match
  // "~/..." instance paths in Settings), else the first in sort order.
  //   accountKeys           key -> { provider, folder } for every account
  //   keyOf(provider, folder)  the account key of a folder ("" stays the unattributed account)
  //   foldersByEnvironment  environment -> provider -> its source folders (for bucketFolder)
  function findAccounts(environments) {
    const parent = new Map(); // union-find over folder and physical source nodes
    const rootOf = (node) => {
      const up = parent.get(node);
      if (up === undefined) return node;
      const root = rootOf(up);
      parent.set(node, root);
      return root;
    };
    const join = (a, b) => {
      const [rootA, rootB] = [rootOf(a), rootOf(b)];
      if (rootA !== rootB) parent.set(rootB, rootA);
    };
    const folderNode = (provider, folder) => `folder${SEPARATOR}${provider}${SEPARATOR}${folder}`;
    const folders = new Map(); // folder node -> { provider, folder }, in the order first seen
    const noteFolder = (provider, folder) => {
      const node = folderNode(provider, folder);
      if (!folders.has(node)) folders.set(node, { provider, folder });
      return node;
    };
    const foldersByEnvironment = new Map();
    for (const environment of environments) {
      const summary = environment?.summary;
      if (!summary) continue;
      const foldersByProvider = new Map();
      for (const source of summary.sources ?? []) {
        const { provider, resolvedHomePath: folder, physicalSourceId } = source.fingerprint;
        foldersByProvider.set(provider, [...(foldersByProvider.get(provider) ?? []), folder]);
        const node = noteFolder(provider, folder);
        if (physicalSourceId !== undefined) join(`source${SEPARATOR}${provider}${SEPARATOR}${physicalSourceId}`, node);
      }
      for (const bucket of summary.buckets ?? []) noteFolder(bucket.provider, bucketFolder(bucket, foldersByProvider));
      foldersByEnvironment.set(environment, foldersByProvider);
    }
    const groupFolders = new Map(); // group root -> its folders
    for (const [node, { folder }] of folders)
      groupFolders.set(rootOf(node), [...(groupFolders.get(rootOf(node)) ?? []), folder]);
    const preferred = (a, b) => (homeOf(a) === null) - (homeOf(b) === null) || (a < b ? -1 : a > b ? 1 : 0);
    const groupName = new Map([...groupFolders].map(([root, list]) => [root, [...list].sort(preferred)[0]]));
    const keyOf = (provider, folder) =>
      provider + SEPARATOR + (folder === "" ? "" : (groupName.get(rootOf(folderNode(provider, folder))) ?? folder));
    const accountKeys = new Map();
    for (const { provider, folder } of folders.values()) {
      const key = keyOf(provider, folder);
      if (!accountKeys.has(key))
        accountKeys.set(key, { provider, folder: key.slice(provider.length + SEPARATOR.length) });
    }
    return { accountKeys, keyOf, foldersByEnvironment };
  }

  function addAccounts(originalMerge, [environments, ...rest], merged) {
    if (!Array.isArray(environments) || environments.length === 0 || !merged?.providers?.length) return merged;

    const { accountKeys, keyOf, foldersByEnvironment } = findAccounts(environments);
    // T3 Code decides which environment owns a source by object identity (0.1.11+): a source object
    // shared by two environments must stay one object in every per-account input, so each source
    // gets exactly one copy for the unattributed account.
    const unattributedCopies = new WeakMap();
    const unattributedCopy = (source) => {
      if (!unattributedCopies.has(source)) unattributedCopies.set(source, { ...source, distinctSessions: 0 });
      return unattributedCopies.get(source);
    };

    const withShares = (values) => ({
      ...values,
      costShare: merged.costUsd === 0 ? 0 : values.costUsd / merged.costUsd,
      tokenShare: merged.totalTokens === 0 ? 0 : values.totalTokens / merged.totalTokens,
    });
    const accounts = new Map();
    const byDay = new Map();
    const byHour = new Map();
    const addToPeriod = (index, period, key, values) => {
      if (!index.has(period)) index.set(period, new Map());
      const totals = index.get(period).get(key) ?? { costUsd: 0, totalTokens: 0 };
      index
        .get(period)
        .set(key, { costUsd: totals.costUsd + values.costUsd, totalTokens: totals.totalTokens + values.totalTokens });
    };

    for (const [key, { provider, folder }] of accountKeys) {
      const onlyThisAccount = environments.map((environment) => {
        const summary = environment?.summary;
        if (!summary) return environment;
        const foldersByProvider = foldersByEnvironment.get(environment);
        // The "" account collects buckets without a usable folder. It keeps every source of the
        // provider (the page needs them for ownership) but no sessions: those belong to real accounts.
        const sources = (summary.sources ?? [])
          .filter(
            (s) =>
              s.fingerprint.provider === provider &&
              (folder === "" || keyOf(provider, s.fingerprint.resolvedHomePath) === key),
          )
          .map((s) => (folder === "" ? unattributedCopy(s) : s));
        const buckets = (summary.buckets ?? []).filter(
          (b) => b.provider === provider && keyOf(provider, bucketFolder(b, foldersByProvider)) === key,
        );
        return { ...environment, summary: { ...summary, sources, buckets } };
      });
      const single = originalMerge(onlyThisAccount, ...rest);
      const row = single.providers?.find((p) => p.provider === provider);
      if (!row || (row.records === 0 && row.sessions === 0)) continue;
      const models = (single.models ?? [])
        .filter((m) => m.provider === provider)
        .map((m) =>
          withShares({
            model: m.model,
            costUsd: m.costUsd,
            totalTokens: m.totalTokens,
            records: m.records,
            unpricedRecords: m.unpricedRecords ?? 0,
          }),
        );
      const { costUsd, totalTokens, records, sessions } = row;
      accounts.set(key, withShares({ provider, sourcePath: folder, costUsd, totalTokens, records, sessions, models }));
      for (const day of single.daily ?? []) {
        const values = day.byProvider?.get(provider);
        if (values) addToPeriod(byDay, day.day, key, values);
      }
      for (const hour of single.hourly ?? []) {
        const values = hour.byProvider?.get(provider);
        if (values) addToPeriod(byHour, hour.hourStart, key, values);
      }
    }

    // Account totals must add up to the provider rows exactly; any difference goes to "".
    for (const providerRow of merged.providers) {
      const own = [...accounts.values()].filter((a) => a.provider === providerRow.provider);
      const costGap = providerRow.costUsd - own.reduce((sum, a) => sum + a.costUsd, 0);
      const tokenGap = providerRow.totalTokens - own.reduce((sum, a) => sum + a.totalTokens, 0);
      const noticeable = (gap, total) => Math.abs(gap) > 1e-6 * Math.max(1, total);
      if (noticeable(costGap, providerRow.costUsd) || noticeable(tokenGap, providerRow.totalTokens)) {
        warn(
          `account totals differ for ${providerRow.provider} by $${costGap} / ${tokenGap} tokens; shown as unattributed`,
        );
        const key = providerRow.provider + SEPARATOR;
        const empty = {
          provider: providerRow.provider,
          sourcePath: "",
          costUsd: 0,
          totalTokens: 0,
          records: 0,
          sessions: 0,
          models: [],
        };
        const current = accounts.get(key) ?? empty;
        accounts.set(
          key,
          withShares({ ...current, costUsd: current.costUsd + costGap, totalTokens: current.totalTokens + tokenGap }),
        );
      }
    }

    const list = [...accounts.values()];
    return {
      ...merged,
      providers: merged.providers.map((p) => ({ ...p, accounts: list.filter((a) => a.provider === p.provider) })),
      daily: (merged.daily ?? []).map((d) => ({ ...d, byAccount: byDay.get(d.day) ?? new Map() })),
      hourly: (merged.hourly ?? []).map((h) => ({ ...h, byAccount: byHour.get(h.hourStart) ?? new Map() })),
    };
  }

  // ---------------------------------------------------------------- providers, instances, formatting
  function hueOf(text) {
    let hash = 0;
    for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
    return Math.abs(hash) % 360;
  }

  // The page's provider table ({ label, color, driverKind } per provider), with a fallback for
  // providers it doesn't know.
  function providerMeta(provider) {
    const table = bindings().providerTable;
    const known = table && typeof table === "object" ? table[provider] : undefined;
    if (known) return known;
    const label = String(provider).replace(/^./, (c) => c.toUpperCase());
    return { label, color: `oklch(0.72 0.14 ${hueOf(String(provider))})`, driverKind: provider };
  }

  // The page reads `providerTable[key]` for chart series. Account series keys are added to this map,
  // so the same lookup also gives their label and color (see chartProps).
  // `extraSeries`: lines another feature (usage by project) draws with the page's chart, with or
  // without the accounts.
  const accountSeries = new Map();
  const extraSeries = new Map();
  function seriesMeta(key) {
    if (extraSeries.has(key)) return extraSeries.get(key);
    if (!accountsOn()) return bindings().providerTable?.[key];
    return accountSeries.get(key) ?? providerMeta(key);
  }

  function format(kind, value) {
    const pageFormatter = bindings().format[kind];
    if (typeof pageFormatter === "function") return pageFormatter(value);
    if (kind === "cost") return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value);
    if (kind === "tokens")
      return new Intl.NumberFormat("en-US", { notation: "compact", maximumSignificantDigits: 3 }).format(value);
    if (kind === "percent") return value > 0 && value < 0.001 ? "<0.1%" : `${(value * 100).toFixed(1)}%`;
    return new Intl.NumberFormat("en-US").format(value);
  }

  const selectProviderInstances = (settings) => settings?.providerInstances;
  function useProviderInstances() {
    const useSettings = bindings().useSettings;
    return typeof useSettings === "function" ? (useSettings(selectProviderInstances) ?? {}) : {};
  }

  function trimSlashes(folder) {
    let out = String(folder ?? "").trim();
    while (out.length > 1 && out.endsWith("/")) out = out.slice(0, -1);
    return out;
  }

  // Home directory of a path like /Users/me/..., used to expand "~" in instance home paths.
  function homeOf(folder) {
    const match = /^(\/(?:Users|home)\/[^/]+|\/root|\/var\/root)(?=\/|$)/.exec(folder);
    return match ? match[1] : null;
  }

  function expandHome(homePath, folder) {
    let out = String(homePath ?? "").trim();
    if (out === "~" || out.startsWith("~/")) {
      const home = homeOf(folder);
      if (home === null) return null;
      out = home + out.slice(1);
    }
    return out.startsWith("/") ? trimSlashes(out) : null;
  }

  // The instance whose home path contains `folder` (longest match), or the default instance: the
  // provider's standard folder is not configured in Settings.
  function instanceForFolder(folder, instances, defaultInstance) {
    const normalized = trimSlashes(folder);
    let best = defaultInstance;
    let bestLength = -1;
    for (const instance of instances) {
      if (!instance.homePath) continue;
      const home = expandHome(instance.homePath, normalized);
      if (home === null) continue;
      const inside = normalized === home || normalized.startsWith(home === "/" ? home : `${home}/`);
      if (inside && home.length > bestLength) {
        best = instance;
        bestLength = home.length;
      }
    }
    return best;
  }

  // Provider instances of one provider from Settings: { meta, instances, defaultInstance }.
  // Colors are unique within a provider (instance accent color, else a generated one).
  function instancesOf(provider, settingsInstances) {
    const meta = providerMeta(provider);
    const driver = meta.driverKind;
    let instances = Object.entries(settingsInstances ?? {})
      .filter(([, value]) => value != null && value.driver === driver)
      .map(([id, value]) => ({
        id,
        homePath: typeof value.config?.homePath === "string" ? value.config.homePath : "",
        label:
          (typeof value.displayName === "string" && value.displayName.trim()) ||
          (id === driver ? meta.label : `${meta.label} (${id})`),
        color: typeof value.accentColor === "string" ? value.accentColor.trim() : "",
        enabled: value.enabled !== false,
      }));
    const defaultInstance = instances.find((i) => i.id === driver) ?? {
      id: driver,
      homePath: "",
      label: meta.label,
      color: "",
      enabled: true,
    };
    if (!instances.includes(defaultInstance)) instances = [defaultInstance, ...instances];
    instances.sort((a, b) => (a === defaultInstance ? -1 : b === defaultInstance ? 1 : a.id.localeCompare(b.id)));
    const used = new Set();
    for (const instance of instances) {
      let color = instance.color || (instance === defaultInstance ? meta.color : "");
      for (let attempt = 0; !color || used.has(color.toLowerCase()); attempt++)
        color = `oklch(0.72 0.15 ${(hueOf(instance.id) + attempt * 47) % 360})`;
      used.add(color.toLowerCase());
      instance.color = color;
    }
    return { meta, instances, defaultInstance };
  }

  // The "Unattributed" pseudo instance of a provider.
  const unattributed = (meta) => ({
    id: UNATTRIBUTED,
    homePath: "",
    label: `Unattributed ${meta.label}`,
    color: UNATTRIBUTED_COLOR,
    enabled: true,
  });

  // Who a folder belongs to: its instance, or "Unattributed" when the folder is unknown ("").
  function ownerOf(folder, found) {
    return trimSlashes(folder) === ""
      ? unattributed(found.meta)
      : instanceForFolder(folder, found.instances, found.defaultInstance);
  }

  // Folder accounts of one provider grouped by provider instance, biggest first.
  function accountsByInstance(provider, folderAccounts, settingsInstances) {
    const found = instancesOf(provider, settingsInstances);
    const rows = new Map();
    const rowFor = (instance) => {
      if (!rows.has(instance.id))
        rows.set(instance.id, {
          key: instance.id,
          provider,
          driverKind: found.meta.driverKind,
          providerLabel: found.meta.label,
          label: instance.label,
          color: instance.color,
          costUsd: 0,
          totalTokens: 0,
          records: 0,
          sessions: 0,
          costShare: 0,
          tokenShare: 0,
          models: new Map(),
        });
      return rows.get(instance.id);
    };
    for (const instance of found.instances) if (instance.enabled) rowFor(instance);
    for (const account of folderAccounts ?? []) {
      const row = rowFor(ownerOf(account.sourcePath, found));
      for (const field of ["costUsd", "totalTokens", "records", "sessions", "costShare", "tokenShare"])
        row[field] += account[field];
      for (const model of account.models ?? []) {
        const totals = row.models.get(model.model) ?? {
          model: model.model,
          costUsd: 0,
          totalTokens: 0,
          records: 0,
          unpricedRecords: 0,
          costShare: 0,
          tokenShare: 0,
        };
        for (const field of ["costUsd", "totalTokens", "records", "unpricedRecords", "costShare", "tokenShare"])
          totals[field] += model[field];
        row.models.set(model.model, totals);
      }
    }
    const biggestFirst = (a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens;
    return [...rows.values()]
      .map((row) => ({ ...row, models: [...row.models.values()].sort(biggestFirst) }))
      .sort((a, b) => biggestFirst(a, b) || a.label.localeCompare(b.label));
  }

  const sessionsText = (count) => `${format("count", count)} ${count === 1 ? "session" : "sessions"}`;
  const dot = (size, color) =>
    bindings().jsx("span", {
      "aria-hidden": true,
      className: `${size} shrink-0 rounded-full`,
      style: { backgroundColor: color },
    });

  // ---------------------------------------------------------------- provider rows: accounts below each provider
  function ProviderAccountRows({ provider, merged, metric }) {
    const { React, jsx, jsxs } = bindings();
    const settingsInstances = useProviderInstances();
    const providerRow = merged?.providers?.find((p) => p.provider === provider);
    const rows = React.useMemo(
      () => accountsByInstance(provider, providerRow?.accounts, settingsInstances),
      [provider, providerRow, settingsInstances],
    );
    if (!providerRow || rows.length < 2) return null;
    return jsx("div", {
      className: "mt-1 ml-1 flex flex-col gap-2 border-l border-border pl-3",
      "data-t3code-extras": "provider-accounts",
      children: rows.map((row) => {
        const share = metric === "cost" ? row.costShare : row.tokenShare;
        const other = metric === "cost" ? `${format("tokens", row.totalTokens)} tokens` : format("cost", row.costUsd);
        return jsxs(
          "div",
          {
            className: "flex min-w-0 flex-col gap-0.5",
            title: `${row.label} (${row.key})`,
            children: [
              jsxs("div", {
                className: "flex items-baseline justify-between gap-3 text-xs",
                children: [
                  jsxs("span", {
                    className: "flex min-w-0 items-center gap-2",
                    children: [
                      dot("size-2", row.color),
                      jsx("span", { className: "min-w-0 break-words text-foreground", children: row.label }),
                    ],
                  }),
                  jsx("span", {
                    className: "shrink-0 text-foreground tabular-nums",
                    children: metric === "cost" ? format("cost", row.costUsd) : format("tokens", row.totalTokens),
                  }),
                ],
              }),
              jsx("span", {
                className: "pl-4 text-2xs text-muted-foreground tabular-nums",
                children: `${format("percent", share)} · ${other} · ${sessionsText(row.sessions)}`,
              }),
            ],
          },
          row.key,
        );
      }),
    });
  }

  // ---------------------------------------------------------------- chart: one line per account
  // For providers with two or more instances, the provider's series is split into one series per
  // instance (key provider + SERIES_SEPARATOR + instance id); the page draws whatever series it gets.
  function chartProps(props, settingsInstances) {
    const split = new Map();
    for (const provider of props.providers ?? []) {
      const found = instancesOf(provider, settingsInstances);
      if (found.instances.filter((i) => i.enabled).length >= 2) split.set(provider, found);
    }
    if (split.size === 0) return props;

    const seriesTotals = new Map();
    const addTotal = (key, amount) => seriesTotals.set(key, (seriesTotals.get(key) ?? 0) + amount);
    const splitEntry = (entry) => {
      if (!(entry?.byAccount instanceof Map) || !(entry.byProvider instanceof Map)) return entry;
      const byProvider = new Map(entry.byProvider);
      const remainders = new Map();
      for (const [accountKey, values] of entry.byAccount) {
        const at = accountKey.indexOf(SEPARATOR);
        const provider = accountKey.slice(0, at);
        const found = split.get(provider);
        if (!found) continue;
        const owner = ownerOf(accountKey.slice(at + 1), found);
        const key = provider + SERIES_SEPARATOR + owner.id;
        const totals = byProvider.get(key) ?? { costUsd: 0, totalTokens: 0 };
        byProvider.set(key, {
          costUsd: totals.costUsd + values.costUsd,
          totalTokens: totals.totalTokens + values.totalTokens,
        });
        const remainder = remainders.get(provider) ?? {
          ...(entry.byProvider.get(provider) ?? { costUsd: 0, totalTokens: 0 }),
        };
        remainder.costUsd -= values.costUsd;
        remainder.totalTokens -= values.totalTokens;
        remainders.set(provider, remainder);
        addTotal(key, values.costUsd + values.totalTokens);
        // Always overwritten: names and colors follow changes in Settings.
        accountSeries.set(key, { label: owner.label, color: owner.color, driverKind: found.meta.driverKind });
      }
      // The provider's own series keeps only what no account explains (normally nothing).
      for (const [provider, remainder] of remainders) {
        const empty = Math.abs(remainder.costUsd) < 1e-9 && Math.abs(remainder.totalTokens) < 0.5;
        if (empty) byProvider.delete(provider);
        else {
          byProvider.set(provider, remainder);
          addTotal(provider, Math.abs(remainder.costUsd) + Math.abs(remainder.totalTokens));
        }
      }
      return { ...entry, byProvider };
    };
    const daily = (props.daily ?? []).map(splitEntry);
    const hourly = (props.hourly ?? []).map(splitEntry);
    const providers = props.providers.flatMap((provider) => {
      const found = split.get(provider);
      if (!found) return [provider];
      const owners = [...found.instances.map((i) => i.id), UNATTRIBUTED];
      const keys = owners
        .map((id) => provider + SERIES_SEPARATOR + id)
        .filter((key) => (seriesTotals.get(key) ?? 0) > 0);
      if ((seriesTotals.get(provider) ?? 0) > 0) keys.push(provider);
      return keys.length > 0 ? keys : [provider];
    });
    return { ...props, providers, daily, hourly };
  }

  function AccountChart({ originalChart, props }) {
    const { React, jsx } = bindings();
    const settingsInstances = useProviderInstances();
    const split = React.useMemo(() => chartProps(props, settingsInstances), [props, settingsInstances]);
    return jsx(originalChart, split);
  }

  // Replaces the page's chart component: it renders inside that component, so it can use hooks.
  function chart(originalChart, props) {
    const { jsx } = bindings();
    if (!useFlag(ACCOUNTS)) return jsx(originalChart, props);
    return safely(AccountChart, { originalChart, props }, () => jsx(originalChart, props));
  }

  // The chart's band helpers iterate the page's provider list; account series are appended to it.
  let seriesKeysCache = { list: null, accounts: -1, extra: -1, keys: null };
  function seriesKeys(list) {
    const accounts = accountsOn() ? accountSeries.size : 0;
    const extra = extraSeries.size;
    if (accounts + extra === 0) return list;
    const cache = seriesKeysCache;
    if (cache.list !== list || cache.accounts !== accounts || cache.extra !== extra) {
      const more = [...(accounts ? accountSeries.keys() : []), ...extraSeries.keys()];
      seriesKeysCache = { list, accounts, extra, keys: [...list, ...more.filter((key) => !list.includes(key))] };
    }
    return seriesKeysCache.keys;
  }

  // Chart tooltip rows: a swatch in the series' line color. The chart strokes each line with
  // seriesMeta(key).color, so the swatch reads the very same value for the same key.
  function TooltipSwatch({ seriesKey }) {
    const color = seriesMeta(seriesKey)?.color;
    if (!color) return null;
    return bindings().jsx("span", {
      "aria-hidden": true,
      className: "shrink-0 rounded-full",
      style: { display: "inline-block", width: 10, height: 3, backgroundColor: color },
    });
  }

  const AccountSwatch = whenEnabled(ACCOUNTS, TooltipSwatch);
  const SeriesSwatch = (props) =>
    bindings().jsx(extraSeries.has(props.seriesKey) ? TooltipSwatch : AccountSwatch, props);

  // ---------------------------------------------------------------- breakdown: "Account" tab
  // The page memoizes its tab list, so a changed switch shows here the next time the page opens.
  const accountTabOptions = () => (accountsOn() ? [{ value: "account", label: "Account" }] : []);

  function AccountTable({ merged, metric, onSelectModel }) {
    const { React, jsx, jsxs, ProviderIcon } = bindings();
    const settingsInstances = useProviderInstances();
    const valueOf = (item) => (metric === "tokens" ? item.totalTokens : item.costUsd);
    const rows = React.useMemo(
      () =>
        (merged?.providers ?? [])
          .flatMap((p) => accountsByInstance(p.provider, p.accounts, settingsInstances))
          .filter((row) => row.records > 0 || row.sessions > 0 || row.costUsd !== 0 || row.totalTokens !== 0)
          .sort((a, b) => valueOf(b) - valueOf(a) || a.label.localeCompare(b.label)),
      [merged, metric, settingsInstances],
    );
    const unpriced = (model) => model.records > 0 && model.unpricedRecords >= model.records;
    const largestModel = rows.reduce(
      (max, row) => row.models.reduce((m, model) => Math.max(m, valueOf(model)), max),
      0,
    );
    const header = (className, children) => jsx("th", { className: `py-2 font-normal ${className}`, children });
    const cell = "py-2.5 pl-6";

    const accountRow = (row, index) =>
      jsxs(
        "tr",
        {
          className: "border-b border-border/50 text-right whitespace-nowrap tabular-nums",
          children: [
            jsx("td", {
              className: "py-3 pr-3 pl-2 text-left align-top text-xs text-muted-foreground",
              children: index + 1,
            }),
            jsxs("td", {
              className: "py-3 text-left whitespace-normal",
              children: [
                jsxs("div", {
                  className: "flex items-center gap-2 font-medium text-foreground",
                  children: [
                    dot("size-2.5", row.color),
                    ProviderIcon
                      ? jsx(ProviderIcon, {
                          driverKind: row.driverKind,
                          displayName: row.providerLabel,
                          iconClassName: "size-3.5",
                        })
                      : null,
                    row.label,
                  ],
                }),
                jsx("div", {
                  className: "mt-0.5 pl-[2.375rem] text-xs text-muted-foreground",
                  children: `${row.providerLabel} · ${sessionsText(row.sessions)} · ${row.models.length} ${row.models.length === 1 ? "model" : "models"}`,
                }),
              ],
            }),
            jsx("td", {
              className: "py-3 pl-6 align-top font-medium text-foreground",
              children: format("cost", row.costUsd),
            }),
            jsx("td", {
              className: "hidden py-3 pl-6 align-top text-foreground sm:table-cell",
              children: format("percent", metric === "tokens" ? row.tokenShare : row.costShare),
            }),
            jsx("td", {
              className: "py-3 pr-2 pl-6 align-top text-foreground",
              children: format("tokens", row.totalTokens),
            }),
          ],
        },
        `account:${row.provider}:${row.key}`,
      );

    const modelRow = (row, model) => {
      const value = valueOf(model);
      const share = metric === "tokens" ? model.tokenShare : unpriced(model) ? null : model.costShare;
      return jsxs(
        "tr",
        {
          className:
            "relative border-b border-border/50 text-right whitespace-nowrap text-muted-foreground tabular-nums transition-colors hover:bg-muted/50 has-focus-visible:bg-muted/50",
          children: [
            jsx("td", {}),
            jsxs("td", {
              className: "py-2 pl-[2.375rem] text-left whitespace-normal",
              children: [
                jsx("button", {
                  type: "button",
                  // Same as the Model tab: opens the model's details.
                  onClick: () => typeof onSelectModel === "function" && onSelectModel(`${row.provider}:${model.model}`),
                  className: "text-left text-foreground outline-none after:absolute after:inset-0",
                  children: model.model,
                }),
                value > 0 && largestModel > 0
                  ? jsx("div", {
                      "aria-hidden": true,
                      className: "mt-1.5 h-0.5 max-w-48",
                      children: jsx("div", {
                        className: "h-full rounded-full",
                        style: { width: `max(0.5rem, ${(value / largestModel) * 100}%)`, backgroundColor: row.color },
                      }),
                    })
                  : null,
              ],
            }),
            jsx("td", {
              className: `${cell} text-foreground`,
              children: unpriced(model)
                ? jsx("span", { className: "text-muted-foreground", children: "Unpriced" })
                : format("cost", model.costUsd),
            }),
            jsx("td", {
              className: `hidden ${cell} sm:table-cell`,
              children: share === null ? "" : format("percent", share),
            }),
            jsx("td", { className: `${cell} pr-2`, children: format("tokens", model.totalTokens) }),
          ],
        },
        `model:${row.provider}:${row.key}:${model.model}`,
      );
    };

    return jsxs("table", {
      className: "w-full text-sm",
      "data-t3code-extras": "account-breakdown",
      children: [
        jsx("thead", {
          children: jsxs("tr", {
            className: "border-b border-border text-right text-xs text-muted-foreground",
            children: [
              header("pr-3 pl-2 text-left", "#"),
              header("w-full text-left", "Account / model"),
              header("pl-6", "Cost"),
              header("hidden pl-6 sm:table-cell", "Share"),
              header("pr-2 pl-6", "Tokens"),
            ],
          }),
        }),
        jsx("tbody", {
          children:
            rows.length === 0
              ? jsx("tr", {
                  children: jsx("td", {
                    colSpan: 5,
                    className: "py-6 text-center text-muted-foreground",
                    children: "No activity in this window.",
                  }),
                })
              : rows.flatMap((row, index) => [
                  accountRow(row, index),
                  ...row.models.map((model) => modelRow(row, model)),
                ]),
        }),
      ],
    });
  }

  // ---------------------------------------------------------------- breakdown: accounts under each model
  function ModelAccounts({ modelRow, merged, metric }) {
    const { React, jsx, jsxs } = bindings();
    const settingsInstances = useProviderInstances();
    const providerRow = merged?.providers?.find((p) => p.provider === modelRow?.provider);
    const rows = React.useMemo(
      () => (modelRow ? accountsByInstance(modelRow.provider, providerRow?.accounts, settingsInstances) : []),
      [modelRow?.provider, providerRow, settingsInstances],
    );
    if (!modelRow || rows.length < 2) return null;
    const byTokens = metric === "tokens";
    const parts = rows
      .map((row) => ({ row, model: row.models.find((m) => m.model === modelRow.model) }))
      .filter(({ model }) => model && (model.records > 0 || model.costUsd > 0 || model.totalTokens > 0))
      .sort((a, b) => (byTokens ? b.model.totalTokens - a.model.totalTokens : b.model.costUsd - a.model.costUsd));
    if (parts.length === 0) return null;
    const total = parts.reduce((sum, { model }) => sum + (byTokens ? model.totalTokens : model.costUsd), 0);
    return jsx("div", {
      className: "mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-muted-foreground tabular-nums",
      "data-t3code-extras": "model-accounts",
      children: parts.map(({ row, model }) => {
        const value = byTokens ? model.totalTokens : model.costUsd;
        const share = parts.length > 1 && total > 0 ? ` (${format("percent", value / total)})` : "";
        return jsxs(
          "span",
          {
            className: "inline-flex items-center gap-1.5",
            title: `${row.label}: ${format("cost", model.costUsd)} · ${format("tokens", model.totalTokens)} tokens`,
            children: [
              dot("size-1.5", row.color),
              jsx("span", { className: "text-foreground", children: row.label }),
              `${format(byTokens ? "tokens" : "cost", value)}${share}`,
            ],
          },
          row.key,
        );
      }),
    });
  }

  // ---------------------------------------------------------------- time ranges: "All time" and "Custom"
  // The page fetches one usage summary per environment for a window
  // { sinceDay, untilDay, timeZone, resolution, sinceTime?, untilTime? }. Its server accepts any day
  // range, but hourly resolution only up to 24 hours. So:
  //   custom <= 24h  a normal hourly window (one request)
  //   custom > 24h   a day window that also carries sinceTime/untilTime. It is fetched as hourly
  //                  requests for the partial first and last days plus one daily request for the
  //                  full days between, then joined into one summary (exact totals, daily chart).
  //                  Sessions come from one more daily request over all the range's days, so a
  //                  session spanning several parts is counted once
  //   all time       a day window marked with sinceTime = ALL_TIME, fetched from 2000-01-01; the
  //                  label shows the oldest day that has data
  const ALL_TIME = "t3code-extras:all-time";
  const ALL_TIME_SINCE = "2000-01-01";
  const DAY = 864e5;
  const HOUR = 36e5;
  const RANGE_STORAGE_KEY = "t3code-extras:usage-range:v1";

  // Selected range ({kind:"all"} | {kind:"custom", from, to} | null), oldest day with data,
  // whether the picker is open, and `seq`, bumped on every change that alters the period entries.
  let rangeState = null;
  const rangeListeners = new Set();
  const isValidRange = (range) =>
    !!range &&
    (range.kind === "all" ||
      (range.kind === "custom" && Number.isFinite(range.from) && Number.isFinite(range.to) && range.to > range.from));

  function getRangeState() {
    if (rangeState === null) {
      let saved = null;
      try {
        saved = JSON.parse(globalThis.localStorage?.getItem(RANGE_STORAGE_KEY) ?? "null");
      } catch {
        // unreadable: start without a range
      }
      rangeState = {
        range: isValidRange(saved?.range) ? saved.range : null,
        oldestDay: typeof saved?.oldestDay === "string" ? saved.oldestDay : null,
        pickerOpen: false,
        seq: 1,
      };
    }
    return rangeState;
  }

  function setRangeState(changes) {
    const previous = getRangeState();
    const next = { ...previous, ...changes };
    if ("range" in changes || ("oldestDay" in changes && changes.oldestDay !== previous.oldestDay))
      next.seq = previous.seq + 1;
    rangeState = next;
    try {
      globalThis.localStorage?.setItem(
        RANGE_STORAGE_KEY,
        JSON.stringify({ range: next.range, oldestDay: next.oldestDay }),
      );
    } catch {
      // storage unavailable: the range still applies until the app reloads
    }
    for (const listener of [...rangeListeners]) listener();
  }

  function subscribeRange(listener) {
    rangeListeners.add(listener);
    return () => rangeListeners.delete(listener);
  }

  const useRangeState = () => bindings().React.useSyncExternalStore(subscribeRange, getRangeState, getRangeState);

  // The page's periods are positive day counts. Ours use negative codes that change with `seq`, so
  // memoized UI built from the page's period value re-renders when our labels change.
  const ALL_TIME_CODE_OFFSET = 1;
  const CUSTOM_CODE_OFFSET = 2;
  const periodCode = (state, kind) => -(state.seq * 2 + (kind === "all" ? ALL_TIME_CODE_OFFSET : CUSTOM_CODE_OFFSET));
  const isOurCode = (days) => typeof days === "number" && days < 0 && Number.isInteger(days);
  const isAllTimeCode = (code) => -code % 2 === ALL_TIME_CODE_OFFSET;

  // ---- time helpers, in this machine's IANA time zone (like the page's own windows)
  const formatterCache = new Map();
  function dateFormatter(timeZone, options) {
    const key = JSON.stringify([timeZone, options]);
    if (!formatterCache.has(key)) {
      if (formatterCache.size > 32) formatterCache.clear();
      formatterCache.set(key, new Intl.DateTimeFormat("en-CA", { timeZone, ...options }));
    }
    return formatterCache.get(key);
  }

  function localTimeZone() {
    try {
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      new Intl.DateTimeFormat("en-CA", { timeZone }); // throws for zones this runtime doesn't know
      return timeZone;
    } catch {
      return "UTC";
    }
  }

  const dayOf = (ms, timeZone) =>
    dateFormatter(timeZone, { year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);

  function addDays(day, count) {
    const [year, month, date] = day.split("-").map(Number);
    return new Date(Date.UTC(year, month - 1, date + count)).toISOString().slice(0, 10);
  }

  function utcOffset(ms, timeZone) {
    const parts = {};
    const options = {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    };
    for (const part of dateFormatter(timeZone, options).formatToParts(ms)) parts[part.type] = part.value;
    return (
      Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second) -
      Math.floor(ms / 1e3) * 1e3
    );
  }

  // First instant of a local day (handles DST changes and zones with 30/45-minute offsets).
  function midnight(day, timeZone) {
    const [year, month, date] = day.split("-").map(Number);
    const base = Date.UTC(year, month - 1, date);
    let time = base;
    for (let i = 0; i < 4; i++) {
      const next = base - utcOffset(time, timeZone);
      if (next === time) break;
      time = next;
    }
    while (dayOf(time, timeZone) < day) time += HOUR;
    while (dayOf(time - HOUR, timeZone) === day) time -= HOUR;
    return time;
  }

  const toIso = (ms) => new Date(ms).toISOString();
  function startOfHour(ms) {
    const date = new Date(ms);
    date.setMinutes(0, 0, 0);
    return date.getTime();
  }

  // ---- windows and the server requests behind them
  function rangeWindow(range, oldestDay, now = Date.now(), timeZone = localTimeZone()) {
    const today = dayOf(now, timeZone);
    if (range.kind === "all") {
      const sinceDay = oldestDay && oldestDay <= today ? oldestDay : addDays(today, -29);
      return { sinceDay, untilDay: today, timeZone, resolution: "day", sinceTime: ALL_TIME };
    }
    const times = { sinceTime: toIso(range.from), untilTime: toIso(range.to) };
    if (range.to - range.from <= DAY)
      return {
        sinceDay: dayOf(range.from, timeZone),
        untilDay: dayOf(range.to, timeZone),
        timeZone,
        resolution: "hour",
        ...times,
      };
    return {
      sinceDay: dayOf(range.from, timeZone),
      untilDay: dayOf(range.to - 1, timeZone),
      timeZone,
      resolution: "day",
      ...times,
    };
  }

  const isJoinedWindow = (input) => !!input && input.resolution === "day" && typeof input.sinceTime === "string";

  const dayRequest = ({ timeZone, modelFilter }, sinceDay, untilDay) => ({
    sinceDay,
    untilDay,
    timeZone,
    resolution: "day",
    ...(modelFilter === undefined ? {} : { modelFilter }),
  });

  // Server requests for a window's numbers, with keys in the order the page itself uses.
  function requestsFor(input) {
    if (!isJoinedWindow(input)) return [input];
    const { sinceDay, untilDay, timeZone, sinceTime, untilTime, modelFilter } = input;
    if (sinceTime === ALL_TIME) return [dayRequest(input, ALL_TIME_SINCE, untilDay)];
    const from = Date.parse(sinceTime);
    const to = Date.parse(untilTime);
    if (!(to > from)) return [dayRequest(input, sinceDay, untilDay)];

    const requests = [];
    const hourlyRequests = (start, end) => {
      for (let time = start; time < end; time += DAY) {
        const until = Math.min(end, time + DAY);
        const filter = modelFilter === undefined ? {} : { modelFilter };
        requests.push({
          sinceDay: dayOf(time, timeZone),
          untilDay: dayOf(until, timeZone),
          timeZone,
          resolution: "hour",
          sinceTime: toIso(time),
          untilTime: toIso(until),
          ...filter,
        });
      }
    };
    const firstDay = dayOf(from, timeZone);
    const firstDayEnd = Math.min(
      to,
      midnight(firstDay, timeZone) === from ? from : midnight(addDays(firstDay, 1), timeZone),
    );
    const lastDayStart = Math.max(firstDayEnd, midnight(dayOf(to, timeZone), timeZone));
    hourlyRequests(from, firstDayEnd);
    if (lastDayStart > firstDayEnd)
      requests.push(dayRequest(input, dayOf(firstDayEnd, timeZone), dayOf(lastDayStart - 1, timeZone)));
    hourlyRequests(lastDayStart, to);
    return requests;
  }

  // The request whose sources give the joined window's session counts: all of its days at once.
  const sessionsRequestFor = (input) => dayRequest(input, input.sinceDay, input.untilDay);

  // Every request a joined custom window needs (numbers, then sessions), without duplicates.
  function allRequestsFor(input) {
    const requests = requestsFor(input);
    if (!isJoinedWindow(input) || input.sinceTime === ALL_TIME) return requests;
    const sessions = sessionsRequestFor(input);
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    return requests.some((r) => same(r, sessions)) ? requests : [...requests, sessions];
  }

  const sourceKey = ({ hostId, provider, resolvedHomePath, volumeId }) =>
    JSON.stringify([hostId, provider, resolvedHomePath, volumeId]);

  // Joins the summaries of a joined window. The page's merge sums every bucket of an environment,
  // so concatenated buckets give exact totals. Buckets keep their hourStart: the merge tells
  // buckets apart by [day, hourStart, provider, model] when it fills gaps from a partial source.
  // Session counts come from `sessions` (a summary over the window's days) when given: summing the
  // parts would count a session active in several of them several times.
  function joinSummaries(summaries, input, sessions = null) {
    const statusRank = { missing: 0, ok: 1, partial: 2, failed: 3 };
    const sessionCounts = new Map(
      (sessions?.sources ?? []).map((s) => [sourceKey(s.fingerprint), s.distinctSessions ?? 0]),
    );
    const sources = new Map();
    for (const summary of summaries)
      for (const source of summary.sources ?? []) {
        const key = sourceKey(source.fingerprint);
        const joined = sources.get(key);
        if (!joined) {
          sources.set(key, { ...source });
          continue;
        }
        joined.distinctSessions = (joined.distinctSessions ?? 0) + (source.distinctSessions ?? 0);
        if ((statusRank[source.status] ?? 1) > (statusRank[joined.status] ?? 1)) joined.status = source.status;
        for (const field of ["scannedFiles", "skippedFiles", "malformedRecords"])
          if (typeof source[field] === "number") joined[field] = Math.max(joined[field] ?? 0, source[field]);
        joined.message ??= source.message;
        if (source.refreshing) joined.refreshing = source.refreshing;
      }
    if (sessions)
      for (const [key, source] of sources) source.distinctSessions = sessionCounts.get(key) ?? source.distinctSessions;
    return {
      ...summaries[0],
      readAt: summaries.map((s) => s.readAt).sort()[0],
      sinceDay: input?.sinceDay ?? summaries[0].sinceDay,
      untilDay: input?.untilDay ?? summaries.at(-1).untilDay,
      buckets: summaries.flatMap((s) => s.buckets),
      sources: [...sources.values()],
      scanDurationMs: summaries.reduce((sum, s) => sum + (s.scanDurationMs ?? 0), 0),
    };
  }

  const oldestDayByEnvironment = new Map();
  function noteOldestDay(environmentId, summary) {
    let oldest = null;
    for (const bucket of summary?.buckets ?? []) if (oldest === null || bucket.day < oldest) oldest = bucket.day;
    oldestDayByEnvironment.set(environmentId, oldest);
    const overall = [...oldestDayByEnvironment.values()].filter(Boolean).sort()[0] ?? null;
    // Not during the page's render: update after it.
    if (overall !== null && overall !== getRangeState().oldestDay)
      setTimeout(() => overall !== getRangeState().oldestDay && setRangeState({ oldestDay: overall }), 0);
  }

  // The last complete joined result of each environment's current window, shown when a later
  // refresh fails part-way. A failed result carries `previousSuccess` (an Effect Option), which the
  // page shows instead of the failure; a part's own previous success would be just that part's
  // numbers, so it is replaced: by the last joined result of the same window, else by "nothing".
  const lastJoined = new Map(); // environmentId -> { key, result }
  function failureWithoutPartialData(failed, results, environmentId, key) {
    const previous = failed.previousSuccess;
    if (previous?._tag !== "Some") return failed;
    const remembered = lastJoined.get(environmentId);
    const realNone = results.map((r) => r.previousSuccess).find((option) => option?._tag === "None");
    // Options are told apart by their _tag; a None of our own is used only when no real one is at
    // hand. It keeps Some's prototype (so its internal _op/equality say Some), which is fine for the
    // page: it only reads results through Option helpers that check _tag.
    const previousSuccess =
      remembered?.key === key
        ? Object.assign(Object.create(Object.getPrototypeOf(previous)), previous, { value: remembered.result })
        : (realNone ?? Object.assign(Object.create(Object.getPrototypeOf(previous)), { _tag: "None" }));
    return Object.assign(Object.create(Object.getPrototypeOf(failed)), failed, { previousSuccess });
  }

  // Replaces the page's `get(server.usageSummary(request))` in its window atom: one summary per
  // environment, joined from several requests when the window needs it.
  function readSummary(get, server, request) {
    const input = request?.input;
    if (!rangesOn() || !isJoinedWindow(input)) return get(server.usageSummary(request));
    try {
      const read = (part) => get(server.usageSummary({ ...request, input: part }));
      if (input.sinceTime === ALL_TIME) {
        const result = read(requestsFor(input)[0]);
        if (result?._tag === "Success") noteOldestDay(request.environmentId, result.value);
        return result;
      }
      const key = JSON.stringify([request.environmentId, input]);
      const results = requestsFor(input).map(read);
      const sessions = read(sessionsRequestFor(input));
      const failed = [...results, sessions].find((r) => r?._tag !== "Success");
      if (failed)
        return failed._tag === "Failure"
          ? failureWithoutPartialData(failed, [...results, sessions], request.environmentId, key)
          : failed;
      const value = joinSummaries(
        results.map((r) => r.value),
        input,
        sessions.value,
      );
      const joined = Object.assign(Object.create(Object.getPrototypeOf(results[0])), results[0], {
        value,
        waiting: results.some((r) => r.waiting) || sessions.waiting,
      });
      lastJoined.set(request.environmentId, { key, result: joined });
      return joined;
    } catch (error) {
      warn("range read failed", error);
      const { sinceTime, untilTime, ...plain } = input;
      return get(server.usageSummary({ ...request, input: plain }));
    }
  }

  // Replaces the page's refresh: with a range active, refresh that range's requests (the page's own
  // refresh would rebuild a preset window from its day count).
  function refresh(originalRefresh, options) {
    const state = getRangeState();
    const input = rangesOn() && state.range ? rangeWindow(state.range, state.oldestDay) : options?.input;
    if (!isJoinedWindow(input) && input === options?.input) return originalRefresh(options);
    return Promise.all(allRequestsFor(input).map((part) => originalRefresh({ ...options, input: part }))).then(
      () => undefined,
    );
  }

  // Replaces the page's `{ days, window } = pageState`: our window while a range is active.
  // While one is active, the page's refresh button rebuilds a "preset" window from our (negative)
  // code and stores it in the page state; that state is never handed back to the page. The last
  // real preset is used instead.
  let lastPresetState = null;
  function useUsageWindow(pageState) {
    const state = useRangeState();
    const enabled = useFlag(RANGES);
    const today = dayOf(Date.now(), localTimeZone());
    if (pageState && !isOurCode(pageState.days)) lastPresetState = pageState;
    const preset = isOurCode(pageState?.days) ? (lastPresetState ?? pageState) : pageState;
    return bindings().React.useMemo(
      () =>
        enabled && state.range
          ? { days: periodCode(state, state.range.kind), window: rangeWindow(state.range, state.oldestDay) }
          : preset,
      [preset, enabled, state.range, state.oldestDay, state.seq, today],
    );
  }

  // ---- period selector entries
  function rangeLabel(range) {
    const describe = (ms) => {
      const date = new Date(ms);
      const month = date.toLocaleString("en-US", { month: "short" });
      const year = date.getFullYear() !== new Date().getFullYear() ? ` ${date.getFullYear()}` : "";
      return `${month} ${date.getDate()}${year}, ${String(date.getHours()).padStart(2, "0")}:00`;
    };
    return `${describe(range.from)} → ${describe(range.to)}`;
  }

  function shortDay(day) {
    const [year, month, date] = day.split("-").map(Number);
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return `${months[month - 1]} ${date}${year !== new Date().getFullYear() ? ` ${year}` : ""}`;
  }

  // Replaces the page's period list where it renders it: the page's presets plus our two entries.
  // The page memoizes the list, so a changed switch shows here the next time the page opens.
  let periodsCache = { list: null, seq: -1, periods: null };
  function periods(list) {
    if (!rangesOn()) return list;
    const state = getRangeState();
    if (periodsCache.list === list && periodsCache.seq === state.seq) return periodsCache.periods;
    const custom = state.range?.kind === "custom" ? state.range : null;
    const allTimeLabel =
      state.range?.kind === "all" && state.oldestDay ? `All time (since ${shortDay(state.oldestDay)})` : "All time";
    const result = [
      ...list,
      { days: periodCode(state, "all"), label: allTimeLabel, command: "usage.period.t3code-extras-all-time" },
      {
        days: periodCode(state, "custom"),
        label: custom ? rangeLabel(custom) : "Custom…",
        command: "usage.period.t3code-extras-custom",
      },
    ];
    periodsCache = { list, seq: state.seq, periods: result };
    return result;
  }

  // Replaces the page's "is this a known period?" check, which runs when a period is picked.
  // Our codes switch the range here and return false so the page keeps its own state as is.
  function isPeriod(originalIsPeriod, days) {
    if (rangesOn() && isOurCode(days)) {
      if (isAllTimeCode(days)) setRangeState({ range: { kind: "all" }, pickerOpen: false });
      else setRangeState({ pickerOpen: true });
      return false;
    }
    const known = originalIsPeriod(days);
    if (known && getRangeState().range !== null) setRangeState({ range: null });
    return known;
  }

  // The segmented control deselects an entry clicked twice (empty value). Clicking the selected
  // "Custom" entry again reopens the picker instead.
  function onPeriodChange(originalOnChange) {
    return (value, ...rest) => {
      if (rangesOn() && Array.isArray(value) && value.length === 0 && getRangeState().range?.kind === "custom")
        return setRangeState({ pickerOpen: true });
      return originalOnChange(value, ...rest);
    };
  }

  // ---- custom range picker (date + hour, local time)
  function localParts(ms) {
    const date = new Date(ms);
    const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    return { date: day, hour: date.getHours() };
  }

  function fromLocalParts(date, hour) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date ?? "");
    return match ? new Date(+match[1], +match[2] - 1, +match[3], +hour, 0, 0, 0).getTime() : NaN;
  }

  // Picker fields: the current custom range, or the last 48 hours.
  function initialPickerValues(state, now = Date.now()) {
    const nextHour = startOfHour(now) + HOUR;
    const range = state.range?.kind === "custom" ? state.range : { from: nextHour - 2 * DAY, to: nextHour };
    const from = localParts(range.from);
    const to = localParts(range.to);
    return { fromDate: from.date, fromHour: from.hour, toDate: to.date, toHour: to.hour };
  }

  function checkPickerValues(values, now = Date.now()) {
    const latest = startOfHour(now) + HOUR;
    const from = fromLocalParts(values.fromDate, values.fromHour);
    let to = fromLocalParts(values.toDate, values.toHour);
    if (!Number.isFinite(from) || !Number.isFinite(to)) return { error: "Pick a date for both ends." };
    to = Math.min(to, latest);
    if (from >= latest) return { error: "The start is in the future." };
    if (to <= from) return { error: "The end must be after the start." };
    return { from, to, hourly: to - from <= DAY };
  }

  function RangePicker() {
    const { React, jsx, jsxs } = bindings();
    const state = useRangeState();
    const [values, setValues] = React.useState(() => initialPickerValues(state));
    React.useEffect(() => {
      if (!state.pickerOpen) return undefined;
      setValues(initialPickerValues(getRangeState()));
      const onKeyDown = (event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        setRangeState({ pickerOpen: false });
      };
      globalThis.window?.addEventListener("keydown", onKeyDown, true);
      return () => globalThis.window?.removeEventListener("keydown", onKeyDown, true);
    }, [state.pickerOpen]);
    if (!state.pickerOpen) return null;

    const check = checkPickerValues(values);
    const close = () => setRangeState({ pickerOpen: false });
    const applyRange = () =>
      check.error === undefined &&
      setRangeState({ range: { kind: "custom", from: check.from, to: check.to }, pickerOpen: false });
    const field = {
      className: "rounded-md border border-border bg-transparent px-2 py-1 text-sm text-foreground",
      style: { colorScheme: "dark light" },
    };
    const hours = Array.from({ length: 24 }, (_, hour) =>
      jsx("option", { value: hour, children: `${String(hour).padStart(2, "0")}:00` }, hour),
    );
    const endpoint = (label, dateKey, hourKey) =>
      jsxs("label", {
        className: "flex items-center justify-between gap-3",
        children: [
          jsx("span", { className: "text-muted-foreground", children: label }),
          jsxs("span", {
            className: "flex items-center gap-2",
            children: [
              jsx("input", {
                ...field,
                type: "date",
                value: values[dateKey],
                onChange: (e) => setValues({ ...values, [dateKey]: e.target.value }),
              }),
              jsx("select", {
                ...field,
                value: values[hourKey],
                onChange: (e) => setValues({ ...values, [hourKey]: Number(e.target.value) }),
                children: hours,
              }),
            ],
          }),
        ],
      });
    const button = (label, onClick, primary, disabled) =>
      jsx("button", {
        type: "button",
        onClick,
        disabled,
        className: `rounded-md border border-border px-3 py-1 text-sm ${primary ? "bg-foreground text-background" : "text-foreground"}`,
        style: disabled ? { opacity: 0.5 } : undefined,
        children: label,
      });
    const hint =
      check.error ??
      `Local time (${localTimeZone()}). ${check.hourly ? "Up to 24 hours: hourly chart." : "Longer than 24 hours: daily chart; totals use the exact hours."}`;

    return jsx("div", {
      role: "dialog",
      "aria-modal": "true",
      "aria-label": "Custom usage range",
      style: {
        position: "fixed",
        inset: 0,
        zIndex: 1000,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "rgba(0,0,0,0.45)",
      },
      onMouseDown: (event) => event.target === event.currentTarget && close(),
      children: jsxs("div", {
        className: "surface-glass flex flex-col gap-3 rounded-xl border border-border/50 p-4 text-sm shadow-lg",
        style: { minWidth: 340, background: "var(--popover, var(--background))" },
        // Enter applies, except on a button (Enter on Cancel cancels).
        onKeyDown: (event) => event.key === "Enter" && event.target?.tagName !== "BUTTON" && applyRange(),
        children: [
          jsx("div", { className: "text-sm font-medium text-foreground", children: "Custom range" }),
          endpoint("From", "fromDate", "fromHour"),
          endpoint("To", "toDate", "toHour"),
          jsx("p", { className: "text-xs text-muted-foreground", children: hint }),
          jsxs("div", {
            className: "flex justify-end gap-2",
            children: [
              button("Cancel", close, false, false),
              button("Apply", applyRange, true, check.error !== undefined),
            ],
          }),
        ],
      }),
    });
  }

  // ---------------------------------------------------------------- hooks used by the patched page
  return {
    // per-account
    mergeWithAccounts,
    seriesMeta,
    seriesKeys,
    chart,
    accountTabOptions,
    accountsEnabled: accountsOn,
    ProviderAccountRows: whenEnabled(ACCOUNTS, ProviderAccountRows),
    TooltipSwatch: SeriesSwatch,
    AccountTable: whenEnabled(ACCOUNTS, AccountTable, () =>
      bindings().jsx("p", {
        className: "py-6 text-center text-sm text-muted-foreground",
        children: "Account breakdown unavailable.",
      }),
    ),
    ModelAccounts: whenEnabled(ACCOUNTS, ModelAccounts),
    // time ranges
    periods,
    isPeriod,
    onPeriodChange,
    useUsageWindow,
    readSummary,
    refresh,
    RangePicker: whenEnabled(RANGES, RangePicker),
    // for the feature "usage-projects", in the same chunk
    shared: {
      safely,
      useFlag,
      format,
      countedBuckets,
      extraSeries,
      requestsFor,
      sessionsRequestFor,
      isJoinedWindow,
      ALL_TIME,
    },
    // for tests
    internals: {
      safely,
      accountsByInstance,
      instancesOf,
      expandHome,
      chartProps,
      accountSeries,
      rangeWindow,
      requestsFor,
      allRequestsFor,
      isJoinedWindow,
      joinSummaries,
      midnight,
      addDays,
      dayOf,
      startOfHour,
      getRangeState,
      setRangeState,
      checkPickerValues,
      ProviderAccountRows,
      AccountTable,
      ModelAccounts,
      TooltipSwatch,
      RangePicker,
      ALL_TIME,
      ALL_TIME_SINCE,
      UNATTRIBUTED,
    },
  };
}
