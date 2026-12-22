// A dropdown for the extras' settings that looks like T3 Code's own select (a rounded trigger with
// a chevron, a popover list with rounded rows), with a search field. Injected with
// Function.prototype.toString, so it must stay self-contained: React and the JSX runtime come in
// through `make(getBindings)` (the page bindings of the settings client).
//
// Why our own: T3's Select (the one the Labs page itself imports) has no search, and the searchable
// model picker of T3's composer lives in another chunk, with props of T3's own state. The Labs
// chunk has no ReactDOM either, so the popover is not portalled: it is `position: fixed`, placed
// from the trigger's box (below it, or above when there's more room there), and follows scrolling
// and resizing. T3's settings page scrolls inside an element with a CSS mask (its fade under the
// title bar), and a mask cuts off everything drawn outside that element, fixed boxes included. So
// the popover goes into the browser's top layer (the popover API), which no ancestor clips.
// The colours are T3's CSS variables and its `dropdown-glass` surface, so light and dark themes
// both look like T3's own popovers.
//
// options: items and groups, in order.
//   item   { value, label, display?, keep?, badge?, hint?, disabled?, invalid?, keywords? }
//          value: a string; label: the row's text; display: the trigger's text when chosen (the
//          label otherwise); keep: the end of that text that is never cut when the trigger is
//          too narrow (the part before it gets the "…"); badge: a short text shown in a small rounded square (initials);
//          hint: muted text after the label (e.g. "unavailable"); invalid: a saved choice that
//          can't be used now (shown in the destructive colour); keywords: more text to search.
//   group  { group, badge?, hint?, items: [item] }  a header row, then its items.
// The search is case-insensitive; every word typed must be found in the item's label, display,
// keywords or its group's name. A group's name matching shows all of that group's items.
export function createPicker() {
  const norm = (text) => String(text ?? "").toLocaleLowerCase();
  const isGroup = (option) => Boolean(option && Array.isArray(option.items));

  // The options left for `query`, in the same shape (empty groups dropped).
  function filterOptions(options, query) {
    const words = norm(query).trim().split(/\s+/).filter(Boolean);
    const list = Array.isArray(options) ? options : [];
    if (!words.length) return list;
    const matches = (texts) => words.every((word) => texts.some((text) => norm(text).includes(word)));
    const textsOf = (item, group) => [item.label, item.display, ...(item.keywords ?? []), group?.group];
    const out = [];
    for (const option of list) {
      if (isGroup(option)) {
        const items = option.items.filter((item) => matches(textsOf(item, option)));
        if (items.length) out.push({ ...option, items });
      } else if (matches(textsOf(option))) out.push(option);
    }
    return out;
  }

  // Every item, in display order: [{ ...item, groupOf }].
  function itemsOf(options) {
    const out = [];
    for (const option of Array.isArray(options) ? options : [])
      if (isGroup(option)) for (const item of option.items) out.push({ ...item, groupOf: option });
      else if (option) out.push(option);
    return out;
  }

  const findItem = (options, value) => itemsOf(options).find((item) => item.value === value) ?? null;

  // The next enabled value from `current` (step +1/-1, wrapping); the first or last when `current`
  // isn't one of them.
  function step(options, current, by) {
    const values = itemsOf(options)
      .filter((item) => !item.disabled)
      .map((item) => item.value);
    if (!values.length) return null;
    const at = values.indexOf(current);
    if (at < 0) return by > 0 ? values[0] : values.at(-1);
    return values[(at + by + values.length) % values.length];
  }

  const CSS = `
.t3x-pk-trigger{position:relative;display:inline-flex;align-items:center;gap:6px;min-width:9rem;max-width:20rem;min-height:28px;padding:2px 7px 2px 9px;border:1px solid var(--input);border-radius:var(--radius-lg,8px);background:var(--background);color:var(--foreground);font:inherit;font-size:13px;line-height:1.3;text-align:left;cursor:pointer;outline:none;box-shadow:0 1px 2px rgb(0 0 0/5%);transition:color .15s,box-shadow .15s,background-color .15s,border-color .15s}
.t3x-pk-trigger:hover{background:color-mix(in srgb,var(--accent) 55%,var(--background))}
.t3x-pk-trigger:focus-visible{border-color:var(--ring);box-shadow:0 0 0 3px color-mix(in srgb,var(--ring) 24%,transparent)}
.t3x-pk-trigger[aria-expanded=true]{background:color-mix(in srgb,var(--accent) 55%,var(--background))}
.t3x-pk-trigger[aria-invalid=true]{border-color:color-mix(in srgb,var(--destructive) 45%,var(--input))}
.t3x-pk-trigger:disabled{opacity:.64;cursor:default;pointer-events:none}
.t3x-pk-value{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.t3x-pk-value:has(>.t3x-pk-keep){display:flex}
.t3x-pk-cut{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:pre}
.t3x-pk-keep{flex:none;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:pre}
.t3x-pk-chev{flex:none;width:14px;height:14px;margin-inline-end:-2px;opacity:.7}
.t3x-pk-badge{flex:none;display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 3px;border-radius:5px;background:var(--secondary,var(--accent));color:var(--muted-foreground);box-shadow:inset 0 0 0 1px var(--border);font-size:9.5px;font-weight:600;letter-spacing:.02em;line-height:1}
:where(.t3x-pk-pop){background:var(--popover);border:1px solid var(--border)}
.t3x-pk-pop{position:fixed;inset:auto;margin:0;padding:0;z-index:130;display:flex;flex-direction:column;box-sizing:border-box;border-radius:var(--radius-lg,8px);color:var(--popover-foreground,var(--foreground));font-size:13px;overflow:hidden;box-shadow:0 16px 40px -18px rgb(0 0 0/55%);-webkit-app-region:no-drag}
.dark .t3x-pk-pop{box-shadow:0 18px 44px -18px rgb(0 0 0/80%)}
.t3x-pk-search{display:flex;align-items:center;gap:6px;padding:6px 9px;border-bottom:1px solid var(--border)}
.t3x-pk-search svg{flex:none;width:14px;height:14px;opacity:.6}
.t3x-pk-input{flex:1;min-width:0;border:0;outline:none;background:transparent;color:inherit;font:inherit;font-size:13px;padding:2px 0}
.t3x-pk-input::placeholder{color:var(--muted-foreground)}
.t3x-pk-list{flex:1;min-height:0;overflow-y:auto;padding:4px;outline:none;overscroll-behavior:contain}
.t3x-pk-group{display:flex;align-items:center;gap:6px;padding:8px 8px 3px;color:var(--muted-foreground);font-size:11.5px;font-weight:500}
.t3x-pk-group:first-child{padding-top:4px}
.t3x-pk-sep{height:1px;margin:4px 6px;background:var(--border)}
.t3x-pk-item{display:flex;align-items:center;gap:8px;min-height:28px;padding:3px 8px;border-radius:calc(var(--radius-lg,8px) - 3px);cursor:pointer;user-select:none}
.t3x-pk-item[data-selected]{background:color-mix(in srgb,var(--foreground) 8%,transparent)}
.t3x-pk-item[data-highlighted]{background:var(--accent);color:var(--accent-foreground)}
.t3x-pk-item[aria-disabled=true]{opacity:.55;cursor:default}
.t3x-pk-item[data-invalid] .t3x-pk-label{color:var(--destructive)}
.t3x-pk-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.t3x-pk-hint{flex:none;color:var(--muted-foreground);font-size:11.5px}
.t3x-pk-check{flex:none;width:14px;height:14px}
.t3x-pk-empty{padding:10px 8px;color:var(--muted-foreground);text-align:center}
@media (prefers-reduced-motion:reduce){.t3x-pk-trigger{transition:none}}
`;

  function make(getBindings) {
    const icon = (jsx, className, paths) =>
      jsx("svg", {
        className,
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 2,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": true,
        children: paths.map((d, i) =>
          d.startsWith("circle:") ? jsx("circle", { cx: 11, cy: 11, r: 8 }, i) : jsx("path", { d }, i),
        ),
      });
    const badge = (jsx, text) => (text ? jsx("span", { className: "t3x-pk-badge", children: text }) : null);
    let counter = 0;

    // Picker: { value, options, onChange(value), label, search = true, placeholder, empty,
    // emptyText (the trigger's text while no option is chosen, e.g. "Add a project…"),
    // invalid, disabled, className, minWidth, defaultOpen, defaultQuery }; any `data-*` or `title`
    // prop goes onto the trigger.
    function Picker(props) {
      const { React, jsx, jsxs } = getBindings();
      const {
        value,
        options = [],
        onChange,
        label,
        search = true,
        placeholder = "Search…",
        empty = "Nothing found",
        emptyText = "—",
        invalid = false,
        disabled = false,
        className,
        minWidth = 260,
        defaultOpen = false,
        defaultQuery = "",
      } = props;
      const passed = Object.fromEntries(
        Object.entries(props).filter(([key]) => key.startsWith("data-") || key === "title"),
      );
      const useLayout = React.useLayoutEffect ?? React.useEffect;
      const generated = React.useRef(null);
      generated.current ??= `t3x-pk-${++counter}`;
      const id = (React.useId?.() ?? generated.current).replace(/[^\w-]/g, "");
      const [open, setOpen] = React.useState(defaultOpen);
      const [query, setQuery] = React.useState(defaultQuery);
      const [active, setActive] = React.useState(value);
      const [pos, setPos] = React.useState(null);
      const triggerRef = React.useRef(null);
      const popRef = React.useRef(null);
      const inputRef = React.useRef(null);
      const listRef = React.useRef(null);

      const chosen = findItem(options, value);
      const visible = open ? filterOptions(options, search ? query : "") : [];
      const items = itemsOf(visible);
      const enabled = items.filter((item) => !item.disabled);
      // The highlighted row: the one moved to, else the chosen one, else the first.
      const current = enabled.some((item) => item.value === active)
        ? active
        : enabled.some((item) => item.value === value)
          ? value
          : (enabled[0]?.value ?? null);
      // Rows get ids by position, so two rows with one value can't share an id; the value's
      // highlighted (and ticked) row is its first one that can be picked, else its first one.
      const firstOf = (itemValue) => {
        const at = items.findIndex((item) => item.value === itemValue && !item.disabled);
        return at < 0 ? items.findIndex((item) => item.value === itemValue) : at;
      };
      const optionId = (itemValue) => {
        const at = firstOf(itemValue);
        return at < 0 ? undefined : `${id}-o${at}`;
      };

      function show() {
        if (disabled) return;
        setQuery("");
        setActive(value);
        setOpen(true);
      }
      function close(refocus) {
        setOpen(false);
        setQuery("");
        if (refocus) triggerRef.current?.focus?.();
      }
      function pick(item) {
        if (!item || item.disabled) return;
        close(true);
        if (item.value !== value) onChange?.(item.value);
      }

      // In the top layer while open; removing it takes it out again.
      useLayout(() => {
        if (!open) return;
        try {
          popRef.current?.showPopover?.();
        } catch {
          // Already shown: nothing to do.
        }
      }, [open]);

      // Placed from the trigger's box while open; follows scrolling and resizing.
      useLayout(() => {
        if (!open) return undefined;
        const win = globalThis.window ?? globalThis;
        const place = () => {
          const box = triggerRef.current?.getBoundingClientRect?.();
          if (!box) return;
          const vw = win.innerWidth ?? 1024;
          const vh = win.innerHeight ?? 768;
          const margin = 8;
          const gap = 4;
          const width = Math.min(Math.max(box.width, minWidth), vw - 2 * margin);
          const left = Math.min(Math.max(box.left, margin), Math.max(margin, vw - width - margin));
          const below = vh - box.bottom - gap - margin;
          const above = box.top - gap - margin;
          const up = below < 260 && above > below;
          // Never taller than the window; where there's little room either way, it overlaps the
          // trigger rather than leave the window.
          const room = Math.max(0, vh - 2 * margin);
          const maxHeight = Math.min(400, room, Math.max(up ? above : below, Math.min(140, room)));
          const clamp = (edge) => Math.min(Math.max(edge, margin), Math.max(margin, vh - margin - maxHeight));
          const next = up
            ? { left, width, maxHeight, bottom: clamp(vh - box.top + gap) }
            : { left, width, maxHeight, top: clamp(box.bottom + gap) };
          setPos((before) => (before && JSON.stringify(before) === JSON.stringify(next) ? before : next));
        };
        place();
        const outside = (event) => {
          const target = event.target;
          if (popRef.current?.contains?.(target) || triggerRef.current?.contains?.(target)) return;
          close(false);
        };
        win.addEventListener?.("scroll", place, true);
        win.addEventListener?.("resize", place);
        globalThis.document?.addEventListener?.("pointerdown", outside, true);
        return () => {
          win.removeEventListener?.("scroll", place, true);
          win.removeEventListener?.("resize", place);
          globalThis.document?.removeEventListener?.("pointerdown", outside, true);
        };
      }, [open]);

      // The search field (or the list) takes the focus on open.
      React.useEffect(() => {
        if (!open || !pos) return;
        (search ? inputRef.current : listRef.current)?.focus?.({ preventScroll: true });
      }, [open, Boolean(pos)]);

      // The highlighted row stays in view.
      React.useEffect(() => {
        if (!open || current == null) return;
        const row = globalThis.document?.getElementById?.(optionId(current));
        row?.scrollIntoView?.({ block: "nearest" });
      }, [open, current, query]);

      function onKeyDown(event) {
        // Keys that compose text in an input method (Japanese, Chinese, …) are the input's own.
        if (event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229) return;
        const key = event.key;
        if (key === "ArrowDown" || key === "ArrowUp") {
          event.preventDefault();
          setActive(step(visible, current, key === "ArrowDown" ? 1 : -1));
        } else if ((key === "Home" || key === "End") && !search) {
          event.preventDefault();
          setActive(key === "Home" ? (enabled[0]?.value ?? null) : (enabled.at(-1)?.value ?? null));
        } else if (key === "Enter") {
          event.preventDefault();
          pick(enabled.find((item) => item.value === current));
        } else if (key === "Escape") {
          event.preventDefault();
          event.stopPropagation?.();
          close(true);
        } else if (key === "Tab") close(false);
      }

      let rowIndex = 0;
      function row(item) {
        const index = rowIndex++;
        const first = index === firstOf(item.value);
        const selected = first && item.value === value;
        const highlighted = first && item.value === current;
        return jsxs(
          "div",
          {
            id: `${id}-o${index}`,
            role: "option",
            className: "t3x-pk-item",
            "aria-selected": selected,
            "aria-disabled": Boolean(item.disabled),
            "data-selected": selected ? "" : undefined,
            "data-highlighted": highlighted ? "" : undefined,
            "data-invalid": item.invalid ? "" : undefined,
            "data-t3code-extras-picker-value": item.value,
            onMouseMove: () => !item.disabled && item.value !== current && setActive(item.value),
            onMouseDown: (event) => event.preventDefault(), // the focus stays in the search field
            onClick: () => pick(item),
            children: [
              badge(jsx, item.badge),
              jsx("span", { className: "t3x-pk-label", children: item.label }),
              item.hint ? jsx("span", { className: "t3x-pk-hint", children: item.hint }) : null,
              selected ? icon(jsx, "t3x-pk-check", ["M20 6 9 17l-5-5"]) : jsx("span", { className: "t3x-pk-check" }),
            ],
          },
          `item:${item.value}`,
        );
      }

      const listChildren = [];
      visible.forEach((option, i) => {
        if (!isGroup(option)) return listChildren.push(row(option));
        const headId = `${id}-g${i}`;
        if (i > 0 && !isGroup(visible[i - 1])) listChildren.push(jsx("div", { className: "t3x-pk-sep" }, `sep:${i}`));
        listChildren.push(
          jsxs(
            "div",
            {
              role: "group",
              "aria-labelledby": headId,
              children: [
                jsxs("div", {
                  id: headId,
                  className: "t3x-pk-group",
                  children: [
                    badge(jsx, option.badge),
                    jsx("span", { className: "t3x-pk-label", children: option.group }),
                    option.hint ? jsx("span", { className: "t3x-pk-hint", children: option.hint }) : null,
                  ],
                }),
                ...option.items.map(row),
              ],
            },
            `group:${option.group}:${i}`,
          ),
        );
      });
      if (!listChildren.length) listChildren.push(jsx("div", { className: "t3x-pk-empty", children: empty }, "empty"));

      // The trigger's text, its `keep` end in a part of its own.
      const shownText = chosen ? String(chosen.display ?? chosen.label) : emptyText;
      const keep = chosen?.keep && shownText.endsWith(chosen.keep) ? chosen.keep : "";
      const valueChildren = keep
        ? [
            jsx("span", { className: "t3x-pk-cut", children: shownText.slice(0, -keep.length) }, "cut"),
            jsx("span", { className: "t3x-pk-keep", children: keep }, "keep"),
          ]
        : shownText;

      const listId = `${id}-list`;
      const popover = open
        ? jsxs(
            "div",
            {
              ref: popRef,
              popover: "manual", // opened and closed here, not by the browser
              className: "t3x-pk-pop dropdown-glass",
              "data-t3code-extras-picker-popover": "",
              style: pos
                ? {
                    left: pos.left,
                    width: pos.width,
                    maxHeight: pos.maxHeight,
                    ...(pos.top != null ? { top: pos.top } : { bottom: pos.bottom }),
                  }
                : { visibility: "hidden", top: 0, left: 0 },
              onKeyDown,
              children: [
                search
                  ? jsxs(
                      "div",
                      {
                        className: "t3x-pk-search",
                        children: [
                          icon(jsx, "", ["circle:", "m21 21-4.3-4.3"]),
                          jsx("input", {
                            ref: inputRef,
                            className: "t3x-pk-input",
                            type: "text",
                            role: "combobox",
                            autoComplete: "off",
                            spellCheck: false,
                            placeholder,
                            value: query,
                            "aria-label": label ? `Search: ${label}` : "Search",
                            "aria-expanded": true,
                            "aria-controls": listId,
                            "aria-activedescendant": current == null ? undefined : optionId(current),
                            onChange: (event) => setQuery(String(event.target.value)),
                          }),
                        ],
                      },
                      "search",
                    )
                  : null,
                jsx(
                  "div",
                  {
                    ref: listRef,
                    id: listId,
                    role: "listbox",
                    className: "t3x-pk-list",
                    tabIndex: search ? undefined : -1,
                    "aria-label": label,
                    "aria-activedescendant": !search && current != null ? optionId(current) : undefined,
                    children: listChildren,
                  },
                  "list",
                ),
              ],
            },
            "popover",
          )
        : null;

      return jsxs("span", {
        className: `t3x-pk${className ? ` ${className}` : ""}`,
        "data-t3code-extras-picker": open ? "open" : "closed",
        children: [
          jsxs(
            "button",
            {
              ...passed,
              ref: triggerRef,
              type: "button",
              className: "t3x-pk-trigger",
              disabled,
              "aria-label": label,
              "aria-haspopup": "listbox",
              "aria-expanded": open,
              "aria-controls": open ? listId : undefined,
              "aria-invalid": invalid || undefined,
              onClick: () => (open ? close(false) : show()),
              onKeyDown: (event) => {
                if (!open && ["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) {
                  event.preventDefault();
                  show();
                }
              },
              children: [
                badge(jsx, chosen?.badge ?? chosen?.groupOf?.badge),
                jsx("span", {
                  className: "t3x-pk-value",
                  children: valueChildren,
                }),
                icon(jsx, "t3x-pk-chev", ["m6 9 6 6 6-6"]),
              ],
            },
            "trigger",
          ),
          popover,
        ],
      });
    }
    return Picker;
  }

  return { CSS, make, filterOptions, itemsOf, findItem, step };
}
