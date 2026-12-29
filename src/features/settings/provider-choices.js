// The choice of a provider account and model, shared by "New thread provider" (the settings page), the
// threads Review reminders makes, and New branch's Provider field: which ones there are, whether one can be
// used now, what it is called, and the options of its dropdown (picker.js).
//
// A choice is T3's own model selection: { instanceId, model }, with `options: [{ id, value }]` when it has a
// reasoning level. T3 says per model which option that is and which levels it has (its option descriptors),
// so neither is known here. Without `options` T3 uses the model's default.
//
// Injected with Function.prototype.toString, so it must stay self-contained.
export function createProviderChoices() {
  const SEP = "\u0000";
  const T3_DEFAULT = "T3 default";
  const T3 = "t3"; // the dropdown's value, and what is saved, for T3's default

  // A model's reasoning, { id, levels: [{ id, label }], byDefault: the default level's id }, or undefined when
  // there is nothing to choose. As T3's own shortcut for it: the first option `isReasoning` (T3's test) takes,
  // without the levels T3 only writes into the prompt.
  function reasoningOf(model, isReasoning) {
    try {
      const options = model.capabilities?.optionDescriptors ?? [];
      const found = isReasoning && options.find((option) => option.type === "select" && isReasoning(option));
      const levels = (found?.options ?? []).filter(({ id }) => !found.promptInjectedValues?.includes(id));
      if (levels.length < 2) return undefined;
      const byDefault = found.currentValue ?? levels.find((level) => level.isDefault)?.id;
      return { id: found.id, levels: levels.map(({ id, label }) => ({ id, label })), byDefault };
    } catch {
      return undefined; // T3 has them in another shape now
    }
  }

  // T3's provider instances -> [{ instanceId, name, available, models: [{ slug, name, reasoning }] }], first
  // seen first. Without T3's test (`isReasoning`) no model has a reasoning.
  function list(instances, isReasoning) {
    const out = new Map();
    for (const p of Array.isArray(instances) ? instances : []) {
      if (typeof p?.instanceId !== "string" || out.has(p.instanceId)) continue;
      const models = (Array.isArray(p.models) ? p.models : [])
        .filter((m) => typeof m?.slug === "string")
        .map((m) => ({
          slug: m.slug,
          name: typeof m.name === "string" && m.name.trim() ? m.name : m.slug,
          reasoning: reasoningOf(m, isReasoning),
        }));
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

  // The choice with a reasoning level of its model; without one, or with one it doesn't have, the default.
  function withLevel({ instanceId, model }, level, providers) {
    const reasoning = modelOf({ instanceId, model }, providers)?.reasoning;
    const known = reasoning?.levels.some(({ id }) => id === level);
    return { instanceId, model, ...(known ? { options: [{ id: reasoning.id, value: level }] } : {}) };
  }
  const levelOf = (choice) => choice?.options?.[0]?.value;
  const reasoningId = (choice, providers) => modelOf(choice, providers)?.reasoning?.id;
  // What a new thread gets of a saved choice.
  const selectionOf = (choice, providers) => withLevel(choice, levelOf(choice), providers);

  // The Reasoning dropdown of a choice: { value, options, missing, text }, or null when there is none. `text`
  // is what a new thread gets; `missing`: the saved level is gone, so that is the default.
  function reasoning(choice, providers) {
    const found = usable(choice, providers) ? modelOf(choice, providers).reasoning : null;
    if (!found) return null;
    const { levels, byDefault } = found;
    const labelOf = (level) => levels.find(({ id }) => id === level)?.label;
    const name = labelOf(byDefault);
    // Some providers list "Default" as a level of its own: that is the first entry already.
    const same = name === "Default";
    const first = name && !same ? `Default (${name})` : "Default";
    const value = levelOf(choice) ?? "";
    const missing = value !== "" && !labelOf(value);
    return {
      value,
      missing,
      text: labelOf(value) ?? first,
      options: [
        { value: "", label: first },
        ...(missing ? [{ value, label: value, hint: "unavailable", invalid: true }] : []),
        ...levels.filter(({ id }) => !same || id !== byDefault).map(({ id, label }) => ({ value: id, label })),
      ],
    };
  }

  // A choice as a dropdown's value, and back: with the reasoning level of the choice `before`, if the model has it.
  const valueOf = (choice) => `${choice.instanceId}${SEP}${choice.model}`;
  function fromValue(value, before, providers) {
    const [instanceId, model] = String(value).split(SEP);
    return instanceId && model ? withLevel({ instanceId, model }, levelOf(before), providers) : null;
  }

  // "New thread provider" (review-reminders/settings-store.js) of a repository ("owner/name"): its own,
  // else the global one, else null for T3's default, as a new thread gets it. One that is gone or off is
  // passed over.
  function fromSettings(settings, repo, providers) {
    const prefs = settings.get();
    const own = repo ? settings.projectOf?.(repo, prefs)?.model : undefined;
    if (own === T3) return null;
    const choice = [own, prefs.newThreadModel].find((one) => usable(one, providers));
    return choice ? selectionOf(choice, providers) : null;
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

  return {
    T3,
    T3_DEFAULT,
    list,
    usable,
    nameOf,
    modelPart,
    withLevel,
    selectionOf,
    reasoning,
    reasoningId,
    valueOf,
    fromValue,
    fromSettings,
    options,
  };
}
