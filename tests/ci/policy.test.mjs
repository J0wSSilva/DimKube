import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  checkNpmAudit,
  checkRustAudit,
  checkRustCoverage,
  compiledPackages,
} from "../../scripts/ci/policy.mjs";
const warning = {
  package: { name: "binding", version: "1.0.0" },
  advisory: { id: "RUSTSEC-test" },
};
const report = {
  database: { "last-commit": "sha" },
  vulnerabilities: { list: [], found: false },
  warnings: { unsound: [warning] },
};
const policy = {
  rustWarnings: [
    {
      id: "RUSTSEC-test",
      kind: "unsound",
      package: "binding",
      version: "1.0.0",
      expires: "2026-11-21",
      reason: "scoped",
    },
  ],
};
test("audit fails closed on vulnerabilities, unknown warnings, changed version and expired exception", () => {
  assert.equal(checkRustAudit(report, policy, "2026-10-22").length, 1);
  assert.throws(() => checkRustAudit({ ...report, vulnerabilities: { list: [{}] } }, policy));
  assert.throws(() => checkRustAudit({}, policy));
  assert.throws(() => checkRustAudit(report, { rustWarnings: [] }));
  assert.throws(() =>
    checkRustAudit(report, { rustWarnings: [{ ...policy.rustWarnings[0], version: "2.0.0" }] }),
  );
  assert.throws(() => checkRustAudit(report, policy, "2026-11-21"));
});
test("coverage refuses missing production files, malformed measurements and threshold regressions", () => {
  const files = [
    "main",
    "lib",
    "authentication",
    "connections",
    "resources",
    "resource_query",
    "resource_detail",
    "resource_edit",
    "resource_apply",
    "workload_ops",
    "deployment_rollback",
    "cronjob_job",
    "resource_delete",
    "delete_batch",
    "terminal",
    "container_exec",
    "watch",
    "logs",
    "metrics",
    "problems",
    "kubectl",
    "kubectl_run",
    "kubectl_store",
    "process_tree",
    "pty",
  ].map((name) => ({ filename: `C:\\src\\${name}.rs` }));
  const coverage = {
    data: [
      {
        files,
        totals: { lines: { percent: 80 }, functions: { percent: 75 }, regions: { percent: 80 } },
      },
    ],
  };
  const limits = { lines: 80, functions: 75, regions: 80 };
  assert.deepEqual(checkRustCoverage(coverage, limits), limits);
  for (const missing of files) {
    assert.throws(
      () =>
        checkRustCoverage(
          {
            ...coverage,
            data: [{ ...coverage.data[0], files: files.filter((file) => file !== missing) }],
          },
          limits,
        ),
      new RegExp(`Unmeasured production file ${missing.filename.split("\\").at(-1)}`),
    );
  }
  assert.throws(() => checkRustCoverage(coverage, { lines: 81 }));
  assert.throws(() => checkRustCoverage(coverage, { branches: 1 }));
  assert.throws(() => checkRustCoverage({}, limits));
});

test("CI budgets allow one automatic final-main run and explicit manual recovery", () => {
  for (const workflow of ["checks", "security"]) {
    const source = readFileSync(
      new URL(`../../.github/workflows/${workflow}.yml`, import.meta.url),
      "utf8",
    );
    const triggers = source.replaceAll("\r\n", "\n").match(/^on:\n([\s\S]*?)(?=^\S)/m)?.[1];
    assert.ok(triggers, `${workflow}: missing trigger policy`);
    // Checks may narrow its push by paths (03/11/2026, pinned in checks-workflow.test.mjs); the events
    // themselves stay the same: one push of main and the manual recovery, nothing else.
    const events =
      workflow === "checks"
        ? triggers.replace(/^ {4}#.*\n/gm, "").replace(/^ {4}paths:\n(?: {6}- ".*"\n)+/m, "")
        : triggers;
    assert.equal(
      events.trim(),
      "push:\n    branches: [main]\n  workflow_dispatch:",
      `${workflow}: duplicate or non-final CI trigger`,
    );
  }
});

// --- npm audit: development-tree exceptions (the production tree has none) --------------------------
const advisory = {
  source: 1,
  name: "picomatch",
  title: "ReDoS",
  url: "https://github.com/advisories/GHSA-test-0001-aaaa",
  severity: "high",
  range: "<=4.0.7",
};
const npmReport = {
  vulnerabilities: {
    picomatch: { name: "picomatch", via: [advisory], effects: ["vite"] },
    vite: { name: "vite", via: ["picomatch"], effects: [] },
  },
  metadata: { vulnerabilities: { total: 2 } },
};
const lock = { packages: { "node_modules/picomatch": { version: "4.0.7", dev: true } } };
const npmPolicy = {
  npmAdvisories: [
    {
      id: "GHSA-test-0001-aaaa",
      package: "picomatch",
      version: "4.0.7",
      scope: "development",
      expires: "2026-12-18",
      reason: "dev toolchain only",
    },
  ],
};
test("npm audit accepts exactly the reviewed development advisory and says which it was", () => {
  assert.deepEqual(checkNpmAudit(npmReport, npmPolicy, lock, "2026-11-18"), [
    "GHSA-test-0001-aaaa: picomatch 4.0.7 (high)",
  ]);
  const clean = { vulnerabilities: {}, metadata: { vulnerabilities: { total: 0 } } };
  assert.deepEqual(checkNpmAudit(clean, npmPolicy, lock, "2026-11-18"), []);
});
test("npm audit fails closed on an unknown, expired, changed, production or unexplained advisory", () => {
  const today = "2026-11-18";
  // Another advisory in the same package, a changed id, no list at all.
  const other = { ...advisory, url: "https://github.com/advisories/GHSA-test-0002-bbbb" };
  const withOther = {
    ...npmReport,
    vulnerabilities: {
      ...npmReport.vulnerabilities,
      picomatch: { name: "picomatch", via: [advisory, other] },
    },
  };
  assert.throws(() => checkNpmAudit(withOther, npmPolicy, lock, today), /Unreviewed/);
  assert.throws(() => checkNpmAudit(npmReport, {}, lock, today), /Unreviewed/);
  assert.throws(() => checkNpmAudit(npmReport, { npmAdvisories: [] }, lock, today), /Unreviewed/);
  // The exception ends on its day.
  assert.throws(() => checkNpmAudit(npmReport, npmPolicy, lock, "2026-12-18"), /expired/);
  assert.throws(() => checkNpmAudit(npmReport, npmPolicy, lock, "2027-01-01"), /expired/);
  // A different installed version is not the version that was reviewed.
  const moved = { packages: { "node_modules/picomatch": { version: "4.0.8", dev: true } } };
  assert.throws(() => checkNpmAudit(npmReport, npmPolicy, moved, today), /Unreviewed/);
  assert.throws(() => checkNpmAudit(npmReport, npmPolicy, {}, today), /Unreviewed/);
  // A package that is in the production tree never takes a development exception.
  const prod = { packages: { "node_modules/picomatch": { version: "4.0.7" } } };
  assert.throws(() => checkNpmAudit(npmReport, npmPolicy, prod, today), /Unreviewed/);
  // An exception without a reason or for another scope is no exception.
  const noReason = { npmAdvisories: [{ ...npmPolicy.npmAdvisories[0], reason: "" }] };
  assert.throws(() => checkNpmAudit(npmReport, noReason, lock, today), /Unreviewed/);
  const prodScope = { npmAdvisories: [{ ...npmPolicy.npmAdvisories[0], scope: "production" }] };
  assert.throws(() => checkNpmAudit(npmReport, prodScope, lock, today), /Unreviewed/);
  // A dependent that points at a package the report does not list.
  const dangling = { ...npmReport, vulnerabilities: { vite: { name: "vite", via: ["nothing"] } } };
  assert.throws(() => checkNpmAudit(dangling, npmPolicy, lock, today), /Unexplained/);
});
test("npm audit refuses a report that is empty, an error or malformed, instead of passing it", () => {
  for (const bad of [
    undefined,
    null,
    {},
    "",
    { error: { code: "ENOTFOUND" } },
    { vulnerabilities: {}, error: { code: "E" }, metadata: { vulnerabilities: { total: 0 } } },
    { vulnerabilities: {} },
    { vulnerabilities: null, metadata: { vulnerabilities: { total: 0 } } },
    { vulnerabilities: { a: { via: "x" } }, metadata: { vulnerabilities: { total: 1 } } },
  ])
    assert.throws(() => checkNpmAudit(bad, npmPolicy, lock, "2026-11-18"), /Invalid|Unexplained/);
});
test("the committed policy lists one npm advisory, development only, dated and reasoned", () => {
  const committed = JSON.parse(readFileSync(".github/security/audit-policy.json", "utf8"));
  assert.equal(committed.npmAdvisories.length, 1);
  const [entry] = committed.npmAdvisories;
  assert.match(entry.id, /^GHSA-[a-z0-9-]+$/);
  assert.equal(entry.scope, "development");
  assert.match(entry.expires, /^2026-12-18$/);
  assert.ok(entry.reason.length > 80);
  const lockfile = JSON.parse(readFileSync("package-lock.json", "utf8"));
  const installed = lockfile.packages[`node_modules/${entry.package}`];
  assert.equal(installed.version, entry.version);
  assert.equal(installed.dev, true, "the exception covers a package that is not in production");
});

// --- Rust warnings that rest on "never compiled" ---------------------------------------------------
const TREE = [
  "dimkube v0.1.0 (C:\\work\\src-tauri)",
  "serde_with v3.24.0",
  "serde_with v3.24.0 (*)",
  "glib v0.18.5",
].join("\n");
const lockOnlyPolicy = {
  rustWarnings: [{ ...policy.rustWarnings[0], notCompiled: true }],
};
test("the build graph is read as name and version, and an empty or foreign output is refused", () => {
  const compiled = compiledPackages(TREE);
  assert.ok(compiled.has("serde_with 3.24.0"));
  assert.ok(compiled.has("glib 0.18.5"));
  assert.ok(!compiled.has("binding 1.0.0"));
  assert.ok(!compiled.has("chrono 0.4.45"));
  for (const bad of ["", "warning: nothing to print.", undefined, null, 5, "error: no matching"])
    assert.throws(() => compiledPackages(bad), /Invalid/);
});
test("a warning excused as never compiled holds only while the build graph proves it", () => {
  const out = new Set(["serde_with 3.24.0"]);
  assert.equal(checkRustAudit(report, lockOnlyPolicy, "2026-10-22", out).length, 1);
  // The crate shows up in the build: the excuse is gone.
  const compiled = new Set(["serde_with 3.24.0", "binding 1.0.0"]);
  assert.throws(
    () => checkRustAudit(report, lockOnlyPolicy, "2026-10-22", compiled),
    /is compiled/,
  );
  // No graph to check against is no proof.
  assert.throws(() => checkRustAudit(report, lockOnlyPolicy, "2026-10-22"), /No build graph/);
  assert.throws(() => checkRustAudit(report, lockOnlyPolicy, "2026-10-22", []), /No build graph/);
  // The exception is for exactly one version: another one in the lock is refused.
  const bumped = {
    ...report,
    warnings: { unsound: [{ ...warning, package: { name: "binding", version: "1.0.1" } }] },
  };
  assert.throws(() => checkRustAudit(bumped, lockOnlyPolicy, "2026-10-22", out), /Unreviewed/);
  // It still expires.
  assert.throws(() => checkRustAudit(report, lockOnlyPolicy, "2026-11-21", out), /expired/);
  // The older exceptions (no flag) work as before, with or without a graph.
  assert.equal(checkRustAudit(report, policy, "2026-10-22", out).length, 1);
  assert.equal(checkRustAudit(report, policy, "2026-10-22").length, 1);
});
test("the committed policy proves chrono is not compiled, and the lock still lists it", () => {
  const committed = JSON.parse(readFileSync(".github/security/audit-policy.json", "utf8"));
  const entry = committed.rustWarnings.find((e) => e.package === "chrono");
  assert.equal(entry.id, "RUSTSEC-2026-0543");
  assert.equal(entry.notCompiled, true);
  assert.equal(entry.expires, "2026-12-18");
  // The two exceptions that existed before rest on crates that are compiled: no such flag.
  for (const old of committed.rustWarnings.filter((e) => e.package !== "chrono"))
    assert.notEqual(old.notCompiled, true, old.package);
  const lockfile = readFileSync("src-tauri/Cargo.lock", "utf8");
  assert.ok(lockfile.includes(`name = "chrono"\nversion = "${entry.version}"`));
});
