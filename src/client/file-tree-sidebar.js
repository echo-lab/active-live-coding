import { readPref, writePref } from "./utils.js";

// Width limits for the file tree column, in px.
export const FILE_TREE_WIDTH = { default: 220, min: 160, max: 360, storageKey: "side_panel_width_files" };
const HIDDEN_STORAGE_KEY = "file_tree_hidden";

// MARK: FileTreeSidebar
// The file tree's column on the left of #workspace-row, shown/hidden by a toggle button in the
// topbar. Owns the button's pressed state, the column's visibility (remembered across reloads) and
// its drag-resizable width.
//
// Events:
//   "change" {detail: {visible}}
export class FileTreeSidebar extends EventTarget {
  constructor({ sidebarEl, toggleBtn }) {
    super();
    this.sidebarEl = sidebarEl;
    this.toggleBtn = toggleBtn;
    toggleBtn.addEventListener("click", () => this.setVisible(!this.visible));
    this._setUpResizer();
    this._setWidth(this._savedWidth(), { remember: false });

    sidebarEl.addEventListener("transitionend", (e) => {
      if (e.target === sidebarEl && e.propertyName === "flex-basis") this._settle();
    });
    // The initial state applies instantly (no animation on page load).
    this._visible = readPref(HIDDEN_STORAGE_KEY) !== "true";
    sidebarEl.hidden = !this._visible;
    sidebarEl.classList.toggle("collapsed", !this._visible);
    this._apply(this._visible, { remember: false });
  }

  get visible() {
    return this._visible;
  }

  setVisible(visible) {
    if (visible === this._visible) return;
    this._visible = visible;
    this._animate(visible);
    this._apply(visible);
    this.dispatchEvent(new CustomEvent("change", { detail: { visible } }));
  }

  // Slides the column open/closed (same timing as the activities panel), animating from wherever it
  // currently is, so a quick re-toggle mid-animation just reverses.
  _animate(visible) {
    const el = this.sidebarEl;
    if (visible && el.hidden) {
      // Un-hide at zero width first and flush styles, so there's a starting frame to transition from.
      el.hidden = false;
      el.classList.add("collapsed");
      void el.offsetWidth;
    }
    el.classList.add("animating");
    el.classList.toggle("collapsed", !visible);
    // Fallback in case transitionend doesn't fire (e.g. reduced motion turns the transition off).
    clearTimeout(this._settleTimer);
    this._settleTimer = setTimeout(() => this._settle(), 300);
  }

  // Once the slide finishes: drop the transition (so drag-resizing stays instant) and, if the column
  // ended up closed, take it out of the layout. Reads the live state, so the last toggle wins.
  _settle() {
    clearTimeout(this._settleTimer);
    this.sidebarEl.classList.remove("animating");
    if (!this._visible) this.sidebarEl.hidden = true;
  }

  _apply(visible, { remember = true } = {}) {
    this.toggleBtn.setAttribute("aria-pressed", String(visible));
    this.toggleBtn.title = visible ? "Hide file tree" : "Show file tree";
    if (remember) writePref(HIDDEN_STORAGE_KEY, String(!visible));
  }

  // MARK: Width

  _savedWidth() {
    const saved = Number(readPref(FILE_TREE_WIDTH.storageKey));
    return saved > 0 ? saved : FILE_TREE_WIDTH.default;
  }

  _setWidth(width, { remember = true } = {}) {
    const clamped = Math.round(Math.min(FILE_TREE_WIDTH.max, Math.max(FILE_TREE_WIDTH.min, width)));
    this.sidebarEl.style.setProperty("--file-tree-width", `${clamped}px`);
    if (remember) writePref(FILE_TREE_WIDTH.storageKey, clamped);
  }

  // A drag handle on the column's right edge. Double-click resets the default width.
  _setUpResizer() {
    const handle = document.createElement("div");
    handle.className = "file-tree-resizer";
    handle.title = "Drag to resize (double-click to reset)";
    this.sidebarEl.append(handle);

    let startX = 0;
    let startWidth = 0;
    const onMove = (e) => this._setWidth(startWidth + (e.clientX - startX), { remember: false });
    const onUp = (e) => {
      handle.releasePointerCapture(e.pointerId);
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
      document.body.classList.remove("file-tree-resizing");
      this._setWidth(this.sidebarEl.getBoundingClientRect().width);
    };
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      startX = e.clientX;
      startWidth = this.sidebarEl.getBoundingClientRect().width;
      handle.setPointerCapture(e.pointerId);
      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onUp);
      handle.addEventListener("pointercancel", onUp);
      // Keeps the resize cursor (and suppresses text selection) while dragging over other elements.
      document.body.classList.add("file-tree-resizing");
    });
    handle.addEventListener("dblclick", () => this._setWidth(FILE_TREE_WIDTH.default));
  }
}

// Number of live exercises (unfinished polls and code exercises) -- the "« Activities" button's badge.
export function countLiveExercises(exercises) {
  return exercises.filter(
    (ex) => ex.end_ts == null && (ex.type === "POLL" || ex.type === "POLL_MCQ" || ex.type === "CODE_VARIANT"),
  ).length;
}

// Keeps a count pill (hidden at 0) in sync with a manager's live exercises.
export function bindLiveExerciseBadge(badgeEl, manager) {
  const update = () => {
    const count = countLiveExercises(manager.getExercises() ?? []);
    badgeEl.textContent = String(count);
    badgeEl.hidden = !(count > 0);
  };
  for (const type of ["exerciseCreated", "exerciseFinished", "exerciseDeleted", "exerciseUpdated"]) {
    manager.addEventListener(type, update);
  }
  update();
}
