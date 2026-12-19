// The update notice's sidebar client (src/features/update-notice/client.js) with stand-ins for React
// and T3's components.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { REPOSITORY } from "../../src/repository.mjs";
import { createUpdateNoticeClient } from "../../src/features/update-notice/client.js";
import { elements, fakeReact } from "../../src/features/update-notice/selftest.mjs";

const jsx = (type, props) => ({ type, props });
const part = (name) => Object.defineProperty(function () {}, "name", { value: name });
const page = () => ({
  jsx,
  jsxs: jsx,
  React: fakeReact,
  Item: part("Item"),
  Icon: part("Icon"),
  Button: part("Button"),
  Dialog: Object.fromEntries(
    ["Root", "Popup", "Header", "Footer", "Title", "Description", "Close"].map((n) => [n, part(n)]),
  ),
  Tooltip: null,
});
const flags = { isEnabled: () => true, subscribe: () => () => {} };
const client = () => createUpdateNoticeClient(page, flags, { repository: REPOSITORY });

const savedFetch = globalThis.fetch;
afterEach(() => (globalThis.fetch = savedFetch));

test("one poll however many indicators are mounted; it stops with the last one", () => {
  globalThis.fetch = async () => new Response("", { status: 404 });
  const { start, stop, isPolling } = client().internals;
  start();
  start();
  stop();
  assert.equal(isPolling(), true, "one indicator is still mounted");
  stop();
  assert.equal(isPolling(), false);
  stop();
  start();
  assert.equal(isPolling(), true, "an extra stop doesn't break the next mount");
  stop();
});

test("only this repository's release pages are linked", () => {
  const { Dialog } = client().internals;
  const link = (url) => {
    const s = { status: "available", current: "1.0.0", latest: "1.1.0", machine: "Mac", url };
    return elements(Dialog({ open: true, onOpenChange: () => {}, s })).find((e) => e.type === "a")?.props.href ?? null;
  };
  const good = `https://github.com/${REPOSITORY}/releases/tag/v1.1.0`;
  assert.equal(link(good), good);
  for (const url of ["https://example.com/", `https://github.com/${REPOSITORY}-fake/x`, "javascript:alert(1)", null])
    assert.equal(link(url), null, String(url));
});

test("Restart T3 Code: a primary button with a warning, then the main process is asked", async () => {
  const c = client();
  const { Dialog, setState, getState } = c.internals;
  const waiting = { status: "restart", current: "1.0.0", latest: "1.1.0", machine: "Mac", url: null };
  setState(waiting);
  const dialog = Dialog({ open: true, onOpenChange: () => {}, s: waiting });
  const buttons = elements(dialog).filter((e) => e.type?.name === "Button");
  assert.deepEqual(
    buttons.map((b) => b.props.children ?? b.props.variant),
    ["outline", "Restart T3 Code"],
    "Close stays as the secondary button",
  );
  assert.ok(
    elements(dialog).some((e) => /stops running agents/.test(e.props.children)),
    "warns first",
  );

  // Refused: the reason is shown and the button stays.
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: "there is no installed update waiting for a restart" }), {
      status: 409,
      headers: { "content-type": "application/json" },
    });
  await buttons[1].props.onClick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(getState().status, "restart");
  const refused = elements(Dialog({ open: true, onOpenChange: () => {}, s: getState() }));
  assert.ok(refused.some((e) => /Could not restart: there is no installed update/.test(e.props.children)));

  // Accepted: restarting, both buttons disabled until the app goes away.
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ t3codeExtrasUpdate: 1, ...waiting, status: "restarting" }), {
      headers: { "content-type": "application/json" },
    });
  await c.internals.restartApp();
  assert.equal(getState().status, "restarting");
  const restarting = elements(Dialog({ open: true, onOpenChange: () => {}, s: getState() }));
  assert.ok(restarting.some((e) => e.props.children === "Restarting T3 Code…"));
  assert.ok(restarting.filter((e) => e.type?.name === "Button").every((b) => b.props.disabled));
});

// ---- What's new (made-up release notes)
const NOTES = [
  {
    version: "1.2.0",
    url: `https://github.com/${REPOSITORY}/releases/tag/v1.2.0`,
    publishedAt: "2026-01-05T10:00:00Z",
    body:
      "## What's new\n\n- Labs: a made-up switch with `code` (#41)\n- Reviews: **bold** words, see [the docs](https://github.com/" +
      REPOSITORY +
      "/blob/main/README.md)\n\n### Fixes\n\n- A fix\n  that wraps onto two lines",
  },
  {
    version: "1.1.0",
    url: `https://github.com/${REPOSITORY}/releases/tag/v1.1.0`,
    publishedAt: null,
    body: "",
  },
];
const withNotes = (extra = {}) => ({
  status: "available",
  current: "1.0.0",
  latest: "1.2.0",
  machine: "Mac",
  url: NOTES[0].url,
  releases: `https://github.com/${REPOSITORY}/releases/`,
  notes: NOTES,
  ...extra,
});
const textIn = (node) =>
  elements(node)
    .flatMap((e) => [e.props.children].flat())
    .filter((c) => typeof c === "string")
    .join("|");

test("Markdown subset: headings, bullets, paragraphs, bold, code and links, never HTML", () => {
  const { parseNotes, parseInline } = client().internals;
  assert.deepEqual(parseNotes("## What's new\n\n- one\n- two\n  more\n\n### Fixes\n1. three\n\nA\nparagraph"), [
    { list: [[{ text: "one" }], [{ text: "two more" }]] },
    { heading: [{ text: "Fixes" }], level: 3 },
    { list: [[{ text: "three" }]] },
    { paragraph: [{ text: "A paragraph" }] },
  ]);
  assert.deepEqual(parseNotes("<!-- a comment -->\n- x <b>y</b> <img src=x onerror=alert(1)>"), [
    { list: [[{ text: "x y " }]] },
  ]);
  assert.deepEqual(parseInline("`#3` and **b** (#23)"), [
    { code: "#3" },
    { text: " and " },
    { strong: "b" },
    { text: " (" },
    { text: "#23", href: `https://github.com/${REPOSITORY}/pull/23` },
    { text: ")" },
  ]);
  assert.deepEqual(parseInline(`see https://github.com/${REPOSITORY}/pull/7.`), [
    { text: "see " },
    { text: "#7", href: `https://github.com/${REPOSITORY}/pull/7` },
    { text: "." },
  ]);
  assert.deepEqual(parseInline("issue#5 a&#6 C#7"), [{ text: "issue#5 a&#6 C#7" }], "only a lone #number");
});

// Release bodies as the Release workflow writes them: the changes, then .github/release-notes.md.
const INSTALL = [
  "## Install or update",
  "",
  "```sh",
  "curl -fsSL https://github.com/" + REPOSITORY + "/releases/latest/download/install.sh | bash",
  "```",
  "",
  "Then restart T3 Code. macOS with [T3 Code Nightly](https://t3.codes) only. Uninstall, the zip install and details: [README](https://github.com/" +
    REPOSITORY +
    "#readme).",
].join("\n");
const V062 =
  "## What's new\n\n- Updates: a restart after a T3 Code update waits, and checks that T3 Code really came back (#32)\n\n" +
  INSTALL;
const V050 =
  "## What's new\n\n- Docs: contributing guide, PR rules and design guidelines (#21)\n- Updates: the re-apply after a T3 update runs at normal priority; a clear restart notice (#20)\n\n" +
  INSTALL;
const V010 =
  "## What's new\n\n- Usage page: numbers per account and custom time ranges.\n- Quick actions: saved prompts sent with one click from the thread panel.\n\n" +
  INSTALL;

test("only what's new: the Install or update section and all after it are cut", () => {
  const { parseNotes } = client().internals;
  const pr = (n) => ({ text: `#${n}`, href: `https://github.com/${REPOSITORY}/pull/${n}` });
  assert.deepEqual(parseNotes(V062), [
    {
      list: [
        [
          { text: "Updates: a restart after a T3 Code update waits, and checks that T3 Code really came back (" },
          pr(32),
          { text: ")" },
        ],
      ],
    },
  ]);
  assert.deepEqual(parseNotes(V050), [
    {
      list: [
        [{ text: "Docs: contributing guide, PR rules and design guidelines (" }, pr(21), { text: ")" }],
        [
          { text: "Updates: the re-apply after a T3 update runs at normal priority; a clear restart notice (" },
          pr(20),
          { text: ")" },
        ],
      ],
    },
  ]);
  assert.deepEqual(parseNotes(V010), [
    {
      list: [
        [{ text: "Usage page: numbers per account and custom time ranges." }],
        [{ text: "Quick actions: saved prompts sent with one click from the thread panel." }],
      ],
    },
  ]);
  // Any heading level, any case; also with Windows line ends already made plain by the service.
  for (const heading of ["# Install or update", "### install or update", "## INSTALL OR UPDATE ##"])
    assert.deepEqual(
      parseNotes(`## What's new\n\n- a change\n\n${heading}\n\n- not this\n\n## Later\n\nnor this`),
      [{ list: [[{ text: "a change" }]] }],
      heading,
    );
  // Without a "What's new" heading, and with other sections before the install one.
  assert.deepEqual(parseNotes(`- a change\n\n### Fixes\n\n- a fix\n\n${INSTALL}`), [
    { list: [[{ text: "a change" }]] },
    { heading: [{ text: "Fixes" }], level: 3 },
    { list: [[{ text: "a fix" }]] },
  ]);
  // An intro before "What's new": the heading is still left out, the dialog's title says it.
  assert.deepEqual(parseNotes(`A short intro.\n\n## What's new\n\n- a change\n\n${INSTALL}`), [
    { paragraph: [{ text: "A short intro." }] },
    { list: [[{ text: "a change" }]] },
  ]);
  // Only words like it in a line, not a heading: kept.
  assert.deepEqual(parseNotes("- Docs: how to install or update"), [
    { list: [[{ text: "Docs: how to install or update" }]] },
  ]);
  // Nothing but the install section: nothing to draw.
  assert.deepEqual(parseNotes(INSTALL), []);
  assert.deepEqual(parseNotes(`## What's new\n\n${INSTALL}`), []);
});

test("the dialog leaves out the install section and says so when nothing else is left", () => {
  const { WhatsNew, Peek } = client().internals;
  const notes = [
    { ...NOTES[0], version: "0.6.2", body: V062 },
    { ...NOTES[1], version: "0.6.1", body: INSTALL },
  ];
  const section = WhatsNew({ s: withNotes({ notes }) });
  const text = textIn(section);
  assert.match(text, /What's new in v0\.6\.2/);
  assert.match(text, /really came back/);
  assert.doesNotMatch(text, /Install or update|curl|restart T3 Code\. macOS|README/);
  assert.match(text, /What's new in v0\.6\.1[^]*No notes were written for this release\./);
  const links = elements(section).filter((e) => e.type === "a");
  assert.deepEqual(
    links.map((a) => a.props.href),
    [`https://github.com/${REPOSITORY}/pull/32`, `https://github.com/${REPOSITORY}/releases/`],
    "no install links; Full release notes still goes to GitHub",
  );
  assert.equal(links.at(-1).props["data-t3code-extras-link"], "all-release-notes");
  assert.doesNotMatch(textIn(Peek({ s: withNotes({ notes }), tooltip: "x" })), /curl|Install/);
});

test("links only go to this repository on github.com; others stay text", () => {
  const { parseInline, allowedLink } = client().internals;
  for (const url of [
    "https://example.com/x",
    "http://github.com/" + REPOSITORY,
    `https://github.com/${REPOSITORY}-fake/x`,
    `https://user:pw@github.com/${REPOSITORY}`,
    "javascript:alert(1)",
    `https://github.com.example.com/${REPOSITORY}`,
  ])
    assert.equal(allowedLink(url), null, url);
  assert.equal(allowedLink(`https://github.com/${REPOSITORY}/releases`), `https://github.com/${REPOSITORY}/releases`);
  assert.deepEqual(parseInline("[click](https://example.com/x) [js](javascript:alert(1))"), [{ text: "click js)" }]);
  assert.deepEqual(
    parseInline(`![pic](https://github.com/${REPOSITORY}/a.png)`),
    [{ text: "pic" }],
    "images: alt text",
  );
});

test("the dialog shows What's new per release, newest first, scrollable, with Full release notes", () => {
  const { Dialog, WhatsNew } = client().internals;
  const dialog = Dialog({ open: true, onOpenChange: () => {}, s: withNotes() });
  const notes = elements(dialog).find((e) => e.type === WhatsNew);
  assert.ok(notes, "in the dialog");
  const section = WhatsNew({ s: withNotes() });
  assert.equal(section.props["data-t3code-extras-notes"], "2");
  const versions = elements(section)
    .filter((e) => e.props["data-t3code-extras-notes-version"])
    .map((e) => e.props["data-t3code-extras-notes-version"]);
  assert.deepEqual(versions, ["1.2.0", "1.1.0"]);
  const text = textIn(section);
  assert.match(text, /What's new in v1\.2\.0/);
  assert.match(text, /What's new in v1\.1\.0/);
  assert.doesNotMatch(text, /## What's new/, "the body's own heading is not repeated");
  assert.match(text, /No notes were written for this release\./);
  const scroller = elements(section).find((e) => e.props.role === "region");
  assert.match(scroller.props.className, /max-h-72/);
  assert.match(scroller.props.className, /overflow-y-auto/);
  const links = elements(section).filter((e) => e.type === "a");
  assert.deepEqual(
    links.map((a) => a.props.href),
    [
      `https://github.com/${REPOSITORY}/pull/41`,
      `https://github.com/${REPOSITORY}/blob/main/README.md`,
      `https://github.com/${REPOSITORY}/releases/`,
    ],
  );
  for (const a of links) {
    assert.equal(a.props.target, "_blank", "opened in the system browser");
    assert.equal(a.props.rel, "noreferrer");
  }
  assert.equal(links.at(-1).props["data-t3code-extras-link"], "all-release-notes");
  // Nothing to show without notes (an older main process).
  assert.equal(WhatsNew({ s: withNotes({ notes: undefined }) }), null);
  // Installed, waiting for a restart: the same notes.
  const restart = Dialog({ open: true, onOpenChange: () => {}, s: withNotes({ status: "restart" }) });
  assert.ok(elements(restart).some((e) => e.type === WhatsNew));
});

test("the sidebar's tooltip peeks at the first changes", () => {
  const { Peek } = client().internals;
  const peek = Peek({ s: withNotes(), tooltip: "t3code-extras v1.2.0 available" });
  const text = textIn(peek);
  assert.match(text, /v1\.2\.0 available/);
  assert.match(text, /Labs: a made-up switch with code \(#41\)/);
  assert.match(text, /A fix that wraps onto two lines\|Click to see what's new\./, "three changes, all shown");
  const more = { ...NOTES[1], body: "- one\n- two" };
  assert.match(
    textIn(Peek({ s: withNotes({ notes: [NOTES[0], more] }), tooltip: "x" })),
    /2 more changes\. Click to see all\./,
  );
  assert.equal(Peek({ s: withNotes({ status: "installing" }), tooltip: "Installing" }), "Installing");
  assert.equal(Peek({ s: withNotes({ notes: [] }), tooltip: "x" }), "x");
});

test("released: today or days ago, as T3 says it", () => {
  const { released } = client().internals;
  const now = Date.parse("2026-01-08T12:00:00Z");
  assert.equal(released("2026-01-08T01:00:00Z", now), "today");
  assert.equal(released("2026-01-05T10:00:00Z", now), "3d ago");
  assert.equal(released(null, now), null);
});
