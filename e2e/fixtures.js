// Shared setup for the browser smoke tests.
//
// Every test gets its own lecture (`lectureId`), so tests can run in parallel against one server.
// The `instructor` and `student` fixtures are pages already joined to that lecture, each in its own
// browser context (= its own localStorage, so its own user id). For a second student, a second tab,
// or a late joiner, use `openStudent` / `openInstructor` directly.
//
// Pages fail the test on any uncaught page error or alert() (the app reports failed requests with
// alert). confirm() dialogs are accepted.
import { test as base, expect } from "@playwright/test";

export { expect };

// Instructor settings that would otherwise add fake responses or call OpenAI (see utils.js).
async function newInstructorContext(browser) {
  const context = await browser.newContext();
  await context.addInitScript(() => {
    localStorage.setItem("should_simulate_responses", "false");
    localStorage.setItem("group_responses", "false");
  });
  return context;
}

// A student who has already answered the consent form and entered an email.
async function newStudentContext(browser) {
  const context = await browser.newContext();
  await context.addInitScript(() => {
    localStorage.setItem("user_email", "student@example.com");
    localStorage.setItem("consent_choice", "false");
  });
  return context;
}

// Collects uncaught errors and alerts on `page`; checkPage() fails the test if there were any.
const problemsByPage = new WeakMap();
function watch(page) {
  const problems = [];
  problemsByPage.set(page, problems);
  page.on("pageerror", (err) => problems.push(`page error: ${err.message}`));
  page.on("dialog", async (dialog) => {
    if (dialog.type() === "alert") problems.push(`alert: ${dialog.message()}`);
    await dialog.accept();
  });
  return page;
}

// Opens the instructor page in `context` and starts (or rejoins) `lectureId`.
export async function openInstructor(context, lectureId) {
  const page = watch(await context.newPage());
  await page.goto("/pages/instructor.html");
  await page.locator("#session-name-input").fill(lectureId);
  await page.locator("#start-session-modal-btn").click();
  await expect(editor(page)).toBeVisible();
  return page;
}

// Opens the student page in `context` and joins `lectureId`.
//
// The student page shows the lecture before the server has put its socket in the lecture's room
// (JOIN_SESSION has no acknowledgement), and an edit relayed in that gap is missed until the
// instructor's next edit. So before typing anything the student should receive, pass `instructor`
// and the number of distinct students expected once this one has joined: this then waits until the
// instructor's page counts them, which the server only does once they are in the room.
export async function openStudent(context, lectureId, { instructor = null, studentCount = null } = {}) {
  const page = watch(await context.newPage());
  await page.goto("/pages/student-page.html");
  await page.locator(".modal input").fill(lectureId);
  await page.locator("#fetch-session").click();
  await expect(editor(page)).toBeVisible();
  if (instructor && studentCount != null) await expectStudentCount(instructor, studentCount);
  return page;
}

// Waits until the instructor's "N students connected" chip shows `count`.
export async function expectStudentCount(instructor, count) {
  const text = count === 0 ? "No students connected" : `${count} ${count === 1 ? "student" : "students"} connected`;
  await expect(instructor.locator("#student-count")).toHaveText(text);
}

export const test = base.extend({
  lectureId: async ({}, use, testInfo) => {
    await use(`e2e-${testInfo.workerIndex}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`);
  },
  instructorContext: async ({ browser }, use) => {
    const context = await newInstructorContext(browser);
    await use(context);
    await context.close();
  },
  studentContext: async ({ browser }, use) => {
    const context = await newStudentContext(browser);
    await use(context);
    await context.close();
  },
  // Another student, for tests that need two.
  newStudentContext: async ({ browser }, use) => {
    const contexts = [];
    await use(async () => {
      const context = await newStudentContext(browser);
      contexts.push(context);
      return context;
    });
    for (const context of contexts) await context.close();
  },
  instructor: async ({ instructorContext, lectureId }, use) => {
    const page = await openInstructor(instructorContext, lectureId);
    await use(page);
    checkPage(page);
  },
  student: async ({ studentContext, lectureId, instructor }, use) => {
    const page = await openStudent(studentContext, lectureId, { instructor, studentCount: 1 });
    await use(page);
    checkPage(page);
  },
});

// Fails the test if `page` had an uncaught error or an alert.
export function checkPage(page) {
  expect(problemsByPage.get(page) ?? [], `problems on ${page.url()}`).toEqual([]);
}

// MARK: Editors

// The active file's editor.
export function editor(page) {
  return page.locator("#code-containers > .file-editor:visible > .cm-editor");
}

// The full text of the active file's editor (including lines scrolled out of view, which
// CodeMirror doesn't render). Uses CodeMirror's own DOM -> view link, as EditorView.findFromDOM does.
export async function editorText(page) {
  return editor(page).evaluate((el) => el.querySelector(".cm-content").cmTile.root.view.state.doc.toString());
}

// Polls editorText until it equals `expected`.
export async function expectEditorText(page, expected, options) {
  await expect.poll(() => editorText(page), options).toBe(expected);
}

// Puts the cursor at the end of the active file and types `text` (instructor only).
export async function typeAtEnd(page, text) {
  await editor(page).locator(".cm-content").first().click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(text);
}

// Replaces the active file's content with `text`, as one paste-like insert (typing it would
// auto-indent). Instructor only.
export async function setEditorText(page, text) {
  await editor(page).locator(".cm-content").first().click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.insertText(text);
  await expectEditorText(page, text);
}

// The line of the active file's editor that contains `text`.
export function line(page, text) {
  return editor(page).locator(":scope > .cm-scroller > .cm-content > .cm-line", { hasText: text });
}

// Selects whole lines, from the line containing `fromText` through the one containing `toText`,
// then opens the editor's right-click menu and picks `item` ("Ask question" or "Ask for code").
export async function rightClickMenu(page, { fromText, toText = fromText, item }) {
  await line(page, toText).click(); // a click right of the text puts the cursor at the line's end
  await line(page, fromText).click({ position: { x: 1, y: 5 }, modifiers: ["Shift"] });
  await line(page, fromText).click({ button: "right" });
  await page.locator(".cm-tooltip-version-option", { hasText: item }).click();
}

// MARK: Polls

// Right-click a line -> "Ask question", type the question, and add choices if given.
export async function createPoll(instructor, { onLine, question, choices = [] }) {
  await rightClickMenu(instructor, { fromText: onLine, item: "Ask question" });
  const popover = instructor.locator(".poll-popover", { hasText: "Create poll" });
  await popover.locator(".poll-popover-prompt").fill(question);
  if (choices.length) {
    await popover.getByRole("button", { name: "+ Choices" }).click();
    const inputs = popover.locator(".poll-mcq-input");
    for (let i = 0; i < choices.length; i++) {
      if (i >= (await inputs.count())) await popover.getByRole("button", { name: "+ Add choice" }).click();
      await inputs.nth(i).fill(choices[i]);
    }
  }
  await popover.getByRole("button", { name: "Ask class" }).click();
  await expect(popover).toBeHidden();
}

// The live poll's popover (the instructor's has a Finish button, the student's an answer box).
export const livePoll = (page) => page.locator(".poll-popover", { hasText: "Live poll" });

// MARK: Version Blocks

// The Version Blocks in the active file -- each one's toolbar (its tabs and buttons). A block's code
// is part of the file's editor (see blockText).
export function versionBlocks(page) {
  return editor(page).locator(".cm-vb-toolbar");
}

// Selects whole lines and starts a code exercise on them ("Ask for code"). Returns the new block.
export async function createCodeExercise(instructor, { fromText, toText = fromText }) {
  const countBefore = await versionBlocks(instructor).count();
  await rightClickMenu(instructor, { fromText, toText, item: "Ask for code" });
  await expect(versionBlocks(instructor)).toHaveCount(countBefore + 1);
  return versionBlocks(instructor).nth(countBefore);
}

// The code shown in the active file's `index`-th Version Block (the selected variant, or the
// student's answer), read from the block's lines in the editor. Null if there's no such block.
export async function blockText(page, index = 0) {
  return editor(page).evaluate((el, index) => {
    const groups = [];
    let current = null;
    for (const child of el.querySelector(".cm-content").children) {
      if (child.matches(".cm-vb-toolbar") || child.querySelector(".cm-vb-toolbar")) groups.push((current = []));
      else if (child.classList.contains("cm-vb-line") && current) current.push(child.textContent);
      else current = null;
    }
    return groups[index]?.join("\n") ?? null;
  }, index);
}

// Polls blockText until it contains `expected`.
export async function expectBlockText(page, expected, index = 0) {
  await expect.poll(() => blockText(page, index)).toContain(expected);
}

// Replaces the student's answer (shown in the active file's first block) and submits it.
export async function submitCodeAnswer(page, block, code) {
  const lines = editor(page).locator(":scope > .cm-scroller > .cm-content > .cm-line.cm-vb-line");
  const count = await lines.count();
  await lines.first().click({ position: { x: 2, y: 5 } });
  await page.keyboard.press("Home");
  for (let i = 1; i < count; i++) await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+End");
  await page.keyboard.insertText(code);
  await expectBlockText(page, code);
  await block.getByRole("button", { name: "Submit" }).click();
  await expect(block.getByRole("button", { name: "Resubmit" })).toBeVisible();
}

// MARK: Reloading

// Reloads the instructor page and rejoins `lectureId`.
export async function reloadInstructor(page, lectureId) {
  await page.reload();
  await page.locator("#session-name-input").fill(lectureId);
  await page.locator("#start-session-modal-btn").click();
  await expect(editor(page)).toBeVisible();
}

// Reloads the student page and rejoins `lectureId`.
export async function reloadStudent(page, lectureId) {
  await page.reload();
  await page.locator(".modal input").fill(lectureId);
  await page.locator("#fetch-session").click();
  await expect(editor(page)).toBeVisible();
}
