// Draws the README's banner and pictures into docs/images/readme-*.png, each for the dark and the light
// theme, at twice the size they are shown in.
//
//   npm run readme-images
//
// PNG and not SVG: an SVG in a README can't load a font, so its text would be wider or narrower on other
// systems. Needs macOS (for its system font) and Google Chrome; CHROME=/path/to/chrome uses another
// Chromium. Chrome runs without a window, with a throwaway profile.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BANNER, banner } from "./banner.mjs";
import { PICTURE, picture, pictures } from "./features.mjs";

const chrome = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const images = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../docs/images");
const bare = (svg) => `<!doctype html><meta charset="utf-8"><style>body{margin:0}svg{display:block}</style>${svg}`;

const work = fs.mkdtempSync(path.join(os.tmpdir(), "readme-images-"));
try {
  for (const theme of ["dark", "light"]) {
    const dark = theme === "dark";
    draw(`readme-banner-${theme}`, bare(banner(dark)), BANNER);
    for (const name of pictures) draw(`readme-${name}-${theme}`, picture(name, dark), PICTURE);
  }
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}

function draw(name, html, { width, height }) {
  const page = path.join(work, `${name}.html`);
  const file = path.join(images, `${name}.png`);
  fs.writeFileSync(page, html);
  execFileSync(
    chrome,
    [
      "--headless",
      "--disable-gpu",
      "--hide-scrollbars",
      "--no-first-run",
      `--user-data-dir=${path.join(work, "profile")}`,
      "--force-device-scale-factor=2",
      "--default-background-color=00000000", // the round corners stay see-through
      `--window-size=${width},${height}`,
      `--screenshot=${file}`,
      pathToFileURL(page).href,
    ],
    { stdio: "ignore", timeout: 60_000 },
  );
  console.log(`${path.relative(process.cwd(), file)} ${Math.round(fs.statSync(file).size / 1024)} KB`);
}
