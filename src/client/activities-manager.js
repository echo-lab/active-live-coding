import { EVENT_TYPES, SOCKET_MESSAGE_TYPE } from "../shared-constants.js";
import { POST_JSON_REQUEST, resolveGroupResponsesSetting, shouldSimulateResponses } from "./utils.js";
import { recordEvent } from "./shared-interactions.js";

// MARK: Instructor
export class InstructorActivitiesManager extends EventTarget {
  constructor({ sessionNumber, userId, socket, exercises }) {
    super();
    this.sessionNumber = sessionNumber;
    this.userId = userId;
    this.socket = socket;
    this.exercises = exercises.map((ex) => ({
      ...ex,
      ExerciseResponses: [
        ...(ex.ExerciseResponses ?? []),
        ...(ex.SimulatedExerciseResponses ?? []).map((r) => ({
          id: r.id,
          student_id: r.student_name,
          student_identifier: r.student_name,
          StudentSession: null,
          answer: r.answer,
          isSimulated: true,
        })),
      ],
    }));

    socket.on(SOCKET_MESSAGE_TYPE.STUDENT_SUBMITTED, (msg) => {
      this.#handleStudentSubmitted(msg);
    });

    this.active = true;
  }

  // Stops this manager from creating or finishing any more exercises/polls -- called once the
  // lecture has ended, so every UI entry point that funnels through here (the inline
  // version-block "ask students"/"finish exercise" button, the poll-active-popover's own
  // "Finish" button, the activities panel) stops persisting anything with a single flag.
  endSession() {
    this.active = false;
  }

  getActiveExercises() {
    if (!this.exercises) return [];
    return this.exercises.filter((e) => e.end_ts === null);
  }

  getExercise(id) {
    return this.exercises.find((e) => e.id === id);
  }

  getExerciseForVersionBlock(versionBlockId) {
    return this.exercises.find((e) => e.VersionBlockId === versionBlockId) ?? null;
  }

  getExercises() {
    return this.exercises;
  }

  // Marks the CODE_VARIANT exercise linked to a dissolved Version Block so the UI can show its
  // anchor is gone -- mirrors the `deleted` flag the server sets on the VersionBlock itself.
  markVersionBlockDeleted(versionBlockId) {
    const ex = this.exercises.find((e) => e.VersionBlockId === versionBlockId);
    if (!ex) return;
    ex.VersionBlock = { ...ex.VersionBlock, deleted: true };
    this.dispatchEvent(new CustomEvent("exerciseUpdated", { detail: { exercise: ex } }));
  }

  // Marks a poll exercise whose anchored code has been entirely deleted -- mirrors
  // markVersionBlockDeleted, but driven locally by this client's own CodeMirror decoration
  // tracking (see pollMarkerRemovalListener) rather than a server push, since poll anchors have
  // no equivalent server event today.
  markPollAnchorDeleted(id) {
    const ex = this.exercises.find((e) => e.id === id);
    if (!ex || ex.code_anchor_from == null) return;
    ex.code_anchor_from = null;
    ex.code_anchor_to = null;
    this.dispatchEvent(new CustomEvent("exerciseUpdated", { detail: { exercise: ex } }));
  }

  async createPollExercise({ instructions, instructor_code, full_instructor_code, code_anchor_from, code_anchor_to, code_anchor_doc_version, fileId, context_doc }) {
    if (!this.active) return;
    const res = await fetch("/exercise", {
      body: JSON.stringify({
        lectureId: this.sessionNumber,
        userId: this.userId,
        type: "POLL",
        instructions,
        instructor_code,
        code_anchor_from,
        code_anchor_to,
        code_anchor_doc_version,
        fileId,
        context_doc,
      }),
      ...POST_JSON_REQUEST,
    }).then((r) => r.json());
    if (res.error) { alert(res.error); return; }

    this.#maybeSimulateResponses(res.exerciseId, full_instructor_code);

    const newEx = {
      id: res.exerciseId,
      type: "POLL",
      instructions,
      instructor_code,
      code_anchor_from,
      code_anchor_to,
      DocumentId: code_anchor_from != null ? fileId ?? null : null,
      start_ts: Date.now(),
      end_ts: null,
      ExerciseResponses: [],
    };
    this.exercises.push(newEx);
    recordEvent(EVENT_TYPES.INSTRUCTOR_START_EXERCISE, { exerciseId: newEx.id });
    this.socket.emit(SOCKET_MESSAGE_TYPE.EXERCISE_CREATED, {
      sessionNumber: this.sessionNumber,
      exercise: {
        id: newEx.id,
        instructions: newEx.instructions,
        start_ts: newEx.start_ts,
        type: newEx.type,
        instructor_code: newEx.instructor_code,
        code_anchor_from,
        code_anchor_to,
        DocumentId: newEx.DocumentId,
      },
    });
    this.dispatchEvent(new CustomEvent("exerciseCreated", { detail: { exercise: newEx } }));
  }

  async createPollMcqExercise({ instructions, instructor_code, full_instructor_code, choices, code_anchor_from, code_anchor_to, code_anchor_doc_version, fileId, context_doc }) {
    if (!this.active) return;
    const default_answer = JSON.stringify(choices);
    const res = await fetch("/exercise", {
      body: JSON.stringify({
        lectureId: this.sessionNumber,
        userId: this.userId,
        type: "POLL_MCQ",
        instructions,
        default_answer,
        instructor_code,
        code_anchor_from,
        code_anchor_to,
        code_anchor_doc_version,
        fileId,
        context_doc,
      }),
      ...POST_JSON_REQUEST,
    }).then((r) => r.json());
    if (res.error) { alert(res.error); return; }

    this.#maybeSimulateResponses(res.exerciseId, full_instructor_code);

    const newEx = {
      id: res.exerciseId,
      type: "POLL_MCQ",
      instructions,
      instructor_code,
      default_answer,
      code_anchor_from,
      code_anchor_to,
      DocumentId: code_anchor_from != null ? fileId ?? null : null,
      start_ts: Date.now(),
      end_ts: null,
      ExerciseResponses: [],
    };
    this.exercises.push(newEx);
    recordEvent(EVENT_TYPES.INSTRUCTOR_START_EXERCISE, { exerciseId: newEx.id });
    this.socket.emit(SOCKET_MESSAGE_TYPE.EXERCISE_CREATED, {
      sessionNumber: this.sessionNumber,
      exercise: {
        id: newEx.id,
        instructions: newEx.instructions,
        start_ts: newEx.start_ts,
        type: newEx.type,
        instructor_code: newEx.instructor_code,
        default_answer: newEx.default_answer,
        code_anchor_from,
        code_anchor_to,
        DocumentId: newEx.DocumentId,
      },
    });
    this.dispatchEvent(new CustomEvent("exerciseCreated", { detail: { exercise: newEx } }));
  }

  async suggestMcqChoices({ instructions, instructor_code, full_instructor_code }) {
    const res = await fetch("/suggest-mcq-choices", {
      body: JSON.stringify({ instructorId: this.userId, instructions, instructor_code, full_instructor_code }),
      ...POST_JSON_REQUEST,
    }).then((r) => r.json());
    if (res.error) { alert(res.error); return []; }
    return res.choices ?? [];
  }

  async createCodeVariantExercise({ default_answer, instructor_code, versionBlockId }) {
    if (!this.active) return null;
    if (this.exercises.some((e) => e.VersionBlockId === versionBlockId)) {
      alert("This version block already has an exercise.");
      return null;
    }
    const res = await fetch("/exercise", {
      body: JSON.stringify({
        lectureId: this.sessionNumber,
        userId: this.userId,
        type: "CODE_VARIANT",
        default_answer,
        instructor_code,
        version_block_id: versionBlockId,
      }),
      ...POST_JSON_REQUEST,
    }).then((r) => r.json());
    if (res.error) { alert(res.error); return null; }

    this.#maybeSimulateResponses(res.exerciseId);

    const newEx = {
      id: res.exerciseId,
      type: "CODE_VARIANT",
      default_answer,
      VersionBlockId: versionBlockId,
      start_ts: Date.now(),
      end_ts: null,
      ExerciseResponses: [],
    };
    this.exercises.push(newEx);
    recordEvent(EVENT_TYPES.INSTRUCTOR_START_EXERCISE, { exerciseId: newEx.id });
    this.socket.emit(SOCKET_MESSAGE_TYPE.EXERCISE_CREATED, {
      sessionNumber: this.sessionNumber,
      exercise: {
        id: newEx.id,
        type: newEx.type,
        default_answer: newEx.default_answer,
        version_block_id: versionBlockId,
        start_ts: newEx.start_ts,
      },
    });
    this.dispatchEvent(new CustomEvent("exerciseCreated", { detail: { exercise: newEx } }));
    return newEx;
  }

  async #maybeSimulateResponses(exerciseId, additionalContext) {
    if (!shouldSimulateResponses()) return;
    const body = { instructorId: this.userId, exerciseId };
    if (additionalContext != null) body.additional_context = additionalContext;
    const { simulatedResponses } = await fetch("/simulate-responses", {
      body: JSON.stringify(body),
      ...POST_JSON_REQUEST,
    }).then((r) => r.json());
    const ex = this.exercises.find((e) => e.id === exerciseId);
    if (ex && simulatedResponses) {
      simulatedResponses.forEach((r) => {
        ex.ExerciseResponses.push({
          id: r.id,
          student_id: r.student_name,
          student_identifier: r.student_name,
          StudentSession: null,
          answer: r.answer,
          isSimulated: true,
        });
      });
    }
  }

  showSummaryForExercise(id) {
    const ex = this.exercises.find((e) => e.id === id);
    if (!ex) return;
    this.dispatchEvent(new CustomEvent("showSummary", { detail: { exercise: ex } }));
  }

  notifyCodeSummaryDisplayed(exerciseId) {
    this.dispatchEvent(new CustomEvent("codeSummaryDisplayed", { detail: { exerciseId } }));
  }

  async finishExercise(id) {
    if (!this.active) return;
    console.log("finishing exercise: ", id);
    const ex = this.exercises.find((e) => e.id === id);
    if (!ex) return;
    const res = await fetch("/exercise/finish", {
      body: JSON.stringify({ exerciseId: ex.id, userId: this.userId }),
      ...POST_JSON_REQUEST,
    }).then((r) => r.json());
    if (res.error) { alert(res.error); return; }

    ex.end_ts = Date.now();
    this.socket.emit(SOCKET_MESSAGE_TYPE.EXERCISE_FINISHED, {
      sessionNumber: this.sessionNumber,
      exerciseId: ex.id,
    });
    this.dispatchEvent(new CustomEvent("exerciseFinished", { detail: { exercise: ex } }));

    if (ex.type === "POLL_MCQ") return;

    // The server won't group 3 or fewer responses, so only consult (and maybe ask for) the
    // instructor's AI-grouping preference when grouping would actually happen.
    const shouldGroup = ex.ExerciseResponses.length > 3 && (await resolveGroupResponsesSetting());
    if (!shouldGroup) {
      this.dispatchEvent(new CustomEvent("summaryReady", { detail: { exerciseId: ex.id, groups: null } }));
      return;
    }

    fetch("/exercise/summary", {
      body: JSON.stringify({ instructorId: this.userId, exerciseId: ex.id }),
      ...POST_JSON_REQUEST,
    })
      .then((r) => r.json())
      .then(({ summary }) => {
        if (summary) ex.summary = JSON.stringify(summary);
        this.dispatchEvent(new CustomEvent("summaryReady", {
          detail: { exerciseId: ex.id, groups: summary ?? null },
        }));
      });
  }

  // Soft-deletes an exercise: the server keeps the row but every UI (ours and the students') drops
  // it. A code exercise's Version Block must already be dissolved by the caller (instructor.js).
  async deleteExercise(id) {
    if (!this.active) return false;
    const ex = this.exercises.find((e) => e.id === id);
    if (!ex) return false;
    const res = await fetch("/exercise/delete", {
      body: JSON.stringify({ lectureId: this.sessionNumber, userId: this.userId, exerciseId: id }),
      ...POST_JSON_REQUEST,
    }).then((r) => r.json());
    if (res.error) { alert(res.error); return false; }

    this.exercises = this.exercises.filter((e) => e.id !== id);
    this.socket.emit(SOCKET_MESSAGE_TYPE.EXERCISE_DELETED, {
      sessionNumber: this.sessionNumber,
      exerciseId: id,
    });
    this.dispatchEvent(new CustomEvent("exerciseDeleted", { detail: { exercise: ex } }));
    return true;
  }

  // Marks an exercise finished locally and notifies other clients, without generating a
  // summary -- used when dissolving a version block whose exercise is still active (the
  // server has already set end_ts as part of the delete).
  markExerciseFinishedSilently(id) {
    const ex = this.exercises.find((e) => e.id === id);
    if (!ex || ex.end_ts != null) return;
    ex.end_ts = Date.now();
    this.socket.emit(SOCKET_MESSAGE_TYPE.EXERCISE_FINISHED, {
      sessionNumber: this.sessionNumber,
      exerciseId: ex.id,
    });
    this.dispatchEvent(new CustomEvent("exerciseUpdated", { detail: { exercise: ex } }));
  }

  #handleStudentSubmitted(msg) {
    if (msg.sessionNumber !== this.sessionNumber) return;
    // Unknown exercise: most likely one we just deleted (a submission was already in flight).
    const ex = this.exercises.find((e) => e.id === msg.exerciseId);
    if (!ex) return;

    const idx = ex.ExerciseResponses.findIndex((r) => r.student_id === msg.student_id);
    if (idx >= 0) {
      ex.ExerciseResponses[idx].answer = msg.answer;
      if (msg.responseId != null) ex.ExerciseResponses[idx].id = msg.responseId;
    } else {
      ex.ExerciseResponses.push({
        id: msg.responseId,
        student_id: msg.student_id,
        student_identifier: msg.student_identifier,
        answer: msg.answer,
      });
    }
    const count = ex ? ex.ExerciseResponses.filter((r) => !r.isSimulated).length : 0;
    this.dispatchEvent(new CustomEvent("responseReceived", {
      detail: { exercise: ex, responseCount: count },
    }));
  }
}

// MARK: Student
export class StudentActivitiesManager extends EventTarget {
  constructor({ sessionNumber, userId, studentIdentifier, socket, exercises }) {
    super();
    this.sessionNumber = sessionNumber;
    this.userId = userId;
    this.studentIdentifier = studentIdentifier;
    this.socket = socket;
    this.exercises = exercises.map((ex) => ({ ...ex }));

    socket.on(SOCKET_MESSAGE_TYPE.EXERCISE_CREATED, (msg) => this.#handleExerciseCreated(msg));
    socket.on(SOCKET_MESSAGE_TYPE.EXERCISE_FINISHED, (msg) => this.#handleExerciseFinished(msg));
    socket.on(SOCKET_MESSAGE_TYPE.EXERCISE_DELETED, (msg) => this.#handleExerciseDeleted(msg));
  }

  getExercise(id) {
    return this.exercises.find((e) => e.id === id);
  }

  getExerciseForVersionBlock(versionBlockId) {
    return this.exercises.find((e) => e.VersionBlockId === versionBlockId) ?? null;
  }

  getExercises() {
    return this.exercises;
  }

  getActiveExercises() {
    return this.exercises.filter((e) => e.end_ts === null);
  }

  // Marks the CODE_VARIANT exercise linked to a dissolved Version Block so the UI can show its
  // anchor is gone -- mirrors the `deleted` flag the server sets on the VersionBlock itself.
  markVersionBlockDeleted(versionBlockId) {
    const ex = this.exercises.find((e) => e.VersionBlockId === versionBlockId);
    if (!ex) return;
    ex.VersionBlock = { ...ex.VersionBlock, deleted: true };
    this.dispatchEvent(new CustomEvent("exerciseUpdated", { detail: { exercise: ex } }));
  }

  // Marks a poll exercise whose anchored code has been entirely deleted -- mirrors
  // markVersionBlockDeleted, but driven locally by this client's own CodeMirror decoration
  // tracking (see pollMarkerRemovalListener) rather than a server push, since poll anchors have
  // no equivalent server event today.
  markPollAnchorDeleted(id) {
    const ex = this.exercises.find((e) => e.id === id);
    if (!ex || ex.code_anchor_from == null) return;
    ex.code_anchor_from = null;
    ex.code_anchor_to = null;
    this.dispatchEvent(new CustomEvent("exerciseUpdated", { detail: { exercise: ex } }));
  }

  async submitResponse({ exerciseId, answer }) {
    const res = await fetch("/exercise/response", {
      body: JSON.stringify({ exerciseId, student_id: this.userId, answer }),
      ...POST_JSON_REQUEST,
    }).then((r) => r.json());
    if (res.error) throw new Error(res.error);
    recordEvent(EVENT_TYPES.STUDENT_SUBMIT_EXERCISE, { exerciseId, answer });
    this.socket.emit(SOCKET_MESSAGE_TYPE.STUDENT_SUBMITTED, {
      sessionNumber: this.sessionNumber,
      exerciseId,
      student_id: this.userId,
      student_identifier: this.studentIdentifier,
      answer,
      responseId: res.responseId,
    });

    // Keep our own copy current, so the activities list shows "You: …" / "Submitted" right away.
    const ex = this.exercises.find((e) => e.id === exerciseId);
    if (!ex) return;
    ex.ExerciseResponses ??= [];
    const mine = ex.ExerciseResponses.find((r) => r.student_id === this.userId);
    if (mine) mine.answer = answer;
    else ex.ExerciseResponses.push({ id: res.responseId, student_id: this.userId, answer });
    this.dispatchEvent(new CustomEvent("exerciseUpdated", { detail: { exercise: ex } }));
  }

  // Fetches aggregate per-choice counts for a finished POLL_MCQ exercise -- students never
  // receive other students' raw responses, so this is the only way to get the breakdown shown
  // in StudentPollCompletePopover. Caches the result onto the local exercise object.
  async fetchMcqResults(exerciseId) {
    const res = await fetch("/exercise/mcq-results", {
      body: JSON.stringify({ exerciseId }),
      ...POST_JSON_REQUEST,
    }).then((r) => r.json());
    if (res.error) return null;
    const ex = this.exercises.find((e) => e.id === exerciseId);
    if (ex) ex.mcqResults = { counts: res.counts, total: res.total };
    return ex?.mcqResults ?? null;
  }

  #handleExerciseCreated(msg) {
    if (msg.sessionNumber !== this.sessionNumber) return;
    const ex = msg.exercise;
    let exercise;
    if (ex.type === "CODE_VARIANT") {
      exercise = {
        id: ex.id,
        type: ex.type,
        default_answer: ex.default_answer,
        VersionBlockId: ex.version_block_id,
        start_ts: ex.start_ts,
        end_ts: null,
        ExerciseResponses: [],
      };
    } else if (ex.type === "POLL" || ex.type === "POLL_MCQ") {
      exercise = {
        id: ex.id,
        type: ex.type,
        instructions: ex.instructions,
        instructor_code: ex.instructor_code ?? null,
        default_answer: ex.default_answer ?? null,
        code_anchor_from: ex.code_anchor_from ?? null,
        code_anchor_to: ex.code_anchor_to ?? null,
        DocumentId: ex.DocumentId ?? null,
        start_ts: ex.start_ts,
        end_ts: null,
        ExerciseResponses: [],
      };
    } else {
      return;
    }
    this.exercises.push(exercise);
    this.dispatchEvent(new CustomEvent("exerciseCreated", { detail: { exercise } }));
  }

  #handleExerciseFinished(msg) {
    if (msg.sessionNumber !== this.sessionNumber) return;
    const ex = this.exercises.find((e) => e.id === msg.exerciseId);
    if (!ex) return;
    ex.end_ts = Date.now();
    this.dispatchEvent(new CustomEvent("exerciseFinished", { detail: { exercise: ex } }));
  }

  #handleExerciseDeleted(msg) {
    if (msg.sessionNumber !== this.sessionNumber) return;
    const ex = this.exercises.find((e) => e.id === msg.exerciseId);
    if (!ex) return;
    this.exercises = this.exercises.filter((e) => e.id !== msg.exerciseId);
    this.dispatchEvent(new CustomEvent("exerciseDeleted", { detail: { exercise: ex } }));
  }
}
