import {
  test, expect, editor, openStudent, setEditorText, expectEditorText, typeAtEnd, versionBlocks,
  createPoll, livePoll, createCodeExercise,
} from "./fixtures.js";

const CODE = "def double(x):\n    return x\n\nprint(double(2))";

const activityRow = (page, text) => page.locator(".activity-row", { hasText: text });

// The delete button only shows while hovering the row.
async function deleteActivity(page, text) {
  await activityRow(page, text).hover();
  await activityRow(page, text).getByRole("button", { name: "Delete activity" }).click();
}

async function openActivities(page) {
  await page.locator("#open-activities-panel").click();
  await expect(page.locator("#activities-container")).toBeVisible();
}

test.beforeEach(async ({ instructor, student }) => {
  await setEditorText(instructor, CODE);
  await expectEditorText(student, CODE);
});

test("deleting a poll removes it for the student", async ({ instructor, student }) => {
  await createPoll(instructor, { onLine: "print(double(2))", question: "What does this print?" });
  await expect(livePoll(student)).toBeVisible();

  await openActivities(instructor);
  await deleteActivity(instructor, "What does this print?");
  await expect(activityRow(instructor, "What does this print?")).toHaveCount(0);
  await expect(livePoll(instructor)).toHaveCount(0);
  await expect(livePoll(student)).toHaveCount(0);
  await openActivities(student);
  await expect(activityRow(student, "What does this print?")).toHaveCount(0);
});

test("deleting a code exercise removes its block for the student, keeping the original code", async ({ instructor, student }) => {
  await createCodeExercise(instructor, { fromText: "def double", toText: "return x" });
  await expect(versionBlocks(student)).toHaveCount(1);

  await openActivities(instructor);
  await deleteActivity(instructor, "def double(x):");
  await expect(activityRow(instructor, "def double(x):")).toHaveCount(0);
  await expect(versionBlocks(instructor)).toHaveCount(0);
  await expect(versionBlocks(student)).toHaveCount(0);
  await expectEditorText(student, CODE);
});

test("dissolving a version block removes it for the student", async ({ instructor, student }) => {
  const block = await createCodeExercise(instructor, { fromText: "def double", toText: "return x" });
  await expect(versionBlocks(student)).toHaveCount(1);
  await block.getByTitle("Dissolve version block").click();
  await expect(versionBlocks(instructor)).toHaveCount(0);
  await expect(versionBlocks(student)).toHaveCount(0);
  await expectEditorText(student, CODE);
});

test("ending the session: the instructor's page goes read-only, and the lecture can't be joined", async ({ instructor, student, newStudentContext, lectureId }) => {
  await instructor.getByRole("button", { name: "Settings" }).click();
  await instructor.getByRole("button", { name: "End session" }).click();
  await expect(instructor.locator("#session-ended-warning")).toBeVisible();
  await expect(instructor.getByRole("button", { name: "End session" })).toBeDisabled();

  // Edits after the end don't reach the student.
  await typeAtEnd(instructor, "\n# after the end");
  await expect(editor(instructor)).not.toContainText("# after the end");
  await expectEditorText(student, CODE);
  await expect(student.locator("#follow-instructor-btn")).toBeHidden();

  // The lecture ID can't be joined any more.
  const page = await (await newStudentContext()).newPage();
  await page.goto("/pages/student-page.html");
  await page.locator(".modal input").fill(lectureId);
  await page.locator("#fetch-session").click();
  await expect(page.locator("#load-session-error")).toContainText("does not exist");
});
