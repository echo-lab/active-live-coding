import { test, expect, setEditorText, expectEditorText, line } from "./fixtures.js";

const fileTab = (page, name) => page.locator("#file-tabs .file-tab", { hasText: name });
const treeRow = (page, name) => page.locator("#file-tree-panel .file-tree-row", { hasText: name });

test("the student follows the instructor's active file until they pick their own", async ({ instructor, student }) => {
  await setEditorText(instructor, "# main");
  await expectEditorText(student, "# main");
  await instructor.getByRole("button", { name: "New file" }).click();
  await instructor.locator(".file-tree-input").fill("other.py");
  await instructor.locator(".file-tree-input").press("Enter");
  await expect(fileTab(instructor, "other.py")).toHaveClass(/\bselected\b/);
  await setEditorText(instructor, "# other");

  // Following: the student's active file is the instructor's.
  await expect(fileTab(student, "other.py")).toHaveClass(/\bselected\b/);
  await expectEditorText(student, "# other");
  await fileTab(instructor, "main.py").click();
  await expect(fileTab(student, "main.py")).toHaveClass(/\bselected\b/);

  // Opening another file stops following.
  const followBtn = student.getByRole("button", { name: "Follow instructor" });
  await expect(followBtn).toBeHidden();
  await treeRow(student, "other.py").click();
  await expect(followBtn).toBeVisible();
  await fileTab(instructor, "other.py").click();
  await fileTab(instructor, "main.py").click();
  await expect(fileTab(instructor, "main.py")).toHaveClass(/\bselected\b/);
  await expect(fileTab(student, "other.py")).toHaveClass(/\bselected\b/);

  // "Follow instructor" jumps back to their file.
  await followBtn.click();
  await expect(fileTab(student, "main.py")).toHaveClass(/\bselected\b/);
  await expect(followBtn).toBeHidden();
});

test("with 'Keep instructor in view' on, the student's editor scrolls to the instructor's cursor", async ({ instructor, student }) => {
  await student.getByRole("button", { name: "Settings" }).click();
  await student.locator("label", { hasText: "Keep instructor in view" }).click();
  await expect(student.locator("#auto-scroll-checkbox")).toBeChecked();
  await student.keyboard.press("Escape");

  const lines = Array.from({ length: 150 }, (_, i) => `x${i + 1} = ${i + 1}`).join("\n");
  await setEditorText(instructor, lines);
  await expectEditorText(student, lines);

  // Only "is it on screen", never exact scroll offsets.
  await instructor.keyboard.press("ControlOrMeta+Home");
  await expect(line(student, "x1 = 1")).toBeInViewport();
  await instructor.keyboard.press("ControlOrMeta+End");
  await expect(line(student, "x150 = 150")).toBeInViewport();
  await expect(line(student, "x1 = 1")).not.toBeInViewport();
});
