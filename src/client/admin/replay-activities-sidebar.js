import {
  buildActivityRow,
  buildDetailHeader,
  isListedActivity,
  listOrder,
  plural,
  renderSectionedList,
  computeAnonLabels,
  createAnswerDisplay,
  computeMcqCounts,
  PollMcqBuilder,
} from "../activities-panel.js";

// Read-only activities sidebar for the admin lecture-replay page. Deliberately NOT
// InstructorActivitiesPanel/StudentActivitiesPanel -- both attach listeners to fixed page-level
// DOM nodes on construction and expect a live, event-driven exercise lifecycle, neither of which
// holds for a component fed a fresh, arbitrary-order snapshot on every scrub tick. This mimics the
// instructor's real panel visually (same ids/classes and row/header builders, so it picks up the
// exact same CSS in style-side-panel.css) and structurally (list <-> summary views, same response rendering), but is
// constructed once and simply re-rendered, and has no code path that can create, finish, or
// dissolve anything -- there is no "ask students"/"finish"/"add as variant" wiring here at all.
export function createReplayActivitiesSidebar({ onScrollToExercise }) {
  const listEl = document.querySelector("#activities-list");
  const listItemsEl = document.querySelector("#activities-list-items");
  const pollEl = document.querySelector("#activities-poll");
  const codeExerciseEl = document.querySelector("#activities-code-exercise");

  let currentExercises = [];
  let selectedExerciseId = null;

  function showView(name) {
    listEl.hidden = name !== "list";
    pollEl.hidden = name !== "poll";
    codeExerciseEl.hidden = name !== "code-exercise";
  }

  function backToList() {
    selectedExerciseId = null;
    showView("list");
    updateSelectedHighlight();
  }

  function updateSelectedHighlight() {
    listItemsEl.querySelectorAll(".activity-row[data-exercise-id]").forEach((el) => {
      el.classList.toggle("selected", Number(el.dataset.exerciseId) === selectedExerciseId);
    });
  }

  function renderSummary(ex) {
    const isPoll = ex.type === "POLL" || ex.type === "POLL_MCQ";
    const container = isPoll ? pollEl : codeExerciseEl;
    const body = document.createElement("div");
    body.className = "activity-view-body";
    const responsesEl = document.createElement("div");
    responsesEl.className = "responses-list";
    body.appendChild(responsesEl);
    container.replaceChildren(buildDetailHeader(ex, { onBack: backToList }), body);

    if (ex.type === "POLL_MCQ" && ex.default_answer) {
      const choices = JSON.parse(ex.default_answer);
      const { counts, total } = computeMcqCounts(choices, ex.ExerciseResponses);
      PollMcqBuilder.buildResults(responsesEl, choices, counts, total);
    } else if (ex.ExerciseResponses.length === 0) {
      const empty = document.createElement("div");
      empty.textContent = "No responses.";
      responsesEl.appendChild(empty);
    } else {
      const anonLabels = computeAnonLabels(ex.ExerciseResponses);
      ex.ExerciseResponses.forEach((r) => {
        const label = r.student_identifier || anonLabels.get(r);
        responsesEl.appendChild(createAnswerDisplay(r.answer, ex.type, { label }));
      });
    }

    showView(isPoll ? "poll" : "code-exercise");
  }

  function renderList() {
    const exercises = listOrder(currentExercises.filter(isListedActivity));
    renderSectionedList(listItemsEl, exercises, (ex) => {
      const isActive = ex.end_ts == null;
      const noun = ex.type === "CODE_VARIANT" ? "submission" : "response";
      // The LIVE chip doesn't tick: "now" is the scrub time, not the wall clock.
      const row = buildActivityRow(ex, {
        meta: isActive ? "In progress" : plural(ex.ExerciseResponses.length, noun),
        tick: false,
      });
      // Per product decision: an exercise still active as of the current scrub time isn't
      // clickable at all -- closer to how the live app treats an in-progress exercise, and avoids
      // needing any live/active popover equivalent in this read-only context.
      if (isActive) {
        row.classList.add("is-static");
      } else {
        row.addEventListener("click", () => {
          selectedExerciseId = ex.id;
          onScrollToExercise?.(ex);
          renderSummary(ex);
          updateSelectedHighlight();
        });
      }
      return row;
    });
    updateSelectedHighlight();
  }

  function render(exercisesAtT) {
    currentExercises = exercisesAtT;
    renderList();
    if (selectedExerciseId != null) {
      const ex = currentExercises.find((e) => e.id === selectedExerciseId && e.end_ts != null);
      if (ex) {
        renderSummary(ex);
      } else {
        backToList();
      }
    }
  }

  showView("list");
  return { render };
}
