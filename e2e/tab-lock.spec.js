import { test, expect, openInstructor, openStudent, setEditorText, expectEditorText, typeAtEnd, expectStudentCount } from "./fixtures.js";

const staleOverlay = (page) => page.locator(".stale-tab-overlay");

test("a second instructor tab: once one tab edits, the other is locked read-only", async ({ instructor, instructorContext, student, lectureId }) => {
  await setEditorText(instructor, "x = 1");
  const secondTab = await openInstructor(instructorContext, lectureId);
  await expectEditorText(secondTab, "x = 1");

  // The newer tab edits; the older one is now behind and locks itself.
  await typeAtEnd(secondTab, "\ny = 2");
  await expect(staleOverlay(instructor)).toBeVisible();
  await expect(staleOverlay(instructor)).toContainText("changed in another tab");
  await expectEditorText(student, "x = 1\ny = 2");

  // "Keep viewing" leaves the old tab read-only: nothing it does reaches the student.
  await instructor.getByRole("button", { name: "Keep viewing (read-only)" }).click();
  await expect(instructor.locator(".read-only-banner")).toBeVisible();
  await typeAtEnd(instructor, "\nz = 3");
  await typeAtEnd(secondTab, "\nw = 4");
  await expectEditorText(student, "x = 1\ny = 2\nw = 4");
  await expect(staleOverlay(secondTab)).toHaveCount(0);
});

test("a second student tab: the newest tab wins, the older one is locked", async ({ instructor, student, studentContext, lectureId }) => {
  await setEditorText(instructor, "x = 1");
  const secondTab = await openStudent(studentContext, lectureId);
  await expect(staleOverlay(student)).toBeVisible();
  await expect(staleOverlay(student)).toContainText("open in another tab");
  await expect(staleOverlay(secondTab)).toHaveCount(0);

  // The newer tab keeps receiving edits. (The locked tab disconnected; the count is 1 again once
  // the server has seen that and has the new tab in the lecture's room -- see openStudent.)
  await instructor.waitForTimeout(500);
  await expectStudentCount(instructor, 1);
  await typeAtEnd(instructor, "\ny = 2");
  await expectEditorText(secondTab, "x = 1\ny = 2");
});
