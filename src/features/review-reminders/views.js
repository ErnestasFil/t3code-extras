// How a review row looks, in the four timer styles of "Review reminders": Stripe (the default),
// Deadline clock, Filling pill and Bar. Shared by the sidebar (client.js) and the previews in
// Settings > Labs, so both show exactly the same thing.
//
// Runs inside T3 Code (injected with Function.prototype.toString), so it is self-contained. T3's
// stylesheet only has the Tailwind classes T3 itself uses, so the look comes from CSS of our own
// (`CSS`, rendered once in a <style> element) built on T3's theme variables (--success, --warning,
// --destructive, --info, --sidebar-foreground, ...): light and dark themes both work.
export function createReviewViews() {
  const STYLES = [
    { id: "stripe", title: "Stripe" },
    { id: "deadline", title: "Deadline clock" },
    { id: "pill", title: "Filling pill" },
    { id: "bar", title: "Bar" },
  ];

  const CSS = `
.t3x-rr{--t3x-ok:var(--success);--t3x-warn:var(--warning);--t3x-late:var(--destructive);--t3x-info:var(--info);--t3x-muted:var(--sidebar-muted-foreground,var(--muted-foreground));color:var(--sidebar-foreground,var(--foreground));font-size:13px;line-height:1.35}
.t3x-rr-sidebar{padding:2px 8px 6px}
.t3x-rr-ok{--c:var(--t3x-ok)}.t3x-rr-warn{--c:var(--t3x-warn)}.t3x-rr-late{--c:var(--t3x-late)}.t3x-rr-info{--c:var(--t3x-info)}.t3x-rr-team,.t3x-rr-wait,.t3x-rr-none{--c:var(--t3x-muted)}
.t3x-rr-sec{display:flex;align-items:center;gap:6px;width:100%;padding:4px 8px;font:inherit;font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--t3x-muted);background:none;border:0;border-radius:7px;cursor:pointer;user-select:none;text-align:left}
.t3x-rr-sec:hover{background:var(--sidebar-row-hover,var(--secondary))}
.t3x-rr-sec-collapsed{background:var(--sidebar-row-hover,var(--secondary))}
.t3x-rr-chev{flex:none;color:var(--foreground,currentColor);opacity:.8;transform:rotate(90deg);transition:transform .15s ease}
.t3x-rr-sec-collapsed .t3x-rr-chev,.t3x-rr-chev-closed{transform:none}
.t3x-rr-tline{display:flex;align-items:flex-start;gap:6px}.t3x-rr-tico{flex:none;display:inline-flex;margin-top:2px;color:var(--c,var(--t3x-muted))}
.t3x-rr-sp{flex:1}
.t3x-rr-n,.t3x-rr-cnt{text-transform:none;letter-spacing:0;font-family:inherit;font-variant-numeric:tabular-nums;font-size:11px}
.t3x-rr-ico{flex:none;display:block}
.t3x-rr-clear{display:inline-flex;align-items:center;gap:4px;text-transform:none;letter-spacing:0;font-size:11px;color:var(--t3x-ok)}
.t3x-rr-icon-btn.t3x-rr-n{display:inline-flex;align-items:center;gap:4px}
.t3x-rr-spin{animation:t3x-rr-spin 1s linear infinite}
@keyframes t3x-rr-spin{to{transform:rotate(360deg)}}
.t3x-rr-icon-btn{border:0;background:none;color:inherit;font:inherit;padding:0 2px;cursor:pointer;border-radius:4px}
.t3x-rr-icon-btn:hover{color:var(--sidebar-foreground,var(--foreground))}
.t3x-rr-proj{display:flex;align-items:center;gap:6px;padding:8px 8px 3px;font-size:12px;color:var(--t3x-muted);min-width:0}
.t3x-rr-proj-name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.t3x-rr-ic{width:16px;height:16px;border-radius:4px;display:inline-flex;align-items:center;justify-content:center;font-size:8.5px;font-weight:800;flex:none;background:color-mix(in srgb,var(--t3x-info) 22%,transparent);color:var(--t3x-info)}
.t3x-rr-row{display:block;width:100%;box-sizing:border-box;text-align:left;padding:6px 8px;margin:2px 0;border:0;border-radius:7px;color:inherit;font:inherit;background:none;cursor:pointer;position:relative;min-width:0}
.t3x-rr-row:hover,.t3x-rr-row:focus-visible{outline:1px solid var(--border);outline-offset:-1px}
.t3x-rr-stripe{border-left:3px solid var(--c);border-radius:0 7px 7px 0;background:linear-gradient(90deg,color-mix(in srgb,var(--c) 10%,transparent),transparent 60%)}
.t3x-rr-stripe.t3x-rr-team{border-left-style:dashed;background:none}
.t3x-rr-team .t3x-rr-t{color:var(--t3x-muted)}
.t3x-rr-stripe.t3x-rr-none{background:none}
.t3x-rr-none .t3x-rr-num{color:var(--t3x-muted);font-weight:400}
.t3x-rr-row.t3x-rr-open{background-color:var(--contrast-sidebar-row-active,var(--sidebar-row-active,var(--secondary)));box-shadow:inset 0 0 0 1px var(--sidebar-border,var(--border))}
.t3x-rr-row.t3x-rr-open:hover,.t3x-rr-row.t3x-rr-open:focus-visible{outline-color:color-mix(in srgb,currentColor 45%,transparent)}
@media (forced-colors:active){.t3x-rr-row.t3x-rr-open{outline:2px solid;outline-offset:-2px}}
.t3x-rr-line{display:flex;align-items:center;gap:8px;min-width:0}
.t3x-rr-top{align-items:flex-start}
.t3x-rr-t{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.t3x-rr-t2{flex:1;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;min-width:0}
.t3x-rr-num{font-family:var(--font-mono);font-variant-numeric:tabular-nums;font-size:12px;color:var(--c);flex:none}
.t3x-rr-m{font-size:11px;color:var(--t3x-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:1px}
.t3x-rr-thr{color:var(--t3x-info);display:inline-flex;align-items:center;gap:4px}.t3x-rr-thr::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor;flex:none}
.t3x-rr-ts{color:var(--c);display:inline-flex;align-items:center;gap:4px}
.t3x-rr-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.t3x-rr-pend{color:var(--t3x-info);display:inline-flex;align-items:center;gap:4px}
.t3x-rr-spin{width:8px;height:8px;border-radius:50%;border:1.5px solid currentColor;border-right-color:transparent;animation:t3x-rr-spin .8s linear infinite;flex:none}
@keyframes t3x-rr-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.t3x-rr-spin{animation:none;border-right-color:currentColor;opacity:.6}}
.t3x-rr-busy{cursor:progress}
.t3x-rr-ml{display:flex;align-items:center;gap:5px}.t3x-rr-mf{display:flex;align-items:center}.t3x-rr-ml>.t3x-rr-rest,.t3x-rr-mf>.t3x-rr-rest{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}
.t3x-rr-mf>.t3x-rr-rest{white-space:pre}.t3x-rr-no{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}.t3x-rr-no+.t3x-rr-rest{flex-shrink:100000}
.t3x-rr-end{flex:none;display:inline-flex;align-items:center;white-space:pre}.t3x-rr-ml>.t3x-rr-rest+.t3x-rr-end{margin-left:-5px}
.t3x-rr-lab{--l:var(--t3x-muted);--lb:100%;--lt:65%;--db:100%;--dt:65%;flex:0 100000 auto;min-width:0;box-sizing:border-box;border-radius:999px;padding:0 7px;font-size:11px;font-weight:400;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;background:light-dark(color-mix(in srgb,color-mix(in srgb,var(--l) var(--lb),var(--foreground)) 22%,transparent),color-mix(in srgb,color-mix(in srgb,var(--l) var(--db),var(--foreground)) 22%,transparent));color:light-dark(color-mix(in srgb,var(--l) var(--lt),var(--foreground)),color-mix(in srgb,var(--l) var(--dt),var(--foreground)))}
.t3x-rr-lab-long{min-width:6em}
.t3x-rr-labs{display:flex;flex-wrap:wrap;gap:3px;margin:3px 0}.t3x-rr-labs .t3x-rr-lab{flex:none;max-width:100%;border-radius:9px;white-space:normal;overflow-wrap:anywhere}
.t3x-rr-bar{height:3px;border-radius:2px;background:var(--secondary);margin-top:5px;overflow:hidden}
.t3x-rr-bar>i{display:block;height:100%;background:var(--c);border-radius:2px}
.t3x-rr-bar:has(+.t3x-rr-ml),.t3x-rr-bar+.t3x-rr-ml{margin-top:3px}
.t3x-rr-late .t3x-rr-bar{background:color-mix(in srgb,var(--t3x-late) 30%,transparent)}
.t3x-rr-due{flex:none;text-align:right;line-height:1.15}
.t3x-rr-due>b{display:block;font-family:var(--font-mono);font-size:12.5px;color:var(--c);font-weight:600}
.t3x-rr-due>small{font-size:10px;color:var(--t3x-muted)}
.t3x-rr-fill{flex:none;position:relative;font-family:var(--font-mono);font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px;color:var(--c);background:var(--secondary);overflow:hidden;min-width:56px;text-align:center;box-shadow:inset 0 0 0 1px var(--border)}
.t3x-rr-fill>i{position:absolute;inset:0;background:color-mix(in srgb,var(--c) 28%,transparent)}
.t3x-rr-fill>span{position:relative}
.t3x-rr-st{font-size:11px;font-weight:600;color:var(--c);flex:none}
.t3x-rr-badge{font-size:10px;font-weight:700;border-radius:999px;padding:0 6px;background:var(--c);color:var(--background);flex:none}
.t3x-rr-fold{display:flex;align-items:center;gap:5px;width:100%;text-align:left;padding:4px 11px;font:inherit;font-size:11.5px;color:var(--t3x-muted);background:none;border:0;cursor:pointer;border-radius:7px}
.t3x-rr-fold:hover{background:var(--sidebar-row-hover,var(--secondary))}
.t3x-rr-state{padding:6px 11px;font-size:12px;color:var(--t3x-muted);line-height:1.45}
.t3x-rr-err{--c:var(--t3x-warn);border-left:3px solid var(--c);border-radius:0 7px 7px 0;background:color-mix(in srgb,var(--c) 8%,transparent);margin:2px 0}
.t3x-rr-link{border:0;background:none;padding:0;font:inherit;color:var(--t3x-info);cursor:pointer}
.t3x-rr-link:hover{text-decoration:underline}
.t3x-rr-state code{font-family:var(--font-mono);font-size:11px}
.t3x-rr-tip{position:fixed;z-index:60;background:var(--popover);color:var(--popover-foreground,var(--foreground));border:1px solid var(--border);border-radius:8px;box-shadow:0 10px 28px rgba(0,0,0,.3);padding:9px 11px;line-height:1.5;font-size:12px;max-width:320px;pointer-events:none}
.t3x-rr-tip b{font-weight:600}
.t3x-rr-k{color:var(--muted-foreground)}
.t3x-rr-menu{position:fixed;z-index:61;background:var(--popover);color:var(--popover-foreground,var(--foreground));border:1px solid var(--border);border-radius:8px;box-shadow:0 10px 28px rgba(0,0,0,.3);padding:4px;min-width:180px;font-size:12.5px}
.t3x-rr-menu button{display:block;width:100%;text-align:left;border:0;background:none;color:inherit;font:inherit;padding:6px 8px;border-radius:5px;cursor:pointer}
.t3x-rr-menu button:hover{background:var(--secondary)}
.t3x-rr-styles{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:8px;padding:4px 0 4px}
.t3x-rr-opt{border:1px solid var(--border);border-radius:8px;padding:8px;font:inherit;font-size:11.5px;text-align:left;background:var(--card,transparent);color:inherit;cursor:pointer}
.t3x-rr-opt-on{border-color:var(--primary);box-shadow:0 0 0 1px var(--primary)}
.t3x-rr-opt-nm{display:flex;justify-content:space-between;margin-bottom:6px;font-weight:600}
.t3x-rr-opt .t3x-rr-row{padding:4px 6px;cursor:default;font-size:11.5px}
.t3x-rr-seg{display:inline-flex;border:1px solid var(--border);border-radius:7px;overflow:hidden;flex:none;font-size:12px}
.t3x-rr-seg button{border:0;background:none;color:inherit;font:inherit;padding:3px 10px;cursor:pointer}
.t3x-rr-seg button+button{border-left:1px solid var(--border)}
.t3x-rr-seg .t3x-rr-seg-on{background:var(--secondary);font-weight:600}
.t3x-rr-sel{background:var(--secondary);color:inherit;border:1px solid var(--border);border-radius:6px;padding:3px 8px;font:inherit;font-size:12px}
.t3x-rr-hours{display:flex;flex-direction:column;gap:10px;padding:6px 0 2px;font-size:12.5px}
.t3x-rr-zone{display:flex;flex-wrap:wrap;align-items:flex-start;gap:6px 12px}
.t3x-rr-zone-label{color:var(--muted-foreground);line-height:28px}
.t3x-rr-zone-field{display:flex;flex-direction:column;gap:4px;min-width:0}
.t3x-rr-zone-pick .t3x-pk-trigger{min-width:15rem;max-width:22rem}
.t3x-rr-zone-pick .t3x-pk-hint,.t3x-rr-clock .t3x-pk-hint{font-family:var(--font-mono);font-variant-numeric:tabular-nums}
.t3x-rr-days{display:flex;flex-direction:column;gap:4px}
.t3x-rr-day{display:flex;flex-wrap:wrap;align-items:flex-start;gap:4px 10px}
.t3x-rr-day-name{flex:none;width:6rem}
.t3x-rr-day-sw{display:inline-flex;align-items:center;height:28px}
.t3x-rr-day-name,.t3x-rr-dayoff{line-height:28px;white-space:nowrap}
.t3x-rr-day-off .t3x-rr-day-name,.t3x-rr-dayoff{color:var(--muted-foreground)}
.t3x-rr-ranges{display:flex;flex-direction:column;gap:4px;min-width:0;flex:1 1 auto}
.t3x-rr-range{display:flex;flex-wrap:wrap;align-items:center;gap:4px 6px}
.t3x-rr-span{display:inline-flex;align-items:center;gap:6px}
.t3x-rr-to{color:var(--muted-foreground)}
.t3x-rr-clock .t3x-pk-trigger{min-width:5.75rem}
.t3x-rr-clock .t3x-pk-value,.t3x-rr-clock .t3x-pk-label{font-family:var(--font-mono);font-variant-numeric:tabular-nums}
.t3x-rr-ibtn{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border:0;border-radius:6px;background:none;color:var(--muted-foreground);cursor:pointer;flex:none;transition:background-color .15s,color .15s}
.t3x-rr-ibtn:hover{background:var(--secondary);color:var(--foreground)}
.t3x-rr-ibtn:focus-visible{outline:none;box-shadow:0 0 0 1px var(--border);background:var(--secondary)}
.t3x-rr-ibtn:disabled{opacity:.4;cursor:default;background:none}
.t3x-rr-hours-foot{display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-size:12px}
@media (prefers-reduced-motion:reduce){.t3x-rr-ibtn{transition:none}}
.t3x-rr-btn{border:1px solid var(--border);background:var(--secondary);color:inherit;font:inherit;font-size:12px;border-radius:6px;padding:3px 10px;cursor:pointer;flex:none}
.t3x-rr-btn:disabled{opacity:.5;cursor:default}
.t3x-rr-plist{display:flex;flex-direction:column;gap:2px;padding:6px 0 2px}
.t3x-rr-prow{display:flex;align-items:center;gap:10px;padding:6px 0;border-top:1px solid var(--border)}
.t3x-rr-pname{display:flex;flex-direction:column;min-width:0;flex:1}
.t3x-rr-pname b{font-weight:600;font-size:13px}
.t3x-rr-pname .t3x-rr-sub{margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.t3x-rr-min{display:inline-flex;flex-wrap:wrap;align-items:center;gap:5px;font-size:12px;color:var(--muted-foreground)}
.t3x-rr-min .t3x-rr-sel{width:3.6em;color:var(--foreground);font-family:var(--font-mono)}
.t3x-rr-min .t3x-rr-sel::placeholder{color:var(--muted-foreground);opacity:1}
.t3x-rr-hint{font-size:11px;opacity:.75}
.t3x-rr-pcol{flex:none;width:58px;display:inline-flex;justify-content:center;align-items:center}
.t3x-rr-pcol-min{width:150px;justify-content:flex-start}
.t3x-rr-phead{border-top:0;padding:0 0 2px;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted-foreground)}
.t3x-rr-phead .t3x-rr-pname{padding-left:26px}
.t3x-rr-prow-off .t3x-rr-pname,.t3x-rr-prow-off .t3x-rr-ic,.t3x-rr-prow-off .t3x-rr-pcol-min{opacity:.5}
.t3x-rr-min-err{flex-basis:100%}
.t3x-rr-mins{display:flex;flex-wrap:wrap;gap:8px 24px;padding:6px 0 2px;font-size:12.5px}
.t3x-rr-head{padding:12px 0 2px;font-weight:600;font-size:14px}
.t3x-rr-sub{color:var(--muted-foreground);font-size:12.5px;margin-bottom:4px}
`;

  // A label's pill is 22% of GitHub's color for it, its text 65% of that color and 35% of the text
  // color. For very light, very dark and pale colors that isn't readable in one of the themes, so
  // more of the text color is mixed in until the text has 4.5:1 on the pill (and until the pill
  // stands out from the row). `row` is the least favourable row background, with its urgency tint.
  const THEMES = {
    l: { text: [24, 24, 27], row: [236, 236, 236] },
    d: { text: [241, 243, 247], row: [36, 36, 36] },
  };
  const mix = (a, b, percent) => a.map((v, i) => (v * percent + b[i] * (100 - percent)) / 100);
  const luminance = (rgb) => {
    const [r, g, b] = rgb.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a, b) => {
    const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
    return (high + 0.05) / (low + 0.05);
  };

  // GitHub's color ("d1323f") -> the pill's CSS variables, or null (the neutral look). It goes into
  // a style, so nothing but six hex digits gets through.
  function labelStyle(color) {
    if (typeof color !== "string" || !/^[0-9a-f]{6}$/i.test(color)) return null;
    const rgb = [0, 2, 4].map((i) => parseInt(color.slice(i, i + 2), 16));
    const style = { "--l": `#${color.toLowerCase()}` };
    for (const [theme, { text, row }] of Object.entries(THEMES)) {
      const pill = (percent) => mix(mix(rgb, text, percent), row, 22);
      let back = 100;
      while (back > 0 && contrast(pill(back), row) < 1.12) back -= 5;
      let front = 65;
      while (front > 0 && contrast(mix(rgb, text, front), pill(back)) < 4.5) front -= 5;
      style[`--${theme}b`] = `${back}%`;
      style[`--${theme}t`] = `${front}%`;
    }
    return style;
  }

  // A pull request's label, the same in every row style and in the hover card.
  function label(h, name, color) {
    const style = labelStyle(color);
    return h.jsx(
      "span",
      // A short label keeps its own width; a long one may shrink to make room, but not to nothing.
      {
        className: `t3x-rr-lab${name.length > 12 ? " t3x-rr-lab-long" : ""}`,
        ...(style ? { style } : {}),
        children: name,
      },
      name,
    );
  }

  // What the pull request's thread is doing (client.js, threadStateOf): the row's word for it, its
  // urgency color, and its icon, a filled circle with the sign in the background's color (12px, in
  // place of the dot of a thread with nothing to tell). "working" has the spinner of "Preparing…".
  // "again" is no result, so it has a line icon: an arrow turning back. `said` is what a screen
  // reader says before the word, instead of "thread".
  const THREAD_STATES = {
    working: { text: "working", tone: "info", sign: null },
    done: { text: "done", tone: "ok", sign: "M4.8 8.2l2.2 2.2 4.2-4.6" },
    needs: { text: "needs you", tone: "warn", sign: "M8 4.4v4.2M8 11.3v.2" },
    failed: { text: "failed", tone: "late", sign: "M5.6 5.6l4.8 4.8M10.4 5.6l-4.8 4.8" },
    again: {
      text: "requested again",
      tone: "info",
      line: "M6 9.6L2.6 6.2 6 2.8M2.6 6.2h7.2a3.6 3.6 0 0 1 0 7.2H7",
      said: "review",
    },
  };
  function threadIcon({ jsx, jsxs }, state) {
    const { sign, line } = THREAD_STATES[state];
    if (!sign && !line) return jsx("i", { className: "t3x-rr-spin", "aria-hidden": true });
    return jsxs("svg", {
      className: "t3x-rr-ico",
      viewBox: "0 0 16 16",
      width: 12,
      height: 12,
      "aria-hidden": true,
      fill: "none",
      strokeWidth: 1.8,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      children: line
        ? [jsx("path", { d: line, stroke: "currentColor" }, "line")]
        : [
            jsx("circle", { cx: 8, cy: 8, r: 7, fill: "currentColor" }, "circle"),
            jsx("path", { d: sign, stroke: "var(--background)" }, "sign"),
          ],
    });
  }

  // `h`: { jsx, jsxs } (React's runtime). `m`: a row model:
  //   { tone: ok|warn|late|team|none|info|wait, number, title, timer: { short, clock }, label, labelColor, author,
  //     thread, threadState? (THREAD_STATES; without one the row says "thread"), fraction (0..1 of the limit used), due, dueSub, limitText, status?, badge?,
  //     pending? (a new thread's checkout or setup under way: "Preparing…", "Running setup…"),
  //     open? (its thread is the one T3 shows now) }
  // `handlers`: props for the row's button (onClick, onContextMenu, onMouseEnter, ...).
  function row(h, m, style, handlers = {}) {
    const { jsx, jsxs } = h;
    const span = (className, children, key) => jsx("span", { className, children }, key);
    const title = `#${m.number} ${m.title}`;
    // The label's pill first (if any), then the details with a "·" between them, then the thread's
    // mark. In a narrow sidebar the label gives way first, then the details; the mark never does.
    const meta = (parts, withLabel = false, mark = null) => {
      const children = [];
      for (const part of parts.filter(Boolean)) {
        if (children.length) children.push(" · ");
        children.push(part);
      }
      if (withLabel && m.label)
        return jsxs("div", {
          className: "t3x-rr-m t3x-rr-ml",
          children: [
            label(h, m.label, m.labelColor),
            children.length ? jsxs("span", { className: "t3x-rr-rest", children }) : null,
            mark ? end(children.length > 0, mark) : null,
          ],
        });
      if (mark)
        return jsxs("div", {
          className: "t3x-rr-m t3x-rr-mf",
          children: [
            children.length ? jsxs("span", { className: "t3x-rr-rest", children }) : null,
            end(children.length > 0, mark),
          ],
        });
      return children.length ? jsxs("div", { className: "t3x-rr-m", children }) : null;
    };
    const end = (after, mark) =>
      jsxs("span", { className: "t3x-rr-end", children: [after ? " · " : null, mark] }, "end");
    const known = THREAD_STATES[m.threadState];
    const threadMark = m.pending
      ? jsxs(
          "span",
          { className: "t3x-rr-pend", children: [jsx("i", { className: "t3x-rr-spin" }), m.pending] },
          "pending",
        )
      : m.thread && known
        ? jsxs(
            "span",
            {
              className: `t3x-rr-ts t3x-rr-${known.tone}`,
              // Read out as "thread done": the thread is, not the pull request.
              children: [threadIcon(h, m.threadState), span("t3x-rr-sr", `${known.said ?? "thread"} `), known.text],
            },
            "thread",
          )
        : m.thread
          ? span("t3x-rr-thr", "thread", "thread")
          : null;
    const team = m.tone === "team";
    const timer = m.timer?.short ?? "";
    const base = `t3x-rr-row t3x-rr-${m.tone}${m.pending ? " t3x-rr-busy" : ""}${m.open ? " t3x-rr-open" : ""}`;
    // A div with the button role, as T3's own sidebar rows: a <button> can't hold block content.
    const button = (className, children) =>
      jsxs("div", {
        role: "button",
        tabIndex: 0,
        className: `${base} ${className}`,
        "data-t3x-review": m.key,
        ...(m.pending ? { "aria-busy": "true" } : {}),
        ...(m.open ? { "aria-current": "page" } : {}),
        onKeyDown: (event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          handlers.onClick?.(event);
        },
        ...handlers,
        children,
      });

    if (m.status !== undefined) {
      // A pull request of the user's own: status instead of a timer.
      return button("t3x-rr-stripe", [
        jsxs("div", {
          className: "t3x-rr-line",
          children: [
            span("t3x-rr-t", title),
            m.badge ? span("t3x-rr-badge", String(m.badge)) : null,
            span("t3x-rr-st", m.status),
          ],
        }),
        meta([m.detail], false, threadMark),
      ]);
    }
    // A project without review time: always a plain grey stripe with the request's age.
    if (m.tone === "none") style = "stripe";
    if (style === "deadline") {
      return button("", [
        jsxs("div", {
          className: "t3x-rr-line t3x-rr-top",
          children: [
            jsxs("div", {
              className: "t3x-rr-t",
              children: [jsx("div", { className: "t3x-rr-t", children: title }), meta([m.author], true, threadMark)],
            }),
            team
              ? span("t3x-rr-num", "team")
              : jsxs("div", {
                  className: "t3x-rr-due",
                  children: [jsx("b", { children: m.due || "—" }), jsx("small", { children: m.dueSub })],
                }),
          ],
        }),
      ]);
    }
    if (style === "pill") {
      const percent = Math.round(Math.min(1, Math.max(0, m.fraction ?? 0)) * 100);
      return button("", [
        jsxs("div", {
          className: "t3x-rr-line",
          children: [
            span("t3x-rr-t t3x-rr-m t3x-rr-mf", [
              span("t3x-rr-no", `#${m.number}`, "number"),
              m.author ? span("t3x-rr-rest", ` · ${m.author}`, "rest") : null,
              threadMark ? end(true, threadMark) : null,
            ]),
            team
              ? span("t3x-rr-num", "team")
              : jsxs("span", {
                  className: "t3x-rr-fill",
                  children: [jsx("i", { style: { width: `${percent}%` } }), jsx("span", { children: timer })],
                }),
          ],
        }),
        jsx("div", { className: "t3x-rr-t2", children: m.title }),
        meta([], true),
      ]);
    }
    if (style === "bar") {
      const percent = Math.round(Math.min(1, Math.max(0, m.fraction ?? 0)) * 100);
      return button("", [
        jsxs("div", {
          className: "t3x-rr-line t3x-rr-top",
          children: [
            jsx("span", { className: "t3x-rr-t2", children: title }),
            span("t3x-rr-num", team ? "team" : (m.timer?.clock ?? timer)),
          ],
        }),
        team ? null : jsx("div", { className: "t3x-rr-bar", children: jsx("i", { style: { width: `${percent}%` } }) }),
        meta([m.author, m.limitText], true, threadMark),
      ]);
    }
    // Stripe: one line of title and timer, then the urgency label (only when it set the limit), the
    // author and whether a thread exists.
    return button("t3x-rr-stripe", [
      jsxs("div", {
        className: "t3x-rr-line",
        children: [span("t3x-rr-t", title), span("t3x-rr-num", team ? "team" : timer)],
      }),
      meta([team && m.teams, m.author], !team, threadMark),
    ]);
  }

  // Made-up rows for the style previews in Labs.
  const SAMPLES = [
    {
      key: "sample-1",
      tone: "late",
      number: 231,
      title: "Migrate checkout",
      timer: { short: "+1h 05m", clock: "+1:05" },
      label: "P0 Critical",
      labelColor: "d1323f",
      author: "alex-m",
      thread: false,
      fraction: 1,
      due: "11:15",
      dueSub: "1h 05m ago",
      limitText: "1h limit",
    },
    {
      key: "sample-2",
      tone: "ok",
      number: 223,
      title: "Retry payments",
      timer: { short: "5h 40m", clock: "5:40" },
      label: null,
      author: "jordan-k",
      thread: false,
      fraction: 0.3,
      due: "Thu 10:40",
      dueSub: "5h 40m work",
      limitText: "8h limit",
    },
  ];

  return { STYLES, CSS, row, label, labelStyle, threadIcon, THREAD_STATES, SAMPLES };
}
