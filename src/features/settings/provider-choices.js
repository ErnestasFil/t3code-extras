// The choice of a provider account and model, shared by "New thread provider" (the settings page), the
// threads Review reminders makes, and New branch's Provider field: which ones there are, whether one can be
// used now, what it is called, and the options of its dropdown (picker.js).
//
// A choice is T3's own model selection, { instanceId, model }, and is handed on whole, so it may have more
// in it (T3 keeps reasoning and the like in `options`).
//
// Injected with Function.prototype.toString, so it must stay self-contained.
export function createProviderChoices() {
  const SEP = "\u0000";
  const T3_DEFAULT = "T3 default";
  const T3 = "t3"; // the dropdown's value, and what is saved, for T3's default

  // T3's provider instances -> [{ instanceId, name, available, models: [{ slug, name }] }], first seen first.
  function list(instances) {
    const out = new Map();
    for (const p of Array.isArray(instances) ? instances : []) {
      if (typeof p?.instanceId !== "string" || out.has(p.instanceId)) continue;
      const models = (Array.isArray(p.models) ? p.models : [])
        .filter((m) => typeof m?.slug === "string")
        .map((m) => ({ slug: m.slug, name: typeof m.name === "string" && m.name.trim() ? m.name : m.slug }));
      const name = typeof p.displayName === "string" && p.displayName.trim() ? p.displayName : p.instanceId;
      const available = p.enabled !== false && p.installed !== false && p.availability !== "unavailable";
      out.set(p.instanceId, { instanceId: p.instanceId, name, available, models });
    }
    return [...out.values()];
  }

  const instanceOf = (choice, providers) => providers.find((p) => p.instanceId === choice.instanceId);
  const modelOf = (choice, providers) => instanceOf(choice, providers)?.models.find((m) => m.slug === choice.model);
  // Whether a choice is one of T3's usable instances and models now.
  const usable = (choice, providers) =>
    Boolean(choice && instanceOf(choice, providers)?.available && modelOf(choice, providers));
  const nameOf = (choice, providers) => {
    const model = modelOf(choice, providers);
    return model ? `${instanceOf(choice, providers).name} · ${model.name}` : `${choice.instanceId} · ${choice.model}`;
  };
  // The end of a choice's name that its dropdown never cuts: the model, which has the version.
  const modelPart = (choice, providers) => ` · ${modelOf(choice, providers)?.name ?? choice.model}`;

  // A choice as a dropdown's value, and back.
  const valueOf = (choice) => `${choice.instanceId}${SEP}${choice.model}`;
  function fromValue(value) {
    const [instanceId, model] = String(value).split(SEP);
    return instanceId && model ? { instanceId, model } : null;
  }

  // "New thread provider" (review-reminders/settings-store.js) of a repository ("owner/name"): its own,
  // else the global one, else null for T3's default. One that is gone or off is passed over.
  function fromSettings(settings, repo, providers) {
    const prefs = settings.get();
    const own = repo ? settings.projectOf?.(repo, prefs)?.model : undefined;
    if (own === T3) return null;
    return [own, prefs.newThreadModel].find((choice) => usable(choice, providers)) ?? null;
  }

  // The dropdown's options: `first` are the ones above T3's instances ([value, text, keep]); then a saved
  // choice that can't be used now, then one group per instance with its models. No icons: T3's provider
  // icons aren't reachable from every chunk, and the extras don't draw logos of their own.
  function options({ state, first }) {
    const { value, providers, saved, missing } = state;
    const out = first.map(([v, text, keep]) => ({ value: v, label: text, keep }));
    // A saved choice whose instance and model are still listed (the instance is off) is marked
    // there; only one that is gone gets a row of its own at the top.
    if (saved && missing && !modelOf(saved, providers))
      out.push({
        value,
        label: nameOf(saved, providers),
        keep: modelPart(saved, providers),
        hint: "unavailable",
        invalid: true,
      });
    for (const p of providers)
      out.push({
        group: p.name,
        hint: p.available ? undefined : "unavailable",
        items: p.models.map((m) => {
          const v = valueOf({ instanceId: p.instanceId, model: m.slug });
          return {
            value: v,
            label: m.name,
            display: `${p.name} · ${m.name}`,
            keep: ` · ${m.name}`,
            disabled: !p.available,
            invalid: missing && v === value ? true : undefined,
            keywords: [p.instanceId, m.slug],
          };
        }),
      });
    return out;
  }

  return { T3, T3_DEFAULT, list, usable, nameOf, modelPart, valueOf, fromValue, fromSettings, options };
}
