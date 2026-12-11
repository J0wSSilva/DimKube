import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import policy from "./.github/coverage-policy.json";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "node:test": fileURLToPath(new URL("./tests/coverage/node-test.ts", import.meta.url)),
    },
  },
  test: {
    // A test is allowed far longer than the 5 s that a loaded machine (a runner with coverage on, a
    // desktop running Docker and a build) takes for the first render of the whole App. The waits
    // inside the tests (`asyncUtilTimeout`, tests/coverage/setup.ts) stay at 5 s and are shorter
    // than this, so a condition that never comes true still fails with its own message and a
    // hung test is ended; only the same test stops failing by being slow.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    environment: "node",
    include: ["tests/*.test.ts", "tests/coverage/*.test.{ts,tsx}"],
    setupFiles: ["./tests/coverage/setup.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/**/*.d.ts"],
      reporter: ["text", "html", "lcov", "json-summary"],
      reportsDirectory: "coverage/frontend",
      thresholds: policy.frontend,
    },
  },
});
