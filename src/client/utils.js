import { ANONYMOUS_STUDENT_MODE, SOCKET_MESSAGE_TYPE } from "../shared-constants.js";

export const JSON_HEADERS = { "Content-Type": "application/json" };
export const GET_JSON_REQUEST = { method: "GET", headers: JSON_HEADERS };
export const POST_JSON_REQUEST = { method: "POST", headers: JSON_HEADERS };
export const PATCH_JSON_REQUEST = { method: "PATCH", headers: JSON_HEADERS };
export const PUT_JSON_REQUEST = { method: "PUT", headers: JSON_HEADERS };

// localStorage get/set for UI preferences, tolerating storage being unavailable (e.g. private
// mode) -- then nothing is remembered.
export function readPref(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writePref(key, value) {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    // Storage unavailable -- just don't remember it.
  }
}

export function getEmail() {
  if (ANONYMOUS_STUDENT_MODE) return null;
  let email = localStorage.getItem("user_email");
  if (email && email !== "null") return email;
  email = prompt("Please enter your email");
  localStorage.setItem("user_email", email);
  return email;
}

export function clearEmail() {
  localStorage.removeItem("user_email");
}

export function getUserID() {
  let userId = localStorage.getItem("user_id");
  if (userId) return userId;
  userId = crypto.randomUUID();
  localStorage.setItem("user_id", userId);
  return userId;
}

// Stand-in for a socket.io connection, for classes (StudentCodeEditor, StudentActivitiesManager)
// that unconditionally wire up socket.on(...) listeners but are used in a context with no live
// connection, e.g. the static review-lecture page.
export function createNoopSocket() {
  return { on() {}, off() {}, emit() {} };
}

// Joins this socket to the lecture's broadcast room, and keeps it there across reconnects.
//
// A short blip (wifi drop, laptop sleep < 2 min) is handled entirely by Socket.IO's connection
// state recovery (enabled server-side in main.js): the socket comes back with its rooms intact and
// every broadcast it missed is replayed in order, so `socket.recovered` is true and nothing else is
// needed. If recovery wasn't possible (longer outage, server restart), the socket is a brand-new
// one: we re-join the room so live updates resume, but anything sent during the gap (new
// exercises, version blocks, files, ...) was missed -- so we ask the user to reload. We don't
// reload for them: a student could be mid-way through typing an answer.
export function joinLectureRoom(socket, sessionNumber) {
  socket.emit(SOCKET_MESSAGE_TYPE.JOIN_SESSION, sessionNumber);
  if (socket.__lectureRoomJoined) return; // initialize() called twice -- don't stack handlers
  socket.__lectureRoomJoined = true;

  let wasDisconnected = false;
  socket.on("disconnect", () => {
    wasDisconnected = true;
  });
  socket.on("connect", () => {
    socket.emit(SOCKET_MESSAGE_TYPE.JOIN_SESSION, sessionNumber);
    if (wasDisconnected && !socket.recovered) showReconnectedBanner();
    wasDisconnected = false;
  });
}

function showReconnectedBanner() {
  // (.read-only-banner is also a .reconnected-banner, so a locked tab never gets this one.)
  if (document.querySelector(".reconnected-banner, .stale-tab-overlay")) return;
  const banner = document.createElement("div");
  banner.className = "reconnected-banner";
  banner.setAttribute("role", "alert");
  const text = document.createElement("span");
  text.textContent = "Your connection was interrupted, so you may have missed some updates.";
  const reload = document.createElement("button");
  reload.textContent = "Reload to catch up";
  reload.addEventListener("click", () => location.reload());
  const dismiss = document.createElement("button");
  dismiss.className = "reconnected-banner-dismiss";
  dismiss.textContent = "Dismiss";
  dismiss.addEventListener("click", () => banner.remove());
  banner.append(text, reload, dismiss);
  document.body.append(banner);
}

// MARK: Rejoin after reload
// "?lecture=<name>" makes the instructor/student page join that lecture on load, skipping the
// join modal -- so the Reload button on a locked tab drops you straight back into the lecture.
const LECTURE_URL_PARAM = "lecture";

// Reloads this page, rejoining `sessionName` (the name typed into the join modal) automatically.
export function reloadIntoLecture(sessionName) {
  if (!sessionName) return location.reload();
  const url = new URL(location.href);
  url.searchParams.set(LECTURE_URL_PARAM, sessionName);
  location.replace(url);
}

// Returns the lecture name from "?lecture=" (or null), and strips it from the address bar so it
// doesn't linger in bookmarks/copied links or re-trigger on a later manual refresh.
export function takeLectureFromUrl() {
  const url = new URL(location.href);
  const name = url.searchParams.get(LECTURE_URL_PARAM)?.trim();
  if (url.searchParams.has(LECTURE_URL_PARAM)) {
    url.searchParams.delete(LECTURE_URL_PARAM);
    history.replaceState(history.state, "", url);
  }
  return name || null;
}

// Blocks the whole page with a notice offering Reload, or "Keep viewing" (which swaps the overlay
// for a persistent read-only banner, so the user can still browse files and copy out anything this
// tab has that the server doesn't -- e.g. edits that were rejected). Used when this tab must stop
// interacting -- e.g. it's a stale duplicate of a lecture being edited in another tab/window. The
// caller is responsible for actually making the page read-only (and disconnecting); this is just
// the notice. Idempotent. Pass `sessionName` so Reload rejoins that lecture automatically.
export function showStaleTabOverlay({ title, message, sessionName = null }) {
  if (document.querySelector(".stale-tab-overlay, .read-only-banner")) return;
  document.querySelector(".reconnected-banner")?.remove(); // superseded
  const overlay = document.createElement("div");
  overlay.className = "stale-tab-overlay";
  const dialog = document.createElement("div");
  dialog.className = "stale-tab-dialog";
  dialog.setAttribute("role", "alertdialog");
  dialog.setAttribute("aria-modal", "true");
  const heading = document.createElement("h2");
  heading.textContent = title;
  const text = document.createElement("p");
  text.textContent = message;
  const keepNote = document.createElement("p");
  keepNote.className = "stale-tab-note";
  keepNote.textContent =
    "Worried you'll lose something? Choose “Keep viewing” to look around and copy anything " +
    "you want to keep. Everything stays read-only until you reload.";
  const actions = document.createElement("div");
  actions.className = "stale-tab-actions";
  const reload = document.createElement("button");
  reload.textContent = "Reload";
  reload.addEventListener("click", () => reloadIntoLecture(sessionName));
  const keep = document.createElement("button");
  keep.className = "stale-tab-secondary";
  keep.textContent = "Keep viewing (read-only)";
  keep.addEventListener("click", () => {
    overlay.remove();
    showReadOnlyBanner(sessionName);
  });
  actions.append(reload, keep);
  dialog.append(heading, text, keepNote, actions);
  overlay.append(dialog);
  document.body.append(overlay);
  // Pull focus out of any editor so keystrokes can't land there.
  document.activeElement?.blur?.();
  reload.focus();
}

// The non-dismissable reminder left behind by "Keep viewing" on the stale-tab overlay.
function showReadOnlyBanner(sessionName) {
  const banner = document.createElement("div");
  banner.className = "reconnected-banner read-only-banner";
  banner.setAttribute("role", "status");
  const text = document.createElement("span");
  text.textContent =
    "Read-only: this page may be out of date, so editing is turned off. Copy anything you need, then reload.";
  const reload = document.createElement("button");
  reload.textContent = "Reload";
  reload.addEventListener("click", () => reloadIntoLecture(sessionName));
  banner.append(text, reload);
  document.body.append(banner);
}

// Returns true/false once the student has answered the consent form, or null
// if they haven't been asked yet (or their answer hasn't been recorded).
export function getConsentChoice() {
  let val = localStorage.getItem("consent_choice");
  if (val === "true") return true;
  if (val === "false") return false;
  return null;
}

export function setConsentChoice(consented) {
  localStorage.setItem("consent_choice", String(consented));
}

const SURVEY_RESPONSE_MAX_AGE_MS = 8 * 60 * 60 * 1000; // 8 hours

// Returns the student's last-submitted survey answers, or null if they
// haven't submitted the survey yet (or it's more than 8 hours old).
export function getSurveyResponse() {
  const val = localStorage.getItem("survey_response");
  if (!val) return null;
  let timestamp, answers;
  try {
    ({ timestamp, answers } = JSON.parse(val));
  } catch {
    return null;
  }
  if (Date.now() - timestamp > SURVEY_RESPONSE_MAX_AGE_MS) return null;
  return answers;
}

export function setSurveyResponse(answers) {
  localStorage.setItem(
    "survey_response",
    JSON.stringify({ timestamp: Date.now(), answers })
  );
}

export function shouldSimulateResponses() {
  return localStorage.getItem("should_simulate_responses") === "true";
}

window.toggleSimulateResponses = () => {
  localStorage.setItem("should_simulate_responses", !shouldSimulateResponses());
  console.log(`should_simulate_response: ${shouldSimulateResponses()}`);
};

export function setupSimulateResponsesCheckbox(cls) {
  const checkbox = document.querySelector(cls);
  checkbox.checked = shouldSimulateResponses();
  checkbox.addEventListener("change", () =>
    localStorage.setItem("should_simulate_responses", checkbox.checked)
  );
}

// MARK: AI response grouping
// Instructor preference (Settings panel) for whether finished POLL / CODE_VARIANT exercises get their
// responses grouped by an LLM. Unset (null) until the instructor either flips the toggle or answers
// the first-use dialog; the toggle shows ON while unset.
const GROUP_RESPONSES_KEY = "group_responses";
const GROUP_RESPONSES_CHECKBOX_SELECTOR = "#group-responses-checkbox";

export function getGroupResponsesSetting() {
  const val = localStorage.getItem(GROUP_RESPONSES_KEY);
  if (val === "true") return true;
  if (val === "false") return false;
  return null;
}

export function setGroupResponsesSetting(enabled) {
  localStorage.setItem(GROUP_RESPONSES_KEY, String(enabled));
  const checkbox = document.querySelector(GROUP_RESPONSES_CHECKBOX_SELECTOR);
  if (checkbox) checkbox.checked = enabled;
}

export function setupGroupResponsesCheckbox() {
  const checkbox = document.querySelector(GROUP_RESPONSES_CHECKBOX_SELECTOR);
  checkbox.checked = getGroupResponsesSetting() !== false;
  checkbox.addEventListener("change", () => setGroupResponsesSetting(checkbox.checked));
}

let pendingGroupResponsesChoice = null;

// Resolves to the saved setting, or -- if it's unset -- asks the instructor via the
// #group-responses-dialog modal, saves their answer, and resolves to it. Concurrent callers
// share one dialog.
export function resolveGroupResponsesSetting() {
  const saved = getGroupResponsesSetting();
  if (saved != null) return Promise.resolve(saved);
  const dialog = document.querySelector("#group-responses-dialog");
  if (!dialog) return Promise.resolve(true);
  if (pendingGroupResponsesChoice) return pendingGroupResponsesChoice;

  pendingGroupResponsesChoice = new Promise((resolve) => {
    const yesBtn = dialog.querySelector("[data-choice='yes']");
    const noBtn = dialog.querySelector("[data-choice='no']");
    const preventEscape = (e) => e.preventDefault();
    const choose = (enabled) => {
      yesBtn.removeEventListener("click", onYes);
      noBtn.removeEventListener("click", onNo);
      dialog.removeEventListener("cancel", preventEscape);
      dialog.close();
      setGroupResponsesSetting(enabled);
      pendingGroupResponsesChoice = null;
      resolve(enabled);
    };
    const onYes = () => choose(true);
    const onNo = () => choose(false);
    yesBtn.addEventListener("click", onYes);
    noBtn.addEventListener("click", onNo);
    dialog.addEventListener("cancel", preventEscape);
    dialog.showModal();
    yesBtn.focus();
  });
  return pendingGroupResponsesChoice;
}

export const EXAMPLE_CODE = `# Here is some example code

# Slow version
def fibonacci(i):
  if i == 0 or i == 1:
    return 1
  
  return fibonacci(i-1) + fibonacci(i-2)
    

# Faster version
def fibonacci(n):
  fibs = []
  for i in range(n):
    if i <= 1:
      fibs.append(1)
      continue
    fibs.append(fibs[i-1]+fibs[i-2])
  return fibs[-1]
`;
