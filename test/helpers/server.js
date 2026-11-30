import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

// Runs the real server (src/server/main.js, unmodified) as a child process on a free port, with
// its own throwaway SQLite files. Each test file gets a fresh server, so tests never touch
// db.sqlite and can't see each other's module-level state (doc store, caches).
//
// stop() sends SIGTERM, which runs the server's real shutdown path (flush every doc, then exit).
// restart() then boots a new process on the SAME database, which is how persistence is tested.
export async function startServer() {
  const dir = mkdtempSync(path.join(tmpdir(), "alc-test-"));
  const port = await freePort();
  const env = {
    ...process.env,
    PORT: String(port),
    DB_STORAGE: path.join(dir, "db.sqlite"),
    EVENTS_DB_STORAGE: path.join(dir, "events.sqlite"),
    OPENAI_API_KEY: "dummy-not-used-in-tests",
    UV_THREADPOOL_SIZE: "64",
    NODE_ENV: "development",
  };

  let child = null;
  let logs = "";

  async function boot() {
    logs += `\n--- boot ---\n`;
    child = spawn(process.execPath, ["src/server/main.js"], { cwd: REPO_ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    const ready = new Promise((resolve, reject) => {
      const onData = (chunk) => {
        logs += chunk;
        if (logs.includes(`listening on port ${port}`)) resolve();
      };
      child.stdout.on("data", onData);
      child.stderr.on("data", (chunk) => (logs += chunk));
      child.once("exit", (code, signal) => reject(new Error(`Server exited during startup (${code ?? signal}).\n${logs}`)));
    });
    const timeout = new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`Server didn't start within 15s.\n${logs}`)), 15000).unref(),
    );
    await Promise.race([ready, timeout]);
  }

  async function stop() {
    if (!child || child.exitCode != null || child.signalCode != null) return;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    await exited;
  }

  await boot();

  return {
    url: `http://localhost:${port}`,
    port,
    logs: () => logs,
    stop,
    async restart() {
      await stop();
      await boot();
    },
    async close() {
      await stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
