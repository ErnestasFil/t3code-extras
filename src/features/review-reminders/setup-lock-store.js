// The threads locked while their setup script runs: those a Reviews or My PRs click just made.
// One store per window, on globalThis, shared by the sidebar (client.js, which locks and unlocks)
// and the chat chunk (setup-lock.js: the composer and Quick actions, which read it). Whichever
// loads first creates it, from this same source. In memory only: a reload unlocks everything.
//
// Injected with Function.prototype.toString, so it must stay self-contained.
//
// A lock: { threadId, draftId, environmentId, text, onRelease, owner }. `release` is the "Use now"
// button: it unlocks and tells the sidebar (onRelease), which stops waiting. `delete` with an
// owner removes the lock only if that owner still holds it, so one click never ends another's.
export function createSetupLockStore() {
  const locks = new Map(); // threadId -> lock
  const listeners = new Set();
  let version = 0;
  const emit = () => {
    version += 1;
    for (const listener of [...listeners]) listener();
  };
  // By the thread's id, or by its draft's id (a draft route may only know that).
  function get(threadId, draftId) {
    if (threadId && locks.has(threadId)) return locks.get(threadId);
    if (draftId) for (const lock of locks.values()) if (lock.draftId === draftId) return lock;
    return null;
  }
  return {
    get,
    set(lock) {
      if (!lock?.threadId) return;
      locks.set(lock.threadId, { ...lock });
      emit();
    },
    update(threadId, changes) {
      const lock = locks.get(threadId);
      if (!lock) return;
      locks.set(threadId, { ...lock, ...changes });
      emit();
    },
    delete(threadId, owner) {
      const lock = locks.get(threadId);
      if (!lock || (owner !== undefined && lock.owner !== owner)) return;
      locks.delete(threadId);
      emit();
    },
    release(threadId) {
      const lock = locks.get(threadId);
      if (!lock) return;
      locks.delete(threadId);
      emit();
      try {
        lock.onRelease?.();
      } catch {
        // the sidebar's part is best effort
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    version: () => version,
    size: () => locks.size,
  };
}
