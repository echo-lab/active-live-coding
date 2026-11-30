import { test, expect, setEditorText, expectEditorText, createPoll, livePoll } from "./fixtures.js";

test("after the session ends, the review page shows the lecture's code and activities", async ({ browser, instructor, instructorContext, student }) => {
  await setEditorText(instructor, "x = 1\nprint(x + 1)");
  await expectEditorText(student, "x = 1\nprint(x + 1)");
  await createPoll(instructor, { onLine: "print(x + 1)", question: "What does this print?" });
  await livePoll(student).getByPlaceholder("Your answer...").fill("2");
  await livePoll(student).getByRole("button", { name: "Submit" }).click();
  await expect(livePoll(student)).toContainText("Submitted");
  await livePoll(instructor).getByRole("button", { name: "Finish" }).click();

  // Copy the review link from the settings menu, then end the session.
  await instructorContext.grantPermissions(["clipboard-read", "clipboard-write"]);
  await instructor.getByRole("button", { name: "Settings" }).click();
  await instructor.getByRole("button", { name: "Copy review link" }).click();
  await expect(instructor.getByRole("button", { name: "Copied!" })).toBeVisible();
  const reviewUrl = await instructor.evaluate(() => navigator.clipboard.readText());
  expect(reviewUrl).toContain("/pages/review-lecture.html?id=");
  await instructor.getByRole("button", { name: "End session" }).click();
  await expect(instructor.locator("#session-ended-warning")).toBeVisible();

  // Anyone with the link can open it.
  const context = await browser.newContext();
  const review = await context.newPage();
  const errors = [];
  review.on("pageerror", (err) => errors.push(err.message));
  await review.goto(reviewUrl);
  await expect(review.locator("#code-containers")).toContainText("print(x + 1)");
  await expect(review.locator("#review-error")).toBeHidden();
  await review.locator("#open-activities-panel").click();
  await expect(review.locator(".activity-row", { hasText: "What does this print?" })).toBeVisible();
  expect(errors).toEqual([]);
  await context.close();
});
