// The composed-view projection (src/client/projection.js): mapping between one editor's text and the
// file + variant documents behind it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ChangeSet } from "@codemirror/state";
import {
  makeProjection,
  compose,
  regions,
  splitComposedChanges,
  applyFileChanges,
  applyVariantChanges,
  selectVariant,
  createBlock,
  dissolveBlock,
  addBlock,
  removeBlock,
  composedToSource,
  sourceToComposed,
  checkInvariants,
  composeWithPlaceholder,
} from "../../src/client/projection.js";

// "for i in x:\n<block 1>\nprint(1)", block 1 has v1 = 2 lines, v2 = 1 line.
const FILE = "for i in x:\n\nprint(1)";
const ANCHOR = 12;
const V1 = "    total += i\n    count += 1";
const V2 = "    pass";
const make = (selected = 1) =>
  makeProjection(FILE, [{ id: 1, anchor: ANCHOR, variants: [[1, V1], [2, V2]], selected }]);

// Applies one local edit to the composed doc; returns the split (or null if rejected).
function edit(p, spec) {
  const cs = ChangeSet.of(spec, compose(p).length);
  return splitComposedChanges(p, cs);
}

test("compose fills each placeholder with the selected variant", () => {
  assert.equal(compose(make(1)).toString(), `for i in x:\n${V1}\nprint(1)`);
  assert.equal(compose(make(2)).toString(), `for i in x:\n${V2}\nprint(1)`);
  assert.deepEqual(regions(make(1)), [{ id: 1, key: 1, from: 12, to: 12 + V1.length }]);
  assert.equal(checkInvariants(make()), null);
});

test("inserts at a region's edges go into the variant; just outside go into the file", () => {
  const p = make();
  const [r] = regions(p);

  const atStart = edit(p, { from: r.from, insert: "#" });
  assert.equal(atStart.file, null);
  assert.equal(atStart.variants[0].changes.apply(p.blocks[0].variants.get(1)).toString(), "#" + V1);

  const atEnd = edit(p, { from: r.to, insert: "!" });
  assert.equal(atEnd.file, null);
  assert.equal(atEnd.projection.blocks[0].variants.get(1).toString(), V1 + "!");

  const before = edit(p, { from: r.from - 1, insert: " # loop" });
  assert.equal(before.variants.length, 0);
  assert.equal(before.projection.file.toString(), "for i in x: # loop\n\nprint(1)");
  assert.equal(before.projection.blocks[0].anchor, ANCHOR + 7);

  const after = edit(p, { from: r.to + 1, insert: "x" });
  assert.equal(after.projection.file.toString(), "for i in x:\n\nxprint(1)");
  assert.equal(after.projection.blocks[0].anchor, ANCHOR);
});

test("changes touching the newlines around a region (or spanning it) are rejected", () => {
  const p = make();
  const [r] = regions(p);
  assert.equal(edit(p, { from: r.from - 1, to: r.from }), null); // backspace at region start
  assert.equal(edit(p, { from: r.to, to: r.to + 1 }), null); // delete at region end
  assert.equal(edit(p, { from: 0, to: compose(p).length, insert: "" }), null); // select-all delete
  // Deleting the variant's own text, all of it, is fine.
  assert.equal(edit(p, { from: r.from, to: r.to }).projection.blocks[0].variants.get(1).toString(), "");
});

test("one transaction touching file and variant splits into both", () => {
  const p = make();
  const [r] = regions(p);
  const split = edit(p, [
    { from: 0, insert: "# a\n" },
    { from: r.from, insert: "  " },
    { from: r.to + 1, insert: "# b\n" },
  ]);
  assert.equal(split.projection.file.toString(), "# a\nfor i in x:\n\n# b\nprint(1)");
  assert.equal(split.projection.blocks[0].anchor, ANCHOR + 4);
  assert.equal(split.projection.blocks[0].variants.get(1).toString(), "  " + V1);
  assert.equal(compose(split.projection).toString(), split && ChangeSet.of([
    { from: 0, insert: "# a\n" },
    { from: r.from, insert: "  " },
    { from: r.to + 1, insert: "# b\n" },
  ], compose(p).length).apply(compose(p)).toString());
});

test("a file edit lands on the right line for a student showing a different-length variant", () => {
  // Instructor shows v1 (2 lines), student shows v2 (1 line). Instructor edits print(1).
  const instructor = make(1);
  const student = make(2);
  const r = regions(instructor)[0];
  const split = edit(instructor, { from: r.to + 1 + "print(".length, to: r.to + 1 + "print(1".length, insert: "total" });

  const applied = applyFileChanges(student, split.file);
  const studentDoc = applied.changes.apply(compose(student));
  assert.equal(studentDoc.toString(), `for i in x:\n${V2}\nprint(total)`);
  assert.equal(studentDoc.toString(), compose(applied.projection).toString());
});

test("a variant edit changes the student's view only if they show that variant", () => {
  const cs = ChangeSet.of([{ from: 4, insert: "# " }], V1.length);
  const shown = applyVariantChanges(make(1), 1, 1, cs);
  assert.equal(shown.changes.apply(compose(make(1))).toString(), compose(shown.projection).toString());
  const hidden = applyVariantChanges(make(2), 1, 1, cs);
  assert.equal(hidden.changes, null);
  assert.equal(hidden.projection.blocks[0].variants.get(1).toString(), "    # total += i\n    count += 1");
  assert.equal(compose(hidden.projection).toString(), compose(make(2)).toString());
});

test("switching variants replaces just the region", () => {
  const { projection, changes } = selectVariant(make(1), 1, 2);
  assert.equal(changes.apply(compose(make(1))).toString(), compose(make(2)).toString());
  assert.equal(projection.blocks[0].selected, 2);
});

test("empty variants, blocks at the doc start/end, and adjacent blocks", () => {
  // file "\n\nx\n": blocks at 0 and 1 (adjacent), then "x", then a block at the very end.
  const p = makeProjection("\n\nx\n", [
    { id: 1, anchor: 0, variants: [[1, "a"]], selected: 1 },
    { id: 2, anchor: 1, variants: [[2, ""]], selected: 2 },
    { id: 3, anchor: 4, variants: [[3, "z"]], selected: 3 },
  ]);
  assert.equal(checkInvariants(p), null);
  assert.equal(compose(p).toString(), "a\n\nx\nz");
  const [r1, r2, r3] = regions(p);
  assert.deepEqual([r1.from, r1.to, r2.from, r2.to, r3.from, r3.to], [0, 1, 2, 2, 5, 6]);

  // Typing into the empty middle variant.
  const typed = edit(p, { from: r2.from, insert: "b" });
  assert.deepEqual(typed.variants.map((v) => v.id), [2]);
  // The newline between the two adjacent blocks is protected from both sides.
  assert.equal(edit(p, { from: r1.to, to: r2.from }), null);
  assert.deepEqual(composedToSource(p, 3), { kind: "file", pos: 2 });
  assert.deepEqual(composedToSource(p, 5), { kind: "block", id: 3, key: 3, pos: 0 });
  assert.equal(sourceToComposed(p, { kind: "file", pos: 2 }), 3);
});

test("creating a block keeps the composed text; dissolving puts the variant into the file", () => {
  const p = makeProjection("def f():\n    return 1\nf()", []);
  const created = createBlock(p, { id: 7, key: 70, from: 12, to: 14 }); // inside "    return 1"
  assert.equal(created.variantText.toString(), "    return 1");
  assert.equal(created.projection.file.toString(), "def f():\n\nf()");
  assert.equal(compose(created.projection).toString(), "def f():\n    return 1\nf()");
  assert.equal(created.changes.empty, true);
  assert.equal(checkInvariants(created.projection), null);

  // Lines at the end of the doc get a trailing newline so there's always a line after a block.
  const atEnd = createBlock(p, { id: 8, key: 80, from: 23, to: 23 });
  assert.equal(atEnd.projection.file.toString(), "def f():\n    return 1\n\n");
  assert.equal(atEnd.changes.apply(compose(p)).toString(), compose(atEnd.projection).toString());

  // Can't create a block over an existing one.
  assert.equal(createBlock(created.projection, { id: 9, key: 90, from: 0, to: 15 }), null);

  const dissolved = dissolveBlock(created.projection, 7);
  assert.equal(dissolved.projection.file.toString(), "def f():\n    return 1\nf()");
  assert.equal(dissolved.projection.blocks.length, 0);
});

test("a block appearing / disappearing for a student (remote)", () => {
  const p = makeProjection("a\n\nb", []);
  const added = addBlock(p, { id: 1, anchor: 2, variants: [[1, "x\ny"]], selected: 1 });
  assert.equal(added.changes.apply(compose(p)).toString(), "a\nx\ny\nb");
  assert.equal(compose(added.projection).toString(), "a\nx\ny\nb");
  const removed = removeBlock(added.projection, 1);
  assert.equal(removed.changes.apply(compose(added.projection)).toString(), "a\n\nb");
});

test("composeWithPlaceholder swaps one block's region for a marker", () => {
  assert.equal(composeWithPlaceholder(make(1), 1, "{{ANSWER}}"), "for i in x:\n{{ANSWER}}\nprint(1)");
});
