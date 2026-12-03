import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { io } from "socket.io-client";
import { ChangeSet, Text } from "@codemirror/state";
import { SOCKET_MESSAGE_TYPE, getMainFile } from "../../src/shared-constants.js";
import { SimulatedStudent } from "../../src/scripts/load-test/lib/simulated-student.js";

export { SOCKET_MESSAGE_TYPE as MSG };
const MSG_STUDENT_COUNT = SOCKET_MESSAGE_TYPE.STUDENT_COUNT;

// Every socket the helpers open, so a failed test can't leave one reconnecting forever (which keeps
// the test process alive). Test files call closeAllClients() in their after() hook.
const openSockets = new Set();
export function closeAllClients() {
  for (const socket of openSockets) socket.close();
  openSockets.clear();
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Polls `fn` until it returns a truthy value (which is returned), or throws after `timeoutMs`.
export async function eventually(fn, { timeoutMs = 3000, intervalMs = 20, message = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await sleep(intervalMs);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${message} (last value: ${JSON.stringify(last)})`);
}

// For "X must NOT happen" assertions: give the server time to (wrongly) do it first.
export const settle = () => sleep(250);

// MARK: HTTP
// Every route returns 200 even on failure, with {error} in the body.
async function request(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return res.json();
}

export function api(baseUrl) {
  return {
    get: (p) => request("GET", baseUrl + p),
    post: (p, body) => request("POST", baseUrl + p, body),
    put: (p, body) => request("PUT", baseUrl + p, body),
    patch: (p, body) => request("PATCH", baseUrl + p, body),
    del: (p, body) => request("DELETE", baseUrl + p, body ?? {}),
  };
}

// MARK: Socket event recording
// Records every event a socket receives, so tests can wait for one or assert one never arrived.
export function recordEvents(socket) {
  const events = [];
  const emitter = new EventEmitter();
  socket.onAny((type, payload) => {
    events.push({ type, payload });
    emitter.emit("event", type, payload);
  });
  return {
    events,
    count: (type, predicate = () => true) => events.filter((e) => e.type === type && predicate(e.payload)).length,
    // Resolves with the first matching event, including ones already received -- unless `skip` is
    // given, in which case only events after the first `skip` received ones count.
    waitFor(type, predicate = () => true, { timeoutMs = 3000, skip = 0 } = {}) {
      const existing = events.slice(skip).find((e) => e.type === type && predicate(e.payload));
      if (existing) return Promise.resolve(existing.payload);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          emitter.off("event", handler);
          reject(new Error(`Timed out after ${timeoutMs}ms waiting for ${type}`));
        }, timeoutMs);
        const handler = (t, payload) => {
          if (t !== type || !predicate(payload)) return;
          clearTimeout(timer);
          emitter.off("event", handler);
          resolve(payload);
        };
        emitter.on("event", handler);
      });
    },
  };
}

async function connect(url, auth) {
  const socket = io(url, { forceNew: true, auth, reconnection: false });
  openSockets.add(socket);
  const recorder = recordEvents(socket);
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("connect_error", reject);
  });
  return { socket, ...recorder };
}

// MARK: Instructor
// Stands in for one instructor tab: creates (or reopens) a lecture over REST the way instructor.js
// does, connects with handshake auth, and sends edits the way InstructorCodeEditor does (to a file or
// a variant) -- each one tagged with the doc version it applies on top of. It keeps its
// own copy of every doc it edits, so tests can say "insert X at 5" without tracking versions.
export class TestInstructor {
  static async open(serverUrl, { sessionName = `test-${randomUUID().slice(0, 8)}`, userId = randomUUID() } = {}) {
    const http = api(serverUrl);
    const lecture = await http.post("/lecture-session", { sessionName, userId });
    if (lecture.error) throw new Error(`POST /lecture-session failed: ${lecture.error}`);
    const conn = await connect(serverUrl, { userId });
    conn.socket.emit(SOCKET_MESSAGE_TYPE.JOIN_SESSION, lecture.sessionNumber);
    // The instructor room is joined asynchronously (after an instructor lookup); this arrives once it has.
    await conn.waitFor(SOCKET_MESSAGE_TYPE.STUDENT_COUNT);
    return new TestInstructor({ serverUrl, http, conn, sessionName, userId, lecture });
  }

  constructor({ serverUrl, http, conn, sessionName, userId, lecture }) {
    Object.assign(this, { serverUrl, http, sessionName, userId, lecture });
    this.socket = conn.socket;
    this.waitFor = conn.waitFor;
    this.count = conn.count;
    this.events = conn.events;
    this.sessionNumber = lecture.sessionNumber;
    this.mainFileId = getMainFile(lecture.files).id;
    // fileId -> {text, version}; variantId -> {text, version}
    this.files = new Map(lecture.files.map((f) => [f.id, { text: Text.of(f.doc), version: f.docVersion }]));
    this.variants = new Map();
  }

  // A second tab for the same lecture and user, starting from the server's current state.
  async openSecondTab() {
    return TestInstructor.open(this.serverUrl, { sessionName: this.sessionName, userId: this.userId });
  }

  text(fileId = this.mainFileId) {
    return this.files.get(fileId).text.toString();
  }

  // Applies {from, to, insert} locally and sends it. Returns the message sent.
  edit({ from, to = from, insert = "" }, fileId = this.mainFileId) {
    const doc = this.files.get(fileId);
    const cs = ChangeSet.of([{ from, to, insert }], doc.text.length);
    const msg = { sessionId: this.sessionNumber, fileId, id: doc.version, changes: cs.toJSON(), ts: Date.now() };
    doc.text = cs.apply(doc.text);
    doc.version++;
    this.socket.emit(SOCKET_MESSAGE_TYPE.INSTRUCTOR_EDIT, msg);
    return msg;
  }

  append(insert, fileId = this.mainFileId) {
    return this.edit({ from: this.files.get(fileId).text.length, insert }, fileId);
  }

  editVariant(variantId, { from, to = from, insert = "" }) {
    const doc = this.variants.get(variantId);
    const cs = ChangeSet.of([{ from, to, insert }], doc.text.length);
    const msg = { sessionId: this.sessionNumber, variantId, id: doc.version, changes: cs.toJSON(), ts: Date.now() };
    doc.text = cs.apply(doc.text);
    doc.version++;
    this.socket.emit(SOCKET_MESSAGE_TYPE.VARIANT_EDIT, msg);
    return msg;
  }

  // Waits until the server's copy of the file has caught up with every edit sent so far.
  async synced(fileId = this.mainFileId) {
    const { version } = this.files.get(fileId);
    return eventually(async () => (await this.http.get(`/doc/${fileId}`)).docVersion === version, {
      message: `server to reach version ${version} of file #${fileId}`,
    });
  }

  // POST /version-block + VERSION_BLOCK_CREATED, as InstructorCodeEditor.createNewVersionBlock does:
  // the line at `anchorPos` becomes the block's empty placeholder line (its text goes with
  // VERSION_BLOCK_CREATED as the carving edit), and `variantCode` is the first variant's code.
  async createVersionBlock({ anchorPos, variantCode, fileId = this.mainFileId }) {
    const doc = this.files.get(fileId);
    const res = await this.http.post("/version-block", {
      lectureId: this.sessionNumber,
      userId: this.userId,
      fileId,
      anchor_pos: anchorPos,
      docVersion: doc.version,
      variantCode,
    });
    if (res.error) throw new Error(`POST /version-block failed: ${res.error}`);
    this.variants.set(res.variantId, { text: Text.of(variantCode.split("\n")), version: 1 });
    const line = doc.text.lineAt(anchorPos);
    const atEnd = line.to === doc.text.length;
    const carve = ChangeSet.of([{ from: line.from, to: line.to, insert: atEnd ? "\n" : "" }], doc.text.length);
    const edit = { id: doc.version, changes: carve.toJSON(), ts: Date.now() };
    doc.text = carve.apply(doc.text);
    doc.version++;
    const variants = [{ id: res.variantId, name: "v0", code: variantCode, docVersion: 1 }];
    this.socket.emit(SOCKET_MESSAGE_TYPE.VERSION_BLOCK_CREATED, {
      sessionId: this.sessionNumber,
      fileId,
      versionBlockId: res.versionBlockId,
      from: line.from,
      to: line.from,
      variants,
      edit,
    });
    return { ...res, anchor: line.from }; // {versionBlockId, variantId, anchor}
  }

  // POST /file (the server broadcasts FILE_CREATED itself). Returns the new file's id.
  async createFile(path) {
    const res = await this.http.post("/file", { lectureId: this.sessionNumber, userId: this.userId, path });
    if (res.error) throw new Error(`POST /file failed: ${res.error}`);
    this.files.set(res.file.id, { text: Text.of(res.file.doc), version: res.file.docVersion });
    return res.file.id;
  }

  // POST /exercise + EXERCISE_CREATED, as InstructorActivitiesManager does for each type.
  async createExercise(fields) {
    const res = await this.http.post("/exercise", { lectureId: this.sessionNumber, userId: this.userId, ...fields });
    if (res.error) throw new Error(`POST /exercise failed: ${res.error}`);
    this.socket.emit(SOCKET_MESSAGE_TYPE.EXERCISE_CREATED, {
      sessionNumber: this.sessionNumber,
      exercise: { id: res.exerciseId, start_ts: Date.now(), ...fields },
    });
    return res.exerciseId;
  }

  async finishExercise(exerciseId) {
    const res = await this.http.post("/exercise/finish", { exerciseId, userId: this.userId });
    if (res.error) throw new Error(`POST /exercise/finish failed: ${res.error}`);
    this.socket.emit(SOCKET_MESSAGE_TYPE.EXERCISE_FINISHED, { sessionNumber: this.sessionNumber, exerciseId });
  }

  // The instructor's full view of the lecture, as a reload would see it.
  async reload() {
    return this.http.post("/lecture-session", { sessionName: this.sessionName, userId: this.userId });
  }

  close() {
    this.socket.close();
  }
}

// MARK: Students
// A student tab, via the load-test SimulatedStudent (which mirrors StudentCodeEditor's edit and
// catch-up logic), plus a recorder for every event it receives.
export async function joinStudent(serverUrl, instructor, { studentId = randomUUID() } = {}) {
  const student = new SimulatedStudent({ serverUrl, sessionName: instructor.sessionName, studentId });
  const seen = instructor.events.length;
  const joined = await student.join();
  if (!joined.ok) throw new Error(`Student join failed: ${joined.error}`);
  openSockets.add(student.socket);
  const recorder = recordEvents(student.socket);
  // The REST snapshot and the room join are separate steps, so an edit relayed between them would
  // be missed. Wait until the server has put this socket in the room: the instructor then gets a
  // fresh student count.
  await instructor.waitFor(MSG_STUDENT_COUNT, () => true, { skip: seen });
  student.waitFor = recorder.waitFor;
  student.count = recorder.count;
  student.events = recorder.events;
  return student;
}

// A raw socket with no instructor auth -- e.g. a student trying to act as the instructor.
export async function connectAnonymous(serverUrl, sessionNumber, auth = undefined) {
  const conn = await connect(serverUrl, auth);
  conn.socket.emit(SOCKET_MESSAGE_TYPE.JOIN_SESSION, sessionNumber);
  return conn;
}

export function insertChange(docLength, from, insert) {
  return ChangeSet.of([{ from, insert }], docLength).toJSON();
}
