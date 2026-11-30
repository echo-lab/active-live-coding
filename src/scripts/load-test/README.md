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
- **The scripts and the server must use the same database.** The server uses `db.sqlite` and
  `events.sqlite` in its working directory, unless `DB_STORAGE` / `EVENTS_DB_STORAGE` point
  elsewhere. `exercise-fanout-stress.js` imports `models.js` to count `ExerciseResponse` rows
  directly, so it reads whichever database those settings give *it*. Give it the same absolute
  `DB_STORAGE` as the server (or, when both use the default, run it from the server's working
  directory), or it counts rows in the wrong database and reports a false failure like "1/50".

## Running a separate scratch server

Use this to keep load-test data out of your dev database, or to avoid colliding with a dev
server already on port 3000. From the repo root (Vite serves the pages from the working
directory):

```sh
export DB_STORAGE=/tmp/alc-load/db.sqlite EVENTS_DB_STORAGE=/tmp/alc-load/events.sqlite
mkdir -p /tmp/alc-load
UV_THREADPOOL_SIZE=64 PORT=3457 OPENAI_API_KEY=dummy-not-used node src/server/main.js
```

The server won't start without an OpenAI key; a dummy is fine because load tests don't use AI
features. In another terminal, export the same `DB_STORAGE` and `EVENTS_DB_STORAGE` (see the
`exercise-fanout-stress.js` note above) plus `LOAD_TEST_SERVER_URL=http://localhost:3457`, then
run the scripts. Delete `/tmp/alc-load` when you're done.

## Driving a real browser

For browser-level checks, use the Playwright setup in `e2e/` (`npm run e2e`; see
`e2e/fixtures.js` for opening instructor and student pages with the consent form and instructor
settings already handled).
