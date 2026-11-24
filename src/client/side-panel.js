import { readPref, writePref } from "./utils.js";

// Width limits per panel, in px. Each panel remembers its own width. To have the panels share one
// width instead, give them the same limits and storageKey.
export const PANEL_WIDTHS = {
  files: { default: 220, min: 160, max: 360, storageKey: "side_panel_width_files" },
  activities: { default: 380, min: 260, max: 640, storageKey: "side_panel_width_activities" },
  settings: { default: 260, min: 220, max: 400, storageKey: "side_panel_width_settings" },
};

// MARK: SidePanel
// The VS Code-style activity bar on the left of #workspace-row and the side slot next to it. Each
// bar button (`data-panel="<name>"`) selects one panel to show in the slot; clicking the selected
// button hides the slot. Owns the buttons' pressed state, which panel is visible, and the slot's
// (drag-resizable) width. The last selection is remembered under `storageKey`, except for
// `transientPanels` (e.g. Settings): opening one isn't remembered, so a reload restores the panel
// that was open before it.
//
// Events:
//   "change" {detail: {current, previous}} -- `current` is a panel name or null (slot hidden).
export class SidePanel extends EventTarget {
  constructor({ barEl, slotEl, panels, storageKey, defaultPanel = "files", transientPanels = [] }) {
    super();
    this.transientPanels = new Set(transientPanels);
    this.slotEl = slotEl;
    this.panels = panels; // name -> element
    this.storageKey = storageKey;
    this._current = undefined; // so the first _apply() always renders

    this.buttons = new Map();
    for (const btn of barEl.querySelectorAll(".activity-bar-btn[data-panel]")) {
      const name = btn.dataset.panel;
      if (!(name in panels)) continue;
      this.buttons.set(name, btn);
      btn.addEventListener("click", () => this.toggle(name));
    }

    this._setUpResizer();

    const saved = readPref(storageKey);
    const initial =
      saved === "none" ? null : saved in panels && !this.transientPanels.has(saved) ? saved : defaultPanel;
    this._apply(initial, { remember: false });
  }

  // The visible panel's name, or null if the slot is hidden.
  get current() {
    return this._current;
  }

  // The bar button for a panel.
  button(name) {
    return this.buttons.get(name) ?? null;
  }

  show(name) {
    this._apply(name);
  }

  hide() {
    this._apply(null);
  }

  toggle(name) {
    this._apply(this._current === name ? null : name);
  }

  // The small count pill on a panel's bar button (hidden at 0).
  setBadge(name, count) {
    const badge = this.button(name)?.querySelector(".activity-bar-badge");
    if (!badge) return;
    badge.textContent = String(count);
    badge.hidden = !(count > 0);
  }

  _apply(name, { remember = true } = {}) {
    if (name != null && !(name in this.panels)) throw new Error(`SidePanel: unknown panel "${name}"`);
    const previous = this._current;
    if (name === previous) return;
    this._current = name;

    for (const [panelName, el] of Object.entries(this.panels)) el.hidden = panelName !== name;
    for (const [panelName, btn] of this.buttons) {
      const selected = panelName === name;
      btn.classList.toggle("selected", selected);
      btn.setAttribute("aria-pressed", String(selected));
    }
    this.slotEl.hidden = name == null;
    if (name != null) this._setWidth(this._savedWidth(name), { remember: false });

    if (remember && !this.transientPanels.has(name)) writePref(this.storageKey, name ?? "none");
    if (previous !== undefined) this.dispatchEvent(new CustomEvent("change", { detail: { current: name, previous } }));
  }

  // MARK: Width

  _savedWidth(name) {
    const saved = Number(readPref(PANEL_WIDTHS[name].storageKey));
    return saved > 0 ? saved : PANEL_WIDTHS[name].default;
  }

  // Sets the current panel's width, clamped to its limits.
  _setWidth(width, { remember = true } = {}) {
    const limits = PANEL_WIDTHS[this._current];
    if (!limits) return;
    const clamped = Math.round(Math.min(limits.max, Math.max(limits.min, width)));
    this.slotEl.style.setProperty("--side-panel-width", `${clamped}px`);
    if (remember) writePref(limits.storageKey, clamped);
  }

  // A drag handle on the slot's right edge. Double-click resets the current panel's default width.
  _setUpResizer() {
    const handle = document.createElement("div");
    handle.className = "side-panel-resizer";
    handle.title = "Drag to resize (double-click to reset)";
    this.slotEl.append(handle);

    let startX = 0;
    let startWidth = 0;
    const onMove = (e) => this._setWidth(startWidth + (e.clientX - startX), { remember: false });
    const onUp = (e) => {
      handle.releasePointerCapture(e.pointerId);
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
      document.body.classList.remove("side-panel-resizing");
      this._setWidth(this.slotEl.getBoundingClientRect().width);
    };
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || this._current == null) return;
      e.preventDefault();
      startX = e.clientX;
      startWidth = this.slotEl.getBoundingClientRect().width;
      handle.setPointerCapture(e.pointerId);
      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onUp);
      handle.addEventListener("pointercancel", onUp);
      // Keeps the resize cursor (and suppresses text selection) while dragging over other elements.
      document.body.classList.add("side-panel-resizing");
    });
    handle.addEventListener("dblclick", () => {
      if (this._current != null) this._setWidth(PANEL_WIDTHS[this._current].default);
    });
  }
}

// Number of live exercises (unfinished polls and code exercises) -- the Activities button's badge.
export function countLiveExercises(exercises) {
  return exercises.filter(
    (ex) => ex.end_ts == null && (ex.type === "POLL" || ex.type === "POLL_MCQ" || ex.type === "CODE_VARIANT"),
  ).length;
}

// Keeps the Activities button's badge in sync with a manager's live exercises.
export function bindLiveExerciseBadge(sidePanel, manager) {
  const update = () => sidePanel.setBadge("activities", countLiveExercises(manager.getExercises() ?? []));
  for (const type of ["exerciseCreated", "exerciseFinished", "exerciseDeleted", "exerciseUpdated"]) {
    manager.addEventListener(type, update);
  }
  update();
}
