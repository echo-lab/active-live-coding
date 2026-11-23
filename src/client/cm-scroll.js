import { EditorView } from "@codemirror/view";

// The pending "turn smooth scrolling back off" timer for each scroller, so a new scroll that
// starts mid-animation isn't cut short by the previous call's timer.
const smoothTimers = new WeakMap();

// Smoothly scrolls a document position into view. `y`/`yMargin` are CodeMirror's scrollIntoView
// options ("nearest" is a no-op while the target is already on screen). Dispatches twice: once
// immediately, to pull the target (possibly still off-screen, e.g. past a Version Block widget)
// into CodeMirror's rendered viewport, and once more on the next animation frame -- only by then
// has CodeMirror actually measured that content's height, so the second dispatch is what lands
// accurately. `getFrom` is re-invoked before each dispatch so the target tracks a live position;
// no-op if it returns null.
export function scrollIntoViewAccurate(view, getFrom, { y = "center", yMargin = 5 } = {}) {
  const from = getFrom();
  if (from == null) return;
  const scroller = view.scrollDOM;
  scroller.classList.add("cm-smooth-scroll");
  view.dispatch({ effects: EditorView.scrollIntoView(from, { y, yMargin }) });
  requestAnimationFrame(() => {
    const liveFrom = getFrom();
    if (liveFrom != null) {
      view.dispatch({ effects: EditorView.scrollIntoView(liveFrom, { y, yMargin }) });
    }
  });
  clearTimeout(smoothTimers.get(scroller));
  smoothTimers.set(scroller, setTimeout(() => scroller.classList.remove("cm-smooth-scroll"), 600));
}
