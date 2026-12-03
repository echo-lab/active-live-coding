// The doc store (src/server/doc-store.js): edits and anchors survive a server restart, and anchors
// (version-block positions, poll ranges) stay attached to the right code as the file is edited.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer } from "../helpers/server.js";
import { TestInstructor, closeAllClients } from "../helpers/clients.js";

let server;
before(async () => (server = await startServer()));
after(async () => {
  closeAllClients();
  await server?.close();
});

const blockFrom = async (instructor, versionBlockId) =>
  (await instructor.reload()).versionBlocks.find((b) => b.id === versionBlockId)?.from;
const pollRange = async (instructor, exerciseId) => {
  const ex = (await instructor.reload()).exercises.find((e) => e.id === exerciseId);
  return ex.code_anchor_from == null ? null : [ex.code_anchor_from, ex.code_anchor_to];
};

test("file edits, variant edits, and anchors survive a server restart", async () => {
  const instructor = await TestInstructor.open(server.url);
  instructor.append("a = 1\nb = 2\n");
  await instructor.synced();
  const { versionBlockId, variantId } = await instructor.createVersionBlock({ anchorPos: 6, variantCode: "b = 2" });
  instructor.editVariant(variantId, { from: 4, to: 5, insert: "3" });
  instructor.edit({ from: 0, insert: "# top\n" }); // moves the block to 12
  await instructor.synced();

  await server.restart(); // SIGTERM: the server's shutdown path flushes everything first
  const reopened = await TestInstructor.open(server.url, { sessionName: instructor.sessionName, userId: instructor.userId });

  // Creating the block carved its line into an empty placeholder line (one more version).
  assert.equal(reopened.text(), "# top\na = 1\n\n");
  assert.equal(reopened.files.get(reopened.mainFileId).version, 3);
  const [block] = reopened.lecture.versionBlocks;
  assert.equal(block.id, versionBlockId);
  assert.equal(block.from, 12);
  assert.deepEqual(
    block.variants.map((v) => [v.id, v.code, v.docVersion]),
    [[variantId, "b = 3", 2]],
  );
});

test("a version block's anchor moves with edits before it, and not with edits after it", async () => {
  const instructor = await TestInstructor.open(server.url);
  instructor.append("a = 1\nb = 2\nc = 3\n");
  await instructor.synced();
  const { versionBlockId } = await instructor.createVersionBlock({ anchorPos: 6, variantCode: "b = 2" });

  instructor.edit({ from: 0, insert: "# 1\n" });
  instructor.append("d = 4\n");
  await instructor.synced();
  assert.equal(await blockFrom(instructor, versionBlockId), 10);

  instructor.edit({ from: 0, to: 4 }); // undo the insert
  await instructor.synced();
  assert.equal(await blockFrom(instructor, versionBlockId), 6);
});

test("an anchor registered at an old version is mapped through the edits that overtook it", async () => {
  // The instructor's edits travel over the socket, but the anchor goes over HTTP -- so the server
  // can receive edits made *after* the anchor was captured before it receives the anchor.
  const instructor = await TestInstructor.open(server.url);
  instructor.append("a = 1\nb = 2\n");
  await instructor.synced();
  const capturedVersion = instructor.files.get(instructor.mainFileId).version;

  instructor.edit({ from: 0, insert: "# overtaking edit\n" }); // 18 chars, before the anchor
  await instructor.synced();
  const res = await instructor.http.post("/version-block", {
    lectureId: instructor.sessionNumber,
    userId: instructor.userId,
    fileId: instructor.mainFileId,
    anchor_pos: 6,
    docVersion: capturedVersion,
    variantCode: "b = 2",
  });
  assert.equal(res.error, undefined);
  assert.equal(await blockFrom(instructor, res.versionBlockId), 6 + 18);
});

test("an anchor registered ahead of the server's version waits for those edits, then isn't shifted by them", async () => {
  const instructor = await TestInstructor.open(server.url);
  instructor.append("a = 1\n");
  await instructor.synced();
  const serverVersion = instructor.files.get(instructor.mainFileId).version;

  // The client's positions already include an edit the server hasn't received yet.
  const res = await instructor.http.post("/version-block", {
    lectureId: instructor.sessionNumber,
    userId: instructor.userId,
    fileId: instructor.mainFileId,
    anchor_pos: 10,
    docVersion: serverVersion + 1,
    variantCode: "x",
  });
  instructor.edit({ from: 0, insert: "# hi\n" }); // the in-flight edit
  await instructor.synced();
  assert.equal(await blockFrom(instructor, res.versionBlockId), 10);
});

test("a poll's anchored range tracks edits, and is dropped once its code is deleted", async () => {
  const instructor = await TestInstructor.open(server.url);
  instructor.append("a = 1\nb = 2\nc = 3\n");
  await instructor.synced();
  const exerciseId = await instructor.createExercise({
    type: "POLL",
    instructions: "What is b?",
    instructor_code: "b = 2",
    code_anchor_from: 6,
    code_anchor_to: 11,
    code_anchor_doc_version: instructor.files.get(instructor.mainFileId).version,
    fileId: instructor.mainFileId,
    context_doc: instructor.text(),
  });
  assert.deepEqual(await pollRange(instructor, exerciseId), [6, 11]);

  instructor.edit({ from: 0, insert: "# 1\n" });
  instructor.edit({ from: 14, to: 15, insert: "22" }); // inside the range: "b = 22"
  await instructor.synced();
  assert.deepEqual(await pollRange(instructor, exerciseId), [10, 16]);

  instructor.edit({ from: 10, to: 17 }); // delete the whole "b = 22\n" line
  await instructor.synced();
  assert.equal(await pollRange(instructor, exerciseId), null);
});
