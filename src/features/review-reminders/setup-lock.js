// The composer's side of "locked while the setup script runs", running in T3 Code's chat chunk.
// Injected with Function.prototype.toString, so it must stay self-contained: T3's React and JSX
// runtime come in through `getPage()`, the lock store (setup-lock-store.js) through `store`.
//
// Three call sites in T3's chat view are wrapped (setup-lock.mjs finds them):
//   useSetup(result, environmentId, threadId)  T3's worktree-setup hook result, in its chat view:
//        locked, it reports blocksSend, so T3 disables sending ("Preparing worktree"), as it does
//        for its own worktree setup. It is a hook (it subscribes to the store), called where T3
//        calls its own hook, on every render. blocksSend is also what makes T3 rebuild the
//        composer's props, so the banner below comes and goes with the lock.
//   banners(items, environmentId, threadId)   the composer's banners: plus ours, with "Use now".
//   speech(state, bannerItems)                 the composer's voice input state: with our banner
//        there, freezesEditor and blocksSubmission, so the editor is read-only, as T3 makes it
//        while dictating.
export function createSetupLockClient(getPage, store) {
  const BANNER_ID = "t3code-extras-setup-lock";
  let page = null;
  const bindings = () => (page ??= getPage());
  const lockOf = (threadId) => (typeof threadId === "string" ? store.get(threadId, null) : null);

  function useSetup(result, environmentId, threadId) {
    const { React } = bindings();
    React.useSyncExternalStore(store.subscribe, store.version, store.version);
    const lock = lockOf(threadId);
    if (!lock || !result || typeof result !== "object") return result;
    if (lock.environmentId && environmentId && lock.environmentId !== environmentId) return result;
    return { ...result, blocksSend: true };
  }

  function banners(items, environmentId, threadId) {
    const lock = lockOf(threadId);
    if (!lock || (lock.environmentId && environmentId && lock.environmentId !== environmentId)) return items;
    const { jsx } = bindings();
    const banner = {
      id: BANNER_ID,
      variant: "warning",
      title: lock.text ?? "Running setup… You can type once it's done.",
      t3codeExtrasSetupLock: true,
      actions: jsx("button", {
        type: "button",
        "data-t3code-extras-setup-unlock": "",
        className:
          "inline-flex h-6 items-center rounded-md border border-border px-2 text-xs font-medium text-foreground hover:bg-accent",
        onClick: (event) => {
          event?.stopPropagation?.();
          store.release(lock.threadId);
        },
        children: "Use now",
      }),
    };
    return [...(Array.isArray(items) ? items : []), banner];
  }

  function speech(state, bannerItems) {
    if (!state || typeof state !== "object") return state;
    if (!Array.isArray(bannerItems) || !bannerItems.some((item) => item?.t3codeExtrasSetupLock)) return state;
    return { ...state, freezesEditor: true, blocksSubmission: true };
  }

  return { useSetup, banners, speech, BANNER_ID };
}
