import { test, expect, editor, setEditorText, expectEditorText } from "./fixtures.js";

const treeRow = (page, name) => page.locator("#file-tree-panel .file-tree-row", { hasText: name });
const fileTab = (page, name) => page.locator("#file-tabs .file-tab", { hasText: name });

test("files: create, edit, rename, and delete, with the student's tree and tabs following", async ({ instructor, student }) => {
  await setEditorText(instructor, "import helpers");
  await expectEditorText(student, "import helpers");

  // Create a file: it opens for the instructor, and the following student switches to it.
  await instructor.getByRole("button", { name: "New file" }).click();
  await instructor.locator(".file-tree-input").fill("helpers.py");
  await instructor.locator(".file-tree-input").press("Enter");
  await expect(fileTab(instructor, "helpers.py")).toHaveClass(/\bselected\b/);
  await expect(treeRow(student, "helpers.py")).toBeVisible();
  await expect(fileTab(student, "helpers.py")).toBeVisible();

  // Edits go to the new file only.
  await setEditorText(instructor, "def helper():\n    return 42");
  await expectEditorText(student, "def helper():\n    return 42");
  await fileTab(instructor, "main.py").click();
  await expectEditorText(student, "import helpers");

  // Rename.
  await treeRow(instructor, "helpers.py").click({ button: "right" });
  await instructor.getByRole("button", { name: "Rename" }).click();
  await instructor.locator(".file-tree-input").fill("utils.py");
  await instructor.locator(".file-tree-input").press("Enter");
  await expect(treeRow(student, "utils.py")).toBeVisible();
  await expect(treeRow(student, "helpers.py")).toHaveCount(0);
  await treeRow(student, "utils.py").click();
  await expectEditorText(student, "def helper():\n    return 42");

  // Delete (the confirm() is accepted by the fixture).
  await treeRow(instructor, "utils.py").click({ button: "right" });
  await instructor.getByRole("button", { name: "Delete" }).click();
  await expect(treeRow(instructor, "utils.py")).toHaveCount(0);
  await expect(treeRow(student, "utils.py")).toHaveCount(0);
  await expect(fileTab(student, "utils.py")).toHaveCount(0);
  await expect(editor(student)).toBeVisible();
});
