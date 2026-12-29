// The setup lock: a thread a Reviews or My PRs click just made is locked while its setup script
// runs. The chat chunk's patch (setup-lock.mjs, setup-lock.js) and the store (setup-lock-store.js).
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import {
  buildSetupLockPatch,
  planSetupLock,
  reviewSetupLockFeature,
} from "../../src/features/review-reminders/setup-lock.mjs";
import { createSetupLockStore } from "../../src/features/review-reminders/setup-lock-store.js";
import { createSetupLockClient } from "../../src/features/review-reminders/setup-lock.js";

// A made-up chat chunk, shaped like T3's: the chat view with T3's worktree-setup hook and the
// composer's props, and the composer with its voice input state.
const CHUNK = [
  `import{j as $,R as Z}from"./vendor.js";`,
  `function Lw(e){return{worktreeSetup:null,isPreparingWorktree:!1,blocksSend:!1}}`,
  `function Y8(e){return{freezesEditor:!1,blocksSubmission:!1}}`,
  `function cA(e){let t=Z.useSyncExternalStore(()=>()=>{},()=>0,()=>0);let bl=Y8({acceptsAudio:!0,attachAudio:async e=>{}});`,
  `return(0,$.jsx)("form",{"data-chat-composer-form":!0,readOnly:bl.freezesEditor,children:e.bannerItems})}`,
  `function cR(e){let{environmentId:o,threadId:s,routeKind:c}=e;`,
  `let{worktreeSetup:nu,isPreparingWorktree:ru,blocksSend:au}=Lw({routeThreadRef:null,threadRef:{environmentId:o,threadId:s}});`,
  `let vu=!1,a_=[],$L=[];`,
  `return(0,$.jsx)(cA,{sendDisabledReason:au?"Preparing worktree":null,bannerItems:vu||a_.length===0?$L:a_})}`,
  `export{cR};`,
].join("");

test("locate: the chat view's setup hook, the composer's banners and its voice state", async () => {
  const plan = planSetupLock(CHUNK);
  assert.deepEqual(plan.bindings, { React: "Z", jsx: "$" });
  // Since T3 build 6952 JSX is called without a wrapper.
  const plain = CHUNK.replaceAll("(0,$.jsx)(", " $.jsx(");
  assert.notEqual(plain, CHUNK);
  assert.deepEqual(planSetupLock(plain).bindings, plan.bindings);
  assert.ok((await buildSetupLockPatch(plain)).report.includes("lock: ok"));
  assert.equal(plan.voice, true);
  const { code, report } = await buildSetupLockPatch(CHUNK);
  assert.match(
    code,
    /__t3xSetupLock\.useSetup\(Lw\(\{routeThreadRef:null,threadRef:\{environmentId:o,threadId:s\}\}\),o,s\)/,
  );
  assert.match(code, /bannerItems:__t3xSetupLock\.banners\(vu\|\|a_\.length===0\?\$L:a_,o,s\)/);
  assert.match(code, /bl=__t3xSetupLock\.speech\(Y8\(\{acceptsAudio:!0,attachAudio:async e=>\{\}\}\),e\.bannerItems\)/);
  assert.match(code, /var __t3xSetupLockStore=\(globalThis\.__t3xSetupLockStore\?\?=/);
  assert.deepEqual(report, ["emitted code: 3 call sites wrapped", "lock: ok"]);
  assert.equal(globalThis.__t3xSetupLockStore, undefined, "the self-test left nothing on this globalThis");
});

test("locate: without the voice state, the banner and the send lock only; without the hook, skipped", async () => {
  const noVoice = CHUNK.replace("readOnly:bl.freezesEditor,", "");
  const built = await buildSetupLockPatch(noVoice);
  assert.equal(built.plan.voice, false);
  assert.doesNotMatch(built.code, /__t3xSetupLock\.speech/);
  assert.ok(
    built.report.some((line) => /^lock: banner and send only/.test(line)),
    built.report.join("\n"),
  );

  // A required one missing or found twice: "locate: ...", so only this feature is skipped.
  const broken = [
    CHUNK.replace("blocksSend:au", "sendBlocked:au"),
    CHUNK.replace("bannerItems:", "banners:"),
    CHUNK.replace("environmentId:o,threadId:s,routeKind:c", "environment:o,threadId:s,routeKind:c"),
    CHUNK.replace(
      "export{cR};",
      `function cS(e){let{environmentId:o,threadId:s,routeKind:c}=e;let{isPreparingWorktree:r,blocksSend:a}=Lw({threadRef:null})}export{cR};`,
    ),
  ];
  for (const source of broken) assert.throws(() => planSetupLock(source), /^Error: locate: /);
  // One clue less: the same places.
  for (const [from, to, missing] of [
    ["isPreparingWorktree:ru", "isPreparing:ru", /isPreparingWorktree/],
    ["threadRef:{environmentId:o", "ref:{environmentId:o", /the threadRef/],
    ["sendDisabledReason:", "disabledReason:", /sendDisabledReason/],
    ["routeKind:c", "kind:c", /routeKind/],
    ["routeKind:c}=e;", "routeKind:c}=P(e);", /taken from its props/],
  ]) {
    assert.ok(CHUNK.includes(from), from);
    const notes = [];
    const { edits } = planSetupLock(CHUNK.replace(from, to), { notes });
    assert.deepEqual(
      edits.map((e) => e.text),
      planSetupLock(CHUNK).edits.map((e) => e.text),
    );
    assert.match(notes.join("\n"), missing);
  }
  // The view's names shadowed at the banners: not wrapped with the wrong ones.
  const shadowed = CHUNK.replace(
    `return(0,$.jsx)(cA,{sendDisabledReason`,
    `return(s=>(0,$.jsx)(cA,{sendDisabledReason`,
  ).replace(`$L:a_})}export`, `$L:a_}))(1)}export`);
  assert.throws(() => planSetupLock(shadowed), /banners/);
});

test("feature: its target is the chunk with the composer", () => {
  assert.equal(reviewSetupLockFeature.id, "review-setup-lock");
  assert.equal(typeof reviewSetupLockFeature.findTarget, "function");
});

test("store: by thread or draft, released by Use now, in memory only", () => {
  const store = createSetupLockStore();
  let changes = 0;
  const off = store.subscribe(() => changes++);
  let released = 0;
  store.set({ threadId: "t1", draftId: "d1", environmentId: "local", onRelease: () => released++ });
  assert.equal(store.get("t1").draftId, "d1");
  assert.equal(store.get(null, "d1").threadId, "t1");
  assert.equal(store.get("t2", "d2"), null);
  store.set({ draftId: "nothing" });
  assert.equal(store.size(), 1, "a lock needs a thread id");
  store.release("t1");
  assert.equal(released, 1);
  assert.equal(store.get("t1"), null);
  store.release("t1");
  assert.equal(released, 1, "once");
  store.set({ threadId: "t3" });
  store.delete("t3");
  assert.equal(store.size(), 0);
  assert.equal(changes, 4);
  assert.equal(store.version(), 4);
  off();
  store.set({ threadId: "t4" });
  assert.equal(changes, 4);
});

test("client: locked, T3 blocks sending, the banner has Use now, the editor is frozen", () => {
  const store = createSetupLockStore();
  const page = {
    React: { useSyncExternalStore: (subscribe, get) => get() },
    jsx: (type, props) => ({ type, props }),
  };
  const lock = createSetupLockClient(() => page, store);
  const result = { blocksSend: false, isPreparingWorktree: false, worktreeSetup: null };
  const items = [{ id: "t3-banner" }];
  assert.equal(lock.useSetup(result, "local", "t1"), result);
  assert.equal(lock.banners(items, "local", "t1"), items);
  store.set({ threadId: "t1", environmentId: "local" });
  assert.deepEqual(lock.useSetup(result, "local", "t1"), { ...result, blocksSend: true });
  assert.equal(lock.useSetup(result, "remote", "t1"), result, "another environment's thread of that id");
  assert.equal(lock.useSetup(null, "local", "t1"), null);
  const shown = lock.banners(items, "local", "t1");
  assert.equal(shown.length, 2);
  assert.equal(shown[0], items[0], "T3's own banners stay");
  assert.equal(shown[1].variant, "warning");
  assert.match(shown[1].title, /Running setup… You can type once it's done\./);
  assert.equal(shown[1].actions.props.children, "Use now");
  assert.equal(lock.banners(undefined, "local", "t1").length, 1);
  const voice = { freezesEditor: false, blocksSubmission: false, other: 1 };
  assert.deepEqual(lock.speech(voice, shown), { freezesEditor: true, blocksSubmission: true, other: 1 });
  assert.equal(lock.speech(voice, items), voice);
  assert.equal(lock.speech(voice, undefined), voice);
  let stopped = 0;
  shown[1].actions.props.onClick({ stopPropagation: () => stopped++ });
  assert.equal(stopped, 1);
  assert.equal(store.get("t1"), null, "Use now unlocks");
  assert.equal(lock.useSetup(result, "local", "t1"), result);
});

test("emitted: the store is shared with a store made first by the sidebar", async () => {
  const { code } = await buildSetupLockPatch(CHUNK);
  const prelude = code.slice(code.indexOf("\nvar __t3xSetupLockStore"), code.indexOf("function Lw"));
  const sidebar = createSetupLockStore();
  const sandbox = { Z: {}, $: {} };
  sandbox.globalThis = sandbox;
  sandbox.__t3xSetupLockStore = sidebar;
  vm.runInNewContext(`${prelude};this.store=__t3xSetupLockStore;`, sandbox);
  assert.equal(sandbox.store, sidebar);
});
