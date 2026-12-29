// The dropdown of the extras' settings (src/features/settings/picker.js): search, keyboard, the
// popover's place, and the native select it falls back to. Rendered with a small stand-in for
// React that keeps hook state and runs effects when their dependencies change.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createPicker } from "../../src/features/settings/picker.js";
import { createProviderChoices } from "../../src/features/settings/provider-choices.js";
import { elements, textOf } from "../../src/features/review-reminders/selftest.mjs";

const choices = createProviderChoices();
const jsx = (type, props, key) => ({ type, props: props ?? {}, key });

const OPTIONS = [
  { value: "", label: "Default (T3 default)" },
  { value: "t3", label: "T3 default" },
  { value: "gone\u0000old", label: "gone · old", hint: "unavailable", invalid: true },
  {
    group: "Codex",
    badge: "CO",
    items: [
      { value: "codex\u0000gpt", label: "GPT-6.3-Astra", display: "Codex · GPT-6.3-Astra" },
      { value: "codex\u0000mini", label: "GPT Mini", display: "Codex · GPT Mini" },
    ],
  },
  {
    group: "Claude Work",
    badge: "CW",
    hint: "unavailable",
    items: [{ value: "cw\u0000opus", label: "Opus", display: "Claude Work · Opus", disabled: true }],
  },
  { group: "Claude", badge: "CL", items: [{ value: "cl\u0000sonnet", label: "Sonnet", display: "Claude · Sonnet" }] },
];

// A stand-in DOM node for an element with a ref.
const node = (rect = { left: 100, top: 200, bottom: 228, width: 180 }) => ({
  focused: 0,
  shown: 0,
  showPopover() {
    this.shown += 1;
  },
  getBoundingClientRect: () => rect,
  contains(target) {
    return target === this;
  },
  focus() {
    this.focused += 1;
  },
});

// Mounts a Picker with `props`; `rerender(props)` again; `tree()` the plain elements.
function mount(props, { triggerRect } = {}) {
  const states = [];
  const refs = [];
  const effects = [];
  let current = props;
  let tree;
  let i;
  const nodes = new Map();
  const React = {
    useState(initial) {
      const at = i.state++;
      if (!(at in states)) states[at] = typeof initial === "function" ? initial() : initial;
      return [
        states[at],
        (next) => {
          const value = typeof next === "function" ? next(states[at]) : next;
          if (Object.is(value, states[at])) return;
          states[at] = value;
          render();
        },
      ];
    },
    useRef(initial = null) {
      const at = i.ref++;
      refs[at] ??= { current: initial };
      return refs[at];
    },
    useId: () => ":r1:",
    useEffect(fn, deps) {
      const at = i.effect++;
      const before = effects[at];
      if (before && deps && before.deps && deps.every((d, k) => Object.is(d, before.deps[k]))) return;
      i.pending.push(() => {
        before?.cleanup?.();
        effects[at] = { deps, cleanup: fn() };
      });
    },
  };
  React.useLayoutEffect = React.useEffect;
  const Picker = createPicker().make(() => ({ React, jsx, jsxs: jsx }));
  const expand = (n) => {
    if (Array.isArray(n)) return n.map(expand);
    if (!n || typeof n !== "object" || !("props" in n)) return n;
    const out = { ...n, props: {} };
    for (const [key, value] of Object.entries(n.props)) out.props[key] = key === "ref" ? value : expand(value);
    if (n.props.ref) {
      const id = n.props.className?.split(" ")[0] ?? n.type;
      if (!nodes.has(id)) nodes.set(id, node(id === "t3x-pk-trigger" ? triggerRect : undefined));
      n.props.ref.current = nodes.get(id);
    }
    return out;
  };
  function render() {
    i = { state: 0, ref: 0, effect: 0, pending: [] };
    tree = expand(Picker(current));
    for (const run of i.pending) run();
  }
  render();
  const all = () => elements(tree);
  return {
    tree: () => tree,
    nodes,
    rerender(next) {
      current = { ...current, ...next };
      render();
    },
    trigger: () => all().find((e) => e.props.className === "t3x-pk-trigger"),
    input: () => all().find((e) => e.props.className === "t3x-pk-input"),
    popover: () => all().find((e) => "data-t3code-extras-picker-popover" in e.props),
    rows: () => all().filter((e) => e.props.role === "option"),
    groups: () =>
      all()
        .filter((e) => e.props.className === "t3x-pk-group")
        .map((e) => textOf(e)),
    highlighted: () => all().find((e) => e.props.role === "option" && e.props["data-highlighted"] !== undefined),
    key(key) {
      let prevented = false;
      this.popover().props.onKeyDown({ key, preventDefault: () => (prevented = true), stopPropagation() {} });
      return prevented;
    },
    type(text) {
      this.input().props.onChange({ target: { value: text } });
    },
  };
}

const listeners = { window: new Map(), document: new Map() };
function fakeDom({ width = 1200, height = 800 } = {}) {
  const target = (map) => ({
    addEventListener: (type, fn) => map.set(type, fn),
    removeEventListener: (type, fn) => map.get(type) === fn && map.delete(type),
  });
  listeners.window.clear();
  listeners.document.clear();
  globalThis.window = { innerWidth: width, innerHeight: height, ...target(listeners.window) };
  globalThis.document = { ...target(listeners.document), getElementById: () => null };
}
afterEach(() => {
  delete globalThis.window;
  delete globalThis.document;
});

test("search: every word typed is found in the model, its display or its instance, in any case", () => {
  const { filterOptions, itemsOf } = createPicker();
  const values = (query) => itemsOf(filterOptions(OPTIONS, query)).map((item) => item.value);
  assert.equal(values("").length, 7);
  assert.deepEqual(values("astra"), ["codex\u0000gpt"]);
  assert.deepEqual(values("CODEX"), ["codex\u0000gpt", "codex\u0000mini"], "the instance's name: all its models");
  assert.deepEqual(values("claude"), ["cw\u0000opus", "cl\u0000sonnet"]);
  assert.deepEqual(values("claude son"), ["cl\u0000sonnet"]);
  assert.deepEqual(values("t3 default"), ["", "t3"]);
  assert.deepEqual(values("nothing"), []);
  assert.deepEqual(
    filterOptions(OPTIONS, "mini").map((o) => o.group ?? o.label),
    ["Codex"],
    "groups left without a match are dropped",
  );
});

test("closed: the trigger shows the choice with its instance's badge, like T3's select", () => {
  fakeDom();
  const p = mount({ value: "codex\u0000gpt", options: OPTIONS, label: "New thread provider", "data-x": "1" });
  const trigger = p.trigger();
  assert.equal(textOf(trigger), "CO Codex · GPT-6.3-Astra");
  assert.equal(trigger.props["aria-label"], "New thread provider");
  assert.equal(trigger.props["aria-haspopup"], "listbox");
  assert.equal(trigger.props["aria-expanded"], false);
  assert.equal(trigger.props["data-x"], "1", "data-* props go onto the trigger");
  assert.equal(p.popover(), undefined);
  p.rerender({ value: "" });
  assert.equal(textOf(p.trigger()), "Default (T3 default)");
  p.rerender({ value: "gone\u0000old", invalid: true });
  assert.equal(textOf(p.trigger()), "gone · old");
  assert.equal(p.trigger().props["aria-invalid"], true);
});

test("open: search field first and focused, defaults, then a group per instance; Enter picks", () => {
  fakeDom();
  const changes = [];
  const p = mount({ value: "codex\u0000gpt", options: OPTIONS, label: "Provider", onChange: (v) => changes.push(v) });
  p.trigger().props.onClick();
  assert.equal(p.trigger().props["aria-expanded"], true);
  assert.equal(p.nodes.get("t3x-pk-input").focused, 1, "the search field has the focus");
  assert.deepEqual(
    p.rows().map((r) => textOf(r)),
    ["Default (T3 default)", "T3 default", "gone · old unavailable", "GPT-6.3-Astra", "GPT Mini", "Opus", "Sonnet"],
  );
  assert.deepEqual(p.groups(), ["CO Codex", "CW Claude Work unavailable", "CL Claude"]);
  const gone = p.rows()[2];
  assert.equal(p.rows()[1].props["data-invalid"], undefined);
  assert.equal(gone.props["data-invalid"], "", "the saved choice that can't be used is marked");
  assert.equal(p.rows()[5].props["aria-disabled"], true, "an unavailable instance's models can't be picked");
  assert.equal(textOf(p.highlighted()), "GPT-6.3-Astra", "the current choice is highlighted");
  assert.equal(p.rows()[3].props["aria-selected"], true);
  assert.equal(p.input().props["aria-activedescendant"], p.highlighted().props.id);
  // Arrows skip what can't be picked, and wrap.
  assert.equal(p.key("ArrowDown"), true);
  assert.equal(textOf(p.highlighted()), "GPT Mini");
  p.key("ArrowDown");
  assert.equal(textOf(p.highlighted()), "Sonnet", "Opus (unavailable) skipped");
  p.key("ArrowDown");
  assert.equal(textOf(p.highlighted()), "Default (T3 default)", "wraps");
  p.key("ArrowUp");
  assert.equal(textOf(p.highlighted()), "Sonnet");
  p.key("Enter");
  assert.deepEqual(changes, ["cl\u0000sonnet"]);
  assert.equal(p.popover(), undefined, "closed");
  assert.equal(p.nodes.get("t3x-pk-trigger").focused, 1, "the focus goes back to the trigger");
});

test("typing filters; the first match is highlighted; nothing found says so", () => {
  fakeDom();
  const changes = [];
  const p = mount({ value: "", options: OPTIONS, onChange: (v) => changes.push(v), empty: "No match" });
  p.trigger().props.onKeyDown({ key: "ArrowDown", preventDefault() {} });
  assert.ok(p.popover(), "the keyboard opens it too");
  p.type("ClAuDe");
  assert.deepEqual(
    p.rows().map((r) => textOf(r)),
    ["Opus", "Sonnet"],
  );
  assert.equal(textOf(p.highlighted()), "Sonnet", "the first one that can be picked");
  p.type("zzz");
  assert.equal(p.rows().length, 0);
  assert.match(textOf(p.popover()), /No match/);
  p.key("Enter");
  assert.deepEqual(changes, [], "Enter with nothing found picks nothing");
  p.type("mini");
  p.rows()[0].props.onClick();
  assert.deepEqual(changes, ["codex\u0000mini"], "a click picks");
  p.trigger().props.onClick();
  assert.equal(p.input().props.value, "", "the search starts empty again");
});

test("Escape and a click outside close without a change; a click on a disabled row does nothing", () => {
  fakeDom();
  const changes = [];
  const p = mount({ value: "", options: OPTIONS, onChange: (v) => changes.push(v) });
  p.trigger().props.onClick();
  p.rows()[5].props.onClick();
  assert.ok(p.popover(), "still open");
  assert.equal(p.key("Escape"), true);
  assert.equal(p.popover(), undefined);
  assert.equal(listeners.document.size, 0, "the outside listener is gone");
  p.trigger().props.onClick();
  listeners.document.get("pointerdown")({ target: p.nodes.get("t3x-pk-pop") });
  assert.ok(p.popover(), "a click inside keeps it open");
  listeners.document.get("pointerdown")({ target: {} });
  assert.equal(p.popover(), undefined, "a click outside closes it");
  p.trigger().props.onClick();
  p.trigger().props.onClick();
  assert.equal(p.popover(), undefined, "the trigger toggles");
  assert.deepEqual(changes, []);
});

test("the popover sits under the trigger, or above it near the bottom, and follows scrolling", () => {
  fakeDom({ width: 1000, height: 800 });
  const rect = { left: 900, top: 200, bottom: 228, width: 180 };
  const p = mount({ value: "", options: OPTIONS }, { triggerRect: rect });
  p.trigger().props.onClick();
  assert.deepEqual(p.popover().props.style, { left: 732, width: 260, maxHeight: 400, top: 232 }, "kept on screen");
  Object.assign(rect, { left: 20, top: 700, bottom: 728 });
  listeners.window.get("scroll")();
  assert.deepEqual(p.popover().props.style, { left: 20, width: 260, maxHeight: 400, bottom: 104 }, "above");
  assert.ok(listeners.window.has("resize"));
});

test("open: the popover goes into the browser's top layer, which T3's masked settings page can't clip", () => {
  fakeDom();
  const p = mount({ value: "", options: OPTIONS });
  p.trigger().props.onClick();
  assert.equal(p.popover().props.popover, "manual", "the browser doesn't close it on its own");
  assert.equal(p.nodes.get("t3x-pk-pop").shown, 1);
  p.key("ArrowDown");
  assert.equal(p.nodes.get("t3x-pk-pop").shown, 1, "once per opening");
  p.key("Escape");
  p.trigger().props.onClick();
  assert.equal(p.nodes.get("t3x-pk-pop").shown, 2);
  // The browser's own popover style (centred, padded) is undone.
  const rule = createPicker().CSS.match(/^\.t3x-pk-pop\{(.*)\}$/m)[1];
  for (const part of ["position:fixed", "inset:auto", "margin:0", "padding:0"])
    assert.ok(rule.split(";").includes(part), part);
});

test("too narrow: the part before `keep` is cut, `keep` is not", () => {
  fakeDom();
  const options = [
    { value: "a", label: "Claude Opus 5.6", display: "Claude-Example · Claude Opus 5.6", keep: " · Claude Opus 5.6" },
    { value: "b", label: "Other", keep: "not its end" },
  ];
  const p = mount({ value: "a", options });
  const parts = () => elements(p.trigger()).find((e) => e.props.className === "t3x-pk-value").props.children;
  assert.deepEqual(
    parts().map((e) => [e.props.className, e.props.children]),
    [
      ["t3x-pk-cut", "Claude-Example"],
      ["t3x-pk-keep", " · Claude Opus 5.6"],
    ],
  );
  const css = createPicker().CSS;
  assert.match(css, /\.t3x-pk-cut\{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis/);
  assert.match(css, /\.t3x-pk-keep\{flex:none;/);
  p.rerender({ value: "b" });
  assert.equal(parts(), "Other", "a `keep` that isn't the end is ignored");
});

test("without search: the list takes the focus and Home/End move", () => {
  fakeDom();
  const p = mount({ value: "t3", options: OPTIONS, search: false });
  p.trigger().props.onClick();
  assert.equal(p.input(), undefined);
  assert.equal(p.nodes.get("t3x-pk-list").focused, 1);
  p.key("End");
  assert.equal(textOf(p.highlighted()), "Sonnet");
  p.key("Home");
  assert.equal(textOf(p.highlighted()), "Default (T3 default)");
});

test("the settings fall back to a native select when the dropdown can't be made", async () => {
  const { createSettingsClient } = await import("../../src/features/settings/client.js");
  const page = () => ({ jsx, jsxs: jsx, React: {} });
  const flags = { isEnabled: () => true, subscribe: () => () => {} };
  const config = { switches: [], restart: {}, reviews: {} };
  const broken = {
    CSS: "",
    make: () => {
      throw new Error("no");
    },
  };
  const warn = console.warn;
  console.warn = () => {};
  try {
    for (const picker of [undefined, broken]) {
      const client = createSettingsClient(page, flags, config, null, null, null, picker, null, null, null, choices);
      const select = client.internals.dropdown({
        value: "t3",
        options: OPTIONS,
        label: "Provider",
        "data-x": "1",
        onChange: () => {},
      });
      assert.equal(select.type, "select");
      assert.equal(select.props["aria-label"], "Provider");
      assert.equal(select.props["data-x"], "1");
      const texts = select.props.children.map((c) => c.props.label ?? c.props.children);
      assert.deepEqual(texts, [
        "Default (T3 default)",
        "T3 default",
        "gone · old (unavailable)",
        "Codex",
        "Claude Work (unavailable)",
        "Claude",
      ]);
      assert.equal(select.props.children[3].props.children[0].props.children, "Codex · GPT-6.3-Astra");
      assert.equal(select.props.children[4].props.children[0].props.disabled, true);
    }
  } finally {
    console.warn = warn;
  }
});

test("two rows with one value: ids by position, only the first one that can be picked is highlighted and ticked", () => {
  fakeDom();
  const options = [
    { value: "x", label: "Top x" },
    {
      group: "G",
      items: [
        { value: "x", label: "Grey x", disabled: true },
        { value: "y", label: "Y" },
      ],
    },
  ];
  const p = mount({ value: "x", options });
  p.trigger().props.onClick();
  const ids = p.rows().map((r) => r.props.id);
  assert.equal(new Set(ids).size, 3, "no shared id");
  const marked = p.rows().filter((r) => r.props["data-highlighted"] !== undefined || r.props["aria-selected"]);
  assert.deepEqual(
    marked.map((r) => textOf(r)),
    ["Top x"],
  );
  assert.equal(p.input().props["aria-activedescendant"], ids[0]);
});

test("in a short window the popover stays inside it, shrinking its list", () => {
  fakeDom({ width: 1000, height: 200 });
  const rect = { left: 20, top: 90, bottom: 118, width: 180 };
  const p = mount({ value: "", options: OPTIONS }, { triggerRect: rect });
  p.trigger().props.onClick();
  const { top, bottom, maxHeight } = p.popover().props.style;
  assert.ok(maxHeight <= 184, `maxHeight ${maxHeight}`);
  const edge = top ?? bottom;
  assert.ok(edge >= 8 && edge + maxHeight <= 192, `edge ${edge}, maxHeight ${maxHeight}`);
  Object.assign(rect, { top: 400, bottom: 428 }); // scrolled below the window
  listeners.window.get("scroll")();
  const after = p.popover().props.style;
  assert.ok((after.top ?? after.bottom) + after.maxHeight <= 192);
});

test("keys typed while an input method composes text are left to it", () => {
  fakeDom();
  const changes = [];
  const p = mount({ value: "", options: OPTIONS, onChange: (v) => changes.push(v) });
  p.trigger().props.onClick();
  const before = textOf(p.highlighted());
  for (const composing of [{ isComposing: true }, { nativeEvent: { isComposing: true } }, { keyCode: 229 }]) {
    let prevented = false;
    for (const key of ["Enter", "ArrowDown"])
      p.popover().props.onKeyDown({
        key,
        ...composing,
        preventDefault: () => (prevented = true),
        stopPropagation() {},
      });
    assert.equal(prevented, false);
  }
  assert.deepEqual(changes, []);
  assert.ok(p.popover(), "still open");
  assert.equal(textOf(p.highlighted()), before);
});

test("a provider with a level named Default has no second one; without a default level the first entry has no name", () => {
  const model = (slug, option) => ({
    slug,
    capabilities: { optionDescriptors: [{ id: slug, type: "select", ...option }] },
  });
  const levels = ["low", "high"].map((id) => ({ id, label: id.toUpperCase() }));
  const providers = choices.list(
    [
      {
        instanceId: "x",
        models: [
          model("own", { options: [{ id: "own:default", label: "Default" }, ...levels], currentValue: "own:default" }),
          model("unnamed", { options: levels }),
          model("one", { options: [levels[0]] }),
          model("odd", { options: 5 }),
        ],
      },
    ],
    () => true,
  );
  const labels = (slug) => choices.reasoning({ instanceId: "x", model: slug }, providers)?.options.map((o) => o.label);
  assert.deepEqual(["own", "unnamed", "one", "odd"].map(labels), [
    ["Default", "LOW", "HIGH"],
    ["Default", "LOW", "HIGH"],
    undefined,
    undefined,
  ]);
});

test("New thread provider: every choice keeps its model, in the list, as the default and when it is gone", async () => {
  const { createSettingsClient } = await import("../../src/features/settings/client.js");
  const client = createSettingsClient(
    () => ({ jsx, jsxs: jsx, React: {} }),
    { isEnabled: () => true, subscribe: () => () => {} },
    { switches: [], restart: {}, reviews: {} },
    ...[null, null, null, null, null, null, null, choices],
  );
  const providers = [
    { instanceId: "ex", name: "Claude-Example", available: true, models: [{ slug: "o56", name: "Claude Opus 5.6" }] },
  ];
  const keeps = (state, first) =>
    client.internals.providerOptions({ state, first }).map((o) => (o.items ? o.items[0].keep : o.keep));
  const state = { value: "", providers, saved: null, missing: false };
  const first = [
    ["", "Default (Claude-Example · Claude Opus 5.6)", " · Claude Opus 5.6)"],
    ["t3", "T3 default"],
  ];
  assert.deepEqual(keeps(state, first), [" · Claude Opus 5.6)", undefined, " · Claude Opus 5.6"]);
  const gone = { value: "old\u0000x-1", providers, saved: { instanceId: "old", model: "x-1" }, missing: true };
  assert.deepEqual(keeps(gone, [["", "T3 default"]]), [undefined, " · x-1", " · Claude Opus 5.6"]);
});

test("a saved choice of an instance that is off is marked in its group, not listed twice", async () => {
  const { createSettingsClient } = await import("../../src/features/settings/client.js");
  const client = createSettingsClient(
    () => ({ jsx, jsxs: jsx, React: {} }),
    { isEnabled: () => true, subscribe: () => () => {} },
    { switches: [], restart: {}, reviews: {} },
    ...[null, null, null, null, null, null, null, choices],
  );
  const providers = [
    { instanceId: "work", name: "Work Claude", available: false, models: [{ slug: "opus", name: "Opus" }] },
  ];
  const saved = { instanceId: "work", model: "opus" };
  const state = { value: "work\u0000opus", providers, saved, missing: true };
  let options = client.internals.providerOptions({ state, first: [["", "T3 default"]] });
  assert.deepEqual(
    options.map((o) => o.group ?? o.label),
    ["T3 default", "Work Claude"],
  );
  assert.equal(options[1].items[0].invalid, true);
  // Gone altogether: a row of its own at the top.
  const gone = { value: "old\u0000x", providers, saved: { instanceId: "old", model: "x" }, missing: true };
  options = client.internals.providerOptions({ state: gone, first: [["", "T3 default"]] });
  assert.deepEqual(
    options.map((o) => o.group ?? o.label),
    ["T3 default", "old · x", "Work Claude"],
  );
  assert.equal(options[2].items[0].invalid, undefined);
});
