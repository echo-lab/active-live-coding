import { indentUnit } from "@codemirror/language";
import { keymap } from "@codemirror/view";
import { indentWithTab } from "@codemirror/commands";
import { SOCKET_MESSAGE_TYPE } from "../shared-constants.js";
import { ReviewCodeEditor } from "./code-editors.js";
import { stripTrailingWhitespace } from "./diff-utils.js";
import { InstructorActivitiesManager } from "./activities-manager.js";

// MARK: Code/Poll HTML
function trimAnswer(text) {
  const perLineTrimmed = stripTrailingWhitespace(text);
  const lines = perLineTrimmed.split("\n");
  let start = 0;
  while (start < lines.length && lines[start].trim() === "") start++;
  let end = lines.length - 1;
  while (end >= start && lines[end].trim() === "") end--;
  return lines.slice(start, end + 1).join("\n");
}

export function createAnswerDisplay(answer, exerciseType, { label = "Your submission:", headerActions = [] } = {}) {
  const trimmed = trimAnswer(answer);

  const wrapper = document.createElement("div");
  wrapper.className = "answer-display-collapsible";

  const header = document.createElement("div");
  header.className = "answer-display-header";

  // Actions sit right after the label, on the left side of the header.
  headerActions.forEach(({ label: btnLabel, title, onClick }) => {
    const btn = document.createElement("button");
    btn.className = "answer-display-action-btn";
    btn.textContent = btnLabel;
    if (title) btn.title = title;
    btn.addEventListener("click", onClick);
    header.appendChild(btn);
  });

  const labelEl = document.createElement("span");
  labelEl.className = "answer-display-label";
  labelEl.textContent = label;
  header.appendChild(labelEl);


  const content = document.createElement("div");
  content.className = "answer-display-content";

  if (exerciseType === "CODE_VARIANT") {
    const editorContainer = document.createElement("div");
    new ReviewCodeEditor({ node: editorContainer, doc: trimmed.split("\n"), isEditable: false });
    content.appendChild(editorContainer);
  } else {
    const pre = document.createElement("pre");
    pre.className = "answer-display-pre";
    pre.textContent = trimmed;
    content.appendChild(pre);
  }

  wrapper.appendChild(header);
  wrapper.appendChild(content);
  return wrapper;
}

function mostRecentlyCreated(exercises) {
  return exercises.length
    ? exercises.reduce((a, b) => (b.start_ts > a.start_ts ? b : a))
    : null;
}

// Single-line preview text for an activity-list row: polls preview their instructions,
// code exercises (which have no instructions) preview their first non-blank line of code instead.
export function activityPreviewText(ex) {
  if (ex.type === "CODE_VARIANT") {
    const code = ex.default_answer ?? "";
    const firstLine = code.split("\n").map((l) => l.trim()).find((l) => l.length > 0);
    return firstLine ? firstLine.slice(0, 60) : "(empty code exercise)";
  }
  return ex.instructions ? ex.instructions.slice(0, 60) : "(no instructions)";
}

// True when the code an activity was anchored to has since been deleted -- a poll's anchor is
// always set at creation (poll-create-popover.js) and gets nulled out server-side once the
// anchored code is entirely deleted (see LectureSession._resolvePollAnchors); a code exercise's
// anchor is its Version Block, which is soft-deleted (not removed) when dissolved.
export function isAnchorDeleted(ex) {
  const isPoll = ex.type === "POLL" || ex.type === "POLL_MCQ";
  return isPoll ? ex.code_anchor_from == null : ex.VersionBlock?.deleted === true;
}

// MARK: Activity rows and detail chrome
// Shared by the instructor, student/review and admin-replay activity panels.

const isPollType = (ex) => ex.type === "POLL" || ex.type === "POLL_MCQ";

// The exercise types the activity panels list.
export const isListedActivity = (ex) => isPollType(ex) || ex.type === "CODE_VARIANT";

// "poll" (free-response), "mcq" or "code".
export function activityKind(ex) {
  if (ex.type === "POLL") return "poll";
  if (ex.type === "POLL_MCQ") return "mcq";
  return "code";
}

const KIND_LABELS = { poll: "Free-response poll", mcq: "Multiple-choice poll", code: "Code exercise" };

// Inline lucide icons (24x24 viewBox, stroke currentColor), same pattern as file-tree.js.
const svgIcon = (paths, size) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const KIND_ICON_PATHS = {
  poll: `<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>`,
  mcq: `<path d="m3 17 2 2 4-4"/><path d="m3 7 2 2 4-4"/><path d="M13 6h8"/><path d="M13 12h8"/><path d="M13 18h8"/>`,
  code: `<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>`,
};
const CHEVRON_LEFT = `<path d="m15 18-6-6 6-6"/>`;
const CHEVRON_RIGHT = `<path d="m9 18 6-6-6-6"/>`;
const TRASH_ICON = `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" d="M2.5 4h11M6.5 4V2.5h3V4M4 4l.7 9.5h6.6L12 4M6.8 6.5v4.5M9.2 6.5v4.5"/></svg>`;

// The type-icon tile at the start of a row: distinct icons for free-response, MCQ and code.
export function activityIconHtml(ex) {
  const kind = activityKind(ex);
  return `<span class="activity-icon activity-icon--${kind}">${svgIcon(KIND_ICON_PATHS[kind], 14)}</span>`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

export function plural(n, noun) {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

// "just now", "4 min ago", "2 h ago", "3 d ago".
export function relativeTime(ts) {
  const minutes = Math.floor((Date.now() - ts) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

// "m:ss" (or "h:mm:ss" past an hour).
function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

// One shared 1s interval drives every ticking "LIVE m:ss" chip on the page (any element with
// data-live-since). Call after rendering chips: it starts the interval when there are some and
// clears it once none are left.
let liveTickerId = null;
function tickLiveChips() {
  const chips = document.querySelectorAll("[data-live-since]");
  chips.forEach((chip) => {
    chip.textContent = `LIVE ${formatElapsed(Date.now() - Number(chip.dataset.liveSince))}`;
  });
  return chips.length > 0;
}
export function refreshLiveTicker() {
  const any = tickLiveChips();
  if (any && liveTickerId == null) {
    liveTickerId = setInterval(() => {
      if (tickLiveChips()) return;
      clearInterval(liveTickerId);
      liveTickerId = null;
    }, 1000);
  } else if (!any && liveTickerId != null) {
    clearInterval(liveTickerId);
    liveTickerId = null;
  }
}

// The status pill: "LIVE m:ss" (ticking, unless `tick` is false), "DONE" or "removed".
// `status` is "live" | "done" | "removed".
function buildStatusChip(ex, status, { tick = true } = {}) {
  const chip = el("span", `status-chip status-chip--${status}`);
  if (status === "live") {
    chip.textContent = "LIVE";
    if (tick && ex.start_ts != null) chip.dataset.liveSince = ex.start_ts;
  } else {
    chip.textContent = status === "done" ? "DONE" : "removed";
  }
  return chip;
}

// One activity-list row: type tile, title, meta line and (for live/removed rows) a status chip.
// `live`: whether to treat the exercise as running (the review/replay pages pass false for
// exercises that were never finished). `tick`: whether its LIVE chip counts up.
export function buildActivityRow(ex, { meta, live = ex.end_ts == null, tick = true, onClick }) {
  const removed = isAnchorDeleted(ex);
  const status = removed ? "removed" : live ? "live" : "done";
  const row = el("div", `activity-row activity-row--${status}`);
  row.dataset.exerciseId = ex.id;
  row.insertAdjacentHTML("beforeend", activityIconHtml(ex));

  const text = el("div", "activity-row-text");
  text.append(
    el("div", "activity-row-title" + (ex.type === "CODE_VARIANT" ? " is-code" : ""), activityPreviewText(ex)),
    el("div", "activity-row-meta", meta),
  );
  row.append(text);
  if (status !== "done") row.append(buildStatusChip(ex, status, { tick }));
  if (onClick) row.addEventListener("click", onClick);
  return row;
}

// Fills `container` with a "LIVE NOW" section (omitted when empty) and an "EARLIER · N" section.
// `exercises` must already be in list order (see listOrder); `buildRow(ex)` builds each row.
export function renderSectionedList(container, exercises, buildRow, { isLive = (ex) => ex.end_ts == null, emptyText = "No activities yet" } = {}) {
  container.replaceChildren();
  if (exercises.length === 0) {
    container.append(el("div", "activity-list-empty", emptyText));
    return;
  }
  const live = exercises.filter(isLive);
  const earlier = exercises.filter((ex) => !isLive(ex));
  if (live.length) container.append(el("div", "activity-section-label", "Live now"), ...live.map(buildRow));
  if (earlier.length) {
    const label = el("div", "activity-section-label", "Earlier");
    label.append(el("span", "activity-section-count", String(earlier.length)));
    container.append(label, ...earlier.map(buildRow));
  }
}

// List order: live exercises first, then finished ones, each newest first.
export function listOrder(exercises, isLive = (ex) => ex.end_ts == null) {
  const newestFirst = [...exercises].reverse();
  return [...newestFirst.filter(isLive), ...newestFirst.filter((ex) => !isLive(ex))];
}

// The detail view's breadcrumb header: "‹ Activities / <title>", then "i / N" and prev/next, then
// an optional × (onClose). `position` ({index, total}) and onPrev/onNext are optional (no
// navigation without them).
export function buildDetailHeader(ex, { onBack, position = null, onPrev = null, onNext = null, onClose = null }) {
  const header = el("div", "side-panel-header activity-breadcrumb");

  const back = el("button", "breadcrumb-back");
  back.type = "button";
  back.innerHTML = svgIcon(CHEVRON_LEFT, 14);
  back.append("Activities");
  back.addEventListener("click", () => onBack());

  const title = el("span", "breadcrumb-title" + (ex.type === "CODE_VARIANT" ? " is-code" : ""), activityPreviewText(ex));
  title.title = activityPreviewText(ex);
  header.append(back, el("span", "breadcrumb-sep", "/"), title);

  if (position) {
    header.append(el("span", "breadcrumb-position", `${position.index + 1} / ${position.total}`));
    for (const [label, paths, handler, disabled] of [
      ["Previous activity", CHEVRON_LEFT, onPrev, position.index <= 0],
      ["Next activity", CHEVRON_RIGHT, onNext, position.index >= position.total - 1],
    ]) {
      const btn = el("button", "breadcrumb-nav-btn");
      btn.type = "button";
      btn.title = label;
      btn.setAttribute("aria-label", label);
      btn.innerHTML = svgIcon(paths, 12);
      btn.disabled = disabled || !handler;
      if (handler) btn.addEventListener("click", () => handler());
      header.append(btn);
    }
  }
  if (onClose) {
    const close = el("button", "side-panel-close", "×");
    close.type = "button";
    close.title = "Close";
    close.setAttribute("aria-label", "Close activities");
    close.addEventListener("click", () => onClose());
    header.append(close);
  }
  return header;
}

// The card under the breadcrumb: type label + status chip, the full title, a meta line, and an
// optional "Scroll to code" button.
export function buildSummaryCard(ex, { meta, live = ex.end_ts == null, tick = true, onShowInCode = null }) {
  const removed = isAnchorDeleted(ex);
  const card = el("div", "summary-card");

  const top = el("div", "summary-card-top");
  top.append(el("span", "summary-card-type", KIND_LABELS[activityKind(ex)]));
  top.append(buildStatusChip(ex, removed ? "removed" : live ? "live" : "done", { tick }));
i
  const isCode = ex.type === "CODE_VARIANT";
  const fullTitle = isCode ? activityPreviewText(ex) : (ex.instructions || "(no instructions)");
  const title = el("div", "summary-card-title" + (isCode ? " is-code" : ""), fullTitle);

  const bottom = el("div", "summary-card-bottom");
  bottom.append(el("span", "summary-card-meta", meta));
  if (onShowInCode) {
    const show = el("button", "summary-card-show", "Scroll to code");
    show.type = "button";
    show.title = removed ? "Show the snapshot of this exercise's removed code" : "Switch to this exercise's file and scroll to it";
    show.addEventListener("click", () => onShowInCode());
    bottom.append(show);
  }

  card.append(top, title, bottom);
  return card;
}

// MARK: Student Panel
export class StudentActivitiesPanel {
  // shouldAutoOpenFinished(ex): whether a poll that just finished should pop open its results
  // (and reveal its code) on its own -- default: always. shouldFocusNewPoll(ex): whether a poll
  // that was just created should also put the cursor in its answer box -- default: never.
  constructor(manager, { student_id, onPollPanelOpenChange, activePopover, completePopover, getAnchor, scrollToExercise, openHistoricalView, closeHistoricalView, shouldAutoOpenFinished = null, shouldFocusNewPoll = null, reviewMode = false }) {
    this.manager = manager;
    this._shouldAutoOpenFinished = shouldAutoOpenFinished ?? (() => true);
    this._shouldFocusNewPoll = shouldFocusNewPoll ?? (() => false);
    this.student_id = student_id;
    this.onPollPanelOpenChange = onPollPanelOpenChange;
    this._activePopover = activePopover;
    this._completePopover = completePopover;
    this._getAnchor = getAnchor;
    this._scrollToExercise = scrollToExercise;
    this._openHistoricalView = openHistoricalView;
    this._closeHistoricalView = closeHistoricalView;
    this.reviewMode = reviewMode;
    this._selectedActivityId = null;

    this.listEl = document.querySelector("#student-activities-list");
    this.listItemsEl = document.querySelector("#student-activities-list-items");
    // Nothing runs on the review page, even an exercise the instructor never finished.
    this._isLive = (ex) => !reviewMode && ex.end_ts == null;

    this._subscribeToManager();
    this._init();
  }

  _init() {
    const mostRecentActive = mostRecentlyCreated(
      this.manager.exercises.filter(
        (ex) => (ex.type === "POLL" || ex.type === "POLL_MCQ") && ex.end_ts == null
      )
    );
    if (mostRecentActive) {
      this._openActivePopover(mostRecentActive);
    } else {
      this._showList();
    }
    this._renderList();
  }

  _subscribeToManager() {
    this.manager.addEventListener("exerciseCreated", ({ detail: { exercise } }) => {
      this._renderList();
      if (exercise.type !== "POLL" && exercise.type !== "POLL_MCQ") return;
      // Asked before opening: revealing the poll's code can change whether they're following.
      const focus = this._shouldFocusNewPoll(exercise);
      this._openActivePopover(exercise, { focus });
    });

    this.manager.addEventListener("exerciseFinished", ({ detail: { exercise } }) => {
      this._renderList();
      if (exercise.type !== "POLL" && exercise.type !== "POLL_MCQ") return;
      this._openFinished(exercise, { auto: true });
    });

    this.manager.addEventListener("exerciseUpdated", () => {
      this._renderList();
    });

    // The instructor deleted it: close anything still showing it (the historical view closes
    // itself -- see historical-view-controller.js).
    this.manager.addEventListener("exerciseDeleted", ({ detail: { exercise } }) => {
      if (this._activePopover.isOpenFor(exercise.id)) this._activePopover.close();
      if (this._completePopover.isOpenFor(exercise.id)) this._completePopover.close();
      if (this._selectedActivityId === exercise.id) this._notifyPollHighlight(null);
      this._renderList();
    });
  }

  _showList() {
    this.listEl.hidden = false;
    this._notifyPollHighlight(null);
  }

  // Scrolls the anchored code into view before opening -- the poll's marker may not
  // already be on-screen (e.g. page load, or the user scrolled away since it opened). No-ops
  // when the anchor's gone: the historical tab already shows its own popover, and students have
  // no sidebar summary to fall back to, so there's nothing else to do here.
  _openActivePopover(ex, { focus = false } = {}) {
    if (this.reviewMode) return this._openFinished(ex);
    if (isAnchorDeleted(ex)) return;
    this._scrollToExercise?.(ex);
    this._activePopover.open({ exercise: ex, anchor: this._getAnchor(ex) });
    if (focus) this._activePopover.focusAnswer();
    this._notifyPollHighlight(ex.id);
  }

  _openCompletePopover(ex) {
    this._completePopover.open({ exercise: ex, anchor: this._getAnchor(ex) });
    this._notifyPollHighlight(ex.id);
  }

  // Scrolls the anchored code into view, then opens the stage-3 review popover. `auto`: the poll
  // just finished (rather than the student asking to see it).
  _openFinished(ex, { auto = false } = {}) {
    if (isAnchorDeleted(ex)) return;
    if (auto && !this._shouldAutoOpenFinished(ex)) return;
    this._scrollToExercise?.(ex, { auto });
    this._openCompletePopover(ex);
  }

  // Called by the complete popover when it closes itself (e.g. via its own "x").
  notifyCompletePopoverClosed() {
    this._notifyPollHighlight(null);
  }

  // Called by the active popover when it closes itself (e.g. via its own "x").
  notifyActivePopoverClosed() {
    this._notifyPollHighlight(null);
  }

  // Single choke point for "which activity is currently selected" -- keeps the sidebar row
  // highlight in lockstep with whatever id drives the gutter marker's glow.
  _notifyPollHighlight(id) {
    this._selectedActivityId = id;
    this._updateSelectedHighlight();
    this.onPollPanelOpenChange?.(id);
  }

  _updateSelectedHighlight() {
    this.listItemsEl.querySelectorAll(".activity-row[data-exercise-id]").forEach((row) => {
      row.classList.toggle("selected", Number(row.dataset.exerciseId) === this._selectedActivityId);
    });
  }

  // Opens the popover for a specific exercise (e.g. from clicking its code-editor gutter
  // marker) -- active exercises open the active popover, finished ones the complete popover.
  // A gutter marker only exists for a live anchor, so this always means switching to something
  // live -- close the historical tab if it's showing.
  showExerciseById(id) {
    const ex = this.manager.getExercise(id);
    if (!ex) return;
    this._closeHistoricalView?.();
    if (ex.end_ts == null) {
      this._openActivePopover(ex);
    } else {
      this._openFinished(ex);
    }
  }

  // The student's own status for a row's meta line: `You: "…"`, `You chose B`, `Submitted`, or
  // `No answer`.
  _ownStatus(ex) {
    if (isAnchorDeleted(ex)) return "Removed from code";
    const myResponse = ex.ExerciseResponses?.find((r) => r.student_id === this.student_id);
    if (!myResponse) return this._isLive(ex) ? "No answer yet" : "No answer";
    if (ex.type === "CODE_VARIANT") return "Submitted";
    if (ex.type === "POLL_MCQ") {
      const choices = ex.default_answer ? JSON.parse(ex.default_answer) : [];
      const idx = parseInt(myResponse.answer, 10);
      return `You chose ${!isNaN(idx) && choices[idx] ? String.fromCharCode(65 + idx) : "?"}`;
    }
    const answer = myResponse.answer.trim().replace(/\s+/g, " ");
    return `You: "${answer.length > 30 ? answer.slice(0, 30) + "…" : answer}"`;
  }

  _onRowClick(ex) {
    if (isAnchorDeleted(ex)) {
      this._openHistoricalView?.(ex);
    } else if (ex.type === "CODE_VARIANT") {
      this._scrollToExercise?.(ex);
    } else if (ex.end_ts == null) {
      this._openActivePopover(ex);
    } else {
      this._openFinished(ex);
    }
  }

  _renderList() {
    const exercises = listOrder(this.manager.exercises.filter(isListedActivity), this._isLive);
    renderSectionedList(
      this.listItemsEl,
      exercises,
      (ex) => {
        const row = buildActivityRow(ex, {
          meta: this._ownStatus(ex),
          live: this._isLive(ex),
          onClick: () => this._onRowClick(ex),
        });
        row.classList.toggle("selected", ex.id === this._selectedActivityId);
        return row;
      },
      { isLive: this._isLive },
    );
    refreshLiveTicker();
  }
}

// MARK: Helpers for constructing UI for the instructor

// Assigns "Anonymous student N" labels to responses with no email on file, numbered in
// the order they appear so instructors can refer to a specific one during discussion.
export function computeAnonLabels(responses) {
  let labels = new Map();
  let n = 0;
  responses.forEach((r) => {
    let identifier = r.StudentSession?.student_identifier || r.student_identifier;
    if (!identifier) labels.set(r, `S${n<10?'0':''}${++n}`);
  });
  return labels;
}

// Renders a single student response element. `onAddAsVariant`, when supplied for a code
// exercise, adds a "⇤" header button that promotes this response into a new Version Block
// variant -- see InstructorActivitiesPanel's `addResponseAsVariant` option.
function renderResponseEl(response, ex, anonLabels, onAddAsVariant) {
  let { student_identifier, StudentSession, answer } = response;
  let displayName =
    StudentSession?.student_identifier || student_identifier || anonLabels.get(response);
  let div = document.createElement("div");
  div.className = "summary-response";

  let headerActions = [];
  if (onAddAsVariant && ex.type === "CODE_VARIANT" && !isAnchorDeleted(ex)) {
    headerActions.push({
      label: "⇤",
      title: "Add to code editor as a new variant",
      onClick: async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        await onAddAsVariant(ex, trimAnswer(answer), displayName);
        btn.textContent = "✓";
        setTimeout(() => {
          btn.textContent = "⇤";
          btn.disabled = false;
        }, 1500);
      },
    });
  }

  div.appendChild(createAnswerDisplay(answer, ex.type, { label: displayName, headerActions }));
  return div;
}

// Renders one response-group: a plain header (description + count/percentage + expand toggle)
// followed by a body that's either "first card + N more" (collapsed) or all cards in a
// scrollable list (expanded). Both the header toggle and the "+more" pill drive the same
// `expanded` flag through one render() function, so they can't fall out of sync with each other.
function buildResponseGroupEl(group, responses, ex, anonLabels, onAddAsVariant, totalResolved) {
  const pct = Math.round((responses.length / totalResolved) * 100);
  const hasMore = responses.length > 1;

  const groupEl = document.createElement("div");
  groupEl.className = "response-group";

  const headerEl = document.createElement("div");
  headerEl.className = "group-header";
  const descEl = document.createElement("span");
  descEl.className = "group-description";
  descEl.textContent = group.description;

  const metaEl = document.createElement("div");
  metaEl.className = "group-header-meta";
  const countEl = document.createElement("span");
  countEl.className = "group-count";
  countEl.textContent = `${responses.length} · ${pct}%`;
  metaEl.appendChild(countEl);

  let toggleBtn = null;
  if (hasMore) {
    toggleBtn = document.createElement("button");
    toggleBtn.className = "group-toggle-btn";
    metaEl.appendChild(toggleBtn);
  }

  headerEl.appendChild(descEl);
  headerEl.appendChild(metaEl);
  groupEl.appendChild(headerEl);

  const bodyEl = document.createElement("div");
  groupEl.appendChild(bodyEl);

  let expanded = false;
  function render() {
    if (toggleBtn) {
      toggleBtn.textContent = expanded ? "Collapse ▲" : "▼";
      toggleBtn.title = expanded ? "Collapse" : "Expand";
    }

    bodyEl.innerHTML = "";
    if (!expanded) {
      bodyEl.appendChild(renderResponseEl(responses[0], ex, anonLabels, onAddAsVariant));
      if (hasMore) {
        const moreBtn = document.createElement("button");
        moreBtn.className = "group-more-btn";
        moreBtn.textContent = `+${responses.length - 1} more`;
        moreBtn.addEventListener("click", toggle);
        bodyEl.appendChild(moreBtn);
      }
    } else {
      const scrollEl = document.createElement("div");
      scrollEl.className = "group-cards-scroll";
      responses.forEach((r) => {
        scrollEl.appendChild(renderResponseEl(r, ex, anonLabels, onAddAsVariant));
      });
      bodyEl.appendChild(scrollEl);
    }
  }
  function toggle() {
    expanded = !expanded;
    render();
  }
  if (toggleBtn) toggleBtn.addEventListener("click", toggle);
  render();

  return groupEl;
}

// Renders all student responses into responsesEl, optionally grouped.
function renderResponsesEl(responsesEl, ex, groups, onAddAsVariant) {
  if (!ex.ExerciseResponses || ex.ExerciseResponses.length === 0) {
    responsesEl.textContent = "No responses.";
    return;
  }
  let anonLabels = computeAnonLabels(ex.ExerciseResponses);
  if (!groups) {
    ex.ExerciseResponses.forEach((response) => {
      responsesEl.appendChild(renderResponseEl(response, ex, anonLabels, onAddAsVariant));
    });
    return;
  }

  let responseById = {};
  ex.ExerciseResponses.forEach((r) => {
    let key = r.isSimulated ? `sim_${r.id}` : `real_${r.id}`;
    responseById[key] = r;
  });

  let resolvedGroups = groups
    .map((group) => ({
      group,
      responses: group.response_ids.map((id) => responseById[id]).filter(Boolean),
    }))
    .filter(({ responses }) => responses.length > 0);

  let totalResolved = resolvedGroups.reduce((sum, { responses }) => sum + responses.length, 0);

  resolvedGroups.forEach(({ group, responses }) => {
    responsesEl.appendChild(
      buildResponseGroupEl(group, responses, ex, anonLabels, onAddAsVariant, totalResolved)
    );
  });
}

// MARK: PollMcqBuilder
export class PollMcqBuilder {
  constructor(container, { onSuggest, onSubmit, renderHeader = true, renderSubmitButton = true } = {}) {
    this._container = container;
    this._onSuggest = onSuggest;
    this._onSubmit = onSubmit;
    this._renderHeader = renderHeader;
    this._renderSubmitButton = renderSubmitButton;
    this._rows = [];
    this._rowsEl = null;
    this._addBtn = null;
  }

  build() {
    const section = document.createElement("div");
    section.className = "poll-mcq-section";

    if (this._renderHeader) {
      // Header row: title + suggest button
      const header = document.createElement("div");
      header.className = "poll-mcq-header";

      const title = document.createElement("span");
      title.className = "poll-mcq-title";
      title.textContent = "(Optional) Provide Choices";

      const suggestBtn = document.createElement("button");
      suggestBtn.className = "poll-mcq-suggest-btn";
      suggestBtn.textContent = "Suggest Choices";
      suggestBtn.addEventListener("click", () => this.suggest(suggestBtn, "Suggest Choices"));

      header.appendChild(title);
      header.appendChild(suggestBtn);
      section.appendChild(header);
    }

    // Rows container
    this._rowsEl = document.createElement("div");
    this._rowsEl.className = "poll-mcq-rows";
    section.appendChild(this._rowsEl);

    // Start with 2 rows
    this._addRowInternal();
    this._addRowInternal();

    // Footer: add + clear
    const footer = document.createElement("div");
    footer.className = "poll-mcq-footer";

    const addBtn = document.createElement("button");
    addBtn.className = "poll-mcq-add-btn";
    addBtn.textContent = "+ Add choice";
    addBtn.addEventListener("click", () => {
      this._addRowInternal();
      this._reindex();
      this._updateAddBtn();
    });
    this._addBtn = addBtn;

    const clearBtn = document.createElement("button");
    clearBtn.className = "poll-mcq-clear-btn";
    clearBtn.textContent = "Clear All";
    clearBtn.addEventListener("click", () => this._clearAll());

    footer.appendChild(addBtn);
    footer.appendChild(clearBtn);
    section.appendChild(footer);

    if (this._renderSubmitButton) {
      const submitBtn = document.createElement("button");
      submitBtn.className = "poll-mcq-submit-btn";
      submitBtn.textContent = "Ask as Multiple Choice";
      submitBtn.addEventListener("click", async () => {
        if (!this._onSubmit) return;
        const choices = this.getAnswers();
        if (choices.length < 2) { alert("Please provide at least 2 choices."); return; }
        submitBtn.disabled = true;
        try { await this._onSubmit(choices); } finally { submitBtn.disabled = false; }
      });
      section.appendChild(submitBtn);
    }

    this._container.appendChild(section);
  }

  // Runs the suggest-choices flow; optionally drives a button's disabled/loading label
  // (used by both this builder's own header button and an external caller's button).
  async suggest(buttonEl = null, restoreLabel = "Suggest Choices") {
    if (!this._onSuggest) return;
    if (buttonEl) { buttonEl.disabled = true; buttonEl.textContent = "Loading..."; }
    try {
      const choices = await this._onSuggest();
      if (choices?.length) this.setSuggestedChoices(choices);
    } finally {
      if (buttonEl) { buttonEl.disabled = false; buttonEl.textContent = restoreLabel; }
    }
  }

  _addRowInternal() {
    const index = this._rows.length;

    const rowEl = document.createElement("div");
    rowEl.className = "poll-mcq-row";

    const label = document.createElement("span");
    label.className = "poll-mcq-label";
    label.textContent = String.fromCharCode(65 + index);

    const input = document.createElement("textarea");
    input.className = "poll-mcq-input";
    input.placeholder = `Choice ${String.fromCharCode(65 + index)}`;

    rowEl.appendChild(label);
    rowEl.appendChild(input);

    if (index >= 2) {
      const removeBtn = document.createElement("button");
      removeBtn.className = "poll-mcq-remove-btn";
      removeBtn.textContent = "×";
      removeBtn.addEventListener("click", () => this._removeRow(rowEl));
      rowEl.appendChild(removeBtn);
    }

    this._rowsEl.appendChild(rowEl);
    this._rows.push({ rowEl, labelEl: label, inputEl: input });
  }

  _removeRow(rowEl) {
    const idx = this._rows.findIndex((r) => r.rowEl === rowEl);
    if (idx < 2) return;
    rowEl.remove();
    this._rows.splice(idx, 1);
    this._reindex();
    this._updateAddBtn();
  }

  _reindex() {
    this._rows.forEach(({ labelEl, inputEl }, i) => {
      const letter = String.fromCharCode(65 + i);
      labelEl.textContent = letter;
      inputEl.placeholder = `Choice ${letter}`;
    });
  }

  _updateAddBtn() {
    if (this._addBtn) this._addBtn.style.visibility = this._rows.length >= 5 ? "hidden" : "";
  }

  _clearAll() {
    const extras = this._rows.splice(2);
    extras.forEach(({ rowEl }) => rowEl.remove());
    this._rows.forEach(({ inputEl }) => (inputEl.value = ""));
    this._reindex();
    this._updateAddBtn();
  }

  getAnswers() {
    return this._rows.map(({ inputEl }) => inputEl.value.trim()).filter(Boolean);
  }

  setSuggestedChoices(choices) {
    this._clearAll();
    choices.slice(0, 5).forEach((choice, i) => {
      if (i >= this._rows.length) this._addRowInternal();
      this._rows[i].inputEl.value = choice.replaceAll('\\n', '\n');
    });
    this._updateAddBtn();
  }

  static buildActiveChoices(container, choices) {
    const list = document.createElement("div");
    list.className = "poll-mcq-choices-display";
    choices.forEach((choice, i) => {
      const item = document.createElement("div");
      item.className = "poll-mcq-choice-item";
      const label = document.createElement("span");
      label.className = "poll-mcq-choice-label";
      label.textContent = String.fromCharCode(65 + i) + ".";
      const text = document.createElement("span");
      text.className = "poll-mcq-choice-text";
      text.textContent = choice;
      item.appendChild(label);
      item.appendChild(text);
      list.appendChild(item);
    });
    container.appendChild(list);
  }

  // Renders each choice as a row (letter, text, "XX% (N)") with a proportional bar underneath.
  // Pass `selectedIndex` to additionally highlight and chip-mark the respondent's own choice
  // (used for a student's own review); omit it for the instructor's plain aggregate view.
  static buildResults(container, choices, counts, total, selectedIndex = null) {
    const list = document.createElement("div");
    list.className = "poll-mcq-results";
    choices.forEach((choice, i) => {
      const isSelected = i === selectedIndex;
      const count = counts[i] ?? 0;
      const pct = total > 0 ? Math.round((count / total) * 100) : 0;

      const item = document.createElement("div");
      item.className = "poll-mcq-result-item" + (isSelected ? " poll-mcq-result-item--selected" : "");

      const row = document.createElement("div");
      row.className = "poll-mcq-result-row";

      const label = document.createElement("span");
      label.className = "poll-mcq-choice-label";
      label.textContent = String.fromCharCode(65 + i) + ".";

      const text = document.createElement("span");
      text.className = "poll-mcq-choice-text";
      text.textContent = choice;

      row.appendChild(label);
      row.appendChild(text);

      if (isSelected) {
        const chip = document.createElement("span");
        chip.className = "poll-mcq-your-answer-chip";
        chip.textContent = "your answer";
        row.appendChild(chip);
      }

      const meter = document.createElement("div");
      meter.className = "poll-mcq-result-meter";

      const track = document.createElement("div");
      track.className = "poll-mcq-result-bar-track";
      const fill = document.createElement("div");
      fill.className = "poll-mcq-result-bar-fill";
      fill.style.width = `${pct}%`;
      track.appendChild(fill);

      const valueEl = document.createElement("span");
      valueEl.className = "poll-mcq-result-value";
      valueEl.textContent = `${pct}% (${count})`;

      meter.appendChild(track);
      meter.appendChild(valueEl);

      item.appendChild(row);
      item.appendChild(meter);
      list.appendChild(item);
    });
    container.appendChild(list);
  }
}

// Tallies raw ExerciseResponse rows into per-choice counts. Used by the instructor's popover,
// which already holds every response locally; the student's popover instead gets pre-tallied
// counts from the server (see StudentActivitiesManager.fetchMcqResults), since a student's
// browser never receives other students' raw responses.
export function computeMcqCounts(choices, responses) {
  const counts = new Array(choices.length).fill(0);
  let total = 0;
  responses.forEach((r) => {
    const idx = parseInt(r.answer, 10);
    if (!isNaN(idx) && idx >= 0 && idx < choices.length) {
      counts[idx]++;
      total++;
    }
  });
  return { counts, total };
}

// MARK: Detail widgets
//
// Each instructor detail view (#activities-poll, #activities-mcq, #activities-code-exercise,
// #activities-note) is rebuilt by its widget. The panel's buildChrome(viewEl, ex) clears the view,
// adds the breadcrumb header and summary card, and returns the scrolling body for the widget's
// own content.

// The segmented control above a detail's answers ("Grouped · 4 | All · 24 | Hide"). `segments`
// are { label, pressed, onClick, pending }: a pending segment is disabled and shows a spinner.
function buildSegmented(segments) {
  const toggleEl = el("div", "segmented");
  toggleEl.setAttribute("role", "group");
  toggleEl.setAttribute("aria-label", "Show responses");
  for (const { label, pressed, onClick, pending = false } of segments) {
    const btn = el("button", "segmented-btn", label);
    btn.type = "button";
    btn.setAttribute("aria-pressed", String(pressed));
    if (pending) {
      btn.disabled = true;
      btn.title = "Grouping responses…";
      btn.append(el("span", "segmented-spinner"));
    }
    btn.addEventListener("click", () => { if (!pressed) onClick(); });
    toggleEl.append(btn);
  }
  return toggleEl;
}

// Answers start hidden while an exercise is live, so a projected screen doesn't reveal them.
const hiddenNote = (count, noun) => el("div", "responses-hidden-note", `${plural(count, noun)} hidden`);

// A free-response poll's or code exercise's answers. Live: "Hide | Show · N", hidden by default,
// updating as submissions arrive. Finished: "Grouped · G | All · N | Hide" -- Grouped only when
// groups exist or are still being generated (then it's disabled with a spinner).
// `onAddAsVariant` (code exercises) adds the ⇤ button to each answer.
class ResponsesWidget {
  constructor({ viewEl, buildChrome, onAddAsVariant = null, noun = "response" }) {
    this._viewEl = viewEl;
    this._buildChrome = buildChrome;
    this._onAddAsVariant = onAddAsVariant;
    this._noun = noun;
    this._ex = null;
    this._groups = null;
    this._groupsPending = false;
    this._mode = "hidden"; // "hidden" | "all" | "grouped"
    this._controlsEl = null;
    this._responsesEl = null;
  }

  // `justFinished`: the instructor just ended this exercise -- show all answers right away and,
  // when the manager will group them (more than 3 responses), mark the groups as pending.
  showSummary(ex, { justFinished = false } = {}) {
    const isNew = this._ex?.id !== ex.id;
    this._ex = ex;
    if (justFinished) {
      this._groups = null;
      this._groupsPending = (ex.ExerciseResponses?.length ?? 0) > 3;
      this._mode = "all";
    } else if (isNew) {
      this._groups = ex.summary ? JSON.parse(ex.summary) : null;
      this._groupsPending = false;
      this._mode = ex.end_ts == null ? "hidden" : this._hasGroups() ? "grouped" : "all";
    } else if (!this._groupsPending) {
      // Same exercise re-shown (e.g. exerciseUpdated): keep the mode, pick up saved groups.
      this._groups = ex.summary ? JSON.parse(ex.summary) : this._groups;
    }
    const body = this._buildChrome(this._viewEl, ex);
    this._controlsEl = el("div");
    this._responsesEl = el("div", "responses-list activity-scroll");
    body.classList.add("activity-view-body--pinned");
    body.append(this._controlsEl, this._responsesEl);
    this._render();
  }

  // The groups for `ex` arrived (null: it isn't grouped). Ignored if another exercise is showing.
  // Doesn't change the selected tab -- Grouped just becomes clickable.
  updateResponses(ex, groups) {
    if (this._ex?.id !== ex.id || !this._responsesEl) return;
    this._groups = groups;
    this._groupsPending = false;
    if (this._mode === "grouped" && !this._hasGroups()) this._mode = "all";
    this._render();
  }

  // A response for the shown exercise arrived (or changed).
  refresh(ex) {
    if (this._ex?.id !== ex.id || !this._responsesEl) return;
    this._render();
  }

  _hasGroups() {
    return Array.isArray(this._groups) && this._groups.length > 0;
  }

  _setMode(mode) {
    this._mode = mode;
    this._render();
  }

  _render() {
    const ex = this._ex;
    const count = ex.ExerciseResponses?.length ?? 0;
    const segments = [];
    if (ex.end_ts == null) {
      segments.push(
        { label: "Hide", pressed: this._mode === "hidden", onClick: () => this._setMode("hidden") },
        { label: `Show · ${count}`, pressed: this._mode !== "hidden", onClick: () => this._setMode("all") },
      );
    } else {
      if (this._groupsPending) {
        segments.push({ label: "Grouped", pressed: false, pending: true });
      } else if (this._hasGroups()) {
        segments.push({ label: `Grouped · ${this._groups.length}`, pressed: this._mode === "grouped", onClick: () => this._setMode("grouped") });
      }
      segments.push(
        { label: `All · ${count}`, pressed: this._mode === "all", onClick: () => this._setMode("all") },
        { label: "Hide", pressed: this._mode === "hidden", onClick: () => this._setMode("hidden") },
      );
    }
    this._controlsEl.replaceChildren(buildSegmented(segments));

    this._responsesEl.replaceChildren();
    if (this._mode === "hidden") {
      this._responsesEl.append(hiddenNote(count, this._noun));
      return;
    }
    const groups = this._mode === "grouped" && this._hasGroups() ? this._groups : null;
    renderResponsesEl(this._responsesEl, ex, groups, this._onAddAsVariant);
  }
}

// An MCQ's result bars (the same ones its editor popover shows), behind a "Hide | Show · N"
// toggle: hidden by default while live, shown once finished.
class McqResultsWidget {
  constructor({ viewEl, buildChrome }) {
    this._viewEl = viewEl;
    this._buildChrome = buildChrome;
    this._ex = null;
    this._shown = false;
    this._controlsEl = null;
    this._resultsEl = null;
  }

  show(ex, { justFinished = false } = {}) {
    if (justFinished) this._shown = true;
    else if (this._ex?.id !== ex.id) this._shown = ex.end_ts != null;
    this._ex = ex;
    const body = this._buildChrome(this._viewEl, ex);
    this._controlsEl = el("div");
    this._resultsEl = el("div", "activity-scroll");
    body.classList.add("activity-view-body--pinned");
    body.append(this._controlsEl, this._resultsEl);
    this._render();
  }

  refresh(ex) {
    if (this._ex?.id !== ex.id || !this._resultsEl) return;
    this._render();
  }

  _render() {
    const ex = this._ex;
    const choices = ex.default_answer ? JSON.parse(ex.default_answer) : [];
    const { counts, total } = computeMcqCounts(choices, ex.ExerciseResponses ?? []);
    const setShown = (shown) => { this._shown = shown; this._render(); };
    this._controlsEl.replaceChildren(buildSegmented([
      { label: "Hide", pressed: !this._shown, onClick: () => setShown(false) },
      { label: `Show · ${total}`, pressed: this._shown, onClick: () => setShown(true) },
    ]));
    this._resultsEl.replaceChildren();
    if (this._shown) PollMcqBuilder.buildResults(this._resultsEl, choices, counts, total);
    else this._resultsEl.append(hiddenNote(total, "response"));
  }
}

// MARK: Instructor Panel
//
// The list (filter chips, LIVE NOW / EARLIER sections) and one detail view at a time. Clicking a
// row and stepping to it with prev/next both go through _activate, so they always match. Clicks
// in the code editor (openExercise) only open the popover, unless this panel is already visible.
export class InstructorActivitiesPanel {
  constructor(manager, {
    activitiesPanelEl,
    openPanel,
    closePanel,
    isPanelOpen,
    onPollPanelOpenChange,
    activePopover,
    completePopover,
    getAnchor,
    scrollToExercise,
    openHistoricalView,
    closeHistoricalView,
    addResponseAsVariant,
    deleteExercise,
    getLocationLabel = null,
    studentCount = null,
  }) {
    /** @type {InstructorActivitiesManager} */
    this.manager = manager;
    this.activitiesPanelEl = activitiesPanelEl;
    this.openPanel = openPanel;
    this._closePanel = closePanel;
    this._isPanelOpen = isPanelOpen;
    this.onPollPanelOpenChange = onPollPanelOpenChange;
    this._activePopover = activePopover;
    this._completePopover = completePopover;
    this._getAnchor = getAnchor;
    this._scrollToExercise = scrollToExercise;
    this._openHistoricalView = openHistoricalView;
    this._closeHistoricalView = closeHistoricalView;
    this._deleteExercise = deleteExercise;
    this._getLocationLabel = getLocationLabel;
    this._studentCount = studentCount;
    this._filter = "all"; // "all" | "polls" | "code" -- in memory only
    this._view = "list";
    this._detailId = null; // the exercise the detail view shows (null on the list)
    this._activePopoverId = null;
    this._completePopoverId = null;
    this._selectedActivityId = null;

    // DOM refs owned by this panel
    this.listItemsEl = document.querySelector("#activities-list-items");
    this.filterEl = document.querySelector("#activities-filter");
    this.views = {
      list: document.querySelector("#activities-list"),
      poll: document.querySelector("#activities-poll"),
      mcq: document.querySelector("#activities-mcq"),
      "code-exercise": document.querySelector("#activities-code-exercise"),
      note: document.querySelector("#activities-note"),
    };

    const buildChrome = (viewEl, ex) => this._buildChrome(viewEl, ex);
    this.pollWidget = new ResponsesWidget({ viewEl: this.views.poll, buildChrome });
    this.codeWidget = new ResponsesWidget({ viewEl: this.views["code-exercise"], buildChrome, onAddAsVariant: addResponseAsVariant, noun: "submission" });
    this.mcqWidget = new McqResultsWidget({ viewEl: this.views.mcq, buildChrome });
    document.querySelector("#activities-list-close").addEventListener("click", () => this.close());

    this.#subscribeToManager();

    const mostRecentActive = mostRecentlyCreated(manager.getActiveExercises().filter(isPollType));
    if (mostRecentActive) this._openActivePopover(mostRecentActive);
    this._renderList();
  }

  #subscribeToManager() {
    this.manager.addEventListener("exerciseCreated", ({ detail: { exercise } }) => {
      this._renderList();
      if (isPollType(exercise)) this._openActivePopover(exercise);
    });

    // Finishing is a "show me the results" moment: open the panel to the detail.
    this.manager.addEventListener("exerciseFinished", ({ detail: { exercise } }) => {
      this._renderList();
      if (isPollType(exercise)) {
        this._openFinished(exercise, { justFinished: true, showPanel: true });
      } else {
        this.showDetail(exercise, { justFinished: true });
      }
    });

    this.manager.addEventListener("summaryReady", ({ detail: { exerciseId, groups } }) => {
      const ex = this.manager.getExercise(exerciseId);
      if (!ex) return;
      (ex.type === "CODE_VARIANT" ? this.codeWidget : this.pollWidget).updateResponses(ex, groups);
    });

    // The version block's own "show summary" button.
    this.manager.addEventListener("showSummary", ({ detail: { exercise } }) => {
      this.showDetail(exercise);
    });

    this.manager.addEventListener("responseReceived", ({ detail: { exercise, responseCount } }) => {
      if (this._activePopover.isOpenFor(exercise.id)) this._activePopover.updateResponseCount(responseCount);
      this._renderList();
      if (this._detailId === exercise.id) {
        this._refreshDetailMeta(exercise);
        if (this._view === "code-exercise") this.codeWidget.refresh(exercise);
        else if (this._view === "poll") this.pollWidget.refresh(exercise);
        else if (this._view === "mcq") this.mcqWidget.refresh(exercise);
      }
    });

    this.manager.addEventListener("exerciseUpdated", ({ detail: { exercise } }) => {
      this._renderList();
      if (exercise && this._detailId === exercise.id) this.showDetail(exercise);
    });

    // Close anything still showing the deleted exercise (the historical view closes itself -- see
    // historical-view-controller.js), then drop its row.
    this.manager.addEventListener("exerciseDeleted", ({ detail: { exercise } }) => {
      if (this._activePopover.isOpenFor(exercise.id)) this._activePopover.close();
      if (this._completePopover.isOpenFor(exercise.id)) this._completePopover.close();
      if (this._detailId === exercise.id) this._showView("list");
      this._renderList();
    });
  }

  // The number of connected students (STUDENT_COUNT), for live rows' "N / M submitted".
  setStudentCount(count) {
    this._studentCount = count;
    if (!this.manager.getActiveExercises().some(isListedActivity)) return;
    this._renderList();
    const ex = this._detailId != null ? this.manager.getExercise(this._detailId) : null;
    if (ex) this._refreshDetailMeta(ex);
  }

  // The × in the list and detail headers: back to the list (see _backToList), then collapse the panel.
  close() {
    this._backToList();
    this._closePanel();
  }

  // Back to the list: leaves the historical tab, and closes a finished poll's popover along with
  // its detail. Resets the view first, so notifyCompletePopoverClosed sees the list and doesn't
  // reset it again.
  _backToList() {
    const wasPollDetail = this._view === "poll" || this._view === "mcq";
    this._closeHistoricalView?.();
    this._showView("list");
    if (wasPollDetail) this._completePopover.close();
  }

  // From the code editor (an exercise's gutter marker): opens its popover. The panel only
  // changes if Activities is already showing: a finished exercise's detail replaces the list or
  // detail, and a live poll replaces another exercise's detail (but not the list). A gutter
  // marker only exists for a live anchor, so this always means switching to something live --
  // close the historical tab if it's showing.
  openExercise(ex) {
    this._closeHistoricalView?.();
    const panelVisible = this._isPanelOpen();
    if (ex.end_ts == null) {
      this._openActivePopover(ex);
      if (panelVisible && this._view !== "list") this.showDetail(ex);
    } else {
      this._openFinished(ex, { showPanel: panelVisible });
    }
  }

  // Row click and prev/next. Popovers belong to the selected activity, so another one's closes.
  _activate(ex) {
    if (this._activePopoverId != null && this._activePopoverId !== ex.id) this._activePopover.close();
    if (this._completePopoverId != null && this._completePopoverId !== ex.id) this._completePopover.close();

    const removed = isAnchorDeleted(ex);
    if (removed) {
      this._openHistoricalView?.(ex);
    } else if (ex.type === "CODE_VARIANT") {
      this._scrollToExercise?.(ex);
    } else if (ex.end_ts == null) {
      this._openActivePopover(ex);
    } else {
      this._scrollToExercise?.(ex);
      this._openCompletePopover(ex);
    }
    this.showDetail(ex);
  }

  // Shows an exercise's detail in the panel (opening the panel): a code exercise's submissions, a
  // poll's answers or an MCQ's results (hidden by default while live), or -- for a live poll
  // whose code was removed -- just the summary card and a note. `justFinished`: the instructor
  // just ended it (see ResponsesWidget.showSummary).
  showDetail(ex, { justFinished = false } = {}) {
    this.openPanel();
    this._detailId = ex.id;
    if (ex.type === "CODE_VARIANT") {
      this.manager.notifyCodeSummaryDisplayed(ex.id);
      this.codeWidget.showSummary(ex, { justFinished });
      this._showView("code-exercise");
    } else if (ex.end_ts == null && isAnchorDeleted(ex)) {
      const body = this._buildChrome(this.views.note, ex);
      body.append(el("p", "activity-detail-note", "This code was removed — showing the snapshot."));
      this._showView("note");
    } else if (ex.type === "POLL_MCQ") {
      this.mcqWidget.show(ex, { justFinished });
      this._showView("mcq");
    } else {
      this.pollWidget.showSummary(ex, { justFinished });
      this._showView("poll");
    }
  }

  _showView(name) {
    if (name !== "code-exercise") this.manager.notifyCodeSummaryDisplayed(null);
    // if (name === "code-exercise") ==> we already notified w/ the actual exercise
    if (name === "list") this._detailId = null;
    this._view = name;
    for (const [viewName, viewEl] of Object.entries(this.views)) viewEl.hidden = viewName !== name;
    this._syncPollHighlight();
  }

  // Called by the historical-view controller when the historical tab for `exerciseId` closes on
  // its own (its own X, "return to live", or clicking the live tab) -- if the sidebar is still
  // showing that same exercise's detail, return it to the list, mirroring the breadcrumb's back.
  // Guarded by id: opening a *different* exercise's historical view also tears down the old one
  // (asynchronously, after its fetch resolves), by which point the sidebar may already be showing
  // the new exercise's detail -- that shouldn't be clobbered.
  notifyHistoricalViewClosed(exerciseId) {
    if (this._detailId === exerciseId) this._showView("list");
  }

  // MARK: Popovers

  // Scrolls the anchored code into view before opening -- the poll's marker may not
  // already be on-screen (e.g. page load, or the user scrolled away since it opened). No-ops
  // when the anchor's gone: the historical tab already shows its own popover, so opening this one
  // too would just be a second, redundantly-positioned popover.
  _openActivePopover(ex) {
    if (isAnchorDeleted(ex)) return;
    this._scrollToExercise?.(ex);
    this._activePopoverId = ex.id;
    this._activePopover.open({ exercise: ex, anchor: this._getAnchor(ex) });
    this._notifyPollHighlight(ex.id);
  }

  _openCompletePopover(ex) {
    this._completePopoverId = ex.id;
    this._completePopover.open({ exercise: ex, anchor: this._getAnchor(ex) });
    this._syncPollHighlight();
  }

  // Scrolls the anchored code into view, then opens the stage-3 review popover -- skipped when
  // the anchor's gone, since the historical tab already shows its own copy of this popover.
  // `showPanel` also shows its detail in the sidebar (opening the panel).
  _openFinished(ex, { justFinished = false, showPanel = false } = {}) {
    if (!isAnchorDeleted(ex)) {
      this._scrollToExercise?.(ex);
      this._openCompletePopover(ex);
    }
    if (showPanel) this.showDetail(ex, { justFinished });
  }

  // Called by the complete popover when it closes itself (e.g. via its own "x"). If the sidebar
  // shows the same poll's detail, close that too so the two stay in sync.
  notifyCompletePopoverClosed() {
    const closedId = this._completePopoverId;
    this._completePopoverId = null;
    if ((this._view === "poll" || this._view === "mcq") && this._detailId === closedId) this._showView("list");
    this._syncPollHighlight();
  }

  // Called by the active popover when it closes itself (e.g. via its own "x").
  notifyActivePopoverClosed() {
    this._activePopoverId = null;
    this._syncPollHighlight();
  }

  // The editor's code-highlight for a poll should stay on as long as ANY of the active popover,
  // the complete popover, or a poll's sidebar detail is showing it -- e.g. switching the sidebar
  // to the list view while an active popover is still open elsewhere must not clear its highlight.
  _syncPollHighlight() {
    const detail = this._view !== "list" && this._detailId != null ? this.manager.getExercise(this._detailId) : null;
    const sidebarId = detail && isPollType(detail) ? detail.id : null;
    this._notifyPollHighlight(this._activePopoverId ?? this._completePopoverId ?? sidebarId ?? null);
  }

  // Single choke point for "which activity is currently selected" -- keeps the sidebar row
  // highlight (which has no other way to know about popover/gutter-driven selection changes)
  // in lockstep with whatever id drives the gutter marker's glow.
  _notifyPollHighlight(id) {
    this._selectedActivityId = id;
    this._updateSelectedHighlight();
    this.onPollPanelOpenChange?.(id);
  }

  _updateSelectedHighlight() {
    this.listItemsEl.querySelectorAll(".activity-row[data-exercise-id]").forEach((row) => {
      row.classList.toggle("selected", Number(row.dataset.exerciseId) === this._selectedActivityId);
    });
  }

  // MARK: Detail chrome

  // Clears a detail view and fills it with the breadcrumb header and summary card; returns the
  // scrolling body below them.
  _buildChrome(viewEl, ex) {
    const body = el("div", "activity-view-body");
    body.append(buildSummaryCard(ex, {
      meta: this._detailMeta(ex),
      // Same branching as clicking the row: a deleted anchor has no live code to scroll to, so
      // fall back to the historical view.
      onShowInCode: () => (isAnchorDeleted(ex) ? this._openHistoricalView?.(ex) : this._scrollToExercise?.(ex)),
    }));
    viewEl.replaceChildren(this._buildHeader(ex), body);
    refreshLiveTicker();
    return body;
  }

  _buildHeader(ex) {
    const list = this._navList(ex);
    const index = list.findIndex((e) => e.id === ex.id);
    return buildDetailHeader(ex, {
      onBack: () => this._backToList(),
      position: index >= 0 ? { index, total: list.length } : null,
      onPrev: () => this._step(ex, -1),
      onNext: () => this._step(ex, 1),
      onClose: () => this.close(),
    });
  }

  // Prev/next walk the list as filtered -- or the whole list, if the filter hides this exercise
  // (e.g. a poll that just finished while the list shows only code).
  _navList(ex) {
    const filtered = this._visibleExercises();
    return filtered.some((e) => e.id === ex.id) ? filtered : this._visibleExercises("all");
  }

  _step(ex, delta) {
    const list = this._navList(ex);
    const index = list.findIndex((e) => e.id === ex.id);
    const target = index >= 0 ? list[index + delta] : null;
    if (target) this._activate(target);
  }

  // The list changed (e.g. a new exercise): keep the header's "i / N" and prev/next current.
  _refreshDetailHeader() {
    const ex = this._view !== "list" && this._detailId != null ? this.manager.getExercise(this._detailId) : null;
    if (!ex) return;
    this.views[this._view].querySelector(":scope > .activity-breadcrumb")?.replaceWith(this._buildHeader(ex));
  }

  _refreshDetailMeta(ex) {
    const meta = this.views[this._view]?.querySelector(".summary-card-meta");
    if (meta) meta.textContent = this._detailMeta(ex);
  }

  // "24 responses", or "N / M submitted" while live (once the student count is known).
  _countText(ex) {
    const noun = ex.type === "CODE_VARIANT" ? "submission" : "response";
    const responses = ex.ExerciseResponses ?? [];
    if (ex.end_ts == null) {
      const real = responses.filter((r) => !r.isSimulated).length;
      return this._studentCount > 0 ? `${real} / ${Math.max(this._studentCount, real)} submitted` : plural(real, noun);
    }
    return plural(responses.length, noun);
  }

  _rowMeta(ex) {
    if (isAnchorDeleted(ex)) return "Removed from code";
    const count = this._countText(ex);
    return ex.end_ts == null ? count : `${count} · ${relativeTime(ex.end_ts)}`;
  }

  // "24 responses · main.py:5" (no location once the code's removed).
  _detailMeta(ex) {
    const location = isAnchorDeleted(ex) ? null : this._getLocationLabel?.(ex);
    return location ? `${this._countText(ex)} · ${location}` : this._countText(ex);
  }

  // MARK: List

  // The listed exercises matching `filter`, in list order.
  _visibleExercises(filter = this._filter) {
    const matches = { all: () => true, polls: isPollType, code: (ex) => ex.type === "CODE_VARIANT" }[filter];
    return listOrder(this.manager.getExercises().filter((ex) => isListedActivity(ex) && matches(ex)));
  }

  _renderFilterChips() {
    const all = this.manager.getExercises().filter(isListedActivity);
    const counts = { all: all.length, polls: all.filter(isPollType).length, code: all.length - all.filter(isPollType).length };
    this.filterEl.replaceChildren(
      ...[["all", "All"], ["polls", "Polls"], ["code", "Code"]].map(([key, label]) => {
        const chip = el("button", "filter-chip", label);
        chip.type = "button";
        chip.setAttribute("aria-pressed", String(this._filter === key));
        chip.append(el("span", "filter-chip-count", String(counts[key])));
        chip.addEventListener("click", () => {
          if (this._filter === key) return;
          this._filter = key;
          this._renderList();
        });
        return chip;
      }),
    );
  }

  _renderList() {
    this._renderFilterChips();
    renderSectionedList(this.listItemsEl, this._visibleExercises(), (ex) => this._buildRow(ex), {
      emptyText: this._filter === "all" ? "No activities yet" : "No activities of this type",
    });
    this._updateSelectedHighlight();
    this._refreshDetailHeader();
    refreshLiveTicker();
  }

  _buildRow(ex) {
    const row = buildActivityRow(ex, { meta: this._rowMeta(ex), onClick: () => this._activate(ex) });

    // The only place an exercise can be deleted from.
    if (this._deleteExercise) {
      const deleteBtn = el("button", "activity-row-delete");
      deleteBtn.type = "button";
      deleteBtn.title = "Delete activity";
      deleteBtn.setAttribute("aria-label", "Delete activity");
      deleteBtn.innerHTML = TRASH_ICON;
      deleteBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        if (!window.confirm("Permanently delete this activity? Neither you nor students will be able to access it in the future.\n\nNOTE: It is not recommended to delete activities that have been completed by students.")) return;
        deleteBtn.disabled = true;
        const ok = await this._deleteExercise(ex);
        if (!ok) deleteBtn.disabled = false;
      });
      row.append(deleteBtn);
    }
    return row;
  }
}
