# Load tests

These scripts simulate many students against a running server, to check that real-time sync,
exercise fan-out, joins, and reconnects hold up at classroom scale. They are not run routinely:
run them after changes to the real-time path (socket handlers, `doc-store.js`, `database.js`, join
or reconnect logic). Each script's header comment documents its flags. Results are written to
`results/`.

## Typical run

1. Start a server (see "Server setup" below). The scripts target `http://localhost:3000`, or
   `LOAD_TEST_SERVER_URL` if set.
2. Seed a lecture with a realistic edit history:
   `node src/scripts/load-test/seed-fresh-lecture.js --fixture fixtures/realistic-10min.json`
3. Run whichever stress tests apply:
   - `join-reload-stress.js`: many students joining or reloading at once.
   - `broadcast-latency.js`: how quickly instructor edits reach all students. It requires
     `--fixture fixtures/realistic-10min.json` and replays in real time by default (~10 min);
     `--pace max` is faster but less realistic.
   - `exercise-fanout-stress.js`: exercise creation broadcast plus N concurrent submissions
     (`--exercise-type poll` or `code`).
   - `reconnect-resilience.js`: students who drop their connection mid-lecture.
   - `monitor-server-process.js`: run alongside any of the above, in a separate terminal, to
     sample server CPU and memory.
4. Clean up: `node src/scripts/load-test/cleanup-load-test-lectures.js` (use `--dry-run` first).
   All load-test lectures are named `LOAD_TEST_*`.

`capture-lecture-fixture.js` builds a new fixture from a recorded lecture in `db.sqlite`.

## Server setup: avoid false failures

Each of these has produced convincing but false failures before. Check them before trusting a
failing result.

- **Start the server with `UV_THREADPOOL_SIZE` set**, as `npm run dev` and `npm start` do.
  Running `node src/server/main.js` without it gives SQLite only 4 threads, and the results won't
  match a real lecture. The server prints a warning at startup when it is unset.
- **`db.sqlite` and `events.sqlite` are relative to the server's working directory.** A server
  started from another directory uses a separate database.
- **Run `exercise-fanout-stress.js` from the server's working directory.** It imports `models.js`
  to count `ExerciseResponse` rows directly. From anywhere else it counts rows in the wrong
  database and reports a false failure like "1/50".

## Running a separate scratch server

Use this to keep load-test data out of your dev database, or to avoid colliding with a dev
server already on port 3000:

- Make an empty directory and symlink `index.html node_modules package.json pages public src
  vite.config.js` from the repo into it. Vite's root is the working directory, so without these
  the pages 404.
- Start it from that directory with
  `UV_THREADPOOL_SIZE=64 PORT=3457 OPENAI_API_KEY=dummy-not-used node src/server/main.js`.
  dotenv reads `.env` from the working directory, and the server won't start without an OpenAI
  key; a dummy is fine because load tests don't use AI features.
- Point the scripts at it with `LOAD_TEST_SERVER_URL=http://localhost:3457`, and run them from
  that same directory (see the `exercise-fanout-stress.js` note above).

## Driving a real browser (optional)

Playwright is not a repo dependency. Install `playwright-core` somewhere outside the repo and
launch the installed Chrome with
`executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"`. Student pages
show a consent modal on first visit; preset `localStorage.consent_choice` (via `addInitScript`)
to skip it.
