Context:
- This web app is a research prototype that supports CS lectures that use live coding. 
- Instructors are presented with a code editor where they can write and run Python.
- Students are presented with a read-only version of the instructor's code editor that updates in real time.
- The app grew out of an older app. Known leftovers from it were removed in Nov 2026; if you find code that nothing uses, point it out rather than building on it.
- Instructors can create short exercises for the students, where the student have to enter code or text.
- Once an instructor marks an active exercise as complete, the app shows a summary on the instructor's screen that aggregates student responses.
- To create a text-input exercise, the instructor right clicks the editor, selects "Ask question," and then enters their question in the popover that appears. Students answer in a similar popover.
- To create a code exercise, instructors select one or more lines of code in the editor, right click, and then select "Ask for code". This creates a "Version Block", and gives each student their own variant they can edit and submit. Instructors can view student responses in the activities panel, and they can walk through different solutions by adding them as variants in the version block.
- The students have a read-only copy of the instructor's editor that updates in real time. The student editor reflects all of the instructor's Version Blocks, including all variants the instructor has authored, as well as their own variant (i.e., the student response to that exercise). 
- For completed exercises (free-response poll exercises and coding exercises), the instructor can view student responses in the sidebar. When there are enough responses, they are grouped automatically.
- The app can host multiple lectures at the same time.

Glossary (use these terms; code names in parentheses):
- Lecture: one live-coding class meeting (`LectureSession`). A Student session is one student's participation in a lecture (`StudentSession`).
- Exercise: the umbrella term for anything students respond to, either a poll or a code exercise (`ClassExercise`, distinguished by `type`). The "activities panel" is just the UI that lists exercises; "activity" means the same thing as exercise.
- Poll: a question students answer in a popover. Free-response by default, with optional multiple choices. It is one concept, but it is stored as two types: `type: "POLL"` (free-response) or `type: "POLL_MCQ"` (two or more choices). Code that handles polls must check for both.
- Code exercise: an exercise built on a Version Block (`type: "CODE_VARIANT"`).
- Version Block: a region of the instructor's file that holds alternative versions of the same code (`VersionBlock`). In the file's text it is an empty placeholder line; each client's editor fills that line with the variant it shows (see `src/client/projection.js`).
- Variant: one version inside a Version Block (`Variant`, with its own `Document` of `kind: "variant"`). Instructors author variants; each student's response to a code exercise is also their own variant.
- Response: a student's answer to an exercise (`ExerciseResponse`). Responses are grouped automatically when there are enough of them.
- Simulated response: a fake student response generated for an exercise, e.g. for demos and testing (`SimulatedExerciseResponse`, `/simulate-responses`).
- Fill-in-the-blank: an old name for a code exercise, still used in the AI grouping prompt in `src/server/group-responses.js`. There is no separate fill-in-the-blank feature.

Important files and classes:
- The instructor's interface is defined in `pages/instructor.html` and runs `src/client/instructor.js`.
- The student's interface is defined in `pages/student-page.html` and runs `src/client/student-page.js`.
- The file `src/client/code-editors.js` contains classes that represent the various code editors, including:
  - InstructorCodeEditor: broadcasts instructor edits (split into file edits and variant edits), and creates/dissolves version blocks.
  - StudentCodeEditor: receives instructor edits, including those that create new version blocks; the student can type only in their own answer.
  - HistoricalCodeEditor: a frozen, read-only snapshot for exercises whose live code is gone.
- One CodeMirror editor per file, with no nested editors: each editor's text is "composed", i.e. the file with every Version Block's placeholder filled by the variant that client shows. The instructor and a student may show different variants, so the same edit lands at different positions for each. `src/client/projection.js` (pure, unit- and fuzz-tested) maps between the composed text and the file/variant documents; `src/client/cm-projection.js` is the CodeMirror glue (state field, edit filter, decorations).
- The file `src/client/cm-version-widget.js` has one controller per Version Block (`InstructorVersionBlock`, `StudentVersionBlock`, `ReadOnlyVersionBlock`): the toolbar above the block's lines, and its exercise workflow.
- The activity panel display logic is defined in `src/client/activities-panel.js`.
- `src/client/activities-manager.js` defines an InstructorActivitiesManager and StudentActivitiesManager which both act as a model-controller for activities.
- The database schema is defined in `src/server/models.js`.
- The API endpoints live in `src/server/main.js`.

Testing:
- `npm test` (a few seconds): server contract tests (`test/server/`) and unit tests (`test/unit/`). Each test file runs the real server on a throwaway database. Run it after any server or sync change.
- `npm run e2e` (about 25 s): Playwright smoke tests (`e2e/`) that drive the instructor and student pages in the installed Chrome. They start their own server on port 3100 with a throwaway database, so `npm run dev` can keep running. Run them after any change to exercise flows, the editors, popovers, the activities panel, or files. `run-python.spec.js` needs network access (Pyodide comes from a CDN). A failure leaves a screenshot and a trace in `test-results/` (`npx playwright show-trace <trace.zip>`).
- When reporting a change as done, say which suites you ran and the result. If something failed, include the output.
- For visual or UI changes, drive the affected state with Playwright (reuse the helpers in `e2e/fixtures.js`), take screenshots, look at them, and give their paths in your reply. Screenshots are for looking at, not assertions.
- When to add a test: the sync or server contract changes, a bug showed up in a real lecture (regression test), or a new exercise flow joins the smoke suite. Don't unit-test DOM/CodeMirror UI classes, and don't assert on styling or layout. Tests are disposable: when a feature is redesigned, rewrite or delete its test rather than patching it. Keep `npm test` under ~15 s and `npm run e2e` under ~3 min.
- By hand: run `npm run dev`, then open http://localhost:3000/pages/instructor.html and http://localhost:3000/pages/student-page.html. The instructor page asks for a lecture ID: enter one that doesn't exist yet, or one created earlier in the same browser (ownership is a UUID in that browser's localStorage). The student page joins with the same ID and shows a consent modal the first time. In the instructor's settings menu (gear, top-right), turn OFF "Simulate responses" and "Group responses with AI".
- Load tests (`src/scripts/load-test/`) are not run routinely, only after changes to the real-time path. See `src/scripts/load-test/README.md` for how to run them without getting false failures.

Rules for the real-time sync code:
- The server is the source of truth for documents. It applies an instructor edit before relaying it, relays with `socket.to(room)` (so the sender gets no echo), and answers a rejected edit with `EDIT_REJECTED`, which locks that instructor tab as stale.
- `VERSION_BLOCK_CREATED` / `VERSION_BLOCK_DELETED` carry the file edit that goes with them (`edit`: carving the block's lines into its placeholder line, or putting the chosen variant's code back). The server applies it like an `INSTRUCTOR_EDIT` before relaying, so students apply both in one step.
- Only one tab per lecture may edit. A second instructor tab is locked (read-only overlay); for students, the newest tab wins (via BroadcastChannel).
- Instructor auth goes in the socket handshake (`io({ auth: { userId } })`), not in a message payload. socket.io-client sends buffered messages before it fires `connect`, so after a reconnect any auth sent as a message would arrive after the queued edits, and those edits would be dropped. Every instructor handler on the server is wrapped in `asInstructor(...)`.
- The server assumes a single Node process (see the note on `LectureSession` in `src/server/models.js`). Don't introduce multiple workers or processes.