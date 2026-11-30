// The real-time sync contract (CLAUDE.md, "Rules for the real-time sync code"): the server applies
// an instructor edit before relaying it, relays without echoing to the sender, fences a tab that
// sends a stale edit, and only accepts instructor messages from a socket with handshake auth.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer } from "../helpers/server.js";
import { TestInstructor, joinStudent, closeAllClients, connectAnonymous, eventually, settle, insertChange, MSG } from "../helpers/clients.js";

let server;
before(async () => (server = await startServer()));
after(async () => {
  closeAllClients();
  await server?.close();
});

test("relays instructor edits to students, applied in order, without echoing to the sender", async () => {
  const instructor = await TestInstructor.open(server.url);
  const student = await joinStudent(server.url, instructor);

  instructor.append("print('hi')\n");
  instructor.append("x = 1\n");
  instructor.edit({ from: 0, insert: "# intro\n" });

  await eventually(() => student.getDocText() === instructor.text(), { message: "student to match instructor" });
  const doc = await instructor.http.get(`/doc/${instructor.mainFileId}`);
  assert.equal(doc.doc.join("\n"), instructor.text());
  assert.equal(doc.docVersion, 3);

  await settle();
  assert.equal(instructor.count(MSG.INSTRUCTOR_EDIT), 0, "the sender must not get its own edits back");
  assert.equal(student.desynced, null);
  instructor.close();
  student.close();
});

test("a student who joins late starts from the current text", async () => {
  const instructor = await TestInstructor.open(server.url);
  instructor.append("a = 1\nb = 2\n");
  await instructor.synced();

  const student = await joinStudent(server.url, instructor);
  assert.equal(student.getDocText(), "a = 1\nb = 2\n");

  instructor.append("c = 3\n");
  await eventually(() => student.getDocText() === instructor.text(), { message: "late joiner to receive new edits" });
  instructor.close();
  student.close();
});

test("a second instructor tab that sends a stale edit is fenced, and nothing it sends gets through", async () => {
  const tab1 = await TestInstructor.open(server.url);
  const tab2 = await tab1.openSecondTab(); // both start at version 0
  const student = await joinStudent(server.url, tab1);

  tab1.append("from tab 1\n");
  await tab1.synced();

  tab2.append("from tab 2\n"); // built on version 0, but the server is at 1
  const rejected = await tab2.waitFor(MSG.EDIT_REJECTED);
  assert.equal(rejected.reason, "stale");
  assert.equal(rejected.fileId, tab1.mainFileId);

  // Fenced: later messages from tab 2, even well-formed relays, are dropped.
  tab2.socket.emit(MSG.EXERCISE_CREATED, { sessionNumber: tab2.sessionNumber, exercise: { id: 999 } });
  // Tab 1 keeps working.
  tab1.append("still tab 1\n");

  await eventually(() => student.getDocText() === tab1.text(), { message: "student to follow tab 1" });
  await settle();
  assert.equal(student.getDocText(), "from tab 1\nstill tab 1\n");
  assert.equal(student.count(MSG.EXERCISE_CREATED), 0);
  assert.equal(tab1.count(MSG.EDIT_REJECTED), 0);
  for (const s of [tab1, tab2, student]) s.close();
});

test("an edit that skips a version is rejected as a gap and reported to the lecture", async () => {
  const instructor = await TestInstructor.open(server.url);
  const student = await joinStudent(server.url, instructor);

  instructor.socket.emit(MSG.INSTRUCTOR_EDIT, {
    sessionId: instructor.sessionNumber,
    fileId: instructor.mainFileId,
    id: 5, // server is at 0
    changes: insertChange(0, 0, "oops"),
  });

  const rejected = await instructor.waitFor(MSG.EDIT_REJECTED);
  assert.equal(rejected.reason, "gap");
  const outOfSync = await student.waitFor(MSG.INSTRUCTOR_OUT_OF_SYNC);
  assert.equal(outOfSync.docId, instructor.mainFileId);
  const doc = await instructor.http.get(`/doc/${instructor.mainFileId}`);
  assert.equal(doc.docVersion, 0);
  instructor.close();
  student.close();
});

test("ignores instructor messages from sockets without the lecture's instructor auth", async () => {
  const instructor = await TestInstructor.open(server.url);
  const student = await joinStudent(server.url, instructor);
  const noAuth = await connectAnonymous(server.url, instructor.sessionNumber);
  const wrongUser = await connectAnonymous(server.url, instructor.sessionNumber, { userId: "someone-else" });

  for (const conn of [noAuth, wrongUser]) {
    conn.socket.emit(MSG.INSTRUCTOR_EDIT, {
      sessionId: instructor.sessionNumber,
      fileId: instructor.mainFileId,
      id: 0,
      changes: insertChange(0, 0, "forged\n"),
    });
    conn.socket.emit(MSG.EXERCISE_CREATED, { sessionNumber: instructor.sessionNumber, exercise: { id: 999 } });
    conn.socket.emit(MSG.INSTRUCTOR_END_SESSION, { sessionNumber: instructor.sessionNumber });
  }
  await settle();

  // If a forged edit had been applied, this real one (also at version 0) would be rejected.
  instructor.append("real\n");
  await eventually(() => student.getDocText() === "real\n", { message: "student to get only the real edit" });
  await settle();
  assert.equal(instructor.count(MSG.EDIT_REJECTED), 0);
  assert.equal(student.count(MSG.EXERCISE_CREATED), 0);
  assert.equal(student.count(MSG.INSTRUCTOR_END_SESSION), 0);
  for (const s of [instructor, student, noAuth.socket, wrongUser.socket]) s.close();
});

test("a student whose connection blips is replayed the edits it missed", async () => {
  const instructor = await TestInstructor.open(server.url);
  const student = await joinStudent(server.url, instructor);
  instructor.append("before\n");
  await eventually(() => student.getDocText() === "before\n");

  const { reconnected } = await student.simulateNetworkDrop({ offlineMs: 500 });
  instructor.append("during 1\n");
  instructor.append("during 2\n");
  const { recovered } = await reconnected;
  assert.equal(recovered, true, "socket.io connection state recovery should restore the session");

  await eventually(() => student.getDocText() === instructor.text(), { message: "student to converge after the blip" });
  instructor.close();
  student.close();
});

test("a student whose session can't be recovered catches up from the server on the next edit", async () => {
  const instructor = await TestInstructor.open(server.url);
  const student = await joinStudent(server.url, instructor);
  instructor.append("before\n");
  await eventually(() => student.getDocText() === "before\n");

  student.socket.disconnect(); // intentional disconnect: never recovered
  instructor.append("missed 1\n");
  instructor.append("missed 2\n");
  await instructor.synced();
  const seen = instructor.events.length;
  const { recovered } = await new Promise((resolve) => {
    student.socket.once("connect", () => resolve({ recovered: student.socket.recovered }));
    student.socket.connect();
  });
  assert.equal(recovered, false);
  // The student rejoins the room on "connect"; wait until the server has processed that.
  await instructor.waitFor(MSG.STUDENT_COUNT, () => true, { skip: seen });

  instructor.append("after\n"); // arrives with a version gap -> student re-fetches /doc
  await eventually(() => student.getDocText() === instructor.text(), { message: "student to catch up" });
  assert.equal(student.desynced, null);
  instructor.close();
  student.close();
});
