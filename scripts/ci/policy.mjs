import { readFileSync, appendFileSync } from "node:fs";

/**
 * The packages the build graph really contains: the lines of `cargo tree --target all -e
 * normal,build,dev --prefix none --format "{p}"` as `name version`. Cargo.lock also lists the
 * optional dependencies of registry crates whose feature nobody enables, and RustSec reads the
 * lock, so a warning can be about a crate that is never compiled; this is the proof either way.
 */
export function compiledPackages(treeText) {
  if (typeof treeText !== "string" || !treeText.includes("dimkube "))
    throw Error("Invalid/incomplete cargo tree output");
  return new Set(
    [...treeText.matchAll(/^([A-Za-z0-9_-]+) v(\S+)/gm)].map((m) => `${m[1]} ${m[2]}`),
  );
}

export function checkRustAudit(
  report,
  policy,
  today = new Date().toISOString().slice(0, 10),
  compiled = undefined,
) {
  if (
    !report.database?.["last-commit"] ||
    !Array.isArray(report.vulnerabilities?.list) ||
    !report.warnings
  )
    throw Error("Invalid/incomplete Rust audit report");
  if (report.vulnerabilities.list.length || report.vulnerabilities.found)
    throw Error("Rust vulnerability detected; no vulnerability exceptions are permitted");
  const warnings = Object.entries(report.warnings).flatMap(([kind, entries]) =>
    entries.map((entry) => ({ ...entry, kind })),
  );
  for (const warning of warnings) {
    const exception = policy.rustWarnings.find(
      (e) =>
        e.id === warning.advisory?.id &&
        e.kind === warning.kind &&
        e.package === warning.package?.name &&
        e.version === warning.package?.version,
    );
    if (!exception || exception.expires <= today || !exception.reason)
      throw Error(`Unreviewed/expired Rust warning: ${warning.package?.name} (${warning.kind})`);
    // An exception that rests on "never compiled" holds only while the build graph proves it.
    if (exception.notCompiled === true) {
      if (!(compiled instanceof Set))
        throw Error(`No build graph to verify ${exception.package}: not compiled`);
      if (compiled.has(`${exception.package} ${exception.version}`))
        throw Error(`${exception.package} ${exception.version} is compiled into the build`);
    }
  }
  return warnings.map(
    (w) => `${w.advisory.id}: ${w.package.name} ${w.package.version} (${w.kind})`,
  );
}

/**
 * npm advisories, development scope only. `report` is `npm audit --json` over the whole tree;
 * `lock` is package-lock.json (the exact installed version is read from it). Every advisory the
 * report carries must match a listed exception exactly (id, package, installed version, scope),
 * unexpired and with a reason; anything else, and any report that cannot be read, fails. The
 * production tree has its own audit with no exceptions at all (`npm audit --omit=dev`).
 */
export function checkNpmAudit(report, policy, lock, today = new Date().toISOString().slice(0, 10)) {
  if (
    report?.error ||
    typeof report?.vulnerabilities !== "object" ||
    report.vulnerabilities === null ||
    typeof report.metadata?.vulnerabilities?.total !== "number"
  )
    throw Error("Invalid/incomplete npm audit report");
  const advisories = [];
  for (const [name, vulnerability] of Object.entries(report.vulnerabilities)) {
    if (!Array.isArray(vulnerability.via)) throw Error(`Invalid npm audit entry for ${name}`);
    for (const via of vulnerability.via) {
      if (typeof via === "string") {
        // A dependent of a vulnerable package: it must point at a package this report lists.
        if (!report.vulnerabilities[via])
          throw Error(`Unexplained npm audit link ${name} -> ${via}`);
      } else advisories.push(via);
    }
  }
  const found = new Set();
  for (const advisory of advisories) {
    const id = /GHSA-[a-z0-9-]+/i.exec(advisory.url ?? "")?.[0];
    const installed = lock?.packages?.[`node_modules/${advisory.name}`];
    const exception = (policy.npmAdvisories ?? []).find(
      (e) =>
        e.id === id &&
        e.package === advisory.name &&
        e.version === installed?.version &&
        e.scope === "development" &&
        installed?.dev === true,
    );
    if (!exception || !exception.reason || exception.expires <= today)
      throw Error(`Unreviewed/expired npm advisory: ${id ?? advisory.title} in ${advisory.name}`);
    found.add(`${exception.id}: ${exception.package} ${exception.version} (${advisory.severity})`);
  }
  return [...found];
}

export function checkRustCoverage(report, thresholds) {
  const files = report.data?.[0]?.files;
  if (!files?.length) throw Error("Missing Rust coverage files");
  for (const name of [
    "main.rs",
    "lib.rs",
    "authentication.rs",
    "connections.rs",
    "resources.rs",
    "resource_query.rs",
    "resource_detail.rs",
    "resource_edit.rs",
    "resource_apply.rs",
    "workload_ops.rs",
    "deployment_rollback.rs",
    "cronjob_job.rs",
    "resource_delete.rs",
    "delete_batch.rs",
    "terminal.rs",
    "container_exec.rs",
    "watch.rs",
    "logs.rs",
    "metrics.rs",
    "problems.rs",
    "kubectl.rs",
    "kubectl_run.rs",
    "kubectl_store.rs",
    "process_tree.rs",
    "pty.rs",
  ]) {
    if (!files.some((f) => f.filename.replaceAll("\\", "/").endsWith(`/src/${name}`)))
      throw Error(`Unmeasured production file ${name}`);
  }
  const totals = report.data[0].totals;
  for (const [metric, minimum] of Object.entries(thresholds)) {
    if (!Number.isFinite(totals[metric]?.percent) || totals[metric].percent < minimum)
      throw Error(`Rust ${metric} coverage below ${minimum}%`);
  }
  return Object.fromEntries(Object.keys(thresholds).map((k) => [k, totals[k].percent]));
}

export function summary(title, values) {
  const text = `### ${title}\n\n${Object.entries(values)
    .map(([k, v]) => `- ${k}: ${v}`)
    .join("\n")}\n\n`;
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
}

if (process.argv[1]?.replaceAll("\\", "/").endsWith("/policy.mjs")) {
  const json = (path) => JSON.parse(readFileSync(path, "utf8"));
  if (process.argv[2] === "audit") {
    const report = json("coverage/security/cargo-audit.json");
    const warnings = checkRustAudit(
      report,
      json(".github/security/audit-policy.json"),
      undefined,
      compiledPackages(readFileSync("coverage/security/cargo-tree.txt", "utf8")),
    );
    summary("RustSec", {
      vulnerabilities: 0,
      database: report.database["last-commit"],
      "Reviewed warnings (expiry per entry in audit-policy.json)": warnings.join("; ") || "none",
    });
  } else if (process.argv[2] === "npm-audit") {
    const advisories = checkNpmAudit(
      json("coverage/security/npm-audit.json"),
      json(".github/security/audit-policy.json"),
      json("package-lock.json"),
    );
    summary("npm audit (development tree)", {
      "Reviewed advisories (development only, expire 2026-12-18)": advisories.join("; ") || "none",
    });
  } else if (process.argv[2] === "rust") {
    const measured = checkRustCoverage(
      json("coverage/rust/coverage.json"),
      json(".github/coverage-policy.json").rust,
    );
    summary("Rust production coverage (stable LLVM)", measured);
  } else if (process.argv[2] === "frontend") {
    summary(
      "Frontend V8 coverage",
      Object.fromEntries(
        Object.entries(json("coverage/frontend/coverage-summary.json").total)
          .filter(([k]) => k !== "branchesTrue")
          .map(([k, v]) => [k, `${v.pct}% (${v.covered}/${v.total})`]),
      ),
    );
  } else throw Error("Expected audit, npm-audit, rust or frontend");
}
