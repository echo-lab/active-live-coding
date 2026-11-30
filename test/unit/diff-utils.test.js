// Pure line-diff logic behind the diff gutters (src/client/diff-utils.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { computeLineDiff, toGutterState, stripTrailingWhitespace } from "../../src/client/diff-utils.js";

const diff = (a, b) => computeLineDiff(a.split("\n"), b.split("\n")).map((e) => `${e.type[0]} ${e.line}`);

test("computeLineDiff marks unchanged, added, and removed lines", () => {
  assert.deepEqual(diff("a\nb\nc", "a\nb\nc"), ["u a", "u b", "u c"]);
  assert.deepEqual(diff("a\nc", "a\nb\nc"), ["u a", "a b", "u c"]);
  assert.deepEqual(diff("a\nb\nc", "a\nc"), ["u a", "r b", "u c"]);
  assert.deepEqual(diff("a\nb\nc", "a\nB\nc"), ["u a", "r b", "a B", "u c"]);
});

test("computeLineDiff keeps an added block in one piece instead of splitting it on a blank line", () => {
  // Without the post-processing, the blank line would show up as "unchanged" mid-block.
  assert.deepEqual(diff("x\n", "x\ndef f():\n\n"), ["u x", "a def f():", "a ", "u "]);
});

test("toGutterState reports per-line status of the new text, and where deletions happened", () => {
  const state = (a, b) => toGutterState(computeLineDiff(a.split("\n"), b.split("\n")));

  assert.deepEqual(state("a\nc", "a\nb\nc"), { status: ["same", "added", "same"], deletionsBefore: new Set() });
  assert.deepEqual(state("a\nb\nc", "a\nc"), { status: ["same", "same"], deletionsBefore: new Set([1]) });
  assert.deepEqual(state("a\nb", "a"), { status: ["same"], deletionsBefore: new Set([1]) });
});

test("toGutterState marks an added line right after a removal as modified", () => {
  const replaced = [
    { type: "unchanged", line: "a" },
    { type: "removed", line: "b" },
    { type: "added", line: "B" },
  ];
  assert.deepEqual(toGutterState(replaced), { status: ["same", "modified"], deletionsBefore: new Set() });
});

test("a changed line shows as modified in the gutter, not as an addition plus a deletion", () => {
  const state = (a, b) => toGutterState(computeLineDiff(a.split("\n"), b.split("\n")));
  assert.deepEqual(state("a\nb\nc", "a\nB\nc"), { status: ["same", "modified", "same"], deletionsBefore: new Set() });
  assert.deepEqual(state("x = 1\ny = 2", "x = 1\ny = 3"), { status: ["same", "modified"], deletionsBefore: new Set() });
  // Two lines replaced by one: one modified line, plus a marker for the extra deletion.
  assert.deepEqual(state("a\nb\nc\nd", "a\nX\nd"), { status: ["same", "modified", "same"], deletionsBefore: new Set([2]) });
  // One line replaced by two: one modified, one added.
  assert.deepEqual(state("a\nb\nd", "a\nX\nY\nd"), { status: ["same", "modified", "added", "same"], deletionsBefore: new Set() });
});

test("stripTrailingWhitespace trims each line's end only", () => {
  assert.equal(stripTrailingWhitespace("  x = 1  \n\ty\t\n"), "  x = 1\n\ty\n");
});
