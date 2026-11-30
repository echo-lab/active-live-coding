// Every HTTP route that changes a lecture must come from that lecture's instructor (the userId the
// lecture was created with) -- not a student, and not a request with no userId at all.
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

test("instructor-only routes reject a missing or wrong userId, and change nothing", async () => {
  const instructor = await TestInstructor.open(server.url);
  const lectureId = instructor.sessionNumber;
  const fileId = instructor.mainFileId;
  const { versionBlockId, variantId } = await instructor.createVersionBlock({ anchorPos: 0, variantCode: "x" });
  const exerciseId = await instructor.createExercise({ type: "POLL", instructions: "Q?" });
  const before = await instructor.reload();

  const routes = [
    ["post", "/version-block", { lectureId, fileId, anchor_pos: 0, docVersion: 0, variantCode: "y" }],
    ["del", `/version-block/${versionBlockId}`, {}],
    ["post", "/variant", { versionBlockId, name: "v1" }],
    ["patch", `/variant/${variantId}`, { name: "renamed" }],
    ["put", `/variant/${variantId}/code`, { code: "hacked" }],
    ["del", `/variant/${variantId}`, {}],
    ["post", "/exercise", { lectureId, type: "POLL", instructions: "forged" }],
    ["post", "/exercise/finish", { exerciseId }],
    ["post", "/exercise/delete", { lectureId, exerciseId }],
    ["post", "/file", { lectureId, path: "x.py" }],
    ["post", "/files/rename", { lectureId, from: "main.py", to: "y.py" }],
    ["post", "/files/delete", { lectureId, path: "main.py" }],
    ["post", "/lecture/python-version", { lectureId, pythonVersion: "3.12" }],
  ];
  for (const [method, path, body] of routes) {
    for (const userId of [undefined, "a-student"]) {
      const res = await instructor.http[method](path, { ...body, userId });
      assert.equal(res.error, "Unauthorized", `${method.toUpperCase()} ${path} with userId=${userId}`);
    }
  }

  assert.deepEqual(await instructor.reload(), before);
});
