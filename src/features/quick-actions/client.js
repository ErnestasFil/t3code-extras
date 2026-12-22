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
// The actions are kept by `store` (store.js); `editor` (editor.js) is the dialog that changes them,
// with the searchable picker of settings/picker.js. A thread shows the all-projects actions, then those
// of its own project. When this T3 Code build's list of projects wasn't found (no page.useProjects), or the
// thread's project isn't known, only the all-projects ones show.
export function createQuickActionsClient(getPage, flags, store, editor, picker) {
  const FEATURE = "quick-actions";

  let page = null;
  const bindings = () => (page ??= getPage());

  // ---------------------------------------------------------------- state
  let state = { editing: null, status: {} }; // editing: the dialog's action; status: { [threadKey]: ... }
  const listeners = new Set();
  const getState = () => state;
  function setState(changes) {
    state = { ...state, ...changes };
    for (const listener of [...listeners]) listener();
  }
  const subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const useQuickActionsState = () => {
    const { React } = bindings();
    React.useSyncExternalStore(store.subscribe, store.get, store.get);
    return React.useSyncExternalStore(subscribe, getState, getState);
  };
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
    const drafts = bindings().store;
    const draft = drafts.getState().getComposerDraft(target);
    if (normalize(draft?.prompt) !== "" || hasAttachments(draft))
      return { sent: false, reason: "the composer has a draft; send or clear it first" };

    // T3's send handler reads the text from a value it updates after rendering, so the submit waits
    // until the composer has rendered the prompt. The prompt's own text is not compared (T3 shows
    // mentions as chips and styles markdown); instead, the target composer is the one form whose
    // text box changes from empty, and its text must be the same on two looks in a row.
    const before = new Map(composerForms(doc).map((f) => [f, shownText(f)]));
    drafts.getState().setPrompt(target, text);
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
      if (drafts.getState().getComposerDraft(target)?.prompt === text) drafts.getState().setPrompt(target, "");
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
      if ((drafts.getState().getComposerDraft(target)?.prompt ?? "") !== text) return { sent: true };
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

  let Editor = null;
  const editorComponent = () =>
    (Editor ??= editor.make({
      getBindings: bindings,
      store,
      Picker: { Component: picker.make(bindings), CSS: picker.CSS },
    }));

  function QuickActions({ environmentId, threadId, draftId, projectId }) {
    const { jsx, jsxs, Section, useProjects } = bindings();
    const current = useQuickActionsState();
    const projects = typeof useProjects === "function" ? useProjects() : null;
    const project = store.entryOf(store.projectEntries(projects), environmentId, projectId);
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
    // `suggested`: what "Selected projects" starts with.
    const suggested = project?.key;
    const edit = (action) => setState({ editing: { ...action, isNew: false, suggested } });
    // A new action is for all projects unless another choice is made, as actions always were.
    const add = () =>
      setState({ editing: { id: `custom-${Date.now().toString(36)}`, label: "", prompt: "", isNew: true, suggested } });

    const row = (action) =>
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
              title: store.isGlobal(action) ? "Edit (used in every project)" : "Edit",
              className:
                "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground",
              children: pencilIcon(),
            }),
          ],
        },
        action.id,
      );
    const all = store.actions().filter(store.isGlobal);
    const own = store.actions().filter((action) => store.isIn(action, project));
    // With a line after the text, like T3's separators; only when the project has its own actions.
    const heading = (text, scope) =>
      jsxs(
        "div",
        {
          className: "flex items-center gap-1.5 px-2.5 pt-2 text-2xs text-muted-foreground",
          "data-t3code-extras-action-group": scope,
          children: [
            jsx("span", { className: "truncate", title: text, children: text }),
            jsx("span", {
              "aria-hidden": true,
              style: { flex: "1 0 12px", height: 1, background: "var(--border)" },
            }),
          ],
        },
        `group:${scope}`,
      );
    const rows = own.length
      ? [
          ...(all.length ? [heading("All projects", "all"), ...all.map(row)] : []),
          heading(`Only ${project.name}`, "project"),
          ...own.map(row),
        ]
      : all.map(row);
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
        // Only once the all-projects actions were changed; those of projects are never touched.
        store.globalsChanged()
          ? jsx("button", {
              type: "button",
              onClick: () => store.askToRestore(),
              title: "Only the actions for all projects; those of single projects stay",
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
        current.editing
          ? jsx(editorComponent(), { editing: current.editing, projects, onChange: (editing) => setState({ editing }) })
          : null,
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

  // ---------------------------------------------------------------- used by the patched panel
  return {
    Block(props) {
      return useFlag() ? safely(QuickActions, props) : null;
    },
    // for tests
    internals: { store, send, getState, setState, QuickActions, editorComponent },
  };
}
