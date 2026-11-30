import { test, expect, editor, editorText, expectEditorText, typeAtEnd, setEditorText, line } from "./fixtures.js";

test("the instructor's typing shows up in the student's editor", async ({ instructor, student }) => {
  await typeAtEnd(instructor, "def greet(name):\n    return 'hi ' + name\n");
  await expect(line(student, "return 'hi ' + name")).toBeVisible();
  // The whole file matches, not just the visible part.
  await expectEditorText(student, await editorText(instructor));
});

test("deleting and replacing text syncs too", async ({ instructor, student }) => {
  await setEditorText(instructor, "a = 1\nb = 2\nc = 3");
  await expectEditorText(student, "a = 1\nb = 2\nc = 3");
  await line(instructor, "b = 2").click();
  await instructor.keyboard.press("End");
  await instructor.keyboard.press("Backspace");
  await instructor.keyboard.type("20");
  await expectEditorText(student, "a = 1\nb = 20\nc = 3");
});

test("the student's editor is read-only", async ({ instructor, student }) => {
  await setEditorText(instructor, "x = 1");
  await expectEditorText(student, "x = 1");
  await expect(editor(student).locator(".cm-content").first()).toHaveAttribute("contenteditable", "false");
});
