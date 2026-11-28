import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Guards of the workflows: neither may lose a job, a system, a scanner or a threshold, and every
// push to main runs both.

const checks = readFileSync(".github/workflows/checks.yml", "utf8");
const security = readFileSync(".github/workflows/security.yml", "utf8");

test("both workflows run on every push to main, and nothing was taken out", () => {
  for (const source of [checks, security])
    assert.doesNotMatch(source, /^\s+paths(-ignore)?:/m, "no workflow may be filtered");
  assert.match(security, /on:\n {2}push:\n {4}branches: \[main\]\n {2}workflow_dispatch:/);
  assert.match(checks, /^ {2}workflow_dispatch:/m);
  assert.match(checks, /branches: \[main\]/);
  assert.match(checks, /cancel-in-progress: true/);
  for (const job of ["frontend", "desktop"]) {
    assert.match(
      checks,
      new RegExp(
        `^ {2}${job}:\\n(?:.*\\n)*?.*os: \\[windows-2025, ubuntu-24\\.04, macos-15\\]`,
        "m",
      ),
      `${job} lost a system`,
    );
  }
  for (const step of [
    "Frontend coverage and component integration tests",
    "Coverage summary",
    "UI journeys",
    "Rust regression and loopback integration tests",
    "Rust production coverage including platform authentication",
  ])
    assert.ok(checks.includes(`- name: ${step}`), `${step} was removed`);
  assert.match(checks, /^ {2}quality-gate:/m);
});

test("the browser cache sits before the install, keyed by system and lockfile, and the install still runs", () => {
  const cache = checks.indexOf("- name: Cache E2E browser");
  const install = checks.indexOf("- name: Install E2E browser");
  const journeys = checks.indexOf("- name: UI journeys");
  assert.ok(cache > 0 && cache < install && install < journeys, "wrong order");
  const step = checks.slice(cache, install);
  assert.match(step, /uses: actions\/cache@[0-9a-f]{40} # v\d+\.\d+\.\d+/);
  for (const folder of [
    "~/.cache/ms-playwright",
    "~/Library/Caches/ms-playwright",
    "~/AppData/Local/ms-playwright",
  ])
    assert.ok(step.includes(folder), `${folder} is not cached`);
  assert.match(
    step,
    /key: playwright-\$\{\{ runner\.os \}\}-\$\{\{ hashFiles\('package-lock\.json'\) \}\}/,
  );
  // A hit only skips the download; the install still checks the browser and the system packages.
  assert.match(
    checks.slice(install, journeys),
    /run: npx --no-install playwright install --with-deps chromium/,
  );
});

test("every action in the workflows stays pinned to a commit", () => {
  for (const source of [checks, security])
    for (const [, ref] of source.matchAll(/uses:\s*\S+@(\S+)/g))
      assert.match(ref, /^[0-9a-f]{40}$/);
});

test("Security audits the production tree with no exceptions and the development tree through the policy", () => {
  assert.match(
    security,
    /npm audit --omit=dev --audit-level=low --json > coverage\/security\/npm-audit-production\.json/,
  );
  // The production audit is its own step and nothing swallows its exit code.
  const production = security.slice(security.indexOf("npm CVEs, production tree"));
  const line = production.split("\n").find((text) => text.includes("--omit=dev"));
  assert.doesNotMatch(line, /\|\|/);
  // The development audit may exit non-zero only because the policy then judges the report.
  assert.match(
    security,
    /npm audit --audit-level=low --json > coverage\/security\/npm-audit\.json \|\| true\n\s+node scripts\/ci\/policy\.mjs npm-audit/,
  );
  assert.equal(security.match(/\|\| true/g)?.length, 1, "no other step may swallow a failure");
});

test("Security gives the Rust policy the build graph it needs to verify a never-compiled warning", () => {
  const step = security.slice(security.indexOf("Rust CVEs and scoped warning policy"));
  assert.ok(
    step.includes(
      'cargo tree --manifest-path src-tauri/Cargo.toml --locked --target all -e normal,build,dev --prefix none --format "{p}" > coverage/security/cargo-tree.txt',
    ),
  );
  assert.ok(step.indexOf("cargo-tree.txt") < step.indexOf("policy.mjs audit"));
});

test("the frontend job prepares Cargo once, before the test files that read it in parallel", () => {
  const frontend = checks.slice(checks.indexOf("  frontend:"), checks.indexOf("  desktop:"));
  const prepare = frontend.indexOf(
    "run: cargo fetch --manifest-path src-tauri/Cargo.toml --locked",
  );
  const tests = frontend.indexOf("run: node --test tests/ci/*.test.mjs");
  assert.ok(prepare > 0 && prepare < tests, "Cargo is not prepared before the CI policy tests");
});

test("a failure stops the rest of Checks instead of leaving it running", () => {
  assert.equal(checks.match(/^ {6}fail-fast: true$/gm)?.length, 2, "both matrices fail fast");
  assert.doesNotMatch(checks, /fail-fast: false|continue-on-error/);
  const from = (job) => checks.search(new RegExp(`^ {2}${job}:$`, "m"));
  const desktop = checks.slice(from("desktop"), from("quality-gate"));
  assert.match(desktop, /^ {4}needs: frontend$/m);
  // Nothing may start the desktop jobs after a failed frontend.
  assert.doesNotMatch(desktop, /^ {4}if:/m);
  // The gate still runs after a failure, and fails.
  const gate = checks.slice(from("quality-gate"));
  assert.match(gate, /needs: \[frontend, desktop\]\n {4}if: always\(\)/);
  assert.match(gate, /test "\$DESKTOP_RESULT" = success/);
});
