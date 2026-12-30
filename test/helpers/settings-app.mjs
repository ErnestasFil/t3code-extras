// T3 Code's whole app in headless Chrome, open on a settings page, for test/app/settings-page.test.mjs: its
// own router, sidebar and pages, with the extras' settings patched in. Made up are the desktop shell
// (window.desktopBridge) and the few answers of T3's server the app waits for; there are no projects.
import path from "node:path";
import { features } from "../../src/features/index.mjs";
import { CLIENT_ASSETS } from "../../src/features/assets.mjs";
import {
  settingsFeature,
  settingsNavigationFeature,
  settingsRouteFeature,
} from "../../src/features/settings/index.mjs";
import { openPage } from "./t3-page.mjs";

const SETTINGS = [settingsRouteFeature, settingsNavigationFeature, settingsFeature];

// The settings' patched chunks: { id: { file, code } }.
export async function patchedSettings(archive) {
  const built = features.map((f) => f.id).filter((id) => !SETTINGS.some((f) => f.id === id));
  const patched = {};
  for (const feature of SETTINGS) {
    const file = feature.findTarget(archive);
    const { code } = await feature.build(archive.readText(file), { archive, built: [...built], relPath: file });
    patched[feature.id] = { file, code };
    built.push(feature.id);
  }
  return patched;
}

// In the page, before T3's code.
function madeUpShell({ desktop, stored }) {
  // Welcomed already: no first-run pages.
  const settings = { onboardingCompletedAt: "2026-01-01T00:00:00.000Z" };
  localStorage.setItem("t3code:client-settings:v1", JSON.stringify(settings));
  for (const [key, value] of Object.entries(stored)) localStorage.setItem(key, value);
  if (!desktop) return;
  const answers = {
    getLocalEnvironmentBootstraps: [],
    getAppBranding: null,
    getSystemLocale: null,
    supportedLocales: Promise.resolve([]),
    getClientSettings: Promise.resolve(settings),
  };
  const answer = (name) => (name in answers ? answers[name] : /^on[A-Z]/.test(name) ? () => {} : Promise.resolve(null));
  // Everything else T3 asks its shell for, however deep: nothing to say.
  const part = (name) =>
    new Proxy(() => answer(name), {
      get: (_own, key) => (key === "then" || typeof key === "symbol" ? undefined : part(key)),
    });
  window.desktopBridge = part("");
}

const ANSWERS = {
  "/.well-known/t3/environment": {
    environmentId: "local",
    label: "Demo Mac",
    platform: { os: "darwin", arch: "arm64" },
    serverVersion: "0.0.1",
    capabilities: { repositoryIdentity: true },
  },
  "/api/auth/session": {
    authenticated: true,
    auth: {
      policy: "desktop-managed-local",
      bootstrapMethods: ["desktop-bootstrap"],
      sessionMethods: ["browser-session-cookie"],
      sessionCookieName: "t3",
    },
    scopes: ["orchestration:read"],
    sessionMethod: "browser-session-cookie",
    expiresAt: "2099-01-01T00:00:00.000Z",
  },
};

export const ENTRY = `document.querySelector('[data-settings-section="/settings/t3code-extras"]')`;

// `patched`: from patchedSettings, or null for T3 as it is. `desktop`: as T3's desktop app, which keeps its
// address in the hash; else as in a browser.
export async function openSettings(
  archive,
  { patched, at = "/settings/labs", desktop = true, stored = {}, patience = 5000, ...size } = {},
) {
  const main = archive.list(CLIENT_ASSETS).find((name) => /^main-[\w-]+\.js$/.test(name));
  const mainFile = `${CLIENT_ASSETS}/${main}`;
  const scripts = new Map([[mainFile, archive.readText(mainFile)]]);
  for (const { file, code } of Object.values(patched ?? {})) scripts.set(file, code);
  const address = desktop ? `/#${at}` : at;
  const html = archive
    .readText(`${path.posix.dirname(CLIENT_ASSETS)}/index.html`)
    .replace(/(src|href)="\.\//g, '$1="/')
    .replace(
      "<head>",
      () =>
        `<head><script>if(location.pathname==="/"&&!location.hash)history.replaceState(null,"",${JSON.stringify(address)});(${madeUpShell.toString()})(${JSON.stringify({ desktop, stored })})</script>`,
    );
  const own = await openPage(archive, {
    html,
    scripts,
    isDrawn: `document.querySelector('[data-settings-section="/settings/labs"]') && document.querySelector('[role="switch"]')`,
    answer: (_request, response, name) => {
      const page = !name.startsWith("/api/") && !name.startsWith("/.well-known/") && !path.extname(name);
      if (!page && !(name in ANSWERS)) return false;
      response.writeHead(200, { "content-type": page ? "text/html" : "application/json" });
      response.end(page ? html : JSON.stringify(ANSWERS[name]));
      return true;
    },
    ...size,
  });
  const { evaluate, send } = own;
  // `what`: what is waited for, in words.
  const until = async (expression, what = expression) => {
    for (const end = Date.now() + patience; Date.now() < end; await new Promise((done) => setTimeout(done, 20)))
      if (await evaluate(`Boolean(${expression})`).catch(() => false)) return;
    throw new Error(`waited too long for: ${what}\n${await evaluate("document.body.innerText")}\n${own.errors}`);
  };
  // A real click in the middle of the element.
  const click = async (find) => {
    const { x, y } = await evaluate(
      `(() => { const e = ${find}; e.scrollIntoView({ block: "center" }); const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`,
    );
    for (const type of ["mousePressed", "mouseReleased"])
      await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  };
  return { ...own, until, click };
}
