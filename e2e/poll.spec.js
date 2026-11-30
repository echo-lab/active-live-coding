import { test, expect, setEditorText, expectEditorText, createPoll, livePoll } from "./fixtures.js";

test.beforeEach(async ({ instructor, student }) => {
  await setEditorText(instructor, "x = 1\nprint(x + 1)");
  await expectEditorText(student, "x = 1\nprint(x + 1)");
});

test("free-response poll: student answers, edits the answer, instructor sees it after finishing", async ({ instructor, student }) => {
  await createPoll(instructor, { onLine: "print(x + 1)", question: "What does this print?" });

  const studentPoll = livePoll(student);
  await expect(studentPoll).toContainText("What does this print?");
  await studentPoll.getByPlaceholder("Your answer...").fill("1");
  await studentPoll.getByRole("button", { name: "Submit" }).click();
  await expect(studentPoll).toContainText("Submitted");

  // Edit the answer.
  await studentPoll.getByPlaceholder("Your answer...").fill("2");
  await studentPoll.getByRole("button", { name: "Update Answer" }).click();
  await expect(studentPoll.getByRole("button", { name: "Update Answer" })).toBeDisabled();

  await expect(livePoll(instructor).locator(".poll-response-count")).toContainText("1");
  await livePoll(instructor).getByRole("button", { name: "Finish" }).click();

  // Finishing opens the poll's answers in the activities panel.
  const answers = instructor.locator("#activities-poll");
  await expect(answers).toBeVisible();
  await expect(answers.locator(".answer-display-pre")).toHaveText(["2"]);

  // The student sees that the poll ended, with their answer.
  await expect(livePoll(student)).toBeHidden();
  await expect(student.locator(".poll-popover")).toContainText("2");
});

test("multiple-choice poll: student picks a choice, instructor sees the results", async ({ instructor, student }) => {
  await createPoll(instructor, { onLine: "print(x + 1)", question: "What does this print?", choices: ["1", "2", "3"] });

  const studentPoll = livePoll(student);
  await expect(studentPoll.locator(".poll-mcq-choice-item")).toHaveCount(3);
  await studentPoll.locator(".poll-mcq-choice-item", { hasText: "3" }).click();
  await studentPoll.getByRole("button", { name: "Submit" }).click();
  await expect(studentPoll.locator(".poll-mcq-choice-item", { hasText: "3" })).toContainText("your answer");

  // Change the answer.
  await studentPoll.locator(".poll-mcq-choice-item", { hasText: "2" }).click();
  await studentPoll.getByRole("button", { name: "Update Answer" }).click();
  await expect(studentPoll.locator(".poll-mcq-choice-item", { hasText: "2" })).toContainText("your answer");

  await livePoll(instructor).getByRole("button", { name: "Finish" }).click();
  const results = instructor.locator("#activities-mcq");
  await expect(results).toBeVisible();
  await expect(results).toContainText("100% (1)");
  await expect(results).toContainText("0% (0)");
});
