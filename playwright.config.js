import { defineConfig } from "@playwright/test";

const PORT = 3100;

// Browser smoke tests (`npm run e2e`). See e2e/fixtures.js for how lectures and pages are set up.
export default defineConfig({
  testDir: "e2e",
  workers: 2,
  fullyParallel: true,
  timeout: 30_000,
  expect: { timeout: 5_000 },
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    channel: "chrome",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "node e2e/server.js",
    url: `http://localhost:${PORT}/pages/instructor.html`,
    reuseExistingServer: false,
    timeout: 30_000,
    env: {
      PORT: String(PORT),
      OPENAI_API_KEY: "dummy-not-used-in-tests",
      UV_THREADPOOL_SIZE: "64",
      NODE_ENV: "development",
      VITE_HMR_PORT: "24679",
    },
  },
});
