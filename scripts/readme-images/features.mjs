// The pictures under "What you get" in the README, as HTML. Everything in them is made up.
export const PICTURE = { width: 380, height: 240 };

const DARK = {
  ink: "#f4f5f8",
  muted: "#a3a9b8",
  panel: "#12141b",
  border: "#ffffff1f",
  shadow: "#0006",
  row: "#ffffff0a",
  rowBorder: "#ffffff12",
  line: "#ffffff14",
  button: "#ffffff2b",
  red: "#f87171",
  amber: "#fbbf24",
  green: "#34d399",
  pink: "#f472b6",
  orange: "#fb923c",
  blue: "#60a5fa",
  shop: "#5b7cff",
  bookings: "#2dd4bf",
  notes: "#fbbf24",
};
const LIGHT = {
  ink: "#141824",
  muted: "#5b6475",
  panel: "#ffffff",
  border: "#14182418",
  shadow: "#1418242e",
  row: "#f4f6fa",
  rowBorder: "#e4e8f0",
  line: "#e6e9f0",
  button: "#cfd5e1",
  red: "#c92a35",
  amber: "#a15c00",
  green: "#13804a",
  pink: "#be185d",
  orange: "#b45309",
  blue: "#1d4ed8",
  shop: "#4a66f0",
  bookings: "#0e9484",
  notes: "#c97a00",
};

const css = (c) => `
* { box-sizing: border-box }
html, body { margin: 0; background: transparent }
.art { width: ${PICTURE.width}px; height: ${PICTURE.height}px; border-radius: 12px; position: relative; overflow: hidden;
  color: ${c.ink}; font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif }
.panel { position: absolute; top: 26px; min-height: 224px; background: ${c.panel}; border: 1px solid ${c.border};
  border-radius: 12px; padding: 14px; box-shadow: 0 14px 34px ${c.shadow} }
.line { display: flex; justify-content: space-between; align-items: center; gap: 8px; white-space: nowrap }
.head { font-weight: 600; margin-bottom: 9px }
.muted { color: ${c.muted} }
.review { border-left: 3px solid; background: ${c.row}; border-radius: 6px; padding: 6px 9px; margin-bottom: 7px }
.review span { color: ${c.ink} }
.label { display: inline-block; font-size: 11.5px; border-radius: 5px; padding: 0 6px; margin-top: 3px }
.big { font-size: 25px; font-weight: 600; line-height: 1.3 }
.pill { border: 1px solid ${c.button}; border-radius: 7px; padding: 2px 9px }
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 5px }
.item { background: ${c.row}; border: 1px solid ${c.rowBorder}; border-radius: 8px; padding: 6px 10px; margin-bottom: 7px }
.item b { display: block; font-weight: 500 }
.item span { color: ${c.muted}; font-size: 12px }
.item.on { background: #2f4fd6; border-color: #6b86ff; color: #fff }
.item.on span { color: #dbe2ff }
.slot { height: 48px; border: 1.5px dashed ${c.shop}; border-radius: 8px; margin-bottom: 7px }
.lift { position: absolute; left: 30px; right: 2px; top: 76px; transform: rotate(-2deg); box-shadow: 0 10px 22px ${c.shadow} }
.cursor { position: absolute; width: 18px }
.button { border: 1px solid ${c.button}; border-radius: 7px; padding: 4px 11px; font-weight: 500; white-space: nowrap }
.button.main { background: #3b5bff; border-color: transparent; color: #fff }
.setting { padding: 7px 0; border-top: 1px solid ${c.line} }
.switch { width: 28px; height: 16px; border-radius: 9px; background: #3b5bff; position: relative }
.switch::after { content: ""; position: absolute; right: 2px; top: 2px; width: 12px; height: 12px; border-radius: 50%; background: #fff }
`;

const CURSOR = `<path d="M2 1v18l5-4.5 3.5 8 3.5-1.6-3.5-7.7H18Z" fill="#fff" stroke="#111" stroke-width="1.5"/>`;
const cursor = (right, top) =>
  `<svg class="cursor" style="right:${right}px;top:${top}px" viewBox="0 0 20 24">${CURSOR}</svg>`;
const item = (name, text, more = "") => `<div class="item${more}"><b>${name}</b><span>${text}</span></div>`;

// Each picture: the two colours behind the panel (dark, light), the panel's left and right margin, its content.
const PICTURES = {
  "review-reminders": {
    dark: "#4c3fd1, #1b1d3a",
    light: "#8f85f2, #dcd9fd",
    side: "13%",
    draw(c) {
      const review = (color, name, time, label, labelColor) => `<div class="review" style="border-color:${color}">
        <div class="line"><span>${name}</span><b style="color:${color}">${time}</b></div>
        <div class="label" style="color:${labelColor};background:${labelColor}22">${label}</div></div>`;
      return `<div class="line head"><span>Reviews</span><span class="muted">3</span></div>
        ${review(c.red, "#231 New payment page", "+1h 05m", "Critical", c.pink)}
        ${review(c.amber, "#219 Export orders", "48m", "Urgent", c.orange)}
        ${review(c.green, "#223 Retry failed emails", "5h 40m", "Low", c.blue)}`;
    },
  },
  "usage-by-project": {
    dark: "#1d4ed8, #101a3a",
    light: "#6f97f5, #d5e1fd",
    side: "8%",
    draw(c) {
      const shop = "M0 62C25 58 30 20 55 24S95 66 120 50S160 10 185 18S235 44 280 8";
      const project = (color, name) => `<span><i class="dot" style="background:${color}"></i>${name}</span>`;
      return `<div class="line"><span class="muted">Last 30 days</span><span class="pill">All projects</span></div>
        <div class="big">$1,615</div>
        <svg viewBox="0 0 280 92" style="width:100%;display:block;margin-bottom:6px">
          <path stroke="${c.line}" d="M0 20H280M0 52H280M0 84H280"/>
          <path d="${shop}V92H0Z" fill="${c.shop}22"/>
          <g fill="none" stroke-width="2.5" stroke-linecap="round">
            <path stroke="${c.shop}" d="${shop}"/>
            <path stroke="${c.bookings}" d="M0 76C40 70 60 52 90 58S150 74 180 56S240 40 280 46"/>
            <path stroke="${c.notes}" d="M0 82C50 80 80 70 120 76S200 80 280 66"/>
          </g>
        </svg>
        <div class="line muted" style="justify-content:flex-start;gap:12px">
          ${project(c.shop, "Shop")}${project(c.bookings, "Bookings")}${project(c.notes, "Notes")}</div>`;
    },
  },
  "quick-actions": {
    dark: "#7c3aed, #201437",
    light: "#ab82f5, #e6dafd",
    side: "16%",
    draw: () => `<div class="line head"><span>Quick actions</span><span class="muted">+</span></div>
      ${item("Review this PR", "Read it and list the problems")}
      ${item("Fix review comments", "Answer, fix and push", " on")}
      ${item("Update the docs", "Check what changed")}
      ${cursor(34, 114)}`,
  },
  "new-branch": {
    dark: "#0369a1, #0d2036",
    light: "#5fb0dd, #d3eaf7",
    side: "14%",
    draw: (c) => {
      const field = (name, value) => `<div class="line" style="margin-top:9px"><span class="muted">${name}</span>
        <span style="border:1px solid ${c.border};background:${c.row};border-radius:6px;padding:3px 9px">${value}</span></div>`;
      return `<div class="line head"><span>New branch</span></div>
        ${field("Branch", "<b>SHOP-214</b>")}${field("From", "development")}${field("Then send", "Implement issue")}
        <div class="line" style="justify-content:flex-end;margin-top:14px"><span class="button main">Create</span></div>
        ${cursor(26, 168)}`;
    },
  },
  "pinned-drag": {
    dark: "#0f766e, #0c2430",
    light: "#4fb3a9, #cdebe7",
    side: "16%",
    draw: () => `<div class="line head"><span>Pinned</span></div>
      ${item("Release checklist", "Website")}
      <div class="slot"></div>
      ${item("Invoice rounding", "Shop")}
      ${item("Dark mode colours", "Website", " on lift")}
      ${cursor(18, 106)}`,
  },
  "safe-updates": {
    dark: "#b45309, #2c1a17",
    light: "#e8a45c, #fae6cf",
    side: "9%",
    draw: () => `<div style="padding:16px 4px 0">
      <div style="font-size:16px;font-weight:600">Update T3 Code now?</div>
      <div class="muted" style="margin:7px 0 10px">These don't work with the new version yet:</div>
      <div>• Reviews in the sidebar</div><div>• Quick actions</div>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:20px">
        <span class="button">Update anyway</span><span class="button main">Wait for the fix</span></div></div>`,
  },
  settings: {
    dark: "#475569, #151a26",
    light: "#93a1b5, #dfe5ed",
    side: "12%",
    draw: () =>
      `<div class="line head"><span>T3 Code Extras</span></div>` +
      ["Review reminders", "Usage by project", "Quick actions", "Drag pinned threads", "Update notice"]
        .map((name) => `<div class="line setting"><span>${name}</span><i class="switch"></i></div>`)
        .join(""),
  },
};

export const pictures = Object.keys(PICTURES);

export function picture(name, dark) {
  const { side, draw, ...colours } = PICTURES[name];
  const c = dark ? DARK : LIGHT;
  return `<!doctype html><meta charset="utf-8"><style>${css(c)}</style>
    <div class="art" style="background:linear-gradient(145deg, ${dark ? colours.dark : colours.light})">
    <div class="panel" style="left:${side};right:${side}">${draw(c)}</div></div>`;
}
