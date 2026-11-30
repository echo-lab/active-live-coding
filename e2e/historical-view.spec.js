import {
  test, expect, setEditorText, expectEditorText, versionBlocks, createCodeExercise,
  submitCodeAnswer,
} from "./fixtures.js";

const CODE = "def double(x):\n    return x\n\nprint(double(2))";

test("a removed code exercise opens in the historical view, and 'Return to live' goes back", async ({ instructor, student }) => {
  await setEditorText(instructor, CODE);
  await expectEditorText(student, CODE);
  const block = await createCodeExercise(instructor, { fromText: "def double", toText: "return x" });
  await submitCodeAnswer(student, versionBlocks(student), "def double(x):\n    return x * 2");
  await block.getByRole("button", { name: "finish exercise" }).click();
  await expect(instructor.locator("#activities-code-exercise")).toBeVisible();

  // Remove the block and rewrite the file, so the exercise's code only exists in history.
  await block.getByTitle("Dissolve version block").click();
  await expect(versionBlocks(instructor)).toHaveCount(0);
  await setEditorText(instructor, "# rewritten");

  // Back to the list, then open the (now "removed") exercise.
  await instructor.locator("#activities-code-exercise .breadcrumb-back").click();
  const row = instructor.locator(".activity-row", { hasText: "def double(x):" });
  await expect(row).toContainText("removed");
  await row.click();

  const historical = instructor.locator("#historical-code-container");
  await expect(historical).toBeVisible();
  await expect(historical).toContainText("Viewing a past version");
  await expect(historical.locator(".historical-editor-mount")).toContainText("return x");
  await expect(instructor.locator("#code-containers")).toBeHidden();

  await historical.getByRole("button", { name: "Return to live" }).click();
  await expect(historical).toBeHidden();
  await expectEditorText(instructor, "# rewritten");
});
