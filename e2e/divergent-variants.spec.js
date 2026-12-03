// A Version Block's code is part of the file's one editor, and the instructor and a student can
// show different variants (or the student's answer) in it -- so the same instructor edit lands on
// different lines for each of them.
import { test, expect, setEditorText, expectEditorText, editor, line, versionBlocks, createCodeExercise, expectBlockText } from "./fixtures.js";

// The line numbers the gutter shows, top to bottom (CodeMirror's hidden width spacer excluded).
const gutterNumbers = (page) =>
  editor(page).evaluate((el) =>
    [...el.querySelectorAll(".cm-lineNumbers .cm-gutterElement")]
      .filter((g) => g.offsetHeight > 0 && g.textContent.trim() !== "")
      .map((g) => Number(g.textContent)),
  );
const range = (n) => Array.from({ length: n }, (_, i) => i + 1);

// The lines of the active file's first block (in the editor DOM).
const blockLines = (page) => editor(page).locator(":scope > .cm-scroller > .cm-content > .cm-line.cm-vb-line");

test("an edit below a block lands on the right line when the student shows a shorter variant", async ({ instructor, student }) => {
  const before = "def total(xs):\n    s = 0\n";
  const after = "    return s\n\nprint(total([1, 2]))";
  const v0 = "    for x in xs:\n        s += x\n";
  await setEditorText(instructor, before + v0 + after);
  await expectEditorText(student, before + v0 + after);

  // The student lands on their own answer (2 lines, a copy of v0).
  const block = await createCodeExercise(instructor, { fromText: "for x in xs", toText: "s += x" });
  await expectBlockText(student, "for x in xs:");

  // The instructor switches to a new, 4-line variant.
  await block.getByTitle("Add variant").click();
  await expect(blockLines(instructor)).toHaveCount(1); // new variants start empty
  await blockLines(instructor).first().click();
  const v1 = "    for x in xs:\n        if x > 0:\n            s += x\n        print(s)";
  await instructor.keyboard.insertText(v1);
  await expectBlockText(instructor, "if x > 0:");

  // An edit after the block: line 9 for the instructor, line 7 for the student.
  await line(instructor, "print(total").click();
  await instructor.keyboard.press("End");
  await instructor.keyboard.type("  # 3");
  await expectEditorText(instructor, before + v1 + "\n" + after + "  # 3");
  await expectEditorText(student, before + v0 + after + "  # 3");

  // Line numbers run straight through the block, for both.
  await expect.poll(() => gutterNumbers(instructor)).toEqual(range(9));
  await expect.poll(() => gutterNumbers(student)).toEqual(range(7));
});

test("a student's answer is indented by the code around it, and nothing else is editable", async ({ instructor, student }) => {
  const code = "def f(xs):\n    total = 0\n    return total";
  await setEditorText(instructor, code);
  await expectEditorText(student, code);
  await createCodeExercise(instructor, { fromText: "total = 0" });
  await expectBlockText(student, "total = 0");
  await expect(versionBlocks(student).getByText("My Answer")).toBeVisible();

  // Clear the answer, then start a new line: it's indented for the body of `def f`, which only
  // the surrounding code says.
  await blockLines(student).first().click();
  await student.keyboard.press("End");
  for (let i = 0; i < 16; i++) await student.keyboard.press("Backspace");
  await student.keyboard.press("Enter");
  await student.keyboard.type("x = 1");
  await expectBlockText(student, "\n    x = 1");

  // Typing outside the answer does nothing.
  await line(student, "return total").click();
  await student.keyboard.type("zzz");
  await expect(line(student, "return total")).toHaveText("    return total");
});
