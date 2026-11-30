import { test, expect, setEditorText, expectEditorText, versionBlocks, createCodeExercise, answerEditor, submitCodeAnswer } from "./fixtures.js";

const CODE = "def double(x):\n    return x\n\nprint(double(2))";

test("code exercise: student submits a variant, instructor adds it as a variant", async ({ instructor, student }) => {
  await setEditorText(instructor, CODE);
  await expectEditorText(student, CODE);

  const block = await createCodeExercise(instructor, { fromText: "def double", toText: "return x" });
  const tabs = block.locator(".cm-version-block-tab");
  const tabCountBefore = await tabs.count();

  // The student gets the block with their own editable variant.
  const studentBlock = versionBlocks(student);
  await expect(studentBlock).toHaveCount(1);
  await expect(studentBlock.locator(".cm-version-block-tab.my-answer")).toBeVisible();
  await expect(answerEditor(studentBlock)).toContainText("return x");
  await submitCodeAnswer(student, studentBlock, "def double(x):\n    return x * 2");

  // The instructor sees the submission come in. While live, the panel hides it until asked.
  await expect(block.locator(".cm-version-block-response-count")).toContainText("1 responses");
  const responses = instructor.locator("#activities-code-exercise");
  await instructor.locator("#open-activities-panel").click();
  await instructor.locator(".activity-row", { hasText: "def double(x):" }).click();
  await expect(responses).toBeVisible();
  await expect(responses.locator(".summary-response")).toHaveCount(0);
  await responses.getByRole("button", { name: "Show · 1" }).click();
  await expect(responses.locator(".summary-response")).toHaveCount(1);

  // Finishing shows all the submissions.
  await block.getByRole("button", { name: "finish exercise" }).click();
  await expect(responses).toBeVisible();
  await expect(responses.locator(".summary-response")).toHaveCount(1);
  await expect(responses.locator(".summary-response")).toContainText("return x * 2");

  // Adding the response as a variant adds a tab to the block, for the instructor and the student.
  await responses.getByTitle("Add to code editor as a new variant").click();
  await expect(tabs).toHaveCount(tabCountBefore + 1);
  await expect(block.locator(".cm-version-block-editor:visible .cm-content")).toContainText("return x * 2");
  await expect(studentBlock.locator(".cm-version-block-tab:not(.my-answer)")).toHaveCount(tabCountBefore + 1);
});
