// "Quick actions" in a thread's details panel, running inside T3 Code. Injected with
// Function.prototype.toString, so it must stay self-contained: page bindings come in through
// `getPage()` (found by locate.mjs) and the on/off switch through `flags`.
//
// A quick action is a button with a prompt. One click puts the prompt into this thread's composer
// and sends it. Sending goes through T3 Code's own composer: the prompt is set through its draft
// store (like its own "prompt from a link"), then the composer form is submitted, so T3's send
// handler runs with all its checks (permissions, queueing while a turn runs, ...). Only when T3
// clears the composer does the action count as sent; otherwise the prompt stays in the composer.
//
// Actions are kept in localStorage (shared by all windows, kept across app updates). Until the
// user changes the list, the defaults below are shown.
export function createQuickActionsClient(getPage, flags) {
  const FEATURE = "quick-actions";
  const STORAGE_KEY = "t3code-extras:quick-actions:v1";
  const DEFAULT_ACTIONS = [
    {
      id: "implement",
      label: "Implement",
      prompt:
        "Read the task and anything linked to it (issue, comments, earlier messages in this thread). Make a plan, then implement it the way the rest of this codebase is written: same structure, naming and style, using the project's own scripts and tools. Keep the change focused on this task. Run the relevant checks before you finish, then summarize what you changed and anything left open.",
    },
    {
      id: "review",
      label: "Review",
      prompt:
        "Review the changes on this branch like a careful senior reviewer: correctness, edge cases, security, tests, and whether it fits how the rest of the codebase is written. Do not change any files. List your findings by severity, each with the file and line and a suggested fix.",
    },
    {
      id: "open-pr",
      label: "Open PR",
      prompt:
        "Commit the changes that belong to this task with a clear message in this repository's commit style, push the branch, and open a pull request that follows the repository's PR template. Leave out unrelated files. Reply with the PR link.",
    },
    {
      id: "address-comments",
      label: "Address PR comments",
      prompt:
        "Read the open review comments on this branch's pull request. Fix the ones that are right, then reply to each comment saying what changed, or why it was not changed. Commit and push, and reply here with a short summary.",
    },
  ];

  let page = null;
  const bindings = () => (page ??= getPage());

  // ---------------------------------------------------------------- saved actions
  const isAction = (a) => a && typeof a.id === "string" && typeof a.label === "string" && typeof a.prompt === "string";
  let state = null; // { actions: [...] | null (= defaults), editing, status: { [threadKey]: ... } }
  const listeners = new Set();

  function getState() {
    if (state === null) {
      let saved = null;
      try {
        saved = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? "null");
      } catch {
        // unreadable: show the defaults
      }
      const actions = Array.isArray(saved?.actions)
        ? saved.actions.filter(isAction).map(({ id, label, prompt }) => ({ id, label, prompt }))
        : null;
      state = { actions, editing: null, status: {} };
    }
    return state;
  }

  function setState(changes) {
    state = { ...getState(), ...changes };
    if ("actions" in changes)
      try {
        if (state.actions === null) globalThis.localStorage?.removeItem(STORAGE_KEY);
        else globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify({ actions: state.actions }));
      } catch (error) {
        console.warn("[t3code-extras quick actions] could not save the actions", error);
      }
    for (const listener of [...listeners]) listener();
  }

  const subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const useQuickActionsState = () => bindings().React.useSyncExternalStore(subscribe, getState, getState);
  const useFlag = () =>
    bindings().React.useSyncExternalStore(
      flags.subscribe,
      () => flags.isEnabled(FEATURE),
      () => flags.isEnabled(FEATURE),
    );

  // A thread that Review reminders just made is locked while its setup script runs (the store is
  // review-reminders/setup-lock-store.js, on globalThis); its actions are off meanwhile. Read
  // lazily: without Review reminders there is no store, and nothing is ever locked.
  const lockStore = () => globalThis.__t3xSetupLockStore ?? null;
  const subscribeLock = (listener) => lockStore()?.subscribe?.(listener) ?? (() => {});
  const lockVersion = () => lockStore()?.version?.() ?? 0;
  const useSetupLocked = (threadId, draftId) => {
    bindings().React.useSyncExternalStore(subscribeLock, lockVersion, lockVersion);
    try {
      return Boolean(lockStore()?.get?.(threadId ?? null, draftId ?? null));
    } catch {
      return false;
    }
  };

  const actions = () => getState().actions ?? DEFAULT_ACTIONS;
  const defaultOf = (id) => DEFAULT_ACTIONS.find((a) => a.id === id);

  // Adds the action, or replaces the one with the same id.
  function saveAction({ id, label, prompt }) {
    const list = [...actions()];
    const action = { id, label: label.trim() || "Untitled", prompt };
    const index = list.findIndex((a) => a.id === id);
    if (index < 0) list.push(action);
    else list[index] = action;
    setState({ actions: list });
  }

  const removeAction = (id) => setState({ actions: actions().filter((a) => a.id !== id) });
  const restoreDefaults = () => setState({ actions: null });

  // ---------------------------------------------------------------- sending
  const normalize = (text) =>
    String(text ?? "")
      .replace(/\s+/g, " ")
      .trim();
  // A draft holds more than text: pasted images, files, terminal context. Any of those counts.
  const hasAttachments = (draft) =>
    Object.entries(draft ?? {}).some(([key, value]) => key !== "prompt" && Array.isArray(value) && value.length > 0);

  // The composer's text box: its own text only (the form also holds the toolbar).
  const editorOf = (form) =>
    form.querySelector('[data-testid="composer-editor"]') ??
    form.querySelector('[contenteditable="true"][role="textbox"]');

  const composerForms = (doc) => [...(doc?.querySelectorAll("form[data-chat-composer-form]") ?? [])];
  // What a composer's text box shows right now (live: a detached copy loses its line breaks).
  const shownText = (form) => {
    const editor = editorOf(form);
    return editor ? normalize(editor.innerText ?? editor.textContent) : null;
  };

  // Sends `text` in the thread `target` (a draft id, or { environmentId, threadId }). Returns
  //   { sent: true }                      T3 took the message (it cleared the composer)
  //   { sent: false, reason }             nothing was submitted
  //   { sent: false, unconfirmed: true }  submitted, but T3 did not clear the composer in time
  // Only an empty composer is used: a draft the user is writing (text or attachments) is never
  // touched, so it can't be sent along by mistake.
  // `setTimer` schedules every wait: the self-test passes a virtual clock, so its outcome can't
  // depend on how busy the machine running `apply` is.
  async function send(
    target,
    text,
    {
      doc = globalThis.document,
      win = globalThis.window,
      showTimeout = 2500,
      sendTimeout = 4000,
      setTimer = globalThis.setTimeout,
    } = {},
  ) {
    const wait = (ms) => new Promise((resolve) => setTimer(resolve, ms));
    const store = bindings().store;
    const draft = store.getState().getComposerDraft(target);
    if (normalize(draft?.prompt) !== "" || hasAttachments(draft))
      return { sent: false, reason: "the composer has a draft; send or clear it first" };

    // T3's send handler reads the text from a value it updates after rendering, so the submit waits
    // until the composer has rendered the prompt. The prompt's own text is not compared (T3 shows
    // mentions as chips and styles markdown); instead, the target composer is the one form whose
    // text box changes from empty, and its text must be the same on two looks in a row.
    const before = new Map(composerForms(doc).map((f) => [f, shownText(f)]));
    store.getState().setPrompt(target, text);
    let form = null;
    let previous = null;
    for (let waited = 0; waited < showTimeout && form === null; waited += 50) {
      await wait(50);
      // Empty (or not there) before, showing something now.
      const changed = composerForms(doc).filter((f) => !before.get(f) && shownText(f));
      const candidate = changed.length === 1 ? changed[0] : null;
      const shown = candidate ? shownText(candidate) : null;
      if (candidate && previous?.form === candidate && previous.shown === shown) form = candidate;
      previous = candidate ? { form: candidate, shown } : null;
    }
    if (form === null) {
      // The composer was empty before, so taking the prompt out again can't remove anything the
      // user typed (if they had, the draft would no longer be exactly the prompt).
      if (store.getState().getComposerDraft(target)?.prompt === text) store.getState().setPrompt(target, "");
      return { sent: false, reason: "the composer did not show the prompt" };
    }
    await wait(50);

    // T3's send handler does not prevent the browser's default form submission on success (its own
    // submit button never needs it); a programmatic submit would reload the page, so it is blocked
    // here, after React has handled the event.
    const blockReload = (event) => event.target === form && event.preventDefault();
    win?.addEventListener("submit", blockReload);
    try {
      form.requestSubmit();
    } finally {
      setTimer(() => win?.removeEventListener("submit", blockReload), 0);
    }

    for (let waited = 0; waited < sendTimeout; waited += 100) {
      if ((store.getState().getComposerDraft(target)?.prompt ?? "") !== text) return { sent: true };
      await wait(100);
    }
    // T3 may still send it (e.g. after uploads), so the composer is left exactly as it is.
    return { sent: false, unconfirmed: true };
  }

  // ---------------------------------------------------------------- UI
  let Boundary = null;
  function safely(Component, props) {
    const { React, jsx } = bindings();
    Boundary ??= class extends React.Component {
      constructor(boundaryProps) {
        super(boundaryProps);
        this.state = { failed: false };
      }
      static getDerivedStateFromError() {
        return { failed: true };
      }
      // After an error the block stays hidden until the panel is opened again.
      componentDidCatch(error) {
        console.warn("[t3code-extras quick actions]", error);
      }
      render() {
        return this.state.failed ? null : jsx(this.props.component, this.props.props);
      }
    };
    return jsx(Boundary, { component: Component, props });
  }

  const pencilIcon = () =>
    bindings().jsx("svg", {
      width: 12,
      height: 12,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 2,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": true,
      children: bindings().jsx("path", { d: "M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" }),
    });

  function QuickActions({ environmentId, threadId, draftId }) {
    const { jsx, jsxs, Section } = bindings();
    const current = useQuickActionsState();
    const locked = useSetupLocked(threadId, draftId);
    const target = draftId ? draftId : environmentId && threadId ? { environmentId, threadId } : null;
    const threadKey = draftId ?? `${environmentId}/${threadId}`;
    const status = current.status[threadKey];
    const setStatus = (value) => setState({ status: { ...getState().status, [threadKey]: value } });

    const run = async (action) => {
      if (!target || status?.busy || locked) return;
      setStatus({ busy: true, text: `Sending ${action.label}…` });
      let result;
      try {
        result = await send(target, action.prompt);
      } catch (error) {
        result = { sent: false, reason: error?.message ?? String(error) };
      }
      if (result.sent) {
        const confirmation = { text: `${action.label} sent`, ok: true };
        setStatus(confirmation);
        // A confirmation only needs to be seen for a moment (unless another one replaced it).
        setTimeout(() => getState().status[threadKey] === confirmation && setStatus(undefined), 6000);
      } else if (result.unconfirmed)
        setStatus({
          text: `${action.label} was submitted but not confirmed; it may still be in the composer. Check the chat before sending again.`,
        });
      else setStatus({ text: `${action.label} not sent: ${result.reason}.` });
    };
    const edit = (action) => setState({ editing: { ...action, isNew: false } });
    const add = () =>
      setState({ editing: { id: `custom-${Date.now().toString(36)}`, label: "", prompt: "", isNew: true } });

    const rows = actions().map((action) =>
      jsxs(
        "div",
        {
          className: "group flex items-center gap-1",
          "data-t3code-extras-action": action.id,
          children: [
            jsx("button", {
              type: "button",
              disabled: !target || !!status?.busy || locked,
              // Inline: T3 Code's stylesheet only has the utility classes T3 itself uses.
              style: !target || status?.busy || locked ? { opacity: 0.5 } : undefined,
              onClick: () => run(action),
              title: locked ? "Running setup… You can use it once it's done." : action.prompt,
              className:
                "min-w-0 flex-1 truncate rounded-lg px-2.5 py-1.5 text-left text-sm text-foreground/80 hover:bg-accent hover:text-foreground",
              children: action.label,
            }),
            jsx("button", {
              type: "button",
              onClick: () => edit(action),
              "aria-label": `Edit "${action.label}"`,
              title: "Edit",
              className:
                "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground",
              children: pencilIcon(),
            }),
          ],
        },
        action.id,
      ),
    );
    const body = jsxs("div", {
      className: "flex flex-col",
      children: [
        ...rows,
        jsx("button", {
          type: "button",
          "data-t3code-extras-add-action": "",
          onClick: add,
          className:
            "rounded-lg px-2.5 py-1.5 text-left text-sm text-muted-foreground hover:bg-accent hover:text-foreground",
          children: "+ Add action",
        }),
        // Only once the list was changed: brings back removed or edited default actions.
        current.actions !== null
          ? jsx("button", {
              type: "button",
              onClick: () =>
                globalThis.confirm?.("Replace your quick actions with the default ones?") !== false &&
                restoreDefaults(),
              className:
                "rounded-lg px-2.5 py-1 text-left text-2xs text-muted-foreground hover:bg-accent hover:text-foreground",
              children: "Restore default actions",
            })
          : null,
        status?.text
          ? jsx("p", {
              className: `px-2.5 pt-1 text-2xs ${status.ok ? "text-muted-foreground" : "text-foreground/80"}`,
              role: "status",
              children: status.text,
            })
          : null,
        current.editing ? jsx(Editor, {}) : null,
      ],
    });
    // T3 Code picks the panel's layout (full, compact, essential) from its measured height, leaving
    // out the parts that may scroll, marked like the Automations section. Marked the same way, the
    // block can't push a tight panel into its smallest layout (which would hide the block too).
    const measuredLikeAutomations = { "data-thread-automations-panel": true };
    // The panel's own section component when it was found, so the block looks like its neighbours.
    if (Section)
      return jsx(Section, {
        headingId: "thread-details-quick-actions-heading",
        title: "Quick actions",
        "data-t3code-extras": "quick-actions",
        ...measuredLikeAutomations,
        children: body,
      });
    return jsxs("section", {
      className: "border-t border-border/65 px-2 pt-2 pb-2.5",
      "data-t3code-extras": "quick-actions",
      ...measuredLikeAutomations,
      children: [
        jsx("h3", { className: "mb-1 px-2.5 text-2xs font-medium text-muted-foreground", children: "Quick actions" }),
        body,
      ],
    });
  }

  // Editing dialog: name and prompt; Remove for existing actions, Reset for changed defaults.
  // Rendered into document.body (a portal) so the panel's layout can't clip it.
  function Editor() {
    const { React, jsx, jsxs, ReactDOM } = bindings();
    const { editing } = useQuickActionsState();
    React.useEffect(() => {
      const onKeyDown = (event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        setState({ editing: null });
      };
      globalThis.window?.addEventListener("keydown", onKeyDown, true);
      return () => globalThis.window?.removeEventListener("keydown", onKeyDown, true);
    }, []);
    if (!editing) return null;

    const update = (changes) => setState({ editing: { ...editing, ...changes } });
    const close = () => setState({ editing: null });
    const canSave = editing.label.trim() !== "" && editing.prompt.trim() !== "";
    const save = () => {
      if (!canSave) return;
      saveAction(editing);
      close();
    };
    const original = defaultOf(editing.id);
    const button = (label, onClick, { primary = false, disabled = false } = {}) =>
      jsx("button", {
        type: "button",
        onClick,
        disabled,
        className: `rounded-md border border-border px-3 py-1 text-sm ${primary ? "bg-foreground text-background" : "text-foreground"}`,
        style: disabled ? { opacity: 0.5 } : undefined,
        children: label,
      });
    const saveOnCmdEnter = (event) => (event.metaKey || event.ctrlKey) && event.key === "Enter" && save();
    const secondary = editing.isNew
      ? jsx("span", {})
      : jsxs("div", {
          className: "flex gap-2",
          children: [
            button("Remove", () => {
              if (globalThis.confirm?.(`Remove the "${editing.label}" quick action?`) === false) return;
              removeAction(editing.id);
              close();
            }),
            original
              ? button("Reset", () => update({ label: original.label, prompt: original.prompt }), {
                  disabled: editing.label === original.label && editing.prompt === original.prompt,
                })
              : null,
          ],
        });

    const portal = typeof ReactDOM?.createPortal === "function" && globalThis.document?.body;
    const dialog = jsx("div", {
      role: "dialog",
      "aria-modal": "true",
      "aria-label": editing.isNew ? "New quick action" : "Edit quick action",
      style: portal
        ? {
            position: "fixed",
            inset: 0,
            zIndex: 1000,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "rgba(0,0,0,0.45)",
          }
        : { marginTop: 8 },
      onMouseDown: (event) => event.target === event.currentTarget && close(),
      children: jsxs("div", {
        className: "flex flex-col gap-3 rounded-xl border border-border/50 p-4 text-sm shadow-lg",
        style: {
          width: portal ? "min(680px, 92vw)" : undefined,
          background: "var(--popover, var(--background))",
          color: "var(--foreground)",
        },
        children: [
          jsx("div", {
            className: "text-sm font-medium text-foreground",
            children: editing.isNew ? "New quick action" : `Edit "${editing.label}"`,
          }),
          jsx("input", {
            value: editing.label,
            autoFocus: editing.isNew,
            placeholder: "Button name",
            "aria-label": "Button name",
            onChange: (event) => update({ label: event.target.value }),
            onKeyDown: saveOnCmdEnter,
            className: "w-full rounded-md border border-border bg-transparent px-2 py-1 text-sm text-foreground",
          }),
          jsx("textarea", {
            value: editing.prompt,
            autoFocus: !editing.isNew,
            placeholder: "The prompt sent to the chat when the button is clicked",
            "aria-label": "Prompt",
            onChange: (event) => update({ prompt: event.target.value }),
            onKeyDown: saveOnCmdEnter,
            className:
              "w-full resize-y rounded-md border border-border bg-transparent p-2 font-mono text-xs text-foreground",
            style: { minHeight: 260 },
          }),
          jsx("p", {
            className: "text-xs text-muted-foreground",
            children: "Saved in this app and used in every thread. ⌘Enter saves.",
          }),
          jsxs("div", {
            className: "flex items-center justify-between gap-2",
            children: [
              secondary,
              jsxs("div", {
                className: "flex gap-2",
                children: [
                  button("Cancel", close),
                  button(editing.isNew ? "Add" : "Save", save, { primary: true, disabled: !canSave }),
                ],
              }),
            ],
          }),
        ],
      }),
    });
    return portal ? ReactDOM.createPortal(dialog, globalThis.document.body) : dialog;
  }

  // ---------------------------------------------------------------- used by the patched panel
  return {
    Block(props) {
      return useFlag() ? safely(QuickActions, props) : null;
    },
    restoreDefaults,
    // for tests
    internals: {
      DEFAULT_ACTIONS,
      STORAGE_KEY,
      actions,
      saveAction,
      removeAction,
      restoreDefaults,
      send,
      getState,
      setState,
      QuickActions,
      Editor,
    },
  };
}
