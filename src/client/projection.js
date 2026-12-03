import { ChangeSet, Text } from "@codemirror/state";

// MARK: Overview
// Pure (DOM-free) model behind the single-editor view of a file with Version Blocks.
//
// The server stores a file and each variant as separate documents. In the FILE, a block is an empty
// placeholder line whose start (`anchor`) the server tracks. Each client shows ONE editor whose
// text is "composed": the file text with every placeholder line filled by the text of whichever
// variant (or student answer) THAT client has selected. Different clients can select different
// variants, so the same file edit lands at different composed positions -- this module does that
// translation in both directions.
//
//   file:      "for i in x:\n" + "" + "\nprint(1)"        <- placeholder line at `anchor`
//   composed:  "for i in x:\n" + "    total += i" + "\nprint(1)"
//                               [from ......... to]       <- the block's region
//
// Contract:
//   - A region [from, to] is inclusive: an insert at `from` or `to` goes into the selected variant.
//   - Everything else is file text.
//   - The newline right before a region and the one right after it are protected: a change that
//     touches either (or spans a whole region) is rejected. So file changes never touch an anchor.
//
// A projection is an immutable value: {file: Text, blocks: [Block]} with blocks sorted by anchor.
// Block: {id, anchor, variants: Map<key, Text>, selected: key}. Keys are variant ids, or "answer"
// for a student's own (local-only) answer.

export const ANSWER_KEY = "answer";

const textOf = (s) => (s instanceof Text ? s : Text.of(String(s).split("\n")));

// Shape: {file: Text, blocks: [{id, anchor, variants: Map<key, Text>, selected}]}
// id is: the block's unique id (from the server).
// variants is: a Map from variant id (or ANSWER_KEY) to the text of that variant (or answer).
// anchor is: the file position of the placeholder line (the newline before it is protected).
// selected is: the key of the variant (or ANSWER_KEY) whose text is shown in the composed doc.
export function makeProjection(file, blocks = []) {
  return {
    file: textOf(file),
    blocks: blocks
      .map((b) => ({
        id: b.id,
        anchor: b.anchor,
        variants: new Map([...(b.variants instanceof Map ? b.variants : new Map(b.variants))].map(([k, t]) => [k, textOf(t)])),
        selected: b.selected,
      }))
      .sort((a, b) => a.anchor - b.anchor),
  };
}

function selectedText(block) {
  return block.variants.get(block.selected) ?? Text.empty;
}

function withBlocks(p, blocks, file = p.file) {
  return { file, blocks: [...blocks].sort((a, b) => a.anchor - b.anchor) };
}

function replaceBlock(p, id, fn) {
  return withBlocks(p, p.blocks.map((b) => (b.id === id ? fn(b) : b)));
}

export function getBlock(p, id) {
  return p.blocks.find((b) => b.id === id) ?? null;
}

// MARK: Composing

// [{id, key, from, to}] in composed coordinates, in document order.
// id is: the block's unique id (from the server).
// key is: the variant id (or ANSWER_KEY) whose text is shown in the composed doc.
// from is: the composed position of the first character of that variant's text.
// to is: the composed position of the last character of that variant's text.
export function regions(p) {
  const out = [];
  let shift = 0;
  for (const b of p.blocks) {
    const len = selectedText(b).length;
    out.push({ id: b.id, key: b.selected, from: b.anchor + shift, to: b.anchor + shift + len });
    shift += len;
  }
  return out;
}

// The region (i.e., the range of composed positions) of block `id` in composed coordinates, or null if it doesn't exist.
export function regionOf(p, id) {
  return regions(p).find((r) => r.id === id) ?? null;
}

// Cheaper than composing the text to get its length.
export function composedLength(p) {
  return p.blocks.reduce((n, b) => n + selectedText(b).length, p.file.length);
}

// Composes the file and selected variants into a single Text value.
export function compose(p) {
  let out = "";
  let pos = 0;
  for (const b of p.blocks) {
    out += p.file.sliceString(pos, b.anchor) + selectedText(b).toString();
    pos = b.anchor;
  }
  return Text.of((out + p.file.sliceString(pos)).split("\n"));
}

// Composed text with block `id`'s region replaced by `placeholder` (e.g. "{{ANSWER}}").
export function composeWithPlaceholder(p, id, placeholder) {
  return compose(replaceBlock(p, id, (b) => ({ ...b, variants: new Map([[b.selected, textOf(placeholder)]]) }))).toString();
}

// Each placeholder must be an empty line: preceded by a newline (or the doc start) and followed by a
// newline (or the doc end). Returns null if it holds, else a description of the first violation.
export function checkInvariants(p) {
  let prev = -1;
  for (const b of p.blocks) {
    if (b.anchor <= prev) return `block ${b.id} shares or precedes the previous block's anchor`;
    if (b.anchor < 0 || b.anchor > p.file.length) return `block ${b.id} anchor ${b.anchor} out of range`;
    if (b.anchor > 0 && p.file.sliceString(b.anchor - 1, b.anchor) !== "\n") return `block ${b.id} placeholder doesn't start a line`;
    if (b.anchor < p.file.length && p.file.sliceString(b.anchor, b.anchor + 1) !== "\n") return `block ${b.id} placeholder line isn't empty`;
    if (!b.variants.has(b.selected)) return `block ${b.id} selects missing variant ${b.selected}`;
    prev = b.anchor;
  }
  return null;
}

// MARK: Positions

// Where composed position `pos` lives: {kind: "file", pos} or {kind: "block", id, key, pos}.
export function composedToSource(p, pos) {
  let shift = 0;
  for (const r of regions(p)) {
    if (pos < r.from) break;
    if (pos <= r.to) return { kind: "block", id: r.id, key: r.key, pos: pos - r.from };
    shift += r.to - r.from;
  }
  return { kind: "file", pos: pos - shift };
}

// Composed position of a source location, or null if it's in a variant that isn't shown.
export function sourceToComposed(p, loc) {
  if (loc.kind === "file") return filePosToComposed(p, loc.pos);
  const r = regionOf(p, loc.id);
  if (!r || r.key !== loc.key) return null;
  return r.from + Math.min(loc.pos, r.to - r.from);
}

// A file position is after a block's region if it's at or past the anchor (text at the anchor sits
// after the placeholder, matching how the server maps anchors with assoc -1).
export function filePosToComposed(p, pos) {
  let shift = 0;
  for (const b of p.blocks) {
    if (b.anchor > pos) break;
    shift += selectedText(b).length;
  }
  return pos + shift;
}

// Whether a non-empty change [from, to) in composed coordinates touches a protected newline.
function touchesProtected(r, len, from, to) {
  if (to <= from) return false;
  const overlaps = (a, b) => from < b && to > a;
  if (r.from > 0 && overlaps(r.from - 1, r.from)) return true;
  if (r.to < len && overlaps(r.to, r.to + 1)) return true;
  return false;
}

// MARK: Local edits (composed -> sources)

// Splits a ChangeSet on the composed doc into per-document ChangeSets. Returns null if any change
// touches a protected newline (the caller rejects the transaction), else
// {projection, file: ChangeSet | null, variants: [{id, key, changes}]}.
// projection is: the new projection after applying the changes.
// file is: the ChangeSet to apply to the file, or null if no file changes.
// variants is: an array of {id, key, changes} for each variant that changed (or the answer).
export function splitComposedChanges(p, changes) {
  const regs = regions(p);
  const len = changes.length;
  const fileSpecs = [];
  const variantSpecs = new Map(); // block id -> specs
  let rejected = false;

  changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    if (rejected) return;
    const insert = inserted.toString();
    let shift = 0;
    for (const r of regs) {
      if (touchesProtected(r, len, fromA, toA)) {
        rejected = true;
        return;
      }
      if (fromA >= r.from && toA <= r.to) {
        if (!variantSpecs.has(r.id)) variantSpecs.set(r.id, []);
        variantSpecs.get(r.id).push({ from: fromA - r.from, to: toA - r.from, insert });
        return;
      }
      if (toA < r.from) break;
      shift += r.to - r.from;
    }
    fileSpecs.push({ from: fromA - shift, to: toA - shift, insert });
  });
  if (rejected) return null;

  const file = fileSpecs.length ? ChangeSet.of(fileSpecs, p.file.length) : null;
  const variants = [];
  const blocks = p.blocks.map((b) => {
    const specs = variantSpecs.get(b.id);
    let next = b;
    if (specs) {
      const text = selectedText(b);
      const cs = ChangeSet.of(specs, text.length);
      variants.push({ id: b.id, key: b.selected, changes: cs });
      next = { ...b, variants: new Map(b.variants).set(b.selected, cs.apply(text)) };
    }
    return file ? { ...next, anchor: file.mapPos(b.anchor, -1) } : next;
  });
  return { projection: withBlocks(p, blocks, file ? file.apply(p.file) : p.file), file, variants };
}

// MARK: Remote edits (sources -> composed)

// Applies a file ChangeSet. Returns {projection, changes} (changes: on the composed doc). Throws if a
// change spans an anchor -- that can't come from a well-behaved instructor; the caller resyncs.
export function applyFileChanges(p, fileCS) {
  const specs = [];
  fileCS.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    for (const b of p.blocks) {
      if (b.anchor > fromA && b.anchor < toA) throw new Error(`file change [${fromA}, ${toA}) spans block ${b.id}'s anchor`);
    }
    const shift = filePosToComposed(p, fromA) - fromA;
    specs.push({ from: fromA + shift, to: toA + shift, insert: inserted.toString() });
  });
  const changes = ChangeSet.of(specs, composedLength(p));
  const blocks = p.blocks.map((b) => ({ ...b, anchor: fileCS.mapPos(b.anchor, -1) }));
  return { projection: withBlocks(p, blocks, fileCS.apply(p.file)), changes };
}

// Applies a ChangeSet to one variant (or the answer). `changes` is null when that variant isn't
// shown here (only the stored text changes).
export function applyVariantChanges(p, id, key, cs) {
  const block = getBlock(p, id);
  if (!block || !block.variants.has(key)) return { projection: p, changes: null };
  const projection = replaceBlock(p, id, (b) => ({ ...b, variants: new Map(b.variants).set(key, cs.apply(b.variants.get(key))) }));
  if (block.selected !== key) return { projection, changes: null };
  const r = regionOf(p, id);
  const specs = [];
  cs.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    specs.push({ from: r.from + fromA, to: r.from + toA, insert: inserted.toString() });
  });
  return { projection, changes: ChangeSet.of(specs, composedLength(p)) };
}

// MARK: Structure

// Shows variant `key` in block `id`. {projection, changes}.
export function selectVariant(p, id, key) {
  const block = getBlock(p, id);
  if (!block || !block.variants.has(key) || block.selected === key) return { projection: p, changes: ChangeSet.empty(composedLength(p)) };
  const r = regionOf(p, id);
  const changes = ChangeSet.of([{ from: r.from, to: r.to, insert: block.variants.get(key).toString() }], composedLength(p));
  return { projection: replaceBlock(p, id, (b) => ({ ...b, selected: key })), changes };
}

// Adds (or replaces the stored text of) a variant without showing it.
export function addVariant(p, id, key, text = "") {
  const block = getBlock(p, id);
  if (!block) return p;
  if (block.variants.has(key)) {
    // Replacing a shown variant's text must go through applyVariantChanges.
    if (block.selected === key) return p;
  }
  return replaceBlock(p, id, (b) => ({ ...b, variants: new Map(b.variants).set(key, textOf(text)) }));
}

// Removes a variant; if it was shown, shows `fallbackKey` first. {projection, changes}.
export function removeVariant(p, id, key, fallbackKey) {
  const block = getBlock(p, id);
  if (!block || !block.variants.has(key)) return { projection: p, changes: ChangeSet.empty(composedLength(p)) };
  let changes = ChangeSet.empty(composedLength(p));
  if (block.selected === key) {
    if (fallbackKey == null || fallbackKey === key || !block.variants.has(fallbackKey)) {
      return { projection: p, changes };
    }
    ({ projection: p, changes } = selectVariant(p, id, fallbackKey));
  }
  const projection = replaceBlock(p, id, (b) => {
    const variants = new Map(b.variants);
    variants.delete(key);
    return { ...b, variants };
  });
  return { projection, changes };
}

// The instructor turns composed lines [from, to] (expanded to whole lines) into a block whose first
// variant `key` holds those lines. The composed text doesn't change (except a trailing newline when
// the lines end the doc, so there's always a line after a block). Returns null if the lines overlap
// a block, else {projection, fileChanges, variantText, changes, anchor}.
export function createBlock(p, { id, key, from, to }) {
  const doc = compose(p);
  const lineFrom = doc.lineAt(from).from;
  const lineTo = doc.lineAt(Math.max(from, to)).to;
  for (const r of regions(p)) {
    if (r.from <= lineTo && r.to >= lineFrom) return null;
  }
  const loc = composedToSource(p, lineFrom);
  if (loc.kind !== "file") return null;
  const fFrom = loc.pos;
  const fTo = fFrom + (lineTo - lineFrom);
  const atEnd = fTo === p.file.length;
  const fileChanges = ChangeSet.of([{ from: fFrom, to: fTo, insert: atEnd ? "\n" : "" }], p.file.length);
  const variantText = doc.slice(lineFrom, lineTo);
  const changes = ChangeSet.of(atEnd ? [{ from: lineTo, insert: "\n" }] : [], doc.length);

  const blocks = p.blocks.map((b) => ({ ...b, anchor: fileChanges.mapPos(b.anchor, -1) }));
  blocks.push({ id, anchor: fFrom, variants: new Map([[key, variantText]]), selected: key });
  return { projection: withBlocks(p, blocks, fileChanges.apply(p.file)), fileChanges, variantText, changes, anchor: fFrom };
}

// Flattens block `id` into plain file text using variant `key` (default: the shown one).
// {projection, fileChanges, changes}.
export function dissolveBlock(p, id, key = null) {
  const block = getBlock(p, id);
  if (!block) return null;
  key ??= block.selected;
  const text = block.variants.get(key) ?? Text.empty;
  const r = regionOf(p, id);
  const fileChanges = ChangeSet.of([{ from: block.anchor, insert: text.toString() }], p.file.length);
  const changes =
    key === block.selected
      ? ChangeSet.empty(composedLength(p))
      : ChangeSet.of([{ from: r.from, to: r.to, insert: text.toString() }], composedLength(p));
  const blocks = p.blocks.filter((b) => b.id !== id).map((b) => ({ ...b, anchor: fileChanges.mapPos(b.anchor, -1) }));
  return { projection: withBlocks(p, blocks, fileChanges.apply(p.file)), fileChanges, changes };
}

// A block (already carved into the file at `anchor`) appears. {projection, changes}.
export function addBlock(p, { id, anchor, variants, selected }) {
  if (getBlock(p, id)) return { projection: p, changes: ChangeSet.empty(composedLength(p)) };
  const block = makeProjection(Text.empty, [{ id, anchor, variants, selected }]).blocks[0];
  // Insert where the placeholder's (empty) content sits: before any later block's region.
  let shift = 0;
  for (const b of p.blocks) {
    if (b.anchor >= anchor) break;
    shift += selectedText(b).length;
  }
  const at = anchor + shift;
  const changes = ChangeSet.of([{ from: at, insert: selectedText(block).toString() }], composedLength(p));
  return { projection: withBlocks(p, [...p.blocks, block]), changes };
}

// A block disappears WITHOUT its code going into the file (its placeholder line stays empty).
// {projection, changes}.
export function removeBlock(p, id) {
  const r = regionOf(p, id);
  if (!r) return { projection: p, changes: ChangeSet.empty(composedLength(p)) };
  const changes = ChangeSet.of([{ from: r.from, to: r.to }], composedLength(p));
  return { projection: withBlocks(p, p.blocks.filter((b) => b.id !== id)), changes };
}
