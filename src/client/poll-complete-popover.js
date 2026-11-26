import { PollMcqBuilder, computeMcqCounts, createAnswerDisplay } from "./activities-panel.js";
import { positionPopover } from "./popover-position.js";

// MARK: Shared building blocks

function buildHeader(title, onClose) {
  const header = document.createElement("div");
  header.className = "poll-popover-header";

  const titleEl = document.createElement("span");
  titleEl.className = "poll-popover-title";
  titleEl.textContent = title;

  const closeBtn = document.createElement("button");
  closeBtn.className = "poll-popover-close";
  closeBtn.textContent = "×";
  closeBtn.setAttribute("aria-label", "Close");
  closeBtn.addEventListener("click", onClose);

  header.appendChild(titleEl);
  header.appendChild(closeBtn);
  return header;
}

function noAnswerEl() {
  const el = document.createElement("div");
  el.className = "no-answer-message";
  el.textContent = "You didn't submit an answer.";
  return el;
}

// MARK: InstructorPollCompletePopover
//
// Floating popover for stage 3 (complete/review) of a poll exercise, on the instructor's side.
// Always shows the original question. For POLL_MCQ it also shows the aggregate results (the
// Activities panel shows them too); for free-response POLL it shows only the question and a "See
// answers" link (`onSeeAnswers`) to the Activities panel, which shows the responses.
export class InstructorPollCompletePopover {
  constructor({ showPollPopover, hidePollPopover, coordinator, onClose, onSeeAnswers = null }) {
    this._showPollPopover = showPollPopover;
    this._hidePollPopover = hidePollPopover;
    this._coordinator = coordinator;
    this._onClose = onClose;
    this._onSeeAnswers = onSeeAnswers;
    this._rootEl = null;
    this._anchorKey = null;
    this._exerciseId = null;
  }

  isOpenFor(id) {
    return this._rootEl != null && this._exerciseId === id;
  }

  open({ exercise, anchor }) {
    if (this.isOpenFor(exercise.id)) return;
    this.close();
    this._coordinator?.notifyOpening(this);
    this._exerciseId = exercise.id;
    if (anchor?.kind === "code") {
      this._anchorKey = `complete:${exercise.id}`;
      this._showPollPopover({
        key: this._anchorKey,
        at: anchor.at,
        getRange: anchor.getRange,
        mount: (containerEl) => this._build(exercise, { container: containerEl, anchored: true }),
        unmount: () => {},
      });
    } else {
      this._build(exercise);
      positionPopover(this._rootEl, anchor?.rect);
    }
  }

  close() {
    this._coordinator?.notifyClosed(this);
    if (!this._rootEl) return;
    const anchorKey = this._anchorKey;
    const rootEl = this._rootEl;
    this._rootEl = null;
    this._anchorKey = null;
    this._exerciseId = null;
    if (anchorKey) this._hidePollPopover(anchorKey);
    else rootEl.remove();
    this._onClose?.();
  }

  _build(exercise, { container = document.body, anchored = false } = {}) {
    const root = document.createElement("div");
    const isSingleLine = !(exercise.instructor_code ?? "").includes("\n");
    root.className =
      "poll-popover poll-popover--complete" +
      (anchored ? " poll-popover--anchored" : "") +
      (anchored && isSingleLine ? " single-line" : "");
    root.setAttribute("role", "dialog");

    const arrow = document.createElement("div");
    arrow.className = "poll-popover-arrow";
    root.appendChild(arrow);

    root.appendChild(buildHeader("Poll", () => this.close()));

    const instructionsEl = document.createElement("div");
    instructionsEl.className = "poll-instructions-display";
    instructionsEl.textContent = exercise.instructions ?? "";
    root.appendChild(instructionsEl);

    if (exercise.type === "POLL_MCQ") {
      const choices = exercise.default_answer ? JSON.parse(exercise.default_answer) : [];
      const { counts, total } = computeMcqCounts(choices, exercise.ExerciseResponses ?? []);
      PollMcqBuilder.buildResults(root, choices, counts, total);
    } else if (this._onSeeAnswers) {
      const seeAnswers = document.createElement("button");
      seeAnswers.type = "button";
      seeAnswers.className = "poll-popover-see-answers";
      seeAnswers.textContent = "See answers →";
      seeAnswers.title = "Show this poll's answers in the Activities panel";
      seeAnswers.addEventListener("click", () => this._onSeeAnswers(exercise));
      root.appendChild(seeAnswers);
    }

    container.appendChild(root);
    this._rootEl = root;
  }
}

// MARK: StudentPollCompletePopover
//
// Floating popover for stage 3 (complete/review) of a poll exercise, on the student's side.
// Shows the question and the student's own answer/choice, read-only.
export class StudentPollCompletePopover {
  constructor({ student_id, manager, showPollPopover, hidePollPopover, coordinator, onClose }) {
    this._student_id = student_id;
    this._manager = manager;
    this._showPollPopover = showPollPopover;
    this._hidePollPopover = hidePollPopover;
    this._coordinator = coordinator;
    this._onClose = onClose;
    this._rootEl = null;
    this._anchorKey = null;
    this._exerciseId = null;
  }

  isOpenFor(id) {
    return this._rootEl != null && this._exerciseId === id;
  }

  open({ exercise, anchor }) {
    if (this.isOpenFor(exercise.id)) return;
    this.close();
    this._coordinator?.notifyOpening(this);
    this._exerciseId = exercise.id;
    if (anchor?.kind === "code") {
      this._anchorKey = `complete:${exercise.id}`;
      this._showPollPopover({
        key: this._anchorKey,
        at: anchor.at,
        getRange: anchor.getRange,
        mount: (containerEl) => this._build(exercise, { container: containerEl, anchored: true }),
        unmount: () => {},
      });
    } else {
      this._build(exercise);
      positionPopover(this._rootEl, anchor?.rect);
    }
  }

  close() {
    this._coordinator?.notifyClosed(this);
    if (!this._rootEl) return;
    const anchorKey = this._anchorKey;
    const rootEl = this._rootEl;
    this._rootEl = null;
    this._anchorKey = null;
    this._exerciseId = null;
    if (anchorKey) this._hidePollPopover(anchorKey);
    else rootEl.remove();
    this._onClose?.();
  }

  _myResponse(exercise) {
    return exercise.ExerciseResponses.find((r) => r.student_id === this._student_id);
  }

  _build(exercise, { container = document.body, anchored = false } = {}) {
    const root = document.createElement("div");
    const isSingleLine = !(exercise.instructor_code ?? "").includes("\n");
    root.className =
      "poll-popover poll-popover--complete" +
      (anchored ? " poll-popover--anchored" : "") +
      (anchored && isSingleLine ? " single-line" : "");
    root.setAttribute("role", "dialog");

    const arrow = document.createElement("div");
    arrow.className = "poll-popover-arrow";
    root.appendChild(arrow);

    root.appendChild(buildHeader("Poll", () => this.close()));

    const instructionsEl = document.createElement("div");
    instructionsEl.className = "poll-instructions-display";
    instructionsEl.textContent = exercise.instructions ?? "";
    root.appendChild(instructionsEl);

    const myResponse = this._myResponse(exercise);
    if (exercise.type === "POLL_MCQ") {
      const choices = exercise.default_answer ? JSON.parse(exercise.default_answer) : [];
      const selectedIndex = myResponse ? parseInt(myResponse.answer, 10) : null;
      const resultsContainer = document.createElement("div");
      root.appendChild(resultsContainer);
      this._renderMcqResults(resultsContainer, exercise, choices, selectedIndex);
    } else if (myResponse) {
      root.appendChild(createAnswerDisplay(myResponse.answer, "POLL", { label: "Your answer:" }));
    } else {
      root.appendChild(noAnswerEl());
    }

    container.appendChild(root);
    this._rootEl = root;
  }

  // Aggregate MCQ counts aren't available locally on the student's client (it never receives
  // other students' raw responses) -- render from cache if we already fetched them for this
  // exercise, otherwise show a loading state and fetch them via the activities manager.
  _renderMcqResults(container, exercise, choices, selectedIndex) {
    if (exercise.mcqResults) {
      PollMcqBuilder.buildResults(container, choices, exercise.mcqResults.counts, exercise.mcqResults.total, selectedIndex);
      return;
    }

    const loadingEl = document.createElement("div");
    loadingEl.className = "summary-loading";
    loadingEl.textContent = "Loading results…";
    container.appendChild(loadingEl);

    this._manager?.fetchMcqResults(exercise.id).then((results) => {
      if (this._exerciseId !== exercise.id || !this._rootEl || !container.isConnected) return;
      if (!results) return;
      container.innerHTML = "";
      PollMcqBuilder.buildResults(container, choices, results.counts, results.total, selectedIndex);
    });
  }
}
