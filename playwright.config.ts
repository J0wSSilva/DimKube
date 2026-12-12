import { defineConfig } from "@playwright/test";

// PLAYWRIGHT_SERVER=preview serves the production bundle (npm run build first) instead of the dev
// server; the performance figures are taken that way.
const preview = process.env.PLAYWRIGHT_SERVER === "preview";

// A test tagged @budget always reads the production bundle, built here into its own folder: the
// development build of React alone makes the namespace menu about three times slower, which on the
// macOS runners put a 200 ms budget right at the edge (210 to 280 ms) without any change in the app.
const BUDGET = /@budget/;
const BUDGET_BUNDLE = "coverage/budget-bundle";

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
  projects: [
    { name: "journeys", grepInvert: BUDGET },
    { name: "budgets", grep: BUDGET, use: { baseURL: "http://127.0.0.1:1426" } },
  ],
  webServer: [
    {
      command: preview
        ? "npm run preview -- --host 127.0.0.1 --port 1425 --strictPort"
        : "npm run dev -- --host 127.0.0.1 --port 1425",
      url: "http://127.0.0.1:1425",
      reuseExistingServer: false,
      timeout: 30000,
    },
    {
      // Vite allows one preview per project; this one has its own port and folder.
      command: `npm run build -- --outDir ${BUDGET_BUNDLE} && npm run preview -- --outDir ${BUDGET_BUNDLE} --host 127.0.0.1 --port 1426 --strictPort --bypass-lock`,
      url: "http://127.0.0.1:1426",
      reuseExistingServer: false,
      timeout: 120000,
    },
  ],
});
