import { defineConfig } from "@playwright/test";

// PLAYWRIGHT_SERVER=preview serves the production bundle (npm run build first) instead of the dev
// server; the performance figures are taken that way.
const preview = process.env.PLAYWRIGHT_SERVER === "preview";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:1425",
    headless: true,
    viewport: { width: 1280, height: 800 },
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
    trace: "retain-on-failure",
  },
  webServer: {
    command: preview
      ? "npm run preview -- --host 127.0.0.1 --port 1425 --strictPort"
      : "npm run dev -- --host 127.0.0.1 --port 1425",
    url: "http://127.0.0.1:1425",
    reuseExistingServer: false,
    timeout: 30000,
  },
});
