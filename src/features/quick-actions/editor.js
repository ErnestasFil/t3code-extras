// The dialog that adds or edits a quick action: its name, the projects it is available in, its
// prompt. Used by the thread panel (client.js) and Settings > T3 Code Extras (settings/client.js).
// Injected with Function.prototype.toString, so it must stay self-contained: React and the JSX
// runtime come in through `make({ getBindings, store, Picker })` (store.js, settings/picker.js).
//
// A native modal dialog: it is in the browser's top layer, so neither the panel's layout nor the
// fade mask of T3's settings page can clip it. The project picker's popover opens above it.
export function createQuickActionsEditor() {
  const CSS = `
.t3x-qa-dialog{margin:auto;padding:16px;box-sizing:border-box;width:min(680px,92vw);max-width:none;max-height:92vh;overflow-y:auto;border:1px solid var(--border);border-radius:12px;background:var(--popover,var(--background));color:var(--foreground);font-size:13px;box-shadow:0 16px 40px -18px rgb(0 0 0/55%);-webkit-app-region:no-drag}
.t3x-qa-dialog::backdrop{background:rgb(0 0 0/45%)}
.t3x-qa-title{font-size:14px;font-weight:600;overflow-wrap:anywhere}
.t3x-qa-label{margin:12px 0 5px;font-size:12px;font-weight:500}
.t3x-qa-input{display:block;box-sizing:border-box;width:100%;padding:6px 9px;border:1px solid var(--border);border-radius:6px;background:transparent;color:inherit;font:inherit;outline:none}
.t3x-qa-prompt{min-height:220px;resize:vertical;font-family:var(--font-mono);font-size:12px;line-height:1.5}
.t3x-qa-input:focus-visible{border-color:var(--ring)}
.t3x-qa-seg{display:inline-flex;gap:2px;padding:2px;border:1px solid var(--border);border-radius:8px}
.t3x-qa-seg button{padding:3px 10px;border:0;border-radius:6px;background:none;color:var(--muted-foreground);font:inherit;cursor:pointer}
.t3x-qa-seg button:hover:not(:disabled){color:var(--foreground)}
.t3x-qa-seg button:disabled{opacity:.5;cursor:default}
.t3x-qa-seg button[aria-checked=true]{background:var(--secondary);color:var(--foreground);font-weight:600;box-shadow:inset 0 0 0 1px var(--border)}
.t3x-qa-seg button:focus-visible,.t3x-qa-chip button:focus-visible,.t3x-qa-btn:focus-visible{outline:2px solid var(--ring,var(--primary));outline-offset:1px}
.t3x-qa-projects{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:8px}
.t3x-qa-except{font-size:12px;color:var(--muted-foreground)}
.t3x-qa-chip{display:inline-flex;align-items:center;gap:4px;min-width:0;max-width:100%;padding:3px 4px 3px 8px;border-radius:6px;background:var(--secondary);font-size:12px}
.t3x-qa-chip>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.t3x-qa-chip button{display:inline-flex;flex:none;padding:3px;border:0;border-radius:4px;background:none;color:var(--muted-foreground);cursor:pointer}
.t3x-qa-chip button:hover{color:var(--foreground)}
.t3x-qa-note{margin:8px 0 0;font-size:12px;color:var(--muted-foreground)}
.t3x-qa-foot{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}
.t3x-qa-gap{flex:1}
.t3x-qa-btn{padding:4px 12px;border:1px solid var(--border);border-radius:6px;background:transparent;color:inherit;font:inherit;cursor:pointer}
.t3x-qa-btn:hover:not(:disabled){background:var(--secondary)}
.t3x-qa-btn:disabled{opacity:.5;cursor:default}
.t3x-qa-main,.t3x-qa-main:hover:not(:disabled){border-color:transparent;background:var(--primary);color:var(--primary-foreground)}
`;

  // "acme/web", "acme/web and acme/docs", "acme/web, acme/docs and 2 more"
  function listNames(projects) {
    const names = projects.map((p) => p.name);
    if (names.length > 3) return `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
    return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "");
  }

  // Where the action shows, and what saving changes for other projects.
  // chosen: null for all projects, else [{ name }]; before: the same as it is saved.
  // except: the projects an action for all projects is hidden in.
  function noteText({ isNew, chosen, before, except = [] }) {
    if (chosen === null && except.length) {
      const where = `Shows in all projects except ${listNames(except)}.`;
      return isNew || before !== null ? where : `${where} Your changes apply everywhere else.`;
    }
    if (chosen === null) {
      if (isNew) return "Shown in every project.";
      return before === null
        ? "Used in every project: your changes apply everywhere."
        : "It will show in every project, not only where it does now.";
    }
    if (chosen.length === 0) return "Choose at least one project.";
    const where = `Shown only in ${listNames(chosen)} threads.`;
    return !isNew && before === null ? `${where} Your other projects no longer get it.` : where;
  }

  // Editor props: editing (the action, with isNew, and `suggested`: the project "Selected projects"
  // starts with), projects (T3's projects, or null when they aren't known), onChange(editing or
  // null, which closes it). The exceptions are the saved ones with `editing.exceptChanges` on top, so
  // the dialog follows other windows; "Selected projects" leaves them out but keeps the changes.
  function make({ getBindings, store, Picker }) {
    return function Editor({ editing, projects, onChange }) {
      const { React, jsx, jsxs, ReactDOM } = getBindings();
      const ref = React.useRef(null);
      const close = () => onChange(null);
      // T3's own Escape (interrupting a turn, leaving Settings) must not run too. An open project
      // picker closes itself first.
      React.useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key !== "Escape" || event.isComposing) return;
          if (ref.current?.querySelector?.('[data-t3code-extras-picker="open"]')) return;
          event.preventDefault();
          event.stopPropagation();
          close();
        };
        globalThis.window?.addEventListener("keydown", onKeyDown, true);
        return () => globalThis.window?.removeEventListener("keydown", onKeyDown, true);
      }, []);
      React.useEffect(() => {
        try {
          if (ref.current && !ref.current.open) ref.current.showModal();
          // The dialog focuses its first field: a new action's name. An existing one opens in its prompt.
          if (!editing.isNew) ref.current?.querySelector("textarea")?.focus();
        } catch {
          ref.current?.setAttribute?.("open", "");
        }
      }, []);

      const update = (changes) => onChange({ ...editing, ...changes });
      const entries = store.projectEntries(projects);
      const global = store.isGlobal(editing);
      const chosen = global ? null : store.projectsOf(editing, entries);
      const saved = editing.isNew ? null : store.actions().find((a) => a.id === editing.id);
      const before = saved && !store.isGlobal(saved) ? store.projectsOf(saved, entries) : null;
      const except = store.exceptionsOf({ except: store.changedExcept(saved?.except, editing.exceptChanges) }, entries);
      const { add = [], remove: removed = [] } = editing.exceptChanges ?? {};
      const addExcept = (project) =>
        update({ exceptChanges: { add: [...add, ...toSave([project])], remove: removed } });
      const dropExcept = ({ key }) => {
        // Also saved under the key it had before it got a remote.
        const keys = [...(entries.find((e) => e.key === key)?.keys ?? [key])];
        update({ exceptChanges: { add: add.filter((p) => !keys.includes(p.key)), remove: [...removed, ...keys] } });
      };
      const toSave = (list) => list.map(({ key, name }) => ({ key, name }));
      const setChosen = (list) => update({ projects: toSave(list) });
      const left = entries.filter((e) => e.usable && !(chosen ?? except).some((p) => p.key === e.key));
      const suggested = entries.find((e) => e.usable && e.key === editing.suggested);
      // Only offered when there is something to choose, or it was chosen before.
      const canChoose = !global || entries.some((e) => e.usable) || Boolean(editing.lastProjects);

      const canSave = editing.label.trim() !== "" && editing.prompt.trim() !== "" && chosen?.length !== 0;
      const save = () => {
        if (!canSave) return;
        store.saveAction({ ...editing, projects: global ? undefined : toSave(chosen) });
        close();
      };
      const remove = () => {
        const where = before === null ? "all projects" : listNames(before);
        const question = `Remove the "${saved?.label ?? editing.label}" quick action${where ? ` from ${where}` : ""}?`;
        if (globalThis.confirm?.(question) === false) return;
        store.removeAction(editing.id);
        close();
      };
      const original = store.defaultOf(editing.id);

      const button = (label, onClick, { primary = false, disabled = false } = {}) =>
        jsx("button", {
          type: "button",
          onClick,
          disabled,
          className: primary ? "t3x-qa-btn t3x-qa-main" : "t3x-qa-btn",
          children: label,
        });
      const saveOnCmdEnter = (event) => (event.metaKey || event.ctrlKey) && event.key === "Enter" && save();
      const label = (text) => jsx("div", { className: "t3x-qa-label", children: text });
      const scope = (text, checked, onClick, disabled = false) =>
        jsx("button", { type: "button", role: "radio", "aria-checked": checked, disabled, onClick, children: text });
      const removeIcon = () =>
        jsx("svg", {
          width: 10,
          height: 10,
          viewBox: "0 0 24 24",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: 2.4,
          strokeLinecap: "round",
          "aria-hidden": true,
          children: jsx("path", { d: "M18 6 6 18M6 6l12 12" }),
        });
      const chip = (project, onRemove) =>
        jsxs(
          "span",
          {
            className: "t3x-qa-chip",
            "data-t3code-extras-chosen-project": project.key,
            children: [
              jsx("span", {
                title: project.name,
                children: project.known || entries.length === 0 ? project.name : `${project.name} (not in T3 Code)`,
              }),
              jsx("button", {
                type: "button",
                title: "Remove",
                "aria-label": `Remove ${project.name}`,
                onClick: onRemove,
                children: removeIcon(),
              }),
            ],
          },
          project.key,
        );
      // The searchable list to add one more project from.
      const adder = (label, emptyText, onAdd) =>
        left.length
          ? jsx(
              Picker.Component,
              {
                value: "",
                emptyText,
                label,
                placeholder: "Search projects…",
                options: left.map((e) => ({
                  value: e.key,
                  label: e.name,
                  // T3's own name for it, when the repository's says something else.
                  hint: e.titles.some((t) => e.name.split("/").at(-1) === t || e.name === t) ? undefined : e.titles[0],
                  keywords: e.titles,
                })),
                onChange: (key) => onAdd(left.find((e) => e.key === key)),
              },
              "add",
            )
          : null;

      const dialog = jsxs("dialog", {
        ref,
        className: "t3x-qa-dialog",
        "data-t3code-extras-quick-action-editor": "",
        "aria-label": editing.isNew ? "New quick action" : "Edit quick action",
        onCancel: (event) => {
          event.preventDefault();
          if (event.target === event.currentTarget) close();
        },
        // A press on the backdrop closes it: that is the dialog itself, outside its box.
        onMouseDown: (event) => {
          if (event.target !== event.currentTarget) return;
          const box = event.currentTarget.getBoundingClientRect();
          const inside =
            event.clientX >= box.left &&
            event.clientX <= box.right &&
            event.clientY >= box.top &&
            event.clientY <= box.bottom;
          if (!inside) close();
        },
        children: [
          jsx("style", { children: CSS + (Picker?.CSS ?? "") }, "css"),
          jsx(
            "div",
            {
              className: "t3x-qa-title",
              children: editing.isNew ? "New quick action" : `Edit "${saved?.label ?? editing.label}"`,
            },
            "title",
          ),
          label("Name"),
          jsx(
            "input",
            {
              value: editing.label,
              placeholder: "Button name",
              "aria-label": "Name",
              onChange: (event) => update({ label: event.target.value }),
              onKeyDown: saveOnCmdEnter,
              className: "t3x-qa-input",
            },
            "name",
          ),
          label("Available in"),
          jsxs(
            "div",
            {
              className: "t3x-qa-seg",
              role: "radiogroup",
              "aria-label": "Available in",
              children: [
                // Switching back and forth keeps the projects picked.
                scope("All projects", global, () => {
                  if (!global) update({ projects: undefined, lastProjects: toSave(chosen) });
                }),
                scope(
                  "Selected projects",
                  !global,
                  () => {
                    if (global) update({ projects: editing.lastProjects ?? (suggested ? toSave([suggested]) : []) });
                  },
                  !canChoose,
                ),
              ],
            },
            "scope",
          ),
          chosen
            ? jsxs(
                "div",
                {
                  className: "t3x-qa-projects",
                  children: [
                    ...chosen.map((project) =>
                      chip(project, () => setChosen(chosen.filter((p) => p.key !== project.key))),
                    ),
                    adder("Add a project", chosen.length ? "Add a project…" : "Choose a project…", (project) =>
                      setChosen([...chosen, project]),
                    ),
                  ],
                },
                "projects",
              )
            : except.length || left.length
              ? jsxs(
                  "div",
                  {
                    className: "t3x-qa-projects",
                    role: "group",
                    "aria-label": "Except in",
                    "data-t3code-extras-except": "",
                    children: [
                      jsx("span", { className: "t3x-qa-except", children: "Except in" }, "label"),
                      ...except.map((project) => chip(project, () => dropExcept(project))),
                      adder(
                        "Except in: add a project",
                        except.length ? "Add a project…" : "Choose a project…",
                        addExcept,
                      ),
                    ],
                  },
                  "except",
                )
              : null,
          label("Prompt"),
          jsx(
            "textarea",
            {
              value: editing.prompt,
              placeholder: "The prompt sent to the chat when the button is clicked",
              "aria-label": "Prompt",
              onChange: (event) => update({ prompt: event.target.value }),
              onKeyDown: saveOnCmdEnter,
              className: "t3x-qa-input t3x-qa-prompt",
            },
            "prompt",
          ),
          jsx(
            "p",
            {
              className: "t3x-qa-note",
              role: "status",
              "data-t3code-extras-scope-note": "",
              children: `${noteText({ isNew: editing.isNew, chosen, before, except })} ⌘Enter saves.`,
            },
            "note",
          ),
          jsxs(
            "div",
            {
              className: "t3x-qa-foot",
              children: [
                editing.isNew ? null : button("Remove", remove),
                !editing.isNew && original
                  ? button("Reset", () => update({ label: original.label, prompt: original.prompt }), {
                      disabled: editing.label === original.label && editing.prompt === original.prompt,
                    })
                  : null,
                jsx("span", { className: "t3x-qa-gap" }),
                button("Cancel", close),
                button(editing.isNew ? "Add" : "Save", save, { primary: true, disabled: !canSave }),
              ],
            },
            "foot",
          ),
        ],
      });
      // In the thread panel, moved out of it (T3's own handlers there would hear its events).
      const body = globalThis.document?.body;
      return typeof ReactDOM?.createPortal === "function" && body ? ReactDOM.createPortal(dialog, body) : dialog;
    };
  }

  return { CSS, make, noteText, listNames };
}
