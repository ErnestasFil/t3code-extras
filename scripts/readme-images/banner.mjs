// The banner at the top of the README, as SVG, for the dark or the light theme.
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";

const DARK = {
  background: ["#0d1017", "#151a26"],
  halo: 0.24,
  ink: "#f2f4f8",
  muted: "#9aa3b5",
  pill: "#222a3b",
  card: "#1b2130",
  line: "#2a3245",
  row: "#242c3e",
  red: "#ff6b70",
  amber: "#f5a524",
  green: "#34c77b",
  violet: "#7c6cff",
  teal: "#2dc7b5",
  yellow: "#f5b944",
};
const LIGHT = {
  background: ["#f7f8fb", "#eef1f7"],
  halo: 0.13,
  ink: "#141824",
  muted: "#5b6475",
  pill: "#e4e9f3",
  card: "#ffffff",
  line: "#dfe3ec",
  row: "#f1f4f9",
  red: "#c92a35",
  amber: "#a15c00",
  green: "#13804a",
  violet: "#6a58f5",
  teal: "#0e9484",
  yellow: "#c97a00",
};

export const BANNER = { width: 1280, height: 400 };

export function banner(dark) {
  const c = dark ? DARK : LIGHT;
  const text = (x, y, words, size, { fill = c.ink, weight = 400, anchor = "start", more = "" } = {}) =>
    `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}"${more}>${words}</text>`;
  const box = (x, y, width, height, radius, fill, more = "") =>
    `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${radius}" fill="${fill}"${more}/>`;
  const line = (d, color) => `<path d="${d}" fill="none" stroke="${color}" stroke-width="3" stroke-linecap="round"/>`;
  const border = ` stroke="${c.line}"`;

  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="400" viewBox="0 0 1280 400">`,
    `<defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c.background[0]}"/><stop offset="1" stop-color="${c.background[1]}"/></linearGradient>
      <linearGradient id="glow"><stop offset="0" stop-color="#7c6cff"/><stop offset="1" stop-color="#3ea6ff"/></linearGradient>
      <linearGradient id="area" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c.violet}" stop-opacity=".32"/><stop offset="1" stop-color="${c.violet}" stop-opacity="0"/></linearGradient>
      <radialGradient id="halo" cx=".82" cy=".2" r=".6"><stop offset="0" stop-color="#7c6cff" stop-opacity="${c.halo}"/><stop offset="1" stop-color="#7c6cff" stop-opacity="0"/></radialGradient>
    </defs>`,
    box(0, 0, 1280, 400, 20, "url(#bg)"),
    box(0, 0, 1280, 400, 20, "url(#halo)"),
    box(60, 74, 48, 6, 3, "url(#glow)"),
    text(57, 148, "T3 Code Extras", 64, { weight: 700, more: ' letter-spacing="-1.5"' }),
    text(60, 194, "Extra features for the T3 Code desktop app,", 23, { fill: c.muted }),
    text(60, 225, "kept up to date for you.", 23, { fill: c.muted }),
  ];

  // The feature names, each with the width of its pill.
  const pills = [
    [258, ["Reviews", 102], ["Usage by project", 176], ["Quick actions", 148]],
    [306, ["Drag pinned threads", 202], ["Safe updates", 142]],
  ];
  for (const [y, ...row] of pills) {
    let x = 60;
    for (const [name, width] of row) {
      out.push(box(x, y, width, 38, 19, c.pill));
      out.push(text(x + width / 2, y + 25, name, 17, { weight: 500, anchor: "middle" }));
      x += width + 10;
    }
  }

  // Usage
  out.push(box(660, 36, 560, 176, 14, c.card, border));
  out.push(text(682, 66, "Usage", 17, { weight: 600 }));
  out.push(text(1198, 66, "Last 30 days", 15, { fill: c.muted, anchor: "end" }));
  let x = 742;
  for (const [name, color, width] of [
    ["Shop", c.violet, 66],
    ["Bookings", c.teal, 96],
    ["Notes", c.yellow, 70],
  ]) {
    out.push(`<circle cx="${x + 12}" cy="60" r="5" fill="${color}"/>`, text(x + 23, 66, name, 15, { fill: c.muted }));
    x += width + 10;
  }
  const shop =
    "M682 164C715 160 724 108 758 112S806 160 842 146S896 88 932 98S984 146 1022 130S1078 84 1112 92S1166 128 1198 88";
  out.push(
    `<path d="${shop}V196H682Z" fill="url(#area)"/>`,
    line("M682 190C740 186 770 172 816 178S900 188 950 176S1040 168 1088 174S1160 180 1198 164", c.yellow),
    line(
      "M682 180C726 178 750 146 792 152S860 176 906 160S984 128 1024 144S1108 162 1140 146S1180 132 1198 134",
      c.teal,
    ),
    line(shop, c.violet),
  );

  // Reviews
  out.push(box(660, 226, 310, 142, 14, c.card, border), text(682, 254, "Reviews", 17, { weight: 600 }));
  for (const [y, name, time, color] of [
    [264, "New payment page", "+1h 05m", c.red],
    [298, "Export orders", "48m", c.amber],
    [332, "Retry emails", "5h 40m", c.green],
  ])
    out.push(
      box(674, y, 282, 29, 6, color, ' fill-opacity=".12"'),
      box(674, y, 4, 29, 2, color),
      text(688, y + 20, name, 15),
      text(946, y + 20, time, 15, { fill: color, weight: 600, anchor: "end" }),
    );

  // Pinned, while one is dragged
  out.push(
    box(984, 226, 236, 142, 14, c.card, border),
    text(1006, 254, "Pinned", 17, { weight: 600 }),
    box(998, 264, 208, 29, 6, c.row),
    text(1010, 284, "Release plan", 15),
    `<rect x="998.75" y="298.75" width="206.5" height="27.5" rx="6" fill="none" stroke="${c.violet}" stroke-width="1.5" stroke-dasharray="5 4"/>`,
    box(998, 332, 208, 29, 6, c.row),
    text(1010, 352, "Invoice fixes", 15),
    `<g transform="rotate(-3 1110 312)">${box(1012, 296, 204, 31, 7, "#5b4be0")}${text(1024, 317, "Dark mode", 15, { fill: "#ffffff", weight: 600 })}</g>`,
    `<path transform="translate(1176 306)" d="M0 0v19l5-4.5 3.5 8 3.7-1.6-3.6-7.9h7Z" fill="#fff" stroke="#111" stroke-width="1.4" stroke-linejoin="round"/>`,
    "</svg>",
  );
  return out.join("\n");
}
