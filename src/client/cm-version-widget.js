import { EVENT_TYPES, SOCKET_MESSAGE_TYPE } from "../shared-constants.js";
import { POST_JSON_REQUEST, PATCH_JSON_REQUEST, PUT_JSON_REQUEST, getUserID } from "./utils.js";
import { recordEvent } from "./shared-interactions.js";
import { INSTRUCTOR_AWARENESS, GlowTracker, makeInstructorBadge } from "./instructor-awareness-config.js";
import { ANSWER_KEY, getBlock, regionOf } from "./projection.js";
import { BlockToolbarWidget, projectionField } from "./cm-projection.js";

// MARK: Overview
// One controller per Version Block. The block's CODE is part of the file's single editor (see
// cm-projection.js); a controller draws the block's toolbar (variant tabs, buttons) above that
// region, decides how the region's lines look, and runs the block's exercise workflow. It asks its
// editor (`host`) to switch variants, add/remove them, and so on.
//
//   InstructorVersionBlock  the instructor's: add/rename/delete variants, ask students, dissolve.
//   StudentVersionBlock     a student's: follows the instructor's variant, "My Answer" + Submit.
//   ReadOnlyVersionBlock    frozen views (historical view, admin replay): switchable tabs only.

// Whether version blocks start minimized.
const START_MINIMIZED = false;

class VersionBlockBase {
  constructor({ id, variants, host }) {
    this.versionBlockId = id;
    // [{id, name, isOwnAnswer?}] in tab order. The code lives in the host's projection.
    this.variants = variants.map((v) => ({ id: v.id, name: v.name, isOwnAnswer: !!v.isOwnAnswer }));
    this.host = host;
    this.minimized = START_MINIMIZED;
    this.toolbarWidget = new BlockToolbarWidget(this);
    this.toolbarEl = null;
    this._flags = new Set(); // CSS classes on the toolbar and the region's lines
  }

  // MARK: -- state

  get selectedKey() {
    return getBlock(this.host.projection, this.versionBlockId)?.selected ?? null;
  }

  // The region's {from, to} in the given (or current) editor state; nulls if it's not there.
  getPosition(state = this.host.view?.state) {
    const r = regionOf(state.field(projectionField), this.versionBlockId);
    return r ? { from: r.from, to: r.to } : { from: null, to: null };
  }

  get lineClass() {
    return [...this._flags].join(" ");
  }

  _setFlag(name, on) {
    if (this._flags.has(name) === !!on) return;
    if (on) this._flags.add(name);
    else this._flags.delete(name);
    this.toolbarEl?.classList.toggle(name, !!on);
    this.host.refreshBlocks();
  }

  _setMinimized(minimized) {
    this.minimized = minimized;
    this._setFlag("minimized", minimized);
    this.rerender();
  }

  // MARK: -- DOM

  renderToolbar() {
    const el = document.createElement("div");
    el.className = "cm-vb-toolbar";
    for (const flag of this._flags) el.classList.add(flag);
    this.toolbarEl = el;
    this._fill(el);
    return el;
  }

  // Rebuilds the toolbar's contents in place (after any change to tabs or buttons).
  rerender() {
    if (!this.toolbarEl) return;
    this.toolbarEl.replaceChildren();
    this._fill(this.toolbarEl);
  }

  _fill(el) {
    const toolbar = document.createElement("div");
    toolbar.className = "cm-version-block-toolbar";
    const inner = document.createElement("div");
    inner.className = "cm-version-block-toolbar-inner";
    const left = document.createElement("div");
    left.className = "cm-version-block-left";
    const tabs = document.createElement("div");
    tabs.className = "cm-version-block-tabs";
    left.append(tabs);
    const right = document.createElement("div");
    right.className = "cm-version-block-right";
    inner.append(left, right);
    toolbar.append(inner);
    el.append(toolbar);
    this.tabsEl = tabs;
    this._fillTabs(tabs);
    this._fillRight(right);
    const minimizeBtn = this._button("cm-version-block-minimize", this.minimized ? "⤢" : "_", () => this._setMinimized(!this.minimized));
    minimizeBtn.title = this.minimized ? "Expand version block" : "Minimize version block";
    right.insertBefore(minimizeBtn, right.querySelector(".cm-version-block-close"));
  }

  _fillTabs(tabs) {
    for (const v of this.variants) tabs.append(this._makeTab(v));
  }

  _fillRight(/* right */) {}

  _makeTab(variant) {
    const tab = document.createElement("div");
    tab.className = "cm-version-block-tab";
    if (variant.id === this.selectedKey) tab.classList.add("selected");
    if (variant.isOwnAnswer) tab.classList.add("my-answer");
    tab.dataset.variantId = variant.id;
    const label = document.createElement("span");
    label.className = "cm-version-block-tab-label";
    label.textContent = variant.name;
    tab.append(label);
    tab.addEventListener("mousedown", (e) => {
      if (e.target.closest(".cm-version-block-tab-delete")) return;
      e.preventDefault();
      this._onTabClick(variant.id);
    });
    return tab;
  }

  _tabFor(key) {
    return this.tabsEl?.querySelector(`.cm-version-block-tab[data-variant-id="${CSS.escape(String(key))}"]`) ?? null;
  }

  _onTabClick(key) {
    this.selectVariant(key);
  }

  // Shows `key` (a variant id, or ANSWER_KEY). Returns false if there's no such variant.
  selectVariant(key) {
    if (!getBlock(this.host.projection, this.versionBlockId)?.variants.has(key)) return false;
    if (key !== this.selectedKey) {
      this.host.selectVariant(this.versionBlockId, key);
      this.rerender();
    }
    return true;
  }

  _button(cls, text, onClick) {
    const btn = document.createElement("button");
    btn.className = `cm-version-block-btn ${cls}`;
    btn.textContent = text;
    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      onClick(e);
    });
    return btn;
  }

  // Briefly pulses the block to draw the eye to it (e.g. a variant added from the sidebar).
  _flash() {
    this._setFlag("new-variant-flash", true);
    setTimeout(() => this._setFlag("new-variant-flash", false), 1200);
  }

  dispose() {}
}

// ============================================================
// MARK: Instructor
// ============================================================

export class InstructorVersionBlock extends VersionBlockBase {
  // onSelectionChange(): the selected variant changed (the instructor's page tells students which
  // variant it's showing -- see InstructorWorkspace._broadcastView).
  constructor({ id, variants, host, socket, sessionNumber, activitiesManager, onSelectionChange = null }) {
    super({ id, variants, host });
    this.socket = socket;
    this.sessionNumber = sessionNumber;
    this.activitiesManager = activitiesManager;
    this._onSelectionChange = onSelectionChange;
    this._locked = false;
    this._timerInterval = null;

    const onExercise = ({ detail: { exercise } }) => {
      if (exercise.VersionBlockId === this.versionBlockId) this._syncExercise();
    };
    const onResponse = ({ detail: { exercise } }) => {
      if (exercise.VersionBlockId === this.versionBlockId) this._updateResponseCount();
    };
    const onSummary = ({ detail: { exerciseId } }) => {
      const ex = this.activitiesManager.getExerciseForVersionBlock(this.versionBlockId);
      this._setFlag("code-summary-active", !!ex && ex.id === exerciseId);
    };
    this._listeners = [
      ["exerciseCreated", onExercise],
      ["exerciseFinished", onExercise],
      ["responseReceived", onResponse],
      ["codeSummaryDisplayed", onSummary],
    ];
    for (const [type, fn] of this._listeners) activitiesManager?.addEventListener(type, fn);
    this._syncExercise({ render: false });
  }

  // The id of the variant currently shown.
  get selectedVariantId() {
    return this.selectedKey;
  }

  // The selected (or, with useOriginal, the first) variant's code.
  variantCode(key = this.selectedKey) {
    return this.host.variantText(this.versionBlockId, key);
  }

  selectVariant(key) {
    const changed = key !== this.selectedKey;
    const ok = super.selectVariant(key);
    if (ok && changed) this._onSelectionChange?.();
    return ok;
  }

  _exercise() {
    return this.activitiesManager?.getExerciseForVersionBlock(this.versionBlockId) ?? null;
  }

  _syncExercise({ render = true } = {}) {
    const ex = this._exercise();
    this._setFlag("exercise-open", !!ex && !ex.end_ts);
    if (render) this.rerender();
  }

  // MARK: -- DOM

  _fillTabs(tabs) {
    super._fillTabs(tabs);
    if (this._locked) return;
    const add = this._button("cm-version-block-add", "+", () => this._createVariant());
    add.title = "Add variant";
    tabs.append(add);
  }

  _makeTab(variant) {
    const tab = super._makeTab(variant);
    if (this._locked) return tab;
    const label = tab.querySelector(".cm-version-block-tab-label");
    label.addEventListener("dblclick", (e) => {
      e.preventDefault();
      this._startRename(variant, label);
    });
    if (this.variants.length > 1) {
      const del = document.createElement("button");
      del.className = "cm-version-block-tab-delete";
      del.textContent = "×";
      del.title = "Delete variant";
      del.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (window.confirm("Are you sure you want to delete this?")) this._deleteVariant(variant.id);
      });
      tab.append(del);
    }
    return tab;
  }

  _fillRight(right) {
    if (this._locked) return;
    const exerciseEl = document.createElement("div");
    exerciseEl.style.fontSize = "10px"; // else it's too tall!
    right.append(exerciseEl);
    this._fillExercise(exerciseEl);

    const close = this._button("cm-version-block-close", "✕", async () => {
      if (window.confirm("Are you sure you want to dissolve this version block?")) await this.dissolve();
    });
    close.title = "Dissolve version block";
    right.append(close);
  }

  _fillExercise(container) {
    if (this._timerInterval) clearInterval(this._timerInterval);
    this._timerInterval = null;
    this._countEl = null;
    const ex = this._exercise();
    if (!ex) {
      container.append(this._button("cm-version-block-ask", "ask students", () => this._askStudents()));
    } else if (ex.end_ts) {
      container.append(this._button("cm-version-block-ask", "view responses", () => this.activitiesManager.showSummaryForExercise(ex.id)));
    } else {
      // Open: response count, a timer, and "finish exercise".
      this._countEl = document.createElement("span");
      this._countEl.className = "cm-version-block-response-count";
      const timerEl = document.createElement("span");
      timerEl.className = "cm-version-block-timer";
      const updateTimer = () => {
        const elapsed = Math.floor((Date.now() - new Date(ex.start_ts).getTime()) / 1000);
        const mins = Math.floor(elapsed / 60);
        const secs = elapsed % 60;
        timerEl.textContent = mins > 0 ? `${mins}:${secs.toString().padStart(2, "0")}` : `${secs}s`;
      };
      updateTimer();
      this._timerInterval = setInterval(updateTimer, 1000);
      container.append(this._countEl, timerEl, this._button("cm-version-block-ask", "finish exercise", () => this._finishExercise()));
      this._updateResponseCount();
    }
  }

  _updateResponseCount() {
    const ex = this._exercise();
    if (!this._countEl || !ex) return;
    const count = (ex.ExerciseResponses ?? []).filter((r) => !r.isSimulated).length;
    this._countEl.textContent = `${count} responses |`;
  }

  _startRename(variant, labelEl) {
    if (this._locked) return;
    const input = document.createElement("input");
    input.className = "cm-version-block-tab-rename";
    input.value = variant.name;
    input.style.width = Math.max(40, variant.name.length * 8) + "px";
    labelEl.replaceWith(input);
    input.focus();
    input.select();
    const commit = () => {
      const newName = input.value.trim() || variant.name;
      input.replaceWith(labelEl);
      labelEl.textContent = newName;
      if (newName !== variant.name) {
        variant.name = newName;
        this._renameVariantBackend(variant.id, newName);
      }
    };
    input.addEventListener("blur", commit);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        input.blur();
      }
      if (e.key === "Escape") {
        input.value = variant.name;
        input.blur();
      }
    });
  }

  // MARK: -- lifecycle

  // Freezes the block once the lecture has ended: no more adding/renaming/deleting/dissolving.
  lock() {
    this._locked = true;
    this.rerender();
  }

  // opts.useOriginalVariant: flatten to the earliest variant's code instead of the selected one's
  // (used when the instructor deletes the block's exercise).
  async dissolve(opts = {}) {
    if (this._locked) return;
    await this.host.dissolveVersionBlock(this.versionBlockId, opts);
  }

  dispose() {
    if (this._timerInterval) clearInterval(this._timerInterval);
    this._timerInterval = null;
    for (const [type, fn] of this._listeners) this.activitiesManager?.removeEventListener(type, fn);
  }

  // MARK: -- exercise

  async _askStudents() {
    await this.activitiesManager.createCodeVariantExercise({
      default_answer: this.variantCode(),
      instructor_code: this.host.codeWithVariantAsPlaceholder(this.versionBlockId),
      versionBlockId: this.versionBlockId,
    });
    // The button updates via the exerciseCreated listener.
  }

  async _finishExercise() {
    const ex = this._exercise();
    if (ex) await this.activitiesManager.finishExercise(ex.id);
  }

  // MARK: -- variants

  async _createVariant() {
    if (this._locked) return;
    try {
      const variant = await this._createVariantBackend();
      if (!variant) return;
      this._mountVariant(variant);
      recordEvent(EVENT_TYPES.INSTRUCTOR_CREATE_VARIANT, { variantId: variant.id, versionBlockId: this.versionBlockId, fromImport: false });
    } catch (err) {
      console.error("Failed to add variant:", err);
    }
  }

  // Creates a new variant pre-populated with `code` -- e.g. promoting a student's response into a
  // variant the instructor can walk through with the class.
  async addVariantFromCode(code, name) {
    try {
      const created = await this._createVariantBackend(name);
      if (!created) return;
      const res = await fetch(`/variant/${created.id}/code`, { body: JSON.stringify({ code, userId: getUserID() }), ...PUT_JSON_REQUEST });
      const { error } = await res.json();
      if (error) {
        console.error("Failed to seed new variant's code:", error);
        return;
      }
      this._mountVariant({ ...created, code, docVersion: created.docVersion + 1 });
      recordEvent(EVENT_TYPES.INSTRUCTOR_CREATE_VARIANT, { variantId: created.id, versionBlockId: this.versionBlockId, fromImport: true });
    } catch (err) {
      console.error("Failed to add variant from response:", err);
    }
  }

  async _createVariantBackend(name = `v${this.variants.length}`) {
    const res = await fetch("/variant", {
      body: JSON.stringify({ versionBlockId: this.versionBlockId, name, userId: getUserID() }),
      ...POST_JSON_REQUEST,
    });
    const { variantId, name: returnedName, docVersion, error } = await res.json();
    if (error) {
      console.error("Failed to add variant:", error);
      return null;
    }
    return { id: variantId, name: returnedName, code: "", docVersion };
  }

  // Announces the variant (before selecting it, so students know it by the time the selection
  // reaches them), adds it to the editor, and shows it.
  _mountVariant(variant) {
    this.socket.emit(SOCKET_MESSAGE_TYPE.VARIANT_ADDED, {
      sessionId: this.sessionNumber,
      versionBlockId: this.versionBlockId,
      variant: { id: variant.id, name: variant.name, code: variant.code, docVersion: variant.docVersion },
    });
    this.host.addVariant(this.versionBlockId, variant);
    this.variants.push({ id: variant.id, name: variant.name });
    this.selectVariant(variant.id);
    this.rerender();
    this._flash();
  }

  async _renameVariantBackend(variantId, name) {
    try {
      await fetch(`/variant/${variantId}`, { body: JSON.stringify({ name, userId: getUserID() }), ...PATCH_JSON_REQUEST });
      this.socket.emit(SOCKET_MESSAGE_TYPE.VARIANT_RENAMED, { sessionId: this.sessionNumber, versionBlockId: this.versionBlockId, variantId, name });
    } catch (err) {
      console.error("Failed to rename variant:", err);
    }
  }

  async _deleteVariant(variantId) {
    if (this._locked || this.variants.length <= 1) return;
    try {
      const res = await fetch(`/variant/${variantId}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: getUserID() }),
      });
      const { error } = await res.json();
      if (error) {
        console.error("Failed to delete variant:", error);
        return;
      }
    } catch (err) {
      console.error("Failed to delete variant:", err);
      return;
    }
    this.socket.emit(SOCKET_MESSAGE_TYPE.VARIANT_DELETED, { sessionId: this.sessionNumber, versionBlockId: this.versionBlockId, variantId });

    const index = this.variants.findIndex((v) => v.id === variantId);
    if (index < 0) return;
    const removed = this.variants[index];
    recordEvent(EVENT_TYPES.INSTRUCTOR_DESTROY_VARIANT, {
      variantId,
      versionBlockId: this.versionBlockId,
      name: removed.name,
      code: this.variantCode(variantId),
    });
    const wasSelected = this.selectedKey === variantId;
    const fallback = (this.variants[index - 1] ?? this.variants[index + 1]).id;
    this.variants.splice(index, 1);
    this.host.removeVariant(this.versionBlockId, variantId, fallback);
    this.rerender();
    if (wasSelected) this._onSelectionChange?.();
  }
}

// ============================================================
// MARK: Student
// ============================================================

export class StudentVersionBlock extends VersionBlockBase {
  // onUserSelect(): the student picked a different tab (a variant or "My Answer") themselves.
  // autoSelectAnswer(exercise): whether opening "My Answer" for `exercise` also switches to it.
  constructor({ id, variants, host, activitiesManager = null, reviewMode = false, onUserSelect = null, autoSelectAnswer = null }) {
    super({ id, variants, host });
    this._activitiesManager = activitiesManager;
    this._reviewMode = reviewMode;
    this._onUserSelect = onUserSelect;
    this._autoSelectAnswer = autoSelectAnswer ?? (() => true);
    this._instructorVariantId = null;
    this._glow = new GlowTracker();

    this._exerciseId = null;
    this._exerciseReadOnly = true;
    this._hasStarted = false;
    this._submittedAnswer = null; // last answer the server accepted (null = never submitted)
    this._submitStatus = null; // transient button label ("Submitting…", "Submitted!")

    const onCreated = ({ detail: { exercise } }) => {
      if (exercise.VersionBlockId === this.versionBlockId) this._activateExercise(exercise);
    };
    const onFinished = ({ detail: { exercise } }) => {
      if (exercise.VersionBlockId === this.versionBlockId) this._deactivateExercise();
    };
    this._listeners = [
      ["exerciseCreated", onCreated],
      ["exerciseFinished", onFinished],
    ];
    for (const [type, fn] of this._listeners) activitiesManager?.addEventListener(type, fn);
  }

  // Called once the host's editor exists: opens "My Answer" for an exercise already under way.
  init() {
    const ex = this._activitiesManager?.getExerciseForVersionBlock(this.versionBlockId);
    if (!ex) return;
    const hasResponse = ex.ExerciseResponses?.length > 0;
    if (this._reviewMode) {
      if (hasResponse) this._activateExercise(ex, { readOnly: true });
    } else if (!ex.end_ts) {
      this._activateExercise(ex);
    } else if (hasResponse) {
      this._activateExercise(ex, { readOnly: true });
    }
  }

  dispose() {
    for (const [type, fn] of this._listeners) this._activitiesManager?.removeEventListener(type, fn);
  }

  get _hasAnswer() {
    return !!getBlock(this.host.projection, this.versionBlockId)?.variants.has(ANSWER_KEY);
  }

  get _answerSelected() {
    return this.selectedKey === ANSWER_KEY;
  }

  // Whether the student may type in their answer right now (the host's edit filter asks).
  get answerEditable() {
    return this._hasAnswer && !this._exerciseReadOnly;
  }

  _answerText() {
    return this.host.variantText(this.versionBlockId, ANSWER_KEY);
  }

  // Whether the student is looking at this variant (not another one, or their own answer).
  isShowingVariant(variantId) {
    return this.selectedKey === variantId;
  }

  // Shows the given variant (leaving "My Answer" if needed) -- e.g. to mirror the instructor.
  selectVariantById(variantId) {
    return this.selectVariant(variantId);
  }

  _onTabClick(key) {
    const changed = key !== this.selectedKey;
    this.selectVariant(key);
    if (changed) this._onUserSelect?.();
  }

  selectVariant(key) {
    const ok = super.selectVariant(key);
    this._syncSubmitState();
    return ok;
  }

  // MARK: -- DOM

  _fillTabs(tabs) {
    super._fillTabs(tabs);
    if (this._hasAnswer) tabs.append(this._makeTab({ id: ANSWER_KEY, name: "My Answer", isOwnAnswer: true }));
    this._applyInstructorMark();
  }

  _fillRight(right) {
    const btn = this._button("cm-version-block-submit-answer", "Submit", () => this._submitAnswer());
    this._submitBtn = btn;
    right.append(btn);
    this._syncSubmitState();
  }

  // "Submit" only shows during an active exercise, while the student is looking at their answer.
  // It pulses while the answer has never been submitted or has changed since.
  _syncSubmitState() {
    const unsubmitted = this._hasAnswer && this._answerText() !== this._submittedAnswer;
    this._setFlag("answer-submitted", this._submittedAnswer != null && !unsubmitted);
    const btn = this._submitBtn;
    if (!btn) return;
    btn.hidden = !this._hasAnswer || this._exerciseReadOnly || !this._answerSelected;
    btn.disabled = !!this._submitStatus;
    btn.textContent = this._submitStatus ?? (this._submittedAnswer == null ? "Submit" : "Resubmit");
    btn.classList.toggle("needs-submit", !btn.hidden && !this._submitStatus && unsubmitted);
  }

  // The student typed in their answer (the host calls this).
  onAnswerEdited() {
    if (!this._hasStarted && this._exerciseId != null) {
      this._hasStarted = true;
      recordEvent(EVENT_TYPES.STUDENT_START_EXERCISE, { exerciseId: this._exerciseId });
    }
    this._syncSubmitState();
  }

  // Puts the cursor at the end of the student's answer.
  focusAnswer() {
    if (!this._answerSelected || this._exerciseReadOnly) return;
    const { to } = this.getPosition();
    if (to == null) return;
    const view = this.host.view;
    view.dispatch({ selection: { anchor: to } });
    view.focus();
  }

  // MARK: -- instructor awareness

  // Marks the instructor's selected variant's tab (null: no mark) -- see markInstructorVariant.
  setInstructorVariant(variantId) {
    this._instructorVariantId = variantId;
    this._applyInstructorMark();
  }

  _applyInstructorMark() {
    if (!this.tabsEl) return;
    for (const tab of this.tabsEl.querySelectorAll(".cm-version-block-tab")) {
      tab.classList.remove("instructor-here");
      tab.querySelector(".instructor-badge")?.remove();
    }
    const id = this._instructorVariantId;
    const mode = INSTRUCTOR_AWARENESS.markInstructorVariant;
    if (id == null || mode === "never") return;
    if (mode === "other-variant" && this.isShowingVariant(id)) return;
    const tab = this._tabFor(id);
    if (!tab) return;
    tab.classList.add("instructor-here");
    tab.append(makeInstructorBadge());
  }

  // The instructor just typed in this variant: glow its tab (see flashVariantOnEdit).
  pulseVariant(variantId) {
    const mode = INSTRUCTOR_AWARENESS.flashVariantOnEdit;
    if (mode === "never" || (mode === "other-variant" && this.isShowingVariant(variantId))) return;
    this._glow.pulse(variantId, () => this._tabFor(variantId));
  }

  // MARK: -- exercise

  _activateExercise(exercise, { readOnly = false } = {}) {
    if (this._hasAnswer) return; // guard against double activation
    this._exerciseId = exercise.id;
    this._exerciseReadOnly = readOnly;
    const priorAnswer = exercise.ExerciseResponses?.[0]?.answer;
    this._submittedAnswer = priorAnswer ?? null;
    this.host.addAnswer(this.versionBlockId, priorAnswer ?? exercise.default_answer ?? "");
    this._setFlag("exercise-open", !readOnly);
    // Review pages always open on the student's answer; live, the page decides (e.g. not while
    // presenting the instructor's view to the class).
    if (this._reviewMode || this._autoSelectAnswer(exercise)) this.selectVariant(ANSWER_KEY);
    this.rerender();
  }

  _deactivateExercise() {
    if (this._exerciseId != null && this._hasAnswer) {
      recordEvent(EVENT_TYPES.STUDENT_END_EXERCISE, { exerciseId: this._exerciseId, answer: this._answerText() });
    }
    this._exerciseReadOnly = true;
    this._setFlag("exercise-open", false);
    this.rerender();
  }

  async _submitAnswer() {
    if (!this._activitiesManager || !this._exerciseId) return;
    const answer = this._answerText();
    this._submitStatus = "Submitting…";
    this._syncSubmitState();
    try {
      await this._activitiesManager.submitResponse({ exerciseId: this._exerciseId, answer });
      this._submittedAnswer = answer;
      this._submitStatus = "Submitted!";
      this._syncSubmitState();
      setTimeout(() => {
        this._submitStatus = null;
        this._syncSubmitState();
      }, 1500);
    } catch (err) {
      console.error("Failed to submit answer:", err);
      this._submitStatus = null;
      this._syncSubmitState();
    }
  }

  // MARK: -- instructor's variant changes (socket messages, via the host)

  addVariantMeta(v) {
    if (this.variants.some((existing) => existing.id === v.id)) return;
    this.variants.push({ id: v.id, name: v.name });
    this.rerender();
  }

  renameVariant(variantId, name) {
    const variant = this.variants.find((v) => v.id === variantId);
    if (!variant) return;
    variant.name = name;
    this.rerender();
  }

  // The fallback to show if `variantId` is showing: its left neighbour (else the next one).
  fallbackFor(variantId) {
    const index = this.variants.findIndex((v) => v.id === variantId);
    if (index < 0) return null;
    return (this.variants[index - 1] ?? this.variants[index + 1])?.id ?? null;
  }

  removeVariantMeta(variantId) {
    this.variants = this.variants.filter((v) => v.id !== variantId);
    if (this._instructorVariantId === variantId) this._instructorVariantId = null;
    this.rerender();
  }
}

// ============================================================
// MARK: Read-only
// ============================================================

// Frozen snapshot (historical view, admin replay): tabs switch the shown variant, nothing else.
export class ReadOnlyVersionBlock extends VersionBlockBase {
  constructor(opts) {
    super(opts);
    this._setFlag("read-only", true);
  }
}
