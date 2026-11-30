// Exercise lifecycles over REST + sockets, the way the instructor and student pages drive them:
// polls (POLL and POLL_MCQ -- one concept, two types) and code exercises (CODE_VARIANT).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer } from "../helpers/server.js";
import { TestInstructor, joinStudent, closeAllClients, settle, MSG } from "../helpers/clients.js";

let server;
before(async () => (server = await startServer()));
after(async () => {
  closeAllClients();
  await server?.close();
});

// What a (re)loading student page gets: this student's own view of every exercise.
async function studentView(instructor, student) {
  const res = await instructor.http.post("/current-session-student", {
    student_id: student.studentId,
    sessionName: instructor.sessionName,
  });
  return res.exercises;
}

test("free-response poll: create, answer, change the answer, finish", async () => {
  const instructor = await TestInstructor.open(server.url);
  const alice = await joinStudent(server.url, instructor);
  const bob = await joinStudent(server.url, instructor);

  const exerciseId = await instructor.createExercise({ type: "POLL", instructions: "What does this print?" });
  const created = await alice.waitFor(MSG.EXERCISE_CREATED);
  assert.equal(created.exercise.id, exerciseId);

  assert.equal((await alice.submitResponse({ exerciseId, answer: "42" })).ok, true);
  const submitted = await instructor.waitFor(MSG.STUDENT_SUBMITTED);
  assert.equal(submitted.answer, "42");
  assert.equal((await alice.submitResponse({ exerciseId, answer: "43" })).ok, true); // edit the answer

  await instructor.finishExercise(exerciseId);
  await alice.waitFor(MSG.EXERCISE_FINISHED, (m) => m.exerciseId === exerciseId);

  const ex = (await instructor.reload()).exercises.find((e) => e.id === exerciseId);
  assert.notEqual(ex.end_ts, null);
  assert.deepEqual(
    ex.ExerciseResponses.map((r) => [r.student_id, r.answer]),
    [[alice.studentId, "43"]],
  );
  // A reloading student sees their own answer.
  const [mine] = await studentView(instructor, alice);
  assert.deepEqual(mine.ExerciseResponses.map((r) => r.answer), ["43"]);

  await settle();
  assert.equal(bob.count(MSG.STUDENT_SUBMITTED), 0, "students must never see each other's submissions");
  assert.deepEqual((await studentView(instructor, bob))[0].ExerciseResponses, []);
});

test("multiple-choice poll: results are hidden until finished, then counted per choice", async () => {
  const instructor = await TestInstructor.open(server.url);
  const students = await Promise.all([1, 2, 3].map(() => joinStudent(server.url, instructor)));
  const exerciseId = await instructor.createExercise({
    type: "POLL_MCQ",
    instructions: "Pick one",
    default_answer: JSON.stringify(["a", "b", "c"]),
  });

  for (const [student, choice] of [[students[0], "0"], [students[1], "2"], [students[2], "2"]]) {
    assert.equal((await student.submitResponse({ exerciseId, answer: choice })).ok, true);
  }
  const early = await instructor.http.post("/exercise/mcq-results", { exerciseId });
  assert.match(early.error, /not yet completed/);

  await instructor.finishExercise(exerciseId);
  const results = await instructor.http.post("/exercise/mcq-results", { exerciseId });
  assert.deepEqual(results, { counts: [1, 0, 2], total: 3 });
});

test("code exercise: one per version block, students submit code, dissolving the block finishes it", async () => {
  const instructor = await TestInstructor.open(server.url);
  const student = await joinStudent(server.url, instructor);
  instructor.append("def f(x):\n    return x\n");
  await instructor.synced();

  const { versionBlockId } = await instructor.createVersionBlock({ anchorPos: 10, variantCode: "    return x" });
  const blockMsg = await student.waitFor(MSG.VERSION_BLOCK_CREATED);
  assert.equal(blockMsg.versionBlockId, versionBlockId);

  const exerciseId = await instructor.createExercise({
    type: "CODE_VARIANT",
    default_answer: "    return x",
    instructor_code: "def f(x):\n    return x\n",
    version_block_id: versionBlockId,
  });
  await student.waitFor(MSG.EXERCISE_CREATED);
  const duplicate = await instructor.http.post("/exercise", {
    lectureId: instructor.sessionNumber,
    userId: instructor.userId,
    type: "CODE_VARIANT",
    version_block_id: versionBlockId,
  });
  assert.match(duplicate.error, /already has an exercise/);

  assert.equal((await student.submitResponse({ exerciseId, answer: "    return x * 2" })).ok, true);
  const ex = (await instructor.reload()).exercises.find((e) => e.id === exerciseId);
  assert.equal(ex.VersionBlockId, versionBlockId);
  assert.deepEqual(ex.ExerciseResponses.map((r) => r.answer), ["    return x * 2"]);

  // Dissolving the block while its exercise is still active finishes the exercise.
  const dissolved = await instructor.http.del(`/version-block/${versionBlockId}`, {
    userId: instructor.userId,
    doc: instructor.text(),
    pos: 10,
    docVersion: instructor.files.get(instructor.mainFileId).version,
  });
  assert.equal(dissolved.finishedExerciseId, exerciseId);
  instructor.socket.emit(MSG.VERSION_BLOCK_DELETED, { sessionId: instructor.sessionNumber, versionBlockId });
  await student.waitFor(MSG.VERSION_BLOCK_DELETED);

  const after = await instructor.reload();
  assert.deepEqual(after.versionBlocks, []);
  assert.notEqual(after.exercises.find((e) => e.id === exerciseId).end_ts, null);
});

test("deleting an exercise removes it everywhere, and only the instructor can do it", async () => {
  const instructor = await TestInstructor.open(server.url);
  const student = await joinStudent(server.url, instructor);
  const exerciseId = await instructor.createExercise({ type: "POLL", instructions: "Delete me" });
  await student.submitResponse({ exerciseId, answer: "hi" });

  const forged = await instructor.http.post("/exercise/delete", {
    lectureId: instructor.sessionNumber,
    userId: student.studentId,
    exerciseId,
  });
  assert.equal(forged.error, "Unauthorized");

  const res = await instructor.http.post("/exercise/delete", {
    lectureId: instructor.sessionNumber,
    userId: instructor.userId,
    exerciseId,
  });
  assert.deepEqual(res, { ok: true });
  instructor.socket.emit(MSG.EXERCISE_DELETED, { sessionNumber: instructor.sessionNumber, exerciseId });
  await student.waitFor(MSG.EXERCISE_DELETED, (m) => m.exerciseId === exerciseId);

  assert.deepEqual((await instructor.reload()).exercises, []);
  assert.deepEqual(await studentView(instructor, student), []);
  const late = await student.submitResponse({ exerciseId, answer: "too late" });
  assert.match(late.error, /deleted/);
});
