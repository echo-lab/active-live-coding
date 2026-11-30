import { test, expect, setEditorText, expectEditorText } from "./fixtures.js";

// Pyodide is downloaded from a CDN on first run, so this needs network access and a long timeout.
test("Run: the instructor's output appears for the instructor and the student", async ({ instructor, student }) => {
  test.setTimeout(120_000);
  const code = "def double(x):\n    return x * 2\n\nprint('result', double(21))";
  await setEditorText(instructor, code);
  await expectEditorText(student, code);

  await instructor.locator("#run-button").click();
  await expect(instructor.locator("#all-code-outputs")).toContainText("result 42", { timeout: 90_000 });
  await expect(student.locator("#all-code-outputs")).toContainText("result 42");

  // Errors show up too.
  await setEditorText(instructor, "print(1 / 0)");
  await instructor.locator("#run-button").click();
  await expect(instructor.locator("#all-code-outputs")).toContainText("ZeroDivisionError", { timeout: 30_000 });
  await expect(student.locator("#all-code-outputs")).toContainText("ZeroDivisionError");
});
