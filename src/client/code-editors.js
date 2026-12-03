import { EditorView } from "codemirror";
import { EditorState, Text, ChangeSet, Compartment } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { indentWithTab } from "@codemirror/commands";
import { basicExtensions, capLength, followInstructorExtensions, setInstructorSelection } from "./cm-extensions.js";
import { exerciseDiffGutter, setExerciseBaseCode, reviewEditorExtensions } from "./cm-diff-extensions.js";
import { versionWidgetTooltipExtensions } from "./cm-tooltip.js";
import {
  DRAFT_POLL_ID,
  addPollMarkerEffect,
  removePollMarkerEffect,
  getPollMarkerPosition,
  pollMarkerExtensions,
  setPollPanelOpen,
  clearPollPanelOpen,
  setPollHover,
  clearPollHover,
} from "./cm-poll-marker.js";
import { showPollPopoverEffect, hidePollPopoverEffect, pollPopoverExtensions } from "./cm-poll-popover.js";
import {
  ANSWER_KEY,
  addBlock,
  addVariant,
  applyFileChanges,
  applyVariantChanges,
  checkInvariants,
  compose,
  composeWithPlaceholder,
  composedToSource,
  createBlock,
  dissolveBlock,
  filePosToComposed,
  getBlock,
  makeProjection,
  regions,
  removeBlock,
  removeVariant,
  selectVariant,
  sourceToComposed,
} from "./projection.js";
import {
  checkProjection,
  localEditOf,
  projectionExtensions,
  projectionField,
  projectionSpec,
  refreshBlocks,
  resetHistory,
} from "./cm-projection.js";
import { InstructorVersionBlock, ReadOnlyVersionBlock, StudentVersionBlock } from "./cm-version-widget.js";
import { GET_JSON_REQUEST, POST_JSON_REQUEST, getUserID } from "./utils.js";
import { SOCKET_MESSAGE_TYPE } from "../shared-constants.js";
import { scrollIntoViewAccurate } from "./cm-scroll.js";

const DEV = !!import.meta.env?.DEV;

// MARK: Composed editor (shared)
// One CodeMirror editor per file. Its doc is "composed": the file text with each Version Block's
// placeholder line filled by the variant this client shows (see projection.js / cm-projection.js).
// Each block's toolbar and exercise workflow lives in a controller (cm-version-widget.js).
//
// versionBlocks: [{id, from, variants: [{id, name, code, docVersion}]}] -- `from` is the block's
// anchor in FILE coordinates (as the server reports it).
class ComposedCodeEditor {
  _init({ node, doc, versionBlocks, extensions, makeBlock, allowLocalEdit = null, selectInitial = (b) => b.variants[0].id }) {
    this.blocks = new Map(); // block id -> controller
    this.variantVersions = new Map(); // variant id -> doc version
    const file = Text.of(doc);
    let projection = makeProjection(file);
    for (const b of versionBlocks) {
      if (!b.variants?.length) continue;
      const candidate = makeProjection(file, [
        ...projection.blocks,
        { id: b.id, anchor: b.from, variants: b.variants.map((v) => [v.id, v.code ?? ""]), selected: selectInitial(b) },
      ]);
      const broken = checkInvariants(candidate);
      if (broken) {
        console.error(`Skipping version block #${b.id}: ${broken}`);
        continue;
      }
      projection = candidate;
      for (const v of b.variants) this.variantVersions.set(v.id, v.docVersion ?? 0);
      this.blocks.set(b.id, makeBlock(b));
    }
    const state = EditorState.create({
      doc: compose(projection),
      extensions: [
        ...extensions,
        projectionExtensions({ projection, getBlockView: (id) => this.blocks.get(id) ?? null, allowLocalEdit }),
      ],
    });
    this._initialState = state; // block toolbars render (and read it) while the view is being built
    this.view = new EditorView({ state, parent: node });
    this._initialState = null;
  }

  get projection() {
    return (this.view?.state ?? this._initialState).field(projectionField);
  }

  // Re-render the blocks' decorations. Deferred (and coalesced): controllers call this from inside
  // CodeMirror update listeners, where dispatching isn't allowed.
  refreshBlocks() {
    if (!this.view || this._refreshQueued) return;
    this._refreshQueued = true;
    queueMicrotask(() => {
      this._refreshQueued = false;
      if (this._destroyed) return;
      this.view.dispatch({ effects: refreshBlocks.of(null) });
      this._afterRefresh?.();
    });
  }

  // Dispatches a structural/remote change ({projection, changes}).
  _apply(result, origin = "local") {
    const spec = projectionSpec(result, origin);
    if (!spec.changes || spec.changes.empty) delete spec.changes;
    this.view.dispatch(spec);
    this._tripwire();
  }

  // Cheap check after every change that the editor's text still matches its documents (full check in
  // dev builds). Subclasses decide what to do about a mismatch.
  _tripwire() {
    const problem = checkProjection(this.view.state, { full: DEV });
    if (problem) this._onProjectionBroken(problem);
  }

  _onProjectionBroken(problem) {
    console.error(`File #${this.fileId}: editor out of step with its documents (${problem})`);
  }

  // Shows variant `key` of block `id` (a local choice: nothing is sent).
  selectVariant(id, key) {
    this._apply(selectVariant(this.projection, id, key));
    resetHistory(this.view); // undoing an edit made in another variant must not replay into this one
  }

  variantText(id, key) {
    return getBlock(this.projection, id)?.variants.get(key)?.toString() ?? "";
  }

  getVersionBlock(id) {
    return this.blocks.get(id) ?? null;
  }

  allVersionBlocks() {
    return [...this.blocks.values()];
  }

  // Scrolls a version block into view -- e.g. when it's selected from the activities sidebar.
  scrollToVersionBlock(versionBlockId, opts) {
    const block = this.blocks.get(versionBlockId);
    if (!block) return;
    scrollIntoViewAccurate(this.view, () => block.getPosition(this.view.state).from, opts);
  }

  // The code as shown: version blocks resolved to the selected variant (or the student's answer).
  currentCode() {
    return this.view.state.doc.toString();
  }

  // MARK: Polls
  // Poll anchors are stored in FILE coordinates; markers live in composed ones.

  _maybeAddPollMarker(ex) {
    if (ex.type !== "POLL" && ex.type !== "POLL_MCQ") return;
    if (ex.DocumentId != null && ex.DocumentId !== this.fileId) return; // anchored in another file
    if (ex.code_anchor_from == null || ex.code_anchor_to == null) return;
    if (ex.code_anchor_to <= ex.code_anchor_from) return;
    // Already marked (e.g. the poll just finished): keep its live range, only update its state.
    let { from, to } = getPollMarkerPosition(this.view.state, ex.id);
    if (from == null) {
      const p = this.projection;
      from = filePosToComposed(p, ex.code_anchor_from);
      to = filePosToComposed(p, ex.code_anchor_to);
      if (to > this.view.state.doc.length || to <= from) return;
    }
    this.view.dispatch({ effects: addPollMarkerEffect.of({ id: ex.id, from, to, isDraft: false, isOpen: ex.end_ts == null }) });
  }

  // Drops a (deleted) poll's marker. A no-op if this editor never had one for it.
  _removePollMarker(id) {
    this.view.dispatch({ effects: removePollMarkerEffect.of({ id }) });
  }

  // Toggles the "lightly highlighted" state for the poll whose sidebar view is currently open.
  setPollHighlightOpen(id) {
    this.view.dispatch({ effects: id != null ? setPollPanelOpen.of(id) : clearPollPanelOpen.of(null) });
  }

  // Live position of a poll's marker (null if it has none, e.g. its code was deleted).
  getPollAnchorPosition(id) {
    return getPollMarkerPosition(this.view.state, id).from;
  }

  // Live [from, to) span of a poll's marker -- used to fit the active-poll popover beside it.
  getPollAnchorRange(id) {
    const { from, to } = getPollMarkerPosition(this.view.state, id);
    return from == null ? null : { from, to };
  }

  scrollToPollMarker(id) {
    scrollIntoViewAccurate(this.view, () => getPollMarkerPosition(this.view.state, id).from);
  }

  // Mounts a popover panel as a decoration anchored at doc position `at`, keyed by `key` (see
  // cm-poll-popover.js).
  showPollPopover({ key, at, getRange, mount, unmount }) {
    this.view.dispatch({ effects: showPollPopoverEffect.of({ key, at, getRange, mount, unmount }) });
  }

  hidePollPopover(key) {
    this.view.dispatch({ effects: hidePollPopoverEffect.of({ key }) });
  }

  destroy() {
    this._destroyed = true;
    for (const block of this.blocks.values()) block.dispose();
    this.blocks.clear();
    this.view.destroy();
  }
}

// MARK: Student Editor
// Read-only view of an instructor file that follows their edits. The only thing a student can type
// in is their own answer to an open code exercise ("My Answer", a region of this same editor).
export class StudentCodeEditor extends ComposedCodeEditor {
  // readOnlyVersionBlocks: show every block as a plain switchable snapshot (the admin replay).
  constructor({
    node,
    doc,
    docVersion,
    fileId,
    fileName = null,
    socket = null,
    sessionId,
    extraExtensions = [],
    versionBlocks,
    activitiesManager = null,
    onOpenPollMarker,
    reviewMode = false,
    readOnlyVersionBlocks = false,
    versionBlockOptions = {},
  }) {
    super();
    this.docVersion = docVersion;
    this.fileId = fileId;
    this.fileName = fileName;
    this.sessionId = sessionId;
    this.activitiesManager = activitiesManager;
    this.active = true;
    this._resyncing = null;
    this._buffered = [];
    this._editable = new Compartment();

    const makeBlock = (b) =>
      readOnlyVersionBlocks
        ? new ReadOnlyVersionBlock({ id: b.id, variants: b.variants, host: this })
        : new StudentVersionBlock({ id: b.id, variants: b.variants, host: this, activitiesManager, reviewMode, ...versionBlockOptions });
    this._makeBlock = makeBlock;

    this._init({
      node,
      doc,
      versionBlocks,
      makeBlock,
      allowLocalEdit: (split) => this._allowLocalEdit(split),
      extensions: [
        ...basicExtensions,
        keymap.of([indentWithTab]),
        ...followInstructorExtensions,
        this._editable.of(this._editableExtensions(false)),
        capLength,
        ...pollMarkerExtensions(onOpenPollMarker, (id) => this.activitiesManager?.markPollAnchorDeleted(id)),
        ...pollPopoverExtensions(),
        EditorView.updateListener.of((u) => this._onUpdate(u)),
        ...extraExtensions,
      ],
    });
    for (const block of this.blocks.values()) block.init?.();
    this._afterRefresh = () => this._syncEditable();

    this._managerListeners = [];
    if (activitiesManager) {
      activitiesManager.getExercises().forEach((ex) => this._maybeAddPollMarker(ex));
      const onExercise = ({ detail: { exercise } }) => this._maybeAddPollMarker(exercise);
      const onDeleted = ({ detail: { exercise } }) => this._removePollMarker(exercise.id);
      for (const [type, fn] of [
        ["exerciseCreated", onExercise],
        ["exerciseFinished", onExercise],
        ["exerciseDeleted", onDeleted],
      ]) {
        activitiesManager.addEventListener(type, fn);
        this._managerListeners.push([type, fn]);
      }
    }

    this._socket = null;
    this._socketHandlers = [];
    if (socket) this.attachSocket(socket);
  }

  static SOCKET_MESSAGE_TYPES = [
    SOCKET_MESSAGE_TYPE.INSTRUCTOR_EDIT,
    SOCKET_MESSAGE_TYPE.INSTRUCTOR_CURSOR,
    SOCKET_MESSAGE_TYPE.VERSION_BLOCK_CREATED,
    SOCKET_MESSAGE_TYPE.VARIANT_ADDED,
    SOCKET_MESSAGE_TYPE.VARIANT_RENAMED,
    SOCKET_MESSAGE_TYPE.VARIANT_DELETED,
    SOCKET_MESSAGE_TYPE.VERSION_BLOCK_DELETED,
    SOCKET_MESSAGE_TYPE.VARIANT_EDIT,
    SOCKET_MESSAGE_TYPE.VARIANT_CURSOR,
  ];

  // Subscribes this editor directly to every instructor message it handles. Only for single-file
  // pages; multi-file pages route messages themselves (see workspace.js).
  attachSocket(socket) {
    this._socket = socket;
    for (const type of StudentCodeEditor.SOCKET_MESSAGE_TYPES) {
      const handler = (msg) => this.handleSocketMessage(type, msg);
      socket.on(type, handler);
      this._socketHandlers.push([type, handler]);
    }
  }

  destroy() {
    this.active = false;
    for (const [type, handler] of this._socketHandlers) this._socket?.off(type, handler);
    this._socketHandlers = [];
    for (const [type, handler] of this._managerListeners) this.activitiesManager?.removeEventListener(type, handler);
    this._managerListeners = [];
    super.destroy();
  }

  getDocVersion() {
    return this.docVersion;
  }

  stopFollowing() {
    this.active = false;
  }

  // MARK: -- the student's answer

  _editableExtensions(editable) {
    return [EditorView.editable.of(editable), EditorState.readOnly.of(!editable)];
  }

  // Only typing inside an answer that's open for editing.
  _allowLocalEdit(split) {
    return (
      split.file == null &&
      split.variants.length > 0 &&
      split.variants.every((v) => v.key === ANSWER_KEY && this.blocks.get(v.id)?.answerEditable)
    );
  }

  // The editor accepts input only while some answer is open for editing.
  _syncEditable() {
    const editable = this.allVersionBlocks().some((b) => b.answerEditable);
    if (editable === this._isEditable) return;
    this._isEditable = editable;
    this.view.dispatch({ effects: this._editable.reconfigure(this._editableExtensions(editable)) });
  }

  // Adds the student's answer to block `id` (not shown until selected).
  addAnswer(id, text) {
    this._apply({ projection: addVariant(this.projection, id, ANSWER_KEY, text), changes: null });
    this.refreshBlocks();
  }

  _onUpdate(u) {
    for (const tr of u.transactions) {
      const edit = localEditOf(tr);
      if (edit) for (const v of edit.variants) this.blocks.get(v.id)?.onAnswerEdited?.();
    }
    if (u.docChanged) this._tripwire();
  }

  // MARK: -- instructor messages

  // Applies one instructor socket message. Messages for another file, or naming a version block
  // this editor doesn't hold, are ignored. While re-syncing, messages wait and are replayed after.
  handleSocketMessage(type, msg) {
    if (!this.active) return;
    if (this._resyncing) {
      this._buffered.push([type, msg]);
      return;
    }
    switch (type) {
      case SOCKET_MESSAGE_TYPE.INSTRUCTOR_EDIT:
        if (msg.fileId !== this.fileId) return;
        if (!this._expectFileVersion(msg.id)) return;
        this.docVersion++;
        return this._applyRemote(() => applyFileChanges(this.projection, ChangeSet.fromJSON(msg.changes)));
      case SOCKET_MESSAGE_TYPE.VARIANT_EDIT: {
        if (!getBlock(this.projection, msg.versionBlockId)?.variants.has(msg.variantId)) return;
        const expected = this.variantVersions.get(msg.variantId) ?? 0;
        if (msg.id < expected) return;
        if (msg.id > expected) return this.resync();
        this.variantVersions.set(msg.variantId, expected + 1);
        return this._applyRemote(() =>
          applyVariantChanges(this.projection, msg.versionBlockId, msg.variantId, ChangeSet.fromJSON(msg.changes)),
        );
      }
      case SOCKET_MESSAGE_TYPE.INSTRUCTOR_CURSOR:
        if (msg.fileId != null && msg.fileId !== this.fileId) return;
        return this._showInstructorCursor(msg.anchor < 0 ? null : { kind: "file" }, msg);
      case SOCKET_MESSAGE_TYPE.VARIANT_CURSOR:
        if (!this.blocks.has(msg.versionBlockId)) return;
        return this._showInstructorCursor({ kind: "block", id: msg.versionBlockId, key: msg.variantId }, msg);
      case SOCKET_MESSAGE_TYPE.VERSION_BLOCK_CREATED:
        if (msg.fileId != null && msg.fileId !== this.fileId) return;
        return this._onBlockCreated(msg);
      case SOCKET_MESSAGE_TYPE.VERSION_BLOCK_DELETED:
        if (!this.blocks.has(msg.versionBlockId)) return;
        return this._onBlockDeleted(msg);
      case SOCKET_MESSAGE_TYPE.VARIANT_ADDED: {
        const { versionBlockId, variant } = msg;
        const block = this.blocks.get(versionBlockId);
        if (!block || getBlock(this.projection, versionBlockId).variants.has(variant.id)) return;
        this.variantVersions.set(variant.id, variant.docVersion ?? 0);
        this._apply({ projection: addVariant(this.projection, versionBlockId, variant.id, variant.code ?? ""), changes: null }, "instructor");
        return block.addVariantMeta?.(variant);
      }
      case SOCKET_MESSAGE_TYPE.VARIANT_RENAMED:
        return this.blocks.get(msg.versionBlockId)?.renameVariant?.(msg.variantId, msg.name);
      case SOCKET_MESSAGE_TYPE.VARIANT_DELETED: {
        const block = this.blocks.get(msg.versionBlockId);
        if (!block) return;
        const fallback = block.fallbackFor?.(msg.variantId) ?? null;
        this._apply(removeVariant(this.projection, msg.versionBlockId, msg.variantId, fallback), "instructor");
        return block.removeVariantMeta?.(msg.variantId);
      }
    }
  }

  // True if a file change with version `id` applies now; otherwise skips it (old) or re-syncs (gap).
  _expectFileVersion(id) {
    if (id === this.docVersion) return true;
    if (id > this.docVersion) {
      console.log(`Got change #${id} but on version ${this.docVersion}; re-syncing`);
      this.resync();
    }
    return false;
  }

  _applyRemote(compute) {
    try {
      this._apply(compute(), "instructor");
    } catch (err) {
      console.error(`File #${this.fileId}: couldn't apply an instructor change; re-syncing.`, err);
      this.resync();
    }
  }

  _showInstructorCursor(loc, { anchor, head }) {
    let a = -1;
    let h = -1;
    if (loc) {
      const p = this.projection;
      const at = (pos) => (loc.kind === "file" ? filePosToComposed(p, pos) : sourceToComposed(p, { ...loc, pos }));
      a = at(anchor) ?? -1;
      h = at(head) ?? -1;
      if (a < 0 || h < 0 || a > this.view.state.doc.length || h > this.view.state.doc.length) a = h = -1;
    }
    this.view.dispatch({ effects: setInstructorSelection.of({ anchor: a, head: h }) });
  }

  // msg: {versionBlockId, from, variants, edit?: {id, changes}} -- `edit` carves the placeholder
  // line into the file; `from` is the anchor after it.
  _onBlockCreated({ versionBlockId, from, variants, edit }) {
    if (this.blocks.has(versionBlockId) || !variants?.length) return;
    if (edit && !this._expectFileVersion(edit.id)) return;
    this._applyRemote(() => {
      let projection = this.projection;
      let changes = ChangeSet.empty(this.view.state.doc.length);
      if (edit) {
        ({ projection, changes } = applyFileChanges(projection, ChangeSet.fromJSON(edit.changes)));
        this.docVersion++;
      }
      const added = addBlock(projection, {
        id: versionBlockId,
        anchor: from,
        variants: variants.map((v) => [v.id, v.code ?? ""]),
        selected: variants[0].id,
      });
      for (const v of variants) this.variantVersions.set(v.id, v.docVersion ?? 0);
      this.blocks.set(versionBlockId, this._makeBlock({ id: versionBlockId, variants }));
      return { projection: added.projection, changes: changes.compose(added.changes) };
    });
    this.blocks.get(versionBlockId)?.init?.();
  }

  // msg: {versionBlockId, edit?: {id, changes}} -- `edit` puts the block's code into the file.
  _onBlockDeleted({ versionBlockId, edit }) {
    if (edit && !this._expectFileVersion(edit.id)) return;
    const block = this.blocks.get(versionBlockId);
    this._applyRemote(() => {
      const removed = removeBlock(this.projection, versionBlockId);
      if (!edit) return removed;
      this.docVersion++;
      const flattened = applyFileChanges(removed.projection, ChangeSet.fromJSON(edit.changes));
      return { projection: flattened.projection, changes: removed.changes.compose(flattened.changes) };
    });
    block.dispose();
    this.blocks.delete(versionBlockId);
    this.refreshBlocks();
    this.activitiesManager?.markVersionBlockDeleted(versionBlockId);
  }

  _onProjectionBroken(problem) {
    super._onProjectionBroken(problem);
    this.resync();
  }

  // MARK: -- catching up

  // Re-syncs with the server's latest copy of this file and its blocks' variants, keeping this
  // student's variant choices and answers. Messages that arrive meanwhile are replayed after (those
  // already reflected in the fetched copy are skipped by their versions).
  resync() {
    if (this._resyncing || !this.active) return this._resyncing;
    this._resyncing = (async () => {
      try {
        const res = await fetch(`/doc/${this.fileId}`, GET_JSON_REQUEST).then((r) => r.json());
        if (res.error || res.docVersion == null) throw new Error(res.error ?? "no doc");
        this._adoptSnapshot(res);
      } catch (err) {
        console.warn("Failed to re-sync:", err);
        alert("Error: Failed to sync with instructor. Please reload the page to sync.");
        this.active = false;
      }
    })();
    return this._resyncing.finally(() => {
      this._resyncing = null;
      const buffered = this._buffered;
      this._buffered = [];
      for (const [type, msg] of buffered) this.handleSocketMessage(type, msg);
    });
  }

  _adoptSnapshot({ doc, docVersion, versionBlocks = [] }) {
    const old = this.projection;
    const specs = [];
    for (const b of versionBlocks) {
      if (!b.variants?.length) continue;
      const prev = getBlock(old, b.id);
      const variants = b.variants.map((v) => [v.id, v.code ?? ""]);
      if (prev?.variants.has(ANSWER_KEY)) variants.push([ANSWER_KEY, prev.variants.get(ANSWER_KEY)]);
      const keys = new Set(variants.map(([k]) => k));
      specs.push({ id: b.id, anchor: b.from, variants, selected: prev && keys.has(prev.selected) ? prev.selected : b.variants[0].id });
      for (const v of b.variants) this.variantVersions.set(v.id, v.docVersion ?? 0);
    }
    const projection = makeProjection(Text.of(doc), specs);
    const broken = checkInvariants(projection);
    if (broken) throw new Error(`server snapshot breaks an invariant: ${broken}`);

    // Replace only the part of the text that differs, so markers outside it stay put.
    const current = this.view.state.doc.toString();
    const latest = compose(projection).toString();
    let start = 0;
    const maxPrefix = Math.min(current.length, latest.length);
    while (start < maxPrefix && current.charCodeAt(start) === latest.charCodeAt(start)) start++;
    let endCur = current.length;
    let endNew = latest.length;
    while (endCur > start && endNew > start && current.charCodeAt(endCur - 1) === latest.charCodeAt(endNew - 1)) {
      endCur--;
      endNew--;
    }
    const changes = ChangeSet.of(current === latest ? [] : [{ from: start, to: endCur, insert: latest.slice(start, endNew) }], current.length);

    // Blocks that appeared or disappeared meanwhile.
    const ids = new Set(specs.map((s) => s.id));
    for (const [id, block] of this.blocks) {
      if (ids.has(id)) continue;
      block.dispose();
      this.blocks.delete(id);
      this.activitiesManager?.markVersionBlockDeleted(id);
    }
    const added = versionBlocks.filter((b) => ids.has(b.id) && !this.blocks.has(b.id));
    for (const b of added) this.blocks.set(b.id, this._makeBlock(b));

    this.view.dispatch({ effects: setInstructorSelection.of({ anchor: -1, head: -1 }) });
    this._apply({ projection, changes }, "instructor");
    for (const b of added) this.blocks.get(b.id)?.init?.();
    for (const block of this.blocks.values()) block.rerender();
    console.log(`Re-synced file #${this.fileId} from version ${this.docVersion} to ${docVersion}`);
    this.docVersion = docVersion;
  }
}

// MARK: Instructor Editor
export class InstructorCodeEditor extends ComposedCodeEditor {
  constructor({
    node,
    socket,
    doc,
    startVersion,
    persistedVersion = startVersion,
    fileId,
    sessionNumber,
    versionBlocks,
    activitiesManager,
    onCreatePollRequested,
    onOpenPollMarker,
    fileName = null,
    onVariantSelectionChange = null,
    onOutOfStep = null,
  }) {
    super();
    this.docVersion = startVersion;
    // Called if this editor's text and its documents ever disagree (a bug): it stops sending.
    this.onOutOfStep = onOutOfStep;
    // Called when any of this file's version blocks switches variants.
    this.onVariantSelectionChange = onVariantSelectionChange;
    this.fileId = fileId;
    this.fileName = fileName;
    // Every change before this version has been durably written by the server.
    this.persistedVersion = persistedVersion;
    this.socket = socket;
    this.sessionNumber = sessionNumber;
    this.activitiesManager = activitiesManager;
    this.onCreatePollRequested = onCreatePollRequested;
    this.active = true;
    this._editable = new Compartment();
    this._trackedRanges = new Set();

    this._init({
      node,
      doc,
      versionBlocks,
      makeBlock: (b) => this._makeBlock(b.id, b.variants),
      extensions: [
        ...basicExtensions,
        keymap.of([indentWithTab]),
        this._editable.of([]),
        EditorView.updateListener.of((u) => this._onUpdate(u)),
        capLength,
        ...versionWidgetTooltipExtensions(this.createNewVersionBlock.bind(this), this.requestCreatePoll.bind(this)),
        ...pollMarkerExtensions(onOpenPollMarker, (id) => this.activitiesManager?.markPollAnchorDeleted(id)),
        ...pollPopoverExtensions(),
      ],
    });

    this._onPersisted = ({ docId, version }) => {
      if (docId === this.fileId) this.persistedVersion = Math.max(this.persistedVersion, version);
    };
    socket.on(SOCKET_MESSAGE_TYPE.DOC_PERSISTED, this._onPersisted);

    // Reconstruct any existing poll markers (persisted, position already resolved server-side).
    for (const ex of activitiesManager.getExercises()) this._maybeAddPollMarker(ex);
    // Refresh the marker (e.g. drop the "live" flash) once a poll is finished.
    this._onExerciseFinished = ({ detail: { exercise } }) => this._maybeAddPollMarker(exercise);
    activitiesManager.addEventListener("exerciseFinished", this._onExerciseFinished);
    this._onExerciseDeleted = ({ detail: { exercise } }) => this._removePollMarker(exercise.id);
    activitiesManager.addEventListener("exerciseDeleted", this._onExerciseDeleted);
  }

  _makeBlock(id, variants) {
    return new InstructorVersionBlock({
      id,
      variants,
      host: this,
      socket: this.socket,
      sessionNumber: this.sessionNumber,
      activitiesManager: this.activitiesManager,
      onSelectionChange: () => this.onVariantSelectionChange?.(),
    });
  }

  // Tears the editor down for good (e.g. its file was deleted). Stops broadcasting first.
  destroy() {
    this.active = false;
    this.socket.off(SOCKET_MESSAGE_TYPE.DOC_PERSISTED, this._onPersisted);
    this.activitiesManager?.removeEventListener("exerciseFinished", this._onExerciseFinished);
    this.activitiesManager?.removeEventListener("exerciseDeleted", this._onExerciseDeleted);
    super.destroy();
  }

  getDocVersion() {
    return this.docVersion;
  }

  // MARK: -- broadcasting

  _onUpdate(u) {
    if (u.docChanged) {
      for (const range of this._trackedRanges) {
        range.from = u.changes.mapPos(range.from, 1);
        range.to = u.changes.mapPos(range.to, -1);
      }
    }
    if (!this.active) return;

    for (const tr of u.transactions) {
      const edit = localEditOf(tr);
      if (!edit) continue;
      const ts = Date.now();
      if (edit.file) {
        this.socket.emit(SOCKET_MESSAGE_TYPE.INSTRUCTOR_EDIT, {
          sessionId: this.sessionNumber,
          fileId: this.fileId,
          id: this.docVersion++,
          changes: edit.file.toJSON(),
          ts,
        });
      }
      for (const v of edit.variants) {
        const id = this.variantVersions.get(v.key) ?? 0;
        this.variantVersions.set(v.key, id + 1);
        this.socket.emit(SOCKET_MESSAGE_TYPE.VARIANT_EDIT, {
          sessionId: this.sessionNumber,
          versionBlockId: v.id,
          variantId: v.key,
          id,
          changes: v.changes.toJSON(),
          ts,
        });
      }
    }
    if (u.docChanged) this._tripwire();

    // If the cursor might have moved, send the current one.
    if (u.docChanged || u.transactions.some((tr) => tr.isUserEvent("select"))) this._broadcastCursor(u.state);
    if (u.focusChanged && !u.view.hasFocus) {
      this.socket.emit(SOCKET_MESSAGE_TYPE.INSTRUCTOR_CURSOR, { sessionId: this.sessionNumber, fileId: this.fileId, anchor: -1, head: -1 });
    }
  }

  // In the coordinates of the document the cursor is in: the file (INSTRUCTOR_CURSOR) or a variant
  // (VARIANT_CURSOR). A selection crossing a block's edge collapses to its head.
  _broadcastCursor(state) {
    const p = state.field(projectionField);
    const { anchor, head } = state.selection.main;
    const h = composedToSource(p, head);
    let a = composedToSource(p, anchor);
    if (a.kind !== h.kind || a.id !== h.id) a = h;
    if (h.kind === "file") {
      this.socket.emit(SOCKET_MESSAGE_TYPE.INSTRUCTOR_CURSOR, { sessionId: this.sessionNumber, fileId: this.fileId, anchor: a.pos, head: h.pos });
    } else {
      this.socket.emit(SOCKET_MESSAGE_TYPE.VARIANT_CURSOR, {
        sessionId: this.sessionNumber,
        versionBlockId: h.id,
        variantId: h.key,
        anchor: a.pos,
        head: h.pos,
      });
    }
  }

  _onProjectionBroken(problem) {
    super._onProjectionBroken(problem);
    // The server's copy is the truth and this tab can't tell what it sent wrong: the page locks it
    // (like a stale tab), so a reload starts fresh.
    this.active = false;
    this.onOutOfStep?.();
  }

  // Keeps a composed range up to date while an async request is in flight.
  _trackRange(from, to) {
    const range = { from, to, release: () => this._trackedRanges.delete(range) };
    this._trackedRanges.add(range);
    return range;
  }

  // MARK: -- version blocks

  addVariant(versionBlockId, variant) {
    this.variantVersions.set(variant.id, variant.docVersion ?? 0);
    this._apply({ projection: addVariant(this.projection, versionBlockId, variant.id, variant.code ?? ""), changes: null });
  }

  removeVariant(versionBlockId, variantId, fallback) {
    this._apply(removeVariant(this.projection, versionBlockId, variantId, fallback));
    resetHistory(this.view);
  }

  codeWithVariantAsPlaceholder(versionBlockId) {
    return composeWithPlaceholder(this.projection, versionBlockId, "{{ANSWER}}");
  }

  // Turns the selected lines into a Version Block whose first variant holds them. The editor's
  // text doesn't change; the file gets an empty placeholder line where the block sits.
  async createNewVersionBlock({ from, to, autoStartExercise = false }) {
    if (!this.active) return;
    const trial = createBlock(this.projection, { id: -1, key: -1, from, to });
    if (!trial) {
      console.warn("Cannot create version block: selection contains an existing version block.");
      window.alert("Cannot create a nested version block!");
      return;
    }
    const variantCode = trial.variantText.toString();
    const range = this._trackRange(from, to);
    try {
      const res = await fetch("/version-block", {
        body: JSON.stringify({
          lectureId: this.sessionNumber,
          userId: getUserID(),
          fileId: this.fileId,
          anchor_pos: trial.anchor,
          docVersion: this.docVersion,
          variantCode,
        }),
        ...POST_JSON_REQUEST,
      });
      const { versionBlockId, variantId, error } = await res.json();
      if (error) {
        console.error("Failed to create version block:", error);
        return;
      }
      if (!this.active) return;

      // Positions may have moved while the request was in flight.
      const created = createBlock(this.projection, { id: versionBlockId, key: variantId, from: range.from, to: range.to });
      if (!created) {
        console.error(`Version block #${versionBlockId}: its lines now overlap another block; not creating it.`);
        return;
      }
      const variants = [{ id: variantId, name: "v0", code: variantCode, docVersion: 1 }];
      this.blocks.set(versionBlockId, this._makeBlock(versionBlockId, variants));
      this.variantVersions.set(variantId, 1);
      const editId = this.docVersion++;
      this._apply(created);
      resetHistory(this.view);
      this.socket.emit(SOCKET_MESSAGE_TYPE.VERSION_BLOCK_CREATED, {
        sessionId: this.sessionNumber,
        fileId: this.fileId,
        versionBlockId,
        from: created.anchor,
        to: created.anchor,
        variants,
        edit: { id: editId, changes: created.fileChanges.toJSON(), ts: Date.now() },
      });
      // The instructor edited those lines while the request was in flight: bring the server's copy
      // of the variant (which has the text from when they asked) up to date.
      const text = created.variantText.toString();
      if (text !== variantCode) {
        this.variantVersions.set(variantId, 2);
        this.socket.emit(SOCKET_MESSAGE_TYPE.VARIANT_EDIT, {
          sessionId: this.sessionNumber,
          versionBlockId,
          variantId,
          id: 1,
          changes: ChangeSet.of([{ from: 0, to: variantCode.length, insert: text }], variantCode.length).toJSON(),
          ts: Date.now(),
        });
      }
      if (autoStartExercise) this.blocks.get(versionBlockId)._askStudents();
    } catch (err) {
      console.error("Failed to create version block:", err);
    } finally {
      range.release();
    }
  }

  // useOriginalVariant: flatten to the block's earliest variant (variants are kept in creation
  // order) rather than the selected one.
  async dissolveVersionBlock(versionBlockId, { useOriginalVariant = false } = {}) {
    if (!this.active) return;
    const block = this.blocks.get(versionBlockId);
    const b = getBlock(this.projection, versionBlockId);
    if (!block || !b) return;
    // Snapshot the file + the block's anchor BEFORE anything changes, for the historical view.
    const before = { doc: this.projection.file.toString(), pos: b.anchor, docVersion: this.docVersion };
    const result = await this._destroyVersionBlockBackend(versionBlockId, before);
    if (!result) return;
    this.activitiesManager?.markVersionBlockDeleted(versionBlockId);
    if (result.finishedExerciseId != null) this.activitiesManager?.markExerciseFinishedSilently(result.finishedExerciseId);
    if (!this.blocks.has(versionBlockId)) return;

    const key = useOriginalVariant ? block.variants[0].id : getBlock(this.projection, versionBlockId).selected;
    const dissolved = dissolveBlock(this.projection, versionBlockId, key);
    block.dispose();
    this.blocks.delete(versionBlockId);
    const editId = this.docVersion++;
    this._apply(dissolved);
    resetHistory(this.view);
    this.socket.emit(SOCKET_MESSAGE_TYPE.VERSION_BLOCK_DELETED, {
      sessionId: this.sessionNumber,
      fileId: this.fileId,
      versionBlockId,
      edit: { id: editId, changes: dissolved.fileChanges.toJSON(), ts: Date.now() },
    });
  }

  // `before`: {doc, pos, docVersion} -- the file as it looked right before dissolving. Returns
  // {finishedExerciseId} or null on failure.
  async _destroyVersionBlockBackend(versionBlockId, before) {
    try {
      const res = await fetch(`/version-block/${versionBlockId}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...before, userId: getUserID() }),
      });
      const { ok, error, finishedExerciseId } = await res.json();
      if (!ok || error) {
        console.error("Failed to dissolve version block:", error);
        return null;
      }
      return { finishedExerciseId: finishedExerciseId ?? null };
    } catch (err) {
      console.error("Failed to dissolve version block:", err);
      return null;
    }
  }

  endSession() {
    this.active = false;
    this.view.dispatch({ effects: this._editable.reconfigure([EditorView.editable.of(false), EditorState.readOnly.of(true)]) });
    for (const block of this.blocks.values()) block.lock();
  }

  // MARK: -- polls

  // Snaps the selection (or, if none, the cursor's whole line) into a poll anchor, then forwards
  // {from, to, code} to the caller. Silently no-ops if the range overlaps a version block (not
  // supported), or if there's nothing in the document to anchor to.
  requestCreatePoll({ from, to }) {
    if (!this.active) return;
    // Trim whitespace so the anchor tightly bounds real code (unless it's all whitespace).
    const doc = this.view.state.doc;
    const raw = doc.sliceString(from, to);
    const lead = raw.match(/^\s*/)[0].length;
    const trail = raw.match(/\s*$/)[0].length;
    const trimmedFrom = from + lead;
    const trimmedTo = Math.max(trimmedFrom, to - trail);
    if (trimmedFrom < trimmedTo) {
      from = trimmedFrom;
      to = trimmedTo;
    }
    // Mark decorations can't be zero-width -- widen a fully empty anchor by a character.
    if (from === to) {
      if (to < doc.length) to += 1;
      else if (from > 0) from -= 1;
      else return;
    }
    // Neither end may touch a block (including the newlines around it).
    if (regions(this.projection).some((r) => from <= r.to + 1 && to >= r.from - 1)) return;
    this.onCreatePollRequested?.({ from, to, code: doc.sliceString(from, to) });
  }

  startPollDraft({ from, to }) {
    this.abandonPollDraft(); // Guard against a second right-click before the first draft resolves.
    this.view.dispatch({ effects: addPollMarkerEffect.of({ id: DRAFT_POLL_ID, from, to, isDraft: true }) });
  }

  abandonPollDraft() {
    this.view.dispatch({ effects: removePollMarkerEffect.of({ id: DRAFT_POLL_ID }) });
  }

  finalizePollDraft(exerciseId) {
    const { from, to } = getPollMarkerPosition(this.view.state, DRAFT_POLL_ID);
    if (from == null) return; // No draft was pending (e.g., poll created w/o a code selection).
    this.view.dispatch({ effects: removePollMarkerEffect.of({ id: DRAFT_POLL_ID }) });
    this.view.dispatch({ effects: addPollMarkerEffect.of({ id: exerciseId, from, to, isDraft: false, isOpen: true }) });
  }

  // The draft's live {from, to} in this editor's (composed) text -- for positioning its popover.
  // Null if there's no draft.
  getPollDraftRange() {
    return this.getPollAnchorRange(DRAFT_POLL_ID);
  }

  // The draft's CURRENT anchor at submit time, in FILE coordinates (what the server tracks), with
  // the file's text -- stored with the poll so its historical view needs no history replay.
  getPollDraftAnchor() {
    const { from, to } = getPollMarkerPosition(this.view.state, DRAFT_POLL_ID);
    if (from == null) return null;
    const p = this.projection;
    const f = composedToSource(p, from);
    const t = composedToSource(p, to);
    if (f.kind !== "file" || t.kind !== "file") return null; // a block was created over it meanwhile
    return { from: f.pos, to: t.pos, docVersion: this.getDocVersion(), fileId: this.fileId, doc: p.file.toString() };
  }

  // Highlights the draft's code range the same way hovering its gutter "?" icon does.
  setPollDraftHighlighted(highlighted) {
    this.view.dispatch({ effects: highlighted ? setPollHover.of(DRAFT_POLL_ID) : clearPollHover.of(null) });
  }

  // Like scrollToVersionBlock, but leaves the scroll position alone if the block's top is already
  // on screen. Checked on the next frame so a just-unhidden editor has been laid out first.
  revealVersionBlock(versionBlockId) {
    requestAnimationFrame(() => {
      const block = this.blocks.get(versionBlockId);
      if (!block) return;
      const el = block.toolbarEl;
      if (el?.isConnected) {
        const box = el.getBoundingClientRect();
        const pane = this.view.scrollDOM.getBoundingClientRect();
        if (box.height > 0 && box.top >= pane.top && box.top < pane.bottom - 40) return;
      }
      this.scrollToVersionBlock(versionBlockId);
    });
  }
}

// MARK: Historical Editor (read-only)
// A frozen snapshot of the instructor's file at some point in the past, showing just the ONE
// activity (poll or code exercise) whose live anchor is gone. Nothing here is ever sent anywhere.
export class HistoricalCodeEditor extends ComposedCodeEditor {
  constructor({ node, doc }) {
    super();
    this.fileId = null;
    this._init({
      node,
      doc,
      versionBlocks: [],
      makeBlock: () => null,
      extensions: [
        ...basicExtensions,
        EditorView.editable.of(false),
        EditorState.readOnly.of(true),
        capLength,
        ...pollMarkerExtensions(null),
        ...pollPopoverExtensions(),
      ],
    });
  }

  // Places a poll marker at the given historical position (the caller opens its popover).
  renderPollMarker({ id, from, to, isOpen = false, scroll = true }) {
    this.view.dispatch({ effects: addPollMarkerEffect.of({ id, from, to, isDraft: false, isOpen }) });
    if (scroll) scrollIntoViewAccurate(this.view, () => from);
  }

  // Shows a read-only version block (its variants switchable) at file position `from`.
  renderVersionBlock({ from, variants }) {
    const id = "historical";
    const own = variants.find((v) => v.isOwnAnswer);
    this.blocks.set(id, new ReadOnlyVersionBlock({ id, variants, host: this }));
    this._apply(
      addBlock(this.projection, { id, anchor: from, variants: variants.map((v) => [v.id, v.code ?? ""]), selected: (own ?? variants[0]).id }),
    );
    scrollIntoViewAccurate(this.view, () => this.blocks.get(id).getPosition().from);
  }
}

// MARK: Review Editor
// Note: we don't use it right now, but can show diffs if we suppliy baseDoc, I think.
export class ReviewCodeEditor {
  constructor({ node, doc, isEditable = false, showLineNumbers = false, baseDoc = null }) {
    let state = EditorState.create({
      doc: Text.of(doc),
      extensions: [
        ...reviewEditorExtensions({ isEditable, showLineNumbers }),
        ...(isEditable ? [keymap.of([indentWithTab])] : []),
        EditorView.editable.of(isEditable),
        EditorState.readOnly.of(!isEditable),
        capLength,
        ...(baseDoc !== null ? exerciseDiffGutter : []),
      ],
    });

    this.view = new EditorView({ state, parent: node });

    if (baseDoc !== null) {
      this.view.dispatch({ effects: setExerciseBaseCode.of(baseDoc.join("\n")) });
    }
  }

  applyChanges(changes) {
    this.view.dispatch({ changes });
  }

  reset() {
    this.view.dispatch({ changes: { from: 0, to: this.view.state.doc.length, insert: Text.empty.toString() } });
  }

  currentCode() {
    return this.view.state.doc.toString();
  }

  replaceContents(newCode) {
    this.view.dispatch({ changes: { from: 0, to: this.view.state.doc.length, insert: newCode } });
  }
}
