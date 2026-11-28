import { mkdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { checkRustCoverage, summary } from "./policy.mjs";

mkdirSync("coverage/rust", { recursive: true });
const base = [
  "llvm-cov",
  "--manifest-path",
  "src-tauri/Cargo.toml",
  "--locked",
  "--ignore-filename-regex",
  String.raw`[/\\](tests[/\\]|transport_tests\.rs)`,
];
const run = (args) => {
  const result = spawnSync("cargo", args, { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
};
run([...base, "--json", "--output-path", "coverage/rust/coverage.json"]);
// Reports reuse the same test run and never ignore a failed test execution.
run([base[0], "report", ...base.slice(1), "--html", "--output-dir", "coverage/rust"]);
run([base[0], "report", ...base.slice(1), "--lcov", "--output-path", "coverage/rust/lcov.info"]);
const report = JSON.parse(readFileSync("coverage/rust/coverage.json", "utf8"));
summary(
  "Rust production coverage (stable LLVM)",
  checkRustCoverage(report, JSON.parse(readFileSync(".github/coverage-policy.json", "utf8")).rust),
);
