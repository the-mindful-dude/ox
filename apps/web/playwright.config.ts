import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: "list",
  timeout: 30_000,
  expect: { timeout: 5_000 },
  use: {
    baseURL: "http://127.0.0.1:3100",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "pnpm --filter @ox/web start --hostname 127.0.0.1 --port 3100",
    url: "http://127.0.0.1:3100/__e2e/approval-review",
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    env: { OX_E2E_TEST_MODE: "1" },
  },
});
