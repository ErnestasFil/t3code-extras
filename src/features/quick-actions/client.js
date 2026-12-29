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
// with the searchable picker of settings/picker.js. A thread shows the all-projects actions that aren't
// hidden in its project, then those of its own project. When this T3 Code build's list of projects wasn't
// found (no page.useProjects), or the thread's project isn't known, every all-projects one shows and no other.
export function createQuickActionsClient(getPage, flags, store, editor, picker) {
  const FEATURE = "quick-actions";

  let page = null;
  const bindings = () => (page ??= getPage());

  // ---------------------------------------------------------------- state
  // editing: the dialog's action; status: { [threadKey]: ... }; undo: { threadKey, id }, the action hidden
  // last, while that can be undone here; drag: the action being dragged, { threadKey, id, over }, over: the
  // one whose place it takes; said: { threadKey, text }, the last move or hiding, for screen readers.
  let state = { editing: null, status: {}, undo: null, drag: null, said: null };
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

  // ---------------------------------------------------------------- sorting
  // Like T3's own sections: a press becomes a drag after 4px, nothing moves until the drop, and a line shows
  // where that puts the action. T3's drag library starts its drags from the section's grip only, so the two
  // never meet. A finger scrolls the panel, as T3's grips aren't there for touch either.
  const DRAG_DISTANCE = 4;
  // This far outside its group, a drop still counts as one at the group's end.
  const DROP_MARGIN = 40;

  // Which row of the same group is at this point? Its own row when the point is away from the group.
  function rowAt(row, x, y) {
    const { t3codeExtrasActionScope: scope } = row.dataset;
    const block = row.closest("[data-t3code-extras-actions]");
    const rows = [...(block?.querySelectorAll("[data-t3code-extras-action]") ?? [])]
      .filter((r) => r.dataset.t3codeExtrasActionScope === scope)
      .map((r) => ({ row: r, box: r.getBoundingClientRect() }));
    if (rows.length === 0) return row;
    const { left, right, top } = rows[0].box;
    const { bottom } = rows.at(-1).box;
    if (x < left - DROP_MARGIN || x > right + DROP_MARGIN || y < top - DROP_MARGIN || y > bottom + DROP_MARGIN)
      return row;
    return (rows.find(({ box }) => y < box.bottom) ?? rows.at(-1)).row;
  }

  const listen = (win, listeners) => {
    for (const [type, listener] of Object.entries(listeners)) win.addEventListener(type, listener, true);
    return () => {
      for (const [type, listener] of Object.entries(listeners)) win.removeEventListener(type, listener, true);
    };
  };

  // A click sends a prompt, so from the start of a drag until just after the release there is none, also
  // when the drag was cancelled in between. A new press means that the release was missed.
  function swallowClicks(win, pointerId) {
    const released = (event) => event.pointerId === pointerId && setTimeout(stop, 50);
    const stop = listen(win, {
      click(event) {
        event.preventDefault();
        event.stopImmediatePropagation();
      },
      pointerup: released,
      pointercancel: released,
      pointerdown: (event) => event.pointerId === pointerId && stop(),
    });
  }

  let stopPress = null; // ends the press or drag that is going on, without a drop

  // A press on an action's name, which is a click unless it becomes a drag. `drop(over)` gets the id of the
  // action whose place it takes.
  function press(event, id, threadKey, drop) {
    if (event.button !== 0 || event.ctrlKey || event.pointerType === "touch") return;
    stopPress?.();
    const win = globalThis.window;
    const { currentTarget: button, pointerId, clientX, clientY } = event;
    const row = button.closest("[data-t3code-extras-action]");
    let at = { x: clientX, y: clientY };
    let dragging = false;
    // The rows as they are now: the list may have changed, and the panel may have been scrolled.
    const follow = () => {
      const over = rowAt(row, at.x, at.y);
      if (over.dataset.t3codeExtrasAction !== getState().drag?.over)
        setState({ drag: { threadKey, id, over: over.dataset.t3codeExtrasAction } });
      return over;
    };
    const ours = (listener) => (e) => e.pointerId === pointerId && listener(e);
    const stopListening = listen(win, {
      pointermove: ours((e) => {
        if (e.buttons === 0) return stopPress(); // released where it couldn't be heard
        at = { x: e.clientX, y: e.clientY };
        if (!dragging) {
          if (Math.hypot(at.x - clientX, at.y - clientY) <= DRAG_DISTANCE) return;
          if (!button.isConnected) return stopPress();
          dragging = true;
          swallowClicks(win, pointerId);
          button.setPointerCapture(pointerId);
        }
        // A row at the edge of a scrolled panel comes into view.
        follow().scrollIntoView({ block: "nearest" });
      }),
      pointerup: ours(() => {
        const over = dragging ? follow().dataset.t3codeExtrasAction : id;
        stopPress();
        if (over !== id) drop(over);
      }),
      pointercancel: ours(() => stopPress()),
      // Also when the row was taken away or moved, by a change of the list.
      lostpointercapture: ours(() => stopPress()),
      scroll: () => dragging && follow(),
      keydown(e) {
        if (!dragging || e.key !== "Escape") return;
        // Not T3's Escape, which interrupts a turn.
        e.preventDefault();
        e.stopImmediatePropagation();
        stopPress();
      },
    });
    stopPress = () => {
      stopPress = null;
      stopListening();
      if (dragging) setState({ drag: null });
    };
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

  // The eye button is there all the time, only not seen until the row is used: no row changes its width.
  // Where something can be touched, it is always seen. The line of a drag looks like T3's for its sections.
  const CSS = `
.t3x-qa-row{position:relative}
.t3x-qa-row[data-t3code-extras-dragged]{opacity:.4}
.t3x-qa-row[data-t3code-extras-dragged] button{cursor:grabbing}
.t3x-qa-row[data-t3code-extras-drop]::after{content:"";position:absolute;z-index:1;left:8px;right:8px;height:2px;border-radius:2px;background:var(--primary);pointer-events:none}
.t3x-qa-row[data-t3code-extras-drop=before]::after{top:0}
.t3x-qa-row[data-t3code-extras-drop=after]::after{bottom:0}
.t3x-qa-eye{transition:opacity .15s}
@media (hover:hover) and (not (any-pointer:coarse)){
.t3x-qa-row:not(:hover):not(:has(:focus-visible))>.t3x-qa-eye{opacity:0}
}
@media (prefers-reduced-motion:reduce){.t3x-qa-eye{transition:none}}
`;

  const icon = (d) =>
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
      children: bindings().jsx("path", { d }),
    });
  const PENCIL = "M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z";
  const EYE_OFF =
    "M10 5.2A9.6 9.6 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-2.4 3.3M6.6 6.6A16.5 16.5 0 0 0 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2M3 3l18 18";

  // Both on a page of its own and on T3's Labs page.
  const SETTINGS_PLACE = "Settings, under T3 Code Extras → Quick actions";

  let Editor = null;
  const editorComponent = () =>
    (Editor ??= editor.make({
      getBindings: bindings,
      store,
      Picker: { Component: picker.make(bindings), CSS: picker.CSS },
    }));

  // "Hidden in acme/web · Undo", under the list for a few seconds. It stays while the mouse or the focus is on
  // it, and the time starts again after that.
  const UNDO_TIME = 8000;
  function UndoLine({ action, project, undo, close }) {
    const { React, jsx, jsxs } = bindings();
    const ref = React.useRef(null);
    const [held, setHeld] = React.useState(false);
    const hold = () => setHeld(Boolean(ref.current?.matches(":hover, :focus-within")));
    React.useEffect(() => {
      if (held) return undefined;
      const timer = setTimeout(close, UNDO_TIME);
      return () => clearTimeout(timer);
    }, [held]);
    // However it goes away, a focus on it moves on: to the action's eye when it is back, else to "+ Add action".
    // A layout effect: its cleanup runs while the line is still there.
    React.useLayoutEffect(() => {
      const line = ref.current;
      const block = line.closest("[data-t3code-extras-actions]");
      return () => {
        close();
        if (!line.contains(document.activeElement)) return;
        setTimeout(() => {
          if (document.activeElement !== document.body) return;
          const row = [...block.querySelectorAll("[data-t3code-extras-action]")].find(
            (r) => r.dataset.t3codeExtrasAction === action.id,
          );
          (row?.querySelector(".t3x-qa-eye") ?? block.querySelector("[data-t3code-extras-add-action]"))?.focus();
        }, 0);
      };
    }, []);
    return jsxs("div", {
      ref,
      className: "flex h-6 items-center px-2.5 text-2xs text-muted-foreground",
      title: `"${action.label}" is hidden. Later, show it again in ${SETTINGS_PLACE}.`,
      onMouseEnter: hold,
      onMouseLeave: hold,
      onFocus: hold,
      onBlur: hold,
      "data-t3code-extras-undo-line": "",
      children: [
        jsx("span", { className: "truncate", children: `Hidden in ${project.name}` }),
        jsx("span", { "aria-hidden": true, className: "ml-1", children: "·" }),
        jsx("button", {
          type: "button",
          onClick: undo,
          "aria-label": `Undo hiding "${action.label}"`,
          "data-t3code-extras-undo": "",
          className: "shrink-0 rounded-md px-1 py-1 text-foreground/80 hover:bg-accent hover:text-foreground",
          children: "Undo",
        }),
      ],
    });
  }

  function QuickActions({ environmentId, threadId, draftId, projectId }) {
    const { React, jsx, jsxs, Section, compactSection, canShowAgain, useProjects } = bindings();
    const current = useQuickActionsState();
    const projects = typeof useProjects === "function" ? useProjects() : null;
    const entries = store.projectEntries(projects);
    const project = store.entryOf(entries, environmentId, projectId);
    const locked = useSetupLocked(threadId, draftId);
    const target = draftId ? draftId : environmentId && threadId ? { environmentId, threadId } : null;
    const threadKey = draftId ?? `${environmentId}/${threadId}`;
    const status = current.status[threadKey];
    // A drag ends with the thread it was started in.
    React.useEffect(() => () => stopPress?.(), [threadKey]);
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

    const shown = store.shownIn(project);
    const hidden = store.actions().filter((action) => store.isGlobal(action) && !shown.includes(action));
    const say = (text) => setState({ said: { threadKey, text } });
    const hide = (action, event) => {
      // The next row is under the mouse now: a double click must not hide that one too.
      if (event?.detail > 1) return;
      store.setHidden(action.id, project, true);
      setState({ undo: { threadKey, id: action.id } });
      say(`"${action.label}" is hidden in ${project.name}`);
      // The row with the focus is gone: on to Undo. Not after a click with the mouse (detail > 0), which
      // leaves the focus where the user types next.
      if (event?.detail !== 0) return;
      const block = event.currentTarget.closest("[data-t3code-extras-actions]");
      setTimeout(() => block?.querySelector("[data-t3code-extras-undo]")?.focus(), 0);
    };
    const { undo } = current;
    const undoable = undo?.threadKey === threadKey ? hidden.find((action) => action.id === undo.id) : null;
    const iconButton =
      "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground";
    const eye = (action) =>
      jsx(
        "button",
        {
          type: "button",
          onClick: (event) => hide(action, event),
          "aria-label": `Hide in ${project.name}`,
          "aria-description": action.label,
          title: `Hide in ${project.name}`,
          className: `t3x-qa-eye ${iconButton}`,
          children: icon(EYE_OFF),
        },
        "eye",
      );

    const off = !target || !!status?.busy || locked;
    const titleOf = (action) => (locked ? "Running setup… You can use it once it's done." : action.prompt);
    const all = shown.filter(store.isGlobal);
    const own = shown.filter((action) => !store.isGlobal(action));
    const groupOf = (action) => (store.isGlobal(action) ? all : own);
    const move = (action, over) => {
      const ids = groupOf(action).map((a) => a.id);
      store.moveAction(action.id, over, entries);
      const sorted = store.actions().filter((a) => ids.includes(a.id));
      const place = sorted.findIndex((a) => a.id === action.id) + 1;
      if (place) say(`${action.label}: ${place} of ${sorted.length}`);
    };
    // Alt with an arrow, on any button of the row, which keeps the focus.
    const moveByKey = (event, action) => {
      const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
      if (!step || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      event.stopPropagation();
      const group = groupOf(action);
      const over = group[group.indexOf(action) + step];
      if (!over || getState().drag) return;
      const { currentTarget } = event;
      move(action, over.id);
      setTimeout(() => currentTarget?.scrollIntoView?.({ block: "nearest" }), 0);
    };
    const drag = current.drag?.threadKey === threadKey ? current.drag : null;
    // The line is on the far side of the row that makes way.
    const dropLine = (action) => {
      if (drag?.over !== action.id || drag.id === action.id) return undefined;
      const group = groupOf(action);
      return group.findIndex((a) => a.id === drag.id) < group.indexOf(action) ? "after" : "before";
    };
    const editTitle = (action) => {
      if (!store.isGlobal(action)) return "Edit";
      return action.except ? "Edit (used in other projects too)" : "Edit (used in every project)";
    };
    const row = (action) => {
      const sortable = groupOf(action).length > 1;
      return jsxs(
        "div",
        {
          className: "t3x-qa-row group flex items-center gap-1",
          "data-t3code-extras-action": action.id,
          "data-t3code-extras-action-scope": store.isGlobal(action) ? "all" : "project",
          "data-t3code-extras-dragged": drag?.id === action.id ? "" : undefined,
          "data-t3code-extras-drop": dropLine(action),
          onKeyDown: (event) => moveByKey(event, action),
          children: [
            jsx("button", {
              type: "button",
              // Not `disabled`: such a button can't be dragged, nor reached to move it by keyboard.
              "aria-disabled": off,
              // Inline: T3 Code's stylesheet only has the utility classes T3 itself uses.
              style: off ? { opacity: 0.5 } : undefined,
              onClick: () => (off ? undefined : run(action)),
              onPointerDown: (event) => press(event, action.id, threadKey, (over) => move(action, over)),
              title: sortable
                ? `${titleOf(action)}\n\nDrag to move it, or press Option with the up or down arrow.`
                : titleOf(action),
              "aria-keyshortcuts": sortable ? "Alt+ArrowUp Alt+ArrowDown" : undefined,
              className:
                "min-w-0 flex-1 truncate rounded-lg px-2.5 py-1.5 text-left text-sm text-foreground/80 hover:bg-accent hover:text-foreground",
              children: action.label,
            }),
            // Only where it is known which project the thread is of, and where there is a way back.
            project && canShowAgain && store.isGlobal(action) ? eye(action) : null,
            jsx("button", {
              type: "button",
              onClick: () => edit(action),
              "aria-label": `Edit "${action.label}"`,
              title: editTitle(action),
              className: iconButton,
              children: icon(PENCIL),
            }),
          ],
        },
        action.id,
      );
    };
    // With a line after the text, like T3's separators; only when the project has its own actions.
    const heading = (text, scope, first) =>
      jsxs(
        "div",
        {
          className: `flex items-center gap-1.5 px-2.5 text-2xs text-muted-foreground ${first ? "pt-1" : "pt-2"}`,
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
          ...(all.length ? [heading("All projects", "all", true), ...all.map(row)] : []),
          heading(`Only ${project.name}`, "project", !all.length),
          ...own.map(row),
        ]
      : all.map(row);
    const body = jsxs("div", {
      className: "flex flex-col",
      "data-t3code-extras-actions": "",
      children: [
        ...(compactSection
          ? [
              jsx(
                "h3",
                {
                  className: "flex h-6 items-center px-2.5 text-2xs font-medium text-muted-foreground select-none",
                  children: "Quick actions",
                },
                "title",
              ),
            ]
          : []),
        // The rest has keys: it stays as it is, with its focus, when the number of rows changes.
        ...rows,
        !rows.length && hidden.length
          ? jsx(
              "p",
              {
                className: "px-2.5 py-1 text-2xs text-muted-foreground",
                "data-t3code-extras-all-hidden": "",
                children: canShowAgain
                  ? `All actions are hidden in ${project.name}. Show them again in ${SETTINGS_PLACE}.`
                  : `All actions are hidden in ${project.name}.`,
              },
              "all-hidden",
            )
          : null,
        jsx(
          "button",
          {
            type: "button",
            "data-t3code-extras-add-action": "",
            onClick: add,
            className:
              "h-6 rounded-lg px-2.5 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground",
            children: "+ Add action",
          },
          "add",
        ),
        undoable
          ? jsx(
              UndoLine,
              {
                action: undoable,
                project,
                undo: () => {
                  store.setHidden(undoable.id, project, false);
                  say(`"${undoable.label}" shows in ${project.name} again`);
                },
                // Not the line of an action hidden after this one.
                close: () => getState().undo === undo && setState({ undo: null }),
              },
              `undo:${undoable.id}`,
            )
          : null,
        status?.text
          ? jsx(
              "p",
              {
                className: `px-2.5 pt-1 text-2xs ${status.ok ? "text-muted-foreground" : "text-foreground/80"}`,
                role: "status",
                children: status.text,
              },
              "status",
            )
          : null,
        current.editing
          ? jsx(
              editorComponent(),
              { editing: current.editing, projects, onChange: (editing) => setState({ editing }) },
              "editor",
            )
          : null,
        jsx(
          "span",
          {
            className: "sr-only",
            role: "status",
            "data-t3code-extras-said": "",
            children: current.said?.threadKey === threadKey ? current.said.text : "",
          },
          "said",
        ),
        jsx("style", { children: CSS }, "css"),
      ],
    });
    // T3 Code picks the panel's layout (full, compact, essential) from its measured height, leaving
    // out the parts that may scroll, marked like the Automations section. Marked the same way, the
    // block can't push a tight panel into its smallest layout (which would hide the block too).
    const measuredLikeAutomations = { "data-thread-automations-panel": true };
    // The panel's own section component when it was found, so the block looks like its neighbours. Its title
    // line is as high as the buttons that T3's sections have there. With only a title, the block is one of T3's
    // compact sections instead: a first line of 24px (the grip's height too), then the rows.
    if (Section)
      return jsx(Section, {
        headingId: "thread-details-quick-actions-heading",
        title: "Quick actions",
        "data-t3code-extras": "quick-actions",
        ...measuredLikeAutomations,
        ...(compactSection ? { showHeading: false, "data-thread-details-compact-rows": true } : {}),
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
    internals: { store, send, getState, setState, QuickActions, UndoLine, editorComponent },
  };
}
