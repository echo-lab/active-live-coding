// The server for `npm run e2e` (started by playwright.config.js): the real src/server/main.js on a
// throwaway database, so the browser tests never touch db.sqlite.
//
// The database lives in one fixed temp folder that is wiped at the start of every run. (Cleaning up
// at exit doesn't work: Playwright kills the server outright.) The port is fixed too, so two runs
// can't share the folder.
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = path.join(tmpdir(), "alc-e2e");
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir);
process.env.DB_STORAGE = path.join(dir, "db.sqlite");
process.env.EVENTS_DB_STORAGE = path.join(dir, "events.sqlite");

// Imported only now: database.js reads DB_STORAGE when it is first loaded.
await import("../src/server/main.js");
