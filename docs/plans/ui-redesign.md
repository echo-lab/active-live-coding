# UI redesign: left activity bar + activities panel rework

Hand-off plan for implementing parts of the Figma prototypes. Do the work in **three separate changes** (one per session or PR), in order. Each one should leave the app working on all three pages.

- Figma file: https://www.figma.com/design/OA8yDYnArZqd4mhyvOUHl0. The "Prototypes" page has frames 01–09; the "Components" page has the parts.
- Frames that matter for this plan: **01** (Files open), **02** (nothing open), **03** (Activities list), **04** (free-response poll detail with breadcrumb header), **05** (MCQ results in the panel).
- Everything else in Figma is **out of scope** unless this document says otherwise (see "Not doing" at the end).

## Status

| Change | Status |
|---|---|
| 1. Activity bar (Files + Activities) | **Done** (2026-11-24). See "Change 1: as built" below for where it differs from the steps. |
| 2. Settings in the activity bar + top-bar tweaks | **Done** (2026-11-24). See "Change 2: as built" below. |
| 3. Activities panel contents (list + detail) | **Done** (2026-11-24). See "Change 3: as built" below. |
| Later CSS cleanup | Not started |

### Partial revert (2026-11-26)

The user kept Change 3 (activities panel contents), the student-count chip and Follow instructor at the top right. The **layout** parts of Changes 1 and 2 were reverted on top of HEAD. Where this document disagrees with the list below, the list is what's built:

- **No activity bar.** `SidePanel` is gone. `side-panel.js` was replaced by `file-tree-sidebar.js`.
- **File tree:** its own column (`aside#file-tree-sidebar` > `#file-tree-panel`), shown or hidden by `#file-tree-toggle`, a sidebar icon left of the logo in the topbar. `FileTreeSidebar` remembers the visibility (`file_tree_hidden`) and the width (`side_panel_width_files`, 160–360px). While the tree is hidden, the toggle is FileTreeView's stand-in for the instructor badge and glow.
- **Settings:** the gear dropdown is back at the top right (`#settings-menu-btn`, `#settings-menu`, `setupDropdownMenu`). It keeps Change 2's grouping and labels (`.settings-dropdown-group`, `.settings-dropdown-item`).
- **Activities panel:** back in `.parent-container`'s grid on the right, using the a7bef4e mechanics:
  - `makeActivitiesPanelResizable`, which now also returns `isOpen()`;
  - the `#resize-activities` gutter and the slide/fade animation;
  - the "« Activities" button at the end of `#code-tabs`, which carries the live-exercise count (`.activities-badge`);
  - collapsed on every page load.
  - The list header and the detail breadcrumb have a × (`.side-panel-close`). On the instructor page it calls `InstructorActivitiesPanel.close()`; on student and review it calls `returnToLive()` and then closes.
- **"Add as variant"** points left again (⇤).

## Ground rules for the implementing agent

- **Ask the user whenever something is unclear**, including things this plan didn't anticipate. Don't guess on UX decisions.
- **Never create git commits.** When a change is ready, tell the user and they will commit it.
- Read `CLAUDE.md` first. Run the app with `npm run dev`.
- Every change must work on **all three pages** that share this layout:
  - instructor: `pages/instructor.html` + `src/client/instructor.js`
  - student: `pages/student-page.html` + `src/client/student-page.js`
  - review: `pages/review-lecture.html` + `src/client/review-lecture.js`. This page uses the student panel in `reviewMode`, has no settings menu, and has no live socket (`noopSocket`).
- Keep the **Run button where it is** (in `#resize-console`, above the output).
- Match the existing visual language (style.css). The brand color is `#646cff`. Inline SVG icons follow the pattern of `NEW_FILE_ICON` / `NEW_FOLDER_ICON` in `file-tree.js`.

## CSS: limit added complexity, and remove what you replace

The CSS is hard to follow.
- `style.css` is about 3,000 lines with no design tokens: `#646cff` is hard-coded about 30 times.
- Page-scoped overrides (`#instructor-interface …`, `#student-page-interface …`) are split across `style.css` and `style-student-page.css`.
- Section headers use several comment styles.
- Some sections may be legacy (e.g. "Activity type toggle (Text / Code / Fork)", "Create view").

CSS is imported per page in the JS entry points: `instructor.js`, `student-page.js`, `review-lecture.js`.

Rules for these changes:

1. **New file for the new UI.** Put the activity bar, side panel, settings panel and activities panel (list + detail) styles in one new file, e.g. `src/client/style-side-panel.css`, imported by all three page entry points.
   - When you rewrite an existing rule for these areas, *move* it into this file rather than leaving it in `style.css`.
   - Group the file into sections with one header style: `/* MARK: Activity bar */`, `/* MARK: Activities list */`, and so on (the same `MARK:` convention the JS uses).
2. **Small token set.** Add CSS custom properties on `:root` in `style.css`, covering only what these changes use:
   - brand (`#646cff` + hover)
   - text default and muted
   - border
   - panel and chrome surfaces
   - the live/done/removed status colors from Change 3b
   Use the tokens in every rule you write or touch. **Don't** do a global find-and-replace of hex values across untouched rules; that's a separate cleanup.
3. **Delete what you replace, in the same change.** This includes:
   - the right-hand grid columns and `.collapsed` / `.panel-animating` rules
   - `.file-tree-panel.collapsed*`
   - `#open-activities-panel`, `#resize-activities`
   - `.settings-dropdown*` (if unused)
   - `.poll-activity-header` / `.poll-back-btn` (once the breadcrumb replaces them)
   - the `.anchor-deleted` fade rules
   Before deleting any selector, grep for the class/ID in `src/client/*.js` and `pages/**/*.html`, since many class names are built in JS.
4. **Prefer one rule plus a modifier class over page-scoped overrides.** Only use `#instructor-interface` / `#student-page-interface` scoping for things that really differ per page. Style new elements with classes, not IDs. Don't add `!important`.
5. **Don't clean up beyond the areas you're changing.** If you spot dead or duplicated CSS elsewhere, list it in your final report for a later cleanup pass instead of fixing it.
6. **Report the CSS line delta** for each change (lines added and removed per file), so the user can see whether complexity went down.

## How the layout works today (read this before changing anything)

- `#workspace-row` is a flex row containing `aside#file-tree-panel` and `.parent-container`. The CSS lives around `style.css:2489` ("The file tree sits beside .parent-container in a flex row…").
- **File tree** (`src/client/file-tree.js`, `FileTreeView`):
  - It builds its own header: a `«`/`»` toggle button (`this.toggleBtn`), the "Files" title, and new-file/new-folder actions.
  - `setCollapsed()` adds `.collapsed`, which shrinks the panel to the thin strip the user dislikes. The state is persisted with `readPref`/`writePref` (`COLLAPSED_STORAGE_KEY`).
  - It has its own width resizer (`_setUpResizer`, `--file-tree-width`, `WIDTH_STORAGE_KEY`).
  - **Awareness/badge gotcha:** while collapsed, the toggle button stands in for the rows as the target of awareness marks and the red exercise badge (`_applyMarks`, and the lookup around file-tree.js:230 that returns `this.toggleBtn` when collapsed). See also `instructor-awareness-config.js` ("the collapsed tree's toggle").
- **Activities panel** sits *inside* `.parent-container`'s CSS grid, as columns 2–3: `#resize-activities` gutter + `#activities-container`.
  - It's opened and closed by `makeActivitiesPanelResizable()` in `shared-interactions.js` (~line 658), which returns `{openPanel, closePanel}`. Each page passes `#open-activities-panel` (the "« Activities" button in `#code-tabs`) as its opener.
  - Grid CSS: `#instructor-interface .parent-container` (style.css ~926) and `#student-page-interface .parent-container` (style-student-page.css ~10), plus the `.collapsed` / `.panel-animating` rules.
- **Instructor panel logic** (`activities-panel.js`, `InstructorActivitiesPanel`, ~line 851):
  - Three views toggled by `_showView("list" | "poll" | "code-exercise")`: `#activities-list`, `#activities-poll`, `#activities-code-exercise`.
  - It receives `openPanel` / `closePanel` from `instructor.js` (~line 364). `openToList()` is wired to `#open-activities-panel`.
  - Detail views use `buildActivityHeader()` (~line 721): "← Back to list", "Show in code", "×".
  - `PollExerciseWidget` (free-response summary) and `CodeExerciseSummaryWidget` render the detail views.
  - MCQ results currently live **only** in the editor popover (`InstructorPollCompletePopover`, `poll-complete-popover.js`). `_openFinished` only opens the panel for type `POLL`.
- **Student panel** (`StudentActivitiesPanel`, ~line 97) uses `#student-activities-list*`, with a close button `#student-activities-list-close` wired in `student-page.js` / `review-lecture.js`. Students have no detail views; their polls live in popovers.
- **Settings:** *(as of Change 2 these live in the activity bar's Settings panel, `#settings-panel`; the topbar gear, `#settings-menu` and `setupDropdownMenu` are gone.)*
  - Before Change 2, the topbar had a gear (`#settings-menu-btn`) and a dropdown (`#settings-menu`), set up with `setupDropdownMenu(...)` on the instructor and student pages.
  - Instructor items: simulate responses, group responses, Python version, copy review link, end session.
  - Student items: auto-scroll toggle, consent form, survey.
  - The review page has no settings.
- **Server:** `src/server/main.js` `io.on("connection")` (~line 1143).
  - `JOIN_SESSION` joins `lectureRoom(id)`. The instructor's sockets also join `instructorRoom(id)` (both from `doc-store.js`).
  - Instructor sockets send `auth: { userId }` in the handshake. Since Change 2, student sockets do too.
  - Since Change 2, "MARK: Student presence" in `main.js` sends the instructor a `STUDENT_COUNT` (see "Change 2: as built").

---

## Change 1: VS Code-style activity bar (Files + Activities) — ✅ DONE

### Change 1: as built

The steps below are kept for reference. These are the decisions and differences made while building it:

- **Controller:** `src/client/side-panel.js` (`SidePanel`, plus `bindLiveExerciseBadge`). `readPref` / `writePref` moved to `utils.js`.
- **Width:** each panel remembers **its own** width (not one shared width). The limits are in `PANEL_WIDTHS` at the top of `side-panel.js`: Files 220px (160–360), Activities 380px (260–640). To share one width, give both entries the same limits and storage key.
- **Default selection:** Files on **all three pages**, including review.
- **No "?" exercise badge on the Files icon.** The Activities count badge is enough. On the student page, the instructor's person badge still moves to the Files icon while the tree is hidden.
- **No gap** between the activity bar, side panel and editor: they sit flush, with one 1px border between each. `#code-tabs` / `#output-container` now have square left corners.
- **Selected-icon look follows the Figma `ActivityBar` component:**
  - 36×36 buttons, radius 8, 20px icons, 8px gutters;
  - fill `--brand-tint` (`#e3e5ff`);
  - a separate 3×20 brand bar on the bar's outer edge.
- **Side panel height:** the side panel has `contain: size`, so it never grows past the editor and output; long content scrolls inside it.
- **Tokens added** to `:root` in `style.css`: brand, text, border, surface and live colors. The done/removed status tokens are still to come in Change 3.
- **Admin replay page** (`pages/admin/lecture-replay.html`, not in the page list above) also uses `FileTreeView` and `#activities-container`. It now imports `style-side-panel.css` and gives its tree a fixed width. It lost the old collapse toggle.
- **Removed:** `makeActivitiesPanelResizable`, `InstructorActivitiesPanel.openToList()`, the `.has-content` class, and the right-hand grid column CSS. Detail-view × buttons still exist (Change 3 replaces them). Hiding the Activities panel from the bar calls `InstructorActivitiesPanel.onHidden()`, which leaves the historical view and resets to the list.
- **Also done, outside this plan:** the "add as variant" button on code answer cards (`.answer-display-action-btn`) now sits flush right after the student's name, and its arrow points right (⇥).
- **CSS delta:** about +243 / −287 lines across all CSS files.
- **For the later cleanup:**
  - `#activities-placeholder` is defined in both `style.css` and `style-student-page.css`, but no page uses that ID.
  - `.poll-activity-header .poll-popover-close` now only matches the detail-view headers.

**Goal (Frames 01–03):**
- A narrow (~48px) vertical icon bar on the far left of `#workspace-row`, holding two icons: **Files** and **Activities**.
- Both panels share **one side slot** to the right of the bar, so the user sees the file tree, the activities panel, or neither.
- Clicking an unselected icon shows that panel. Clicking the selected icon hides the slot.
- The selected icon gets a tinted background plus a 3px brand-colored indicator on its left edge (see Frame 01).
- The Activities icon gets a **badge with the number of live exercises**.

### Steps

1. **Markup (all three pages):**
   - Add `<nav id="activity-bar">` as the first child of `#workspace-row`. It holds two `<button>`s with `aria-pressed`, `title`/`aria-label` ("Files" / "Activities"), and inline SVG icons.
   - Icon paths from the prototype (lucide, 24×24 viewBox, stroke `currentColor`, width 2):
     - Files: `<path d="M20 7h-3a2 2 0 0 1-2-2V2"/><path d="M9 18a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h7l4 4v10a2 2 0 0 1-2 2Z"/><path d="M3 7.6v12.8A1.6 1.6 0 0 0 4.6 22h9.8"/>`
     - Activities: `<rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="m9 14 2 2 4-4"/>`
   - Wrap `#file-tree-panel` and `#activities-container` in a new side slot, e.g. `<aside id="side-panel">`, placed between the bar and `.parent-container`.
   - Move `#activities-container` **out of** `.parent-container`.
   - Delete `#resize-activities` and `#open-activities-panel` from all three pages.
2. **Side panel controller:** a new small module, e.g. `src/client/side-panel.js`.
   - API: `show(name)`, `hide()`, `toggle(name)`, `current`, and a `change` event.
   - It owns the bar buttons' pressed state, which panel is visible, and the slot's width.
   - **Width:** one shared, drag-resizable width. Move the resize logic out of `FileTreeView._setUpResizer` and reuse its double-click-to-reset behavior and its `readPref`/`writePref` persistence (keep a sensible minimum, e.g. 220px, and the existing max).
   - Persist the last selection (`files` / `activities` / none) per page with `readPref`/`writePref`.
   - Default when nothing is saved: Files open on instructor and student, Activities open on review. **Ask the user if unsure.**
   - Keep a short open/close transition if it's cheap; it's not required.
3. **File tree:**
   - Remove the `«`/`»` toggle button and the whole `.collapsed` mode (`setCollapsed`, `COLLAPSED_STORAGE_KEY`, `.file-tree-panel.collapsed*` CSS) from `FileTreeView`.
   - Keep the "Files" title and the new-file/new-folder actions.
   - **Re-point the "stand-in" target:** when the Files panel is hidden, awareness marks and the exercise badge that used to go on `toggleBtn` should go on the **Files icon in the activity bar** instead.
     - Give `FileTreeView` a way to know it's hidden (e.g. the side-panel controller calls `fileTree.setHidden(bool)`), plus a reference to the bar button.
     - Update `instructor-awareness-config.js` wording where needed.
4. **Activities panel open/close:**
   - Replace `makeActivitiesPanelResizable` usage on all three pages with the side-panel controller.
   - Keep the `openPanel` / `closePanel` callback names that `InstructorActivitiesPanel` receives, but implement them as `sidePanel.show("activities")` / `sidePanel.hide()`.
   - **Behavior change to confirm:** code that auto-opens the panel (e.g. `exerciseFinished` → `openPanel()` for code exercises) will now **replace the file tree** in the slot. That's expected; mention it to the user when done.
   - Remove the `×` close buttons from the list headers (`#activities-list-close`, `#student-activities-list-close`); the bar now closes the panel.
   - Leave the detail-view header as it is in this change; Change 3 replaces it.
   - Delete `makeActivitiesPanelResizable` if nothing else uses it. Remove the dead grid CSS for the right-hand column (`.parent-container` grid columns, `.collapsed` / `.panel-animating` rules) so the editor and output take the full remaining width.
5. **Badge:**
   - A small amber pill on the Activities icon (Frame 01) showing the count of live exercises: `end_ts == null`, type `POLL`/`POLL_MCQ`/`CODE_VARIANT`, not deleted.
   - Hide it at 0.
   - Update it on the activities manager's `exerciseCreated` / `exerciseFinished` / `exerciseDeleted` / `exerciseUpdated` events. Instructor: `getActiveExercises()`. Student: filter `manager.exercises` the same way.
   - Review page: no badge (nothing is live).
6. **Student CSS** (`style-student-page.css`): update the grid and `.collapsed` rules that assumed the right-hand panel.

### Verify
- On each page: toggle Files ↔ Activities ↔ none, resize the slot, reload, and check that the selection and width are restored.
- The editor and output fill the freed space with no leftover gap on the right.
- Instructor: create a poll or code exercise while Files is hidden. The badge count and the exercise "?" badge should show on the Files icon. Finish a code exercise and check the Activities panel opens.
- Student: instructor awareness cues (typing glow, instructor-file badge) still land on the Files icon while the tree is hidden.
- Review page loads and its activities list works.

---

## Change 2: Settings in the activity bar + top-bar tweaks — ✅ DONE

### Change 2: as built

- **Settings is a transient panel:** `SidePanel` takes `transientPanels: ["settings"]`. Opening Settings is never saved, so a reload restores the panel that was open before it. Hiding the slot still saves "none". Settings has its own width (`PANEL_WIDTHS.settings`: 260px, 220–400).
- **Shared panel header:** `.file-tree-header` / `.file-tree-title` were renamed to `.side-panel-header` / `.side-panel-title` (file-tree.js builds them; the Settings panel uses them in its markup). Change 3 should use them for the ACTIVITIES header.
- **Settings markup:** `#settings-panel` in `#side-panel`, with `.settings-group`s of full-width `.settings-row`s. All the old control IDs are kept. "End session" sits alone in `.settings-group--danger`. Labels are now sentence case ("Copy review link", "End session").
- **Removed:** the topbar gear, `#settings-menu`, `setupDropdownMenu` (shared-interactions.js), and all `.settings-menu-*` / `.settings-dropdown*` CSS. `.toggle-switch`, `.python-version-select` and `.review-link-icon` moved to `style-side-panel.css` (MARK: Settings panel).
- **Tokens added:** `--done` / `--done-bg` (from 3b, used early for the chip's green dot) and `--danger` / `--danger-bg`.
- **Student count:**
  - Server → `instructorRoom` message `STUDENT_COUNT {sessionId, count}`.
  - `main.js` "MARK: Student presence" counts it from socket.io's own room membership, so nothing is stored. A socket's identity is its handshake `auth.userId`, falling back to `socket.id` (e.g. load-test sockets). The lecture's instructor is excluded.
  - The count is debounced per lecture (200ms) on join and disconnect, and also sent straight to an instructor socket right after it joins `instructorRoom` (including on every reconnect).
  - Student sockets now send `auth: { userId }`.
  - **Known, kept on purpose (user decision):** the user ID comes from `localStorage.user_id`, which all tabs in one browser profile share. A student tab opened in the instructor's own browser therefore has the instructor's ID and isn't counted. Test with a private window or a second profile. Counting by page role instead was considered and declined.
- **Follow instructor** moved to the start of the student `.topbar-right`. Its JS is unchanged.
- **CSS delta (this change):** style.css +33 / −134, style-side-panel.css +142 / −2, style-student-page.css +2 / −2 (comment only). Net about +40 lines, mostly the moved toggle/select rules plus the new panel rows.
- **For the later cleanup:** `.info-icon` in style.css looks unused (it was next to the moved toggle rules). Check with grep.

### 2a. Settings panel

- Add a **gear** button pinned to the **bottom** of the activity bar (instructor and student pages only; the review page has no settings).
- Clicking it shows a **Settings panel** in the same side slot (a third option next to Files and Activities, mutually exclusive). Clicking it again hides the slot.
  - Gear icon path: `<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>`
- Move the existing `#settings-menu` contents into the panel. Keep the element IDs (`#simulate-responses-checkbox`, `#group-responses-checkbox`, `#python-version-select`, `#copy-review-link-btn`, `#end-session-butt`, `#auto-scroll-checkbox`, `#review-consent`, `#review-survey`) so the existing wiring keeps working.
- Restyle as a panel: a "SETTINGS" header like "FILES", then full-width rows. Keep "end session" visually separated and destructive-looking.
- Remove the topbar gear, `#settings-menu`, and the `setupDropdownMenu(...)` calls for it. Check whether `setupDropdownMenu` and the `.settings-dropdown*` CSS are still used anywhere before deleting them.
- Don't persist "settings open" across reloads. **Ask the user** if you think it should be.
- Leave the student email elements (`#student-email`, `#change-email`) alone. They're effectively unused now (emails aren't collected); don't move them into Settings.

### 2b. Connected-student count (instructor top-right)

- Add a chip in the instructor `.topbar-right`: a green dot and "N students connected" (Frame 01). Use the singular for 1. At 0, show "No students connected" in a muted style.
- **Server** (`main.js`, connection handler):
  - Track the student user IDs present in each lecture room. Count **distinct student users**, so duplicate tabs count once, and **exclude the lecture's instructor**.
  - Student sockets don't currently send a user ID: add `auth: { userId: getUserID() }` to the student page's `io()` call, or include it in the `JOIN_SESSION` payload. Check that this doesn't affect `asInstructor` (it compares against `instructor_id`, so student IDs never match).
  - On join and on `disconnect`, recompute and emit a new message (e.g. `SOCKET_MESSAGE_TYPE.STUDENT_COUNT`, `{ sessionId, count }`) to `instructorRoom(id)`. Also send the current count to an instructor socket right after it joins.
  - Keep this per-lecture (multiple lectures can run at once).
  - Don't store it in the DB.
  - Watch out for sockets that join more than one lecture, and for the race between the async `lectureInstructorId` lookup and the join.
- **Client** (`instructor.js`): listen for the message, filter by session, and update the chip.

### 2c. Student "Follow instructor" button → top-right

- Move `#follow-instructor-btn` from `.topbar-left` to `.topbar-right` in `pages/student-page.html`.
- **Behavior stays exactly the same:** hidden while following, glow pulse on instructor activity, and the existing click handler (student-page.js ~line 144).
- Only adjust CSS as needed.

### Verify
- Settings: every control still works from the panel on both pages:
  - Python version change reaches students.
  - Simulate/group toggles take effect.
  - Review link copies.
  - End session still confirms and ends.
  - Auto-scroll toggle and consent/survey links work.
- Student count: open 3 student tabs in 2 different browser profiles (distinct `getUserID()`s). The count should be 2, should drop when a profile's tabs all close, and should ignore the instructor's own tabs. With two lectures running at once, each count stays separate.
- Follow button appears top-right after scrolling or switching away, and works.

---

## Change 3: Activities panel contents (list + detail) — ✅ DONE

### Change 3: as built

**Navigation decisions (user):**
- **Row click and prev/next are the same action** (`InstructorActivitiesPanel._activate`). Each shows a detail view, and moving to another activity closes the previous activity's popover.
  - Finished poll or MCQ: answers or bars in the panel, plus the popover.
  - Code exercise: submissions.
  - Live poll: summary card plus "Answers appear in the popover while the poll is live."
  - Removed live poll: summary card plus "This code was removed — showing the snapshot."
  - A removed *finished* poll still shows its answers (there is something to show), plus the historical tab.
- **Clicks in the code editor** (gutter markers, `openExercise`) **no longer switch the side slot.** They open only the popover.
  - If Activities is already showing, a finished exercise's detail replaces the list or detail. A live poll replaces another activity's detail, but not the list.
  - A finished free-response poll's popover has a **"See answers →"** link (`InstructorPollCompletePopover` `onSeeAnswers`) that opens its detail. MCQ popovers already show the bars, so they have no link.
- **Finish still auto-switches** the slot to the detail (free-response, MCQ, code), and so does the version block's "show summary".
- **Grouped/All toggle:** free-response and code details show "Grouped · N | All M" when groups exist. The choice is kept per detail widget and resets when another exercise is opened.
- **Student and review lists have no filter chips.**
- **No "Show results to students"**: there is no reveal feature.

**Code:**
- **Shared builders** (activities-panel.js, "MARK: Activity rows and detail chrome"), also used by the admin replay sidebar:
  - `buildActivityRow`, `renderSectionedList`, `listOrder`
  - `buildDetailHeader`, `buildSummaryCard`
  - `refreshLiveTicker`: one shared 1s interval for every `[data-live-since]` chip; cleared when none are left.
- **Instructor detail views:** `#activities-poll`, `#activities-mcq` (new), `#activities-code-exercise` and `#activities-note` (new). `PollExerciseWidget` and `CodeExerciseSummaryWidget` were merged into `ResponsesWidget`; `McqResultsWidget` is new. The panel builds the header and card (`_buildChrome`).
- **Removed:** `buildActivityHeader` and the `closePanel` option.
- **Meta lines:**
  - Live instructor rows show "N / M submitted" once `STUDENT_COUNT` has arrived (`setStudentCount`). Otherwise they show "N responses".
  - Detail cards add the location, e.g. "main.py:5" (`getLocationLabel` in instructor.js). This uses the editor's own line numbers, which a folded version block shifts.
- **Student answers:** `StudentActivitiesManager.submitResponse` now records the student's own answer locally and fires `exerciseUpdated`, so their row says `You: "…"` right away. Before, it stayed "no answer" until the poll finished.
- **Review page:** nothing counts as live there, even an exercise that was never finished. The admin replay page shows LIVE without a ticking timer, since "now" is the scrub time.
- **List empty state:** "No activities yet" (shared). The `#student-activities-placeholder` element is gone.
- **CSS:**
  - Status tokens: added `--removed` / `--removed-bg`.
  - Now amber (`--live`): `.exercise-badge` (tabs, tree rows) and the version block's `.exercise-open` dashed border.
  - Delta: style.css +19 / −217; style-side-panel.css +396 / −2. Net about +196 lines. The new UI has more parts than the old list (chips, sections, breadcrumb, card, segmented toggle, status chips).
- **For the later cleanup:**
  - `#student-activity-header`, `#student-activity-instructions` and the "Activity type toggle" / "Create view" sections in style.css look unused. No page has `#student-activity`.
  - `#activities-placeholder` (both CSS files) is still unused.
  - Inside the admin replay sidebar, the base font is 16px, not the side slot's 13px (it isn't in `.side-panel`).
  - activities-panel.js imports `indentUnit`, `keymap`, `indentWithTab` and `SOCKET_MESSAGE_TYPE` without using them.

The original steps are kept below for reference.


### 3a. List view (Frame 03)

Applies to the instructor list. Students and review get the same row styling; see 3d.

- **Header:** "ACTIVITIES" in the same style as "FILES". **No "+ New poll" button and no ×.**
- **Filter chips:** `All N` · `Polls N` · `Code N`. Polls means `POLL` + `POLL_MCQ`. Keep the filter in memory only; it resets on reload.
- **Sections:**
  - "LIVE NOW": unfinished exercises. Hide the section when empty.
  - "EARLIER": finished exercises, with a count, newest first like today.
- **Row anatomy:**
  - A type icon tile, with distinct icons for free-response, MCQ and code. Today `activityIconHtml` only distinguishes poll vs code; add MCQ. Prototype icons: a speech bubble for free-response, a list-check for MCQ, `</>` for code.
  - Title: `activityPreviewText`, monospace for code like today.
  - A meta line.
  - A trailing chip.
- **Meta line (instructor):**
  - Finished: "N responses · 4 min ago" ("submissions" for code). Use `ExerciseResponses.length` and `end_ts`/`start_ts` for relative time; check which fields are on the client exercise object.
  - Live: "N responses". Change 2's student count is available (`STUDENT_COUNT`, kept in `instructor.js`), so show "N / M submitted" instead; it will need exposing to the activities panel.
- **Live rows:** amber tint and border, plus a `LIVE m:ss` chip that ticks from `start_ts`. Use one shared interval and clear it when nothing is live.
- **Removed rows** (`isAnchorDeleted`):
  - Replace today's fade (`.activity-list-item.anchor-deleted` opacity rules) with normal contrast, a gray icon tile, a gray "removed" chip, and the meta "Removed from code".
  - Clicking still opens the historical view.
- Keep the instructor's hover **delete** button and its confirm dialog.
- Keep the `selected` row highlight logic (`_notifyPollHighlight` / `_updateSelectedHighlight`).

### 3b. Status colors (applies app-wide)

- Introduce CSS custom properties on `:root`:
  - live/amber: `#d97706` / bg `#fef3c7` / text `#92400e`
  - done/green: `#2e7d32` / bg `#e7f4e8`
  - removed/gray: `#9aa1ad` / bg `#f1f2f5`
- Use them consistently:
  - Live: list rows, the LIVE chip, the activity-bar badge (from Change 1), and the "active exercise" **`.exercise-badge`** on file tabs and file-tree rows (currently red; style.css ~2989). Also align the version-block "live" border color, which is already orange-dashed, to the same token.
  - Done: the "DONE" chip in the detail header.
  - Removed: removed rows.
- **Ask the user** before changing anything beyond these elements (e.g. version-block toolbar colors are explicitly *not* part of this plan).

### 3c. Detail view header (Frame 04)

- Replace `buildActivityHeader()` with a **breadcrumb header**:
  - `‹ Activities` (back link to the list) `/` the activity title, truncated with an ellipsis.
  - On the right: a position indicator `i / N` and **prev/next** arrow buttons.
  - No "×" (the activity bar closes the panel).
- Below the header, a **summary card**:
  - A type label: "FREE-RESPONSE POLL" / "MULTIPLE-CHOICE POLL" / "CODE EXERCISE".
  - A status chip (LIVE or DONE).
  - The title (larger; monospace for code).
  - A meta line ("24 responses · main.py:5").
  - **"Show in code"** on the right. Reuse the existing `onShowInCode` behavior, including the historical-view fallback.
- **Prev/next order:** the same order as the list, with the current filter applied. Navigating behaves exactly like clicking that row, including opening/closing the poll popovers and the historical view for removed anchors.
  - **Open question:** live polls and removed activities currently have no sidebar detail view (clicking them opens a popover or the historical tab). Decide with the user what prev/next shows for those before implementing. A suggested default is a minimal detail view (summary card only, with the body saying "Answers appear in the popover while the poll is live" or "This code was removed — showing the snapshot").
- Keep the existing body content and behavior below the summary card:
  - free-response groups or ungrouped responses (`renderResponses` and the group renderer ~line 343–417);
  - code summary groups with "⇤ add as variant".
  - Restyling the bodies to match Frame 04 (e.g. the "Grouped · 4 | All 24" segmented toggle) is in scope only if the existing grouped/ungrouped control maps onto it cleanly. **Ask the user** otherwise.

### 3d. MCQ results in the panel (Frame 05)

- Finished `POLL_MCQ`s now also get a sidebar detail view: the summary card plus the result bars.
- Reuse `computeMcqCounts()` and the bar-building static (`buildResults`, ~line 644), and keep the editor popover exactly as it is.
- In `InstructorActivitiesPanel._openFinished`, open the panel for `POLL_MCQ` too, and add a view (e.g. `#activities-mcq`, or reuse `#activities-poll` with an MCQ mode).
- Keep `notifyCompletePopoverClosed` and `_syncPollHighlight` in sync with the new view, the same way they already handle the free-response view.
- The "Show results to students" box in Frame 05 is **not** part of this change unless a reveal feature already exists. Ask.

### 3e. Student and review lists

- Same header (without filter chips? **ask the user**), sections, row anatomy, live/removed styling and colors as 3a.
- The meta line shows the student's own status, reusing today's `activity-item-answer` logic: `You: "…"`, `You chose B`, `Submitted`, `No answer`.
- No detail views or breadcrumb for students; clicking a row keeps today's behavior (popovers).
- Review page: the same list in read-only mode.

### Verify
- Instructor:
  - Create a free-response poll, an MCQ poll and a code exercise.
  - Check the LIVE section, ticking timer, counts and badge.
  - Finish each one. It moves to EARLIER.
  - Clicking each opens the right detail view (MCQ now shows bars in the panel and the popover).
  - Breadcrumb back works. Prev/next walks the list in order, respecting the filter.
  - "Show in code" scrolls or switches files.
  - Delete the anchored code of one activity. Its row shows "removed" and opens the historical view.
  - Delete an activity from its row.
- Student and review: rows show their own answers; the live exercise is highlighted; popovers behave as before.
- Exercise badges on tabs and the file tree are amber.

---

## Later, separate cleanup (not part of these three changes)

A dedicated CSS cleanup pass, done after the three changes above. It's listed here so it isn't forgotten:
- Finish converting hard-coded colors to the tokens introduced above.
- Delete dead sections: confirm each by grepping class names in the JS and HTML.
- Merge the page-scoped duplicates between `style.css` and `style-student-page.css`.
- Split `style.css` by area: base/topbar, editor and tabs, popovers, version blocks, file tree.
- Use the "dead or duplicated CSS" notes from each change's report as a starting list.

---

## Not doing (keep as is)

- The Run button location, and the output header.
- The compact poll popover (Frame 04's shrunken popover). Popovers stay as they are.
- The live-exercise progress panel (Frame 06), the "+1 min" button, and the version-block toolbar restyle.
- The "Students" icon in the activity bar.
- The "Show join code" button.
- Presentation mode.
- The "+ New poll" button (all polls are created from code).
- The student "Jump to my copy" banner (Frame 08).
- New two-way code↔activity linking beyond what exists today.
- The font change (the app keeps its fonts; Figma only used JetBrains Mono because Courier New wasn't available).
