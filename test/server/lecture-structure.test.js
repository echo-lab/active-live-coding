// Changes to a lecture's structure: variants inside a version block, files, and ending the lecture.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer } from "../helpers/server.js";
import { ChangeSet } from "@codemirror/state";
import { TestInstructor, joinStudent, closeAllClients, eventually, settle, MSG } from "../helpers/clients.js";

let server;
before(async () => (server = await startServer()));
after(async () => {
  closeAllClients();
  await server?.close();
});

test("variants: add, edit, rename, delete -- but never the last one", async () => {
  const instructor = await TestInstructor.open(server.url);
  const student = await joinStudent(server.url, instructor);
  instructor.append("x = 1\n");
  await instructor.synced();
  const { versionBlockId, variantId: v0 } = await instructor.createVersionBlock({ anchorPos: 0, variantCode: "x = 1" });

  // Add, as the version widget does: POST /variant, seed its code, then tell the room.
  const me = { userId: instructor.userId };
  const added = await instructor.http.post("/variant", { ...me, versionBlockId, name: "v1" });
  const seeded = await instructor.http.put(`/variant/${added.variantId}/code`, { ...me, code: "x = 2" });
  assert.deepEqual(seeded, { ok: true, docVersion: 2 });
  instructor.socket.emit(MSG.VARIANT_ADDED, { sessionId: instructor.sessionNumber, versionBlockId, variant: { id: added.variantId } });
  await student.waitFor(MSG.VARIANT_ADDED);

  // Edits to a variant are applied on the server and relayed like file edits.
  instructor.editVariant(v0, { from: 4, to: 5, insert: "10" });
  const relayed = await student.waitFor(MSG.VARIANT_EDIT);
  assert.equal(relayed.variantId, v0);

  assert.deepEqual(await instructor.http.patch(`/variant/${added.variantId}`, { ...me, name: "doubled" }), { ok: true });
  await eventually(async () => {
    const [block] = (await instructor.reload()).versionBlocks;
    return JSON.stringify(block.variants.map((v) => [v.name, v.code])) === JSON.stringify([["v0", "x = 10"], ["doubled", "x = 2"]]);
  }, { message: "both variants to be stored" });

  assert.deepEqual(await instructor.http.del(`/variant/${added.variantId}`, me), { ok: true });
  assert.match((await instructor.http.del(`/variant/${v0}`, me)).error, /last variant/);
  const [block] = (await instructor.reload()).versionBlocks;
  assert.deepEqual(block.variants.map((v) => v.id), [v0]);
});

test("creating and dissolving a version block carries its file edit, applied and relayed as one message", async () => {
  const instructor = await TestInstructor.open(server.url);
  const student = await joinStudent(server.url, instructor);
  instructor.append("def f():\n    return 1\nf()\n");
  await instructor.synced();

  // The block's line becomes an empty placeholder line, in the same message that announces it.
  const { versionBlockId, variantId, anchor } = await instructor.createVersionBlock({ anchorPos: 9, variantCode: "    return 1" });
  const created = await student.waitFor(MSG.VERSION_BLOCK_CREATED);
  assert.equal(created.edit.id, 1);
  assert.equal(student.count(MSG.INSTRUCTOR_EDIT), 1); // only the append: no separate carving edit
  await eventually(() => student.getDocText() === "def f():\n\nf()\n", { message: "student to apply the carving edit" });

  // A student that falls behind catches up on the file AND its blocks' variants.
  instructor.editVariant(variantId, { from: 11, to: 12, insert: "2" });
  await student.waitFor(MSG.VARIANT_EDIT);
  const doc = await instructor.http.get(`/doc/${instructor.mainFileId}`);
  assert.deepEqual(doc.versionBlocks, [
    { id: versionBlockId, from: anchor, to: anchor, variants: [{ id: variantId, name: "v0", code: "    return 2", docVersion: 2 }] },
  ]);

  // Dissolving puts the code back into the file, again in one message.
  const before = { doc: instructor.text(), pos: anchor, docVersion: 2, userId: instructor.userId };
  assert.equal((await instructor.http.del(`/version-block/${versionBlockId}`, before)).ok, true);
  const fileDoc = instructor.files.get(instructor.mainFileId);
  const flatten = ChangeSet.of([{ from: anchor, insert: "    return 2" }], fileDoc.text.length);
  instructor.socket.emit(MSG.VERSION_BLOCK_DELETED, {
    sessionId: instructor.sessionNumber,
    fileId: instructor.mainFileId,
    versionBlockId,
    edit: { id: fileDoc.version, changes: flatten.toJSON(), ts: Date.now() },
  });
  fileDoc.text = flatten.apply(fileDoc.text);
  fileDoc.version++;
  await student.waitFor(MSG.VERSION_BLOCK_DELETED);
  await instructor.synced();
  assert.equal((await instructor.http.get(`/doc/${instructor.mainFileId}`)).doc.join("\n"), "def f():\n    return 2\nf()\n");
  await eventually(() => student.getDocText() === "def f():\n    return 2\nf()\n", { message: "student to apply the flatten edit" });
});

test("a version block message whose file edit is stale is fenced, not relayed", async () => {
  const instructor = await TestInstructor.open(server.url);
  const student = await joinStudent(server.url, instructor);
  instructor.append("x = 1\n");
  await instructor.synced();
  instructor.socket.emit(MSG.VERSION_BLOCK_CREATED, {
    sessionId: instructor.sessionNumber,
    fileId: instructor.mainFileId,
    versionBlockId: 999,
    from: 0,
    variants: [],
    edit: { id: 0, changes: ChangeSet.of([{ from: 0, to: 5 }], 6).toJSON(), ts: Date.now() }, // version 0 is old
  });
  const rejected = await instructor.waitFor(MSG.EDIT_REJECTED);
  assert.equal(rejected.reason, "stale");
  await settle();
  assert.equal(student.count(MSG.VERSION_BLOCK_CREATED), 0);
  assert.equal(instructor.text(), (await instructor.http.get(`/doc/${instructor.mainFileId}`)).doc.join("\n"));
});

test("files: create, edit, rename, delete -- broadcast to students, instructor-only", async () => {
  const instructor = await TestInstructor.open(server.url);
  const student = await joinStudent(server.url, instructor);
  const body = { lectureId: instructor.sessionNumber, userId: instructor.userId };

  assert.equal((await instructor.http.post("/file", { ...body, userId: student.studentId, path: "evil.py" })).error, "Unauthorized");
  assert.match((await instructor.http.post("/file", { ...body, path: "notes.txt" })).error, /Only \.py/);

  const file = { id: await instructor.createFile("lib/util.py") };
  await student.waitFor(MSG.FILE_CREATED, (m) => m.file.id === file.id);

  // Edits go to the file they name, not the main file.
  instructor.append("def helper(): pass\n", file.id);
  instructor.append("print('main')\n");
  await eventually(() => student.getDocText(file.id) === "def helper(): pass\n" && student.getDocText() === "print('main')\n", {
    message: "student to route edits by file",
  });

  // Renaming a folder renames every file in it.
  const renamed = await instructor.http.post("/files/rename", { ...body, from: "lib", to: "helpers", isDirectory: true });
  assert.deepEqual(renamed.renames, [{ id: file.id, name: "helpers/util.py" }]);
  await student.waitFor(MSG.FILES_RENAMED);

  // Deleting a file dissolves its version blocks and finishes their exercises.
  await instructor.synced(file.id);
  const { versionBlockId } = await instructor.createVersionBlock({ anchorPos: 0, variantCode: "pass", fileId: file.id });
  const exerciseId = await instructor.createExercise({ type: "CODE_VARIANT", version_block_id: versionBlockId });
  const deleted = await instructor.http.post("/files/delete", { ...body, path: "helpers/util.py" });
  assert.deepEqual(deleted, { fileIds: [file.id], versionBlockIds: [versionBlockId], finishedExerciseIds: [exerciseId] });
  await student.waitFor(MSG.FILES_DELETED);

  const after = await instructor.reload();
  assert.deepEqual(after.files.map((f) => f.name), ["main.py"]);
  assert.deepEqual(after.versionBlocks, []);
  assert.match((await instructor.http.post("/files/delete", { ...body, path: "main.py" })).error, /at least one file/);
});

test("ending a lecture tells students, freezes it, and frees its name", async () => {
  const instructor = await TestInstructor.open(server.url);
  const student = await joinStudent(server.url, instructor);
  instructor.append("final = True\n");
  await instructor.synced();

  instructor.socket.emit(MSG.INSTRUCTOR_END_SESSION, { sessionNumber: instructor.sessionNumber });
  await student.waitFor(MSG.INSTRUCTOR_END_SESSION);

  const review = await eventually(async () => {
    const r = await instructor.http.get(`/review-lecture?id=${instructor.lecture.uuid}`);
    return r.isFinished ? r : null;
  }, { message: "lecture to be marked finished" });
  assert.deepEqual(review.files[0].doc, ["final = True", ""]);

  const fileRes = await instructor.http.post("/file", { lectureId: instructor.sessionNumber, userId: instructor.userId, path: "late.py" });
  assert.equal(fileRes.error, "This lecture has ended");

  // The same lecture ID now starts a brand-new lecture.
  const next = await instructor.reload();
  assert.notEqual(next.sessionNumber, instructor.sessionNumber);
  assert.deepEqual(next.files[0].doc, [""]);
});
