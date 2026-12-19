// The "Quick actions" item of T3 Code's "Show in thread details" menu, running inside T3 Code's list
// of thread panel items. Injected with Function.prototype.toString, so it must stay self-contained:
// the on/off switches come in through `flags` (src/client/feature-flags.js) and the section's id as
// `sectionId`.
//
// The menu item and the extras' own Quick actions switch are one setting: the switch. T3's code
// around the item (see planVisibility) calls in here:
//   shown(visible)   the items T3 shows as checked: the Quick actions item is the switch
//   set(items, on)   the menu item was clicked: sets the switch, and returns T3's saved items with
//                    one change, so T3 saves something and redraws the open menu with the new check
//                    (T3 only redraws it when its settings change)
//   reset()          T3's defaults for its items are being read, i.e. "Reset to default" (or Restore
//                    defaults) was chosen: the section is shown again; returns T3's default ({})
// Nothing here may break T3's menu or panel: every failure keeps T3's own value.
export function createQuickActionsVisibility(flags, sectionId) {
  const FEATURE = "quick-actions";

  return {
    shown(visible) {
      try {
        return { ...visible, [sectionId]: flags.isEnabled(FEATURE) };
      } catch {
        return visible;
      }
    },

    set(items, on) {
      try {
        flags.setEnabled(FEATURE, on);
      } catch {
        // the switch keeps its value; T3's saved items still change below
      }
      // What T3 keeps under the id only marks the change: the switch is what counts. Adding or
      // removing it always changes T3's settings, whatever was saved before.
      const { [sectionId]: saved, ...rest } = items ?? {};
      return saved === undefined ? { ...rest, [sectionId]: Boolean(on) } : rest;
    },

    reset() {
      try {
        flags.setEnabled(FEATURE, true);
      } catch {
        // nothing to restore then
      }
      return {};
    },
  };
}
