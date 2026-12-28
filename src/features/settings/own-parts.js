// A settings row and a switch of our own, for a T3 Code build whose own ones aren't found (locate.mjs): the
// extras settings then look a little plainer instead of being gone. They take the props the settings
// (client.js) give T3's. Injected with Function.prototype.toString, so each stays self-contained; the
// colors are T3's CSS variables. `getJsx()`: T3's JSX runtime.
export function createOwnRow(getJsx) {
  return function Row({ title, description, status, control, children, className: _className, ...rest }) {
    const { jsx, jsxs } = getJsx();
    const line = { display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12 };
    return jsxs("div", {
      ...rest,
      style: { padding: "12px 16px", borderTop: "1px solid var(--border)" },
      children: [
        jsxs(
          "div",
          {
            style: line,
            children: [
              jsxs(
                "div",
                {
                  style: { flex: "1 1 240px", minWidth: 0 },
                  children: [
                    jsx("div", { style: { fontSize: 14, fontWeight: 500 }, children: title }, "title"),
                    jsx(
                      "div",
                      { style: { fontSize: 12, color: "var(--muted-foreground)" }, children: description },
                      "description",
                    ),
                    status &&
                      jsx(
                        "div",
                        { style: { fontSize: 12, color: "var(--muted-foreground)" }, children: status },
                        "status",
                      ),
                  ],
                },
                "text",
              ),
              jsx("div", { style: { flex: "none" }, children: control }, "control"),
            ],
          },
          "line",
        ),
        jsx("div", { children }, "children"),
      ],
    });
  };
}

export function createOwnSwitch(getJsx) {
  return function Switch({ checked, disabled, onCheckedChange, ...rest }) {
    const { jsx } = getJsx();
    const on = Boolean(checked);
    return jsx("button", {
      ...rest,
      type: "button",
      role: "switch",
      "aria-checked": on,
      disabled: Boolean(disabled),
      onClick: () => onCheckedChange?.(!on),
      style: {
        width: 32,
        height: 18,
        padding: 2,
        borderRadius: 9,
        border: "1px solid var(--border)",
        background: on ? "var(--primary)" : "var(--input)",
        opacity: disabled ? 0.5 : 1,
        display: "inline-flex",
        justifyContent: on ? "flex-end" : "flex-start",
      },
      children: jsx("span", {
        "aria-hidden": true,
        style: { width: 12, height: 12, borderRadius: 6, background: "var(--background)" },
      }),
    });
  };
}
