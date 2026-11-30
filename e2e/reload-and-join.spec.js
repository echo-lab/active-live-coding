import {
  test, expect, openStudent, setEditorText, expectEditorText, versionBlocks, createPoll, livePoll,
  createCodeExercise, answerEditor, submitCodeAnswer, reloadInstructor, reloadStudent,
} from "./fixtures.js";

const CODE = "def double(x):\n    return x\n\nprint(double(2))";

// A live code exercise on the function and a live poll on the print line.
test.beforeEach(async ({ instructor }) => {
  await setEditorText(instructor, CODE);
  await createCodeExercise(instructor, { fromText: "def double", toText: "return x" });
  await createPoll(instructor, { onLine: "print(double(2))", question: "What does this print?" });
});

test("a student who joins late sees the live poll and code exercise", async ({ studentContext, lectureId }) => {
  const student = await openStudent(studentContext, lectureId);
  await expect(livePoll(student)).toContainText("What does this print?");
  const block = versionBlocks(student);
  await expect(block).toHaveCount(1);
  await expect(answerEditor(block)).toContainText("return x");
  await expect(student.locator("#code-containers")).toContainText("print(double(2))");
});

test("a student who reloads keeps their submitted answers", async ({ student, lectureId }) => {
  await livePoll(student).getByPlaceholder("Your answer...").fill("4");
  await livePoll(student).getByRole("button", { name: "Submit" }).click();
  await expect(livePoll(student)).toContainText("Submitted");
  await submitCodeAnswer(student, versionBlocks(student), "def double(x):\n    return 2 * x");

  await reloadStudent(student, lectureId);
  await expect(livePoll(student).getByPlaceholder("Your answer...")).toHaveValue("4");
  await expect(livePoll(student)).toContainText("Submitted");
  await expect(answerEditor(versionBlocks(student))).toContainText("return 2 * x");
  await expect(versionBlocks(student).getByRole("button", { name: "Resubmit" })).toBeVisible();
});

test("an instructor who reloads gets their code, blocks, variants, and polls back", async ({ instructor, student, lectureId }) => {
  const block = versionBlocks(instructor);
  const tabs = block.locator(".cm-version-block-tab");
  const tabCount = (await tabs.count()) + 1;
  await block.getByTitle("Add variant").click();
  await expect(tabs).toHaveCount(tabCount);

  await reloadInstructor(instructor, lectureId);
  await expect(instructor.locator("#code-containers")).toContainText("print(double(2))");
  await expect(versionBlocks(instructor)).toHaveCount(1);
  await expect(versionBlocks(instructor).locator(".cm-version-block-tab")).toHaveCount(tabCount);
  await expect(livePoll(instructor)).toContainText("What does this print?");
  await expect(versionBlocks(instructor).getByRole("button", { name: "finish exercise" })).toBeVisible();

  // The reloaded tab can still edit.
  await instructor.locator("#code-containers .cm-line", { hasText: "print(double(2))" }).click();
  await instructor.keyboard.press("End");
  await instructor.keyboard.type("  # 4");
  await expect(student.locator("#code-containers")).toContainText("print(double(2))  # 4");
});
