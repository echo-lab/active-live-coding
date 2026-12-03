import { Annotation, Compartment, EditorState, RangeSetBuilder, StateEffect, StateField, Transaction } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { history } from "@codemirror/commands";
import {
  checkInvariants,
  compose,
  composedLength,
  regions,
  splitComposedChanges,
} from "./projection.js";

// MARK: Overview
// CodeMirror glue for the composed view (see projection.js): the editor's doc is the file with each
// Version Block's placeholder line filled by the locally selected variant. This module keeps the
// projection in a StateField (so it's always in step with the doc), splits local edits into
// per-document changes, protects the lines around each block, and draws the blocks (a toolbar above
// each region, a frame around its lines).
//
// Every transaction that ISN'T a local edit -- a remote edit, a variant switch, a block appearing --
// carries setProjection (the projection that goes with its doc change) and an `editOrigin`
// annotation. Such transactions bypass the edit filters and are never broadcast.

// The projection to adopt with this transaction (its changes, if any, already match it).
export const setProjection = StateEffect.define();

// Where a non-local transaction came from: "instructor" (a relayed instructor edit) or "local"
// (a structural change made on this client, e.g. a variant switch).
export const editOrigin = Annotation.define();

// Re-render the blocks' decorations (a controller's look changed, e.g. an exercise opened).
export const refreshBlocks = StateEffect.define();

export const projectionField = StateField.define({
  create: () => null, // always initialized with projectionField.init(...)
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setProjection)) return e.value;
    if (!tr.docChanged) return value;
    const split = splitComposedChanges(value, tr.changes);
    if (split) return split.projection;
    // The filter should have stopped this. Keep going rather than throw inside CodeMirror; the
    // owning editor's tripwire notices the mismatch and resyncs.
    console.error("Unsplittable change reached the projection", tr.changes.toJSON());
    return value;
  },
});

export function isProjectionTransaction(tr) {
  return tr.effects.some((e) => e.is(setProjection));
}

// For a local edit: {file, variants} -- the per-document changes it makes -- or null if it isn't one.
export function localEditOf(tr) {
  if (!tr.docChanged || isProjectionTransaction(tr)) return null;
  return splitComposedChanges(tr.startState.field(projectionField), tr.changes);
}

// Rejects local edits that touch the newlines around a block (or span one), and -- via
// `allowLocalEdit(split)`, if given -- any the editor doesn't permit (e.g. students may only type in
// their own answer).
function editFilter(allowLocalEdit) {
  return EditorState.transactionFilter.of((tr) => {
    if (!tr.docChanged || isProjectionTransaction(tr)) return tr;
    const split = splitComposedChanges(tr.startState.field(projectionField), tr.changes);
    if (!split) return [];
    if (allowLocalEdit && !allowLocalEdit(split, tr)) return [];
    return tr;
  });
}

// Undo history lives in a compartment so it can be cleared when a block's text is swapped out
// under it (undoing an edit made in v1 must not replay into v2).
const historyCompartment = new Compartment();

export function resetHistory(view) {
  view.dispatch({ effects: historyCompartment.reconfigure([]) });
  view.dispatch({ effects: historyCompartment.reconfigure(history()) });
}

// MARK: Decorations
// `getBlockView(id)` returns the block's controller: {toolbarWidget: WidgetType, lineClass: string,
// minimized: boolean}, or null to draw nothing for it.

function buildDecorations(state, getBlockView) {
  const projection = state.field(projectionField);
  const builder = new RangeSetBuilder();
  const doc = state.doc;
  for (const r of regions(projection)) {
    const block = getBlockView(r.id);
    if (!block) continue;
    builder.add(r.from, r.from, Decoration.widget({ widget: block.toolbarWidget, block: true, side: -1 }));
    if (block.minimized) {
      if (r.to > r.from) builder.add(r.from, r.to, Decoration.replace({ block: true }));
      continue;
    }
    const first = doc.lineAt(r.from).number;
    const last = doc.lineAt(r.to).number;
    for (let n = first; n <= last; n++) {
      const line = doc.line(n);
      let cls = "cm-vb-line " + (block.lineClass ?? "");
      if (n === last) cls += " cm-vb-last";
      builder.add(line.from, line.from, Decoration.line({ class: cls }));
    }
  }
  return builder.finish();
}

function blockDecorations(getBlockView) {
  return StateField.define({
    create: (state) => buildDecorations(state, getBlockView),
    update(decos, tr) {
      if (tr.docChanged || isProjectionTransaction(tr) || tr.effects.some((e) => e.is(refreshBlocks))) {
        return buildDecorations(tr.state, getBlockView);
      }
      return decos;
    },
    provide: (f) => EditorView.decorations.from(f),
  });
}

// A block's toolbar (tabs + buttons). The controller builds the DOM; one widget object per block,
// so CodeMirror keeps the rendered toolbar across edits.
export class BlockToolbarWidget extends WidgetType {
  constructor(controller) {
    super();
    this.controller = controller;
  }
  eq(other) {
    return other.controller === this.controller;
  }
  toDOM() {
    return this.controller.renderToolbar();
  }
  ignoreEvent() {
    return true;
  }
  get estimatedHeight() {
    return 28;
  }
}

// MARK: Extension

// projection: the initial projection (its compose() must equal the editor's initial doc).
// getBlockView: see buildDecorations. allowLocalEdit: see editFilter.
export function projectionExtensions({ projection, getBlockView, allowLocalEdit = null }) {
  return [
    projectionField.init(() => projection),
    editFilter(allowLocalEdit),
    blockDecorations(getBlockView),
    historyCompartment.of(history()),
  ];
}

// The transaction spec for a structural/remote change: `result` is {projection, changes}.
export function projectionSpec(result, origin = "local") {
  return {
    changes: result.changes,
    effects: setProjection.of(result.projection),
    annotations: [editOrigin.of(origin), Transaction.addToHistory.of(false)],
  };
}

// Cheap consistency check (O(#blocks)); in dev builds, also the full compare. Returns null if fine,
// else a description of what's wrong.
export function checkProjection(state, { full = false } = {}) {
  const projection = state.field(projectionField);
  if (composedLength(projection) !== state.doc.length) {
    return `length mismatch: projection ${composedLength(projection)} vs doc ${state.doc.length}`;
  }
  if (full) {
    const broken = checkInvariants(projection);
    if (broken) return broken;
    if (!compose(projection).eq(state.doc)) return "doc differs from compose(projection)";
  }
  return null;
}

