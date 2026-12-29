// The Quick actions block of the thread panel, or its tab of the extras settings, in headless Chrome, for
// test/app/quick-actions-page.test.mjs and the pictures in the docs.
//
// Real are T3's chunks with the patch: T3's React, its panel section, settings rows and styles. Made up are
// the list of projects and the panel's frame. No thread is open, so nothing can be sent.
import { features } from "../../src/features/index.mjs";
import { CLIENT_ASSETS } from "../../src/features/assets.mjs";
import { quickActionsFeature } from "../../src/features/quick-actions/index.mjs";
import { CLIENT as PANEL } from "../../src/features/quick-actions/locate.mjs";
import { settingsFeature } from "../../src/features/settings/index.mjs";
import { CLIENT as SETTINGS } from "../../src/features/settings/locate.mjs";
import { openPage, stylesheets } from "./t3-page.mjs";

const KEY = "t3code-extras:quick-actions:v1";

const replaced = (code, from, to) => {
  if (code.split(from).length !== 2) throw new Error(`test page: ${from} found ${code.split(from).length - 1}x`);
  return code.replace(from, () => to);
};

async function patched(archive, feature, client, plan) {
  const file = feature.findTarget(archive);
  const built = features.map((f) => f.id).filter((id) => id !== feature.id);
  const { code, plan: found } = await feature.build(archive.readText(file), { archive, built, relPath: file });
  const page = plan(code, found.bindings);
  return {
    file,
    code: `${page}\n;globalThis.__madeUp.handles({client:${client},jsx:${found.bindings.jsx}.jsx,PageWrapper:${found.bindings.PageWrapper ?? null}});`,
  };
}
const madeUpProjects = (code, { useProjects }) =>
  replaced(
    code,
    `get useProjects(){return ${useProjects}}`,
    "get useProjects(){return ()=>globalThis.__madeUp.projects}",
  );

export const panelPage = (archive) => patched(archive, quickActionsFeature, PANEL, madeUpProjects);
export const settingsPage = (archive) =>
  patched(archive, settingsFeature, SETTINGS, (code, bindings) =>
    // Its links need T3's router, which isn't there.
    madeUpProjects(code, bindings).replace(/get (useNavigate|Link)\(\)\{return [^}]*\}/g, "get $1(){return null}"),
  );

// In the page. `panels`: [{ projectId, width, height? }], or none for the settings. With a height it scrolls.
function madeUpPage({ projects, panels }) {
  const madeUp = (globalThis.__madeUp = {
    projects,
    handles: (own) => (Object.assign(madeUp, own), madeUp.ReactDOM && madeUp.show()),
    root: (ReactDOM, element) => (Object.assign(madeUp, { ReactDOM, element }), madeUp.client && madeUp.show()),
    show() {
      const { client, jsx, PageWrapper, ReactDOM, element } = madeUp;
      const frame = ({ projectId, width, height }, i) =>
        jsx(
          "div",
          {
            className: "rounded-xl border border-border bg-background",
            style: { width, height, alignSelf: "flex-start", overflow: height ? "auto" : "hidden" },
            "data-panel": i,
            children: jsx(client.Block, { environmentId: "local", threadId: `t${i}`, projectId }),
          },
          i,
        );
      const page = panels
        ? jsx("div", { style: { display: "flex", gap: 16, padding: 16 }, children: panels.map(frame) })
        : jsx("div", {
            style: { display: "flex", height: "100vh" },
            children: jsx(PageWrapper, { children: jsx(client.internals.Page, {}) }),
          });
      // T3's own shell (its texts), with the page alone in place of the routes.
      const inPlace = (outer, children) => ({ ...outer, props: { ...outer.props, children } });
      const app = element.props.children;
      function Shell() {
        const outer = app.type(app.props);
        const inner = outer.props.children;
        const [, routes] = inner.props.children;
        return inPlace(outer, inPlace(inner, inPlace(routes.type(routes.props), page)));
      }
      ReactDOM.createRoot(document.getElementById("root")).render({ ...element, type: Shell, props: {} });
    },
  });
}

const repository = (owner, name) => ({ canonicalKey: `github.com/${owner}/${name}`, displayName: `${owner}/${name}` });
export const PROJECTS = [
  ["web", "acme"],
  ["mobile", "acme"],
  ["docs", "acme"],
  ["api", "acme"],
  ["customer-portal-and-billing-service", "acme-international"],
].map(([id, owner]) => ({ id, environmentId: "local", title: id, repositoryIdentity: repository(owner, id) }));

export async function openQuickActionsPage(
  archive,
  { page, actions, panels, projects = PROJECTS, stored = {}, ...size },
) {
  const main = archive.list(CLIENT_ASSETS).find((name) => /^main-[\w-]+\.js$/.test(name));
  const kept = { ...stored, ...(actions ? { [KEY]: JSON.stringify({ actions }) } : {}) };
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
${stylesheets(archive)}
<style>html,body{margin:0}body{overflow:auto!important}</style></head><body><div id="root"></div>
<script>for (const [key, value] of Object.entries(${JSON.stringify(kept)})) localStorage.setItem(key, value);</script>
<script>(${madeUpPage.toString()})(${JSON.stringify({ projects, panels })})</script>
<script type="module">import "/assets/${main}"; import "/assets/${page.file.split("/").at(-1)}";</script></body></html>`;
  const own = await openPage(archive, {
    html,
    scripts: new Map([[page.file, page.code]]),
    isDrawn: panels
      ? `document.querySelectorAll("[data-t3code-extras-actions]").length === ${panels.length}`
      : `document.querySelector("[data-t3code-extras-action]")`,
    ...size,
  });
  const { evaluate, send } = own;
  const KEYS = { Tab: 9, Enter: 13, Escape: 27, ArrowUp: 38, ArrowDown: 40 };
  const press = async (key, { shift = false, alt = false } = {}) => {
    const event = { key, code: key, windowsVirtualKeyCode: KEYS[key], modifiers: (shift ? 8 : 0) + (alt ? 1 : 0) };
    await send("Input.dispatchKeyEvent", { type: "keyDown", ...event, ...(key === "Enter" ? { text: "\r" } : {}) });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
  };
  // `find`: an expression for the element.
  const middleOf = (find) =>
    evaluate(
      `(() => { const b = (${find}).getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`,
    );
  const move = async (find) => {
    const at = await middleOf(find);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
    return at;
  };
  // A press that is still held: drag.to({ x, y }) from where it started, or drag.over(find), then drag.drop().
  const drag = async (find) => {
    const start = await move(find);
    let at = start;
    const mouse = (type, buttons) =>
      send("Input.dispatchMouseEvent", { type, ...at, button: "left", buttons, clickCount: 1 });
    await mouse("mousePressed", 1);
    const go = (to) => ((at = to), mouse("mouseMoved", 1));
    return {
      to: ({ x = 0, y = 0 }) => go({ x: start.x + x, y: start.y + y }),
      over: async (other) => go({ x: start.x, y: (await middleOf(other)).y }),
      drop: () => mouse("mouseReleased", 0),
    };
  };
  const click = async (find, { times = 1 } = {}) => {
    const at = await move(find);
    for (let clickCount = 1; clickCount <= times; clickCount++)
      for (const type of ["mousePressed", "mouseReleased"])
        await send("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount });
  };
  const until = async (expression) => {
    for (const end = Date.now() + 5000; Date.now() < end; await new Promise((done) => setTimeout(done, 20)))
      if (await evaluate(`Boolean(${expression})`)) return;
    throw new Error(`waited too long for: ${expression}\n${await evaluate("document.body.innerText")}\n${own.errors}`);
  };
  const saved = async () => JSON.parse((await evaluate(`localStorage.getItem(${JSON.stringify(KEY)})`)) ?? "null");
  return { ...own, press, move, drag, click, until, saved };
}
