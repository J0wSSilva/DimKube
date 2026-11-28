import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkLicenses, npmPackages, satisfies } from "../../scripts/ci/licenses.mjs";

const policy = {
  allowed: ["MIT", "Apache-2.0", "Apache-2.0 WITH LLVM-exception", "ISC"],
  reviewed: [
    { license: "MPL-2.0", ecosystem: "cargo", packages: ["selectors"], reason: "weak copyleft" },
  ],
};
const pkg = (license, over = {}) => ({
  ecosystem: "cargo",
  name: "dep",
  version: "1.0.0",
  license,
  ...over,
});
const failures = (packages, p = policy) =>
  checkLicenses(packages, p).failures.filter((f) => !f.startsWith("reviewed exception"));

test("an expression passes when one OR alternative is allowed and every AND operand is", () => {
  assert.deepEqual(failures([pkg("MIT OR GPL-3.0-only")]), []);
  assert.deepEqual(failures([pkg("GPL-3.0-only OR MIT")]), []);
  assert.deepEqual(failures([pkg("MIT/Apache-2.0")]), []);
  assert.deepEqual(failures([pkg("(MIT OR GPL-3.0-only) AND ISC")]), []);
  assert.deepEqual(failures([pkg("Apache-2.0 WITH LLVM-exception")]), []);
  assert.equal(failures([pkg("MIT AND GPL-3.0-only")]).length, 1);
  assert.equal(failures([pkg("GPL-3.0-only OR AGPL-3.0-only")]).length, 1);
  assert.equal(failures([pkg("GPL-3.0-only")]).length, 1);
});

test("an unknown, copyleft or missing licence fails closed and names the package", () => {
  const found = failures([
    pkg("GPL-3.0-only", { name: "copyleft" }),
    pkg(undefined, { name: "bare" }),
  ]);
  assert.equal(found.length, 2);
  assert.match(found[0], /cargo:copyleft@1\.0\.0: licence not allowed \(GPL-3\.0-only\)/);
  assert.match(found[1], /cargo:bare@1\.0\.0: no licence declared/);
  assert.equal(failures([pkg("")]).length, 1);
});

test("a WITH exception is not allowed unless that exact pair is", () => {
  assert.equal(failures([pkg("MIT WITH Classpath-exception-2.0")]).length, 1);
  assert.equal(failures([pkg("GPL-2.0-only WITH Classpath-exception-2.0")]).length, 1);
});

test("a malformed expression fails closed instead of passing by accident", () => {
  for (const bad of ["MIT OR", "AND MIT", "(MIT", "MIT)", "MIT MIT", "MIT WITH", "()"]) {
    assert.equal(failures([pkg(bad)]).length, 1, bad);
    assert.throws(() => satisfies(bad, () => true), bad);
  }
});

test("a reviewed exception covers only its licence, ecosystem and package", () => {
  const reviewed = pkg("MPL-2.0", { name: "selectors" });
  assert.deepEqual(failures([reviewed]), []);
  assert.equal(failures([{ ...reviewed, name: "other" }]).length, 1);
  assert.equal(failures([{ ...reviewed, ecosystem: "npm" }]).length, 1);
  assert.equal(failures([{ ...reviewed, license: "MPL-1.1" }]).length, 1);
  assert.equal(failures([{ ...reviewed, license: "GPL-3.0-only OR MPL-2.0" }]).length, 0);
});

test("a reviewed exception for a package that left the dependency tree is reported", () => {
  const { failures: found } = checkLicenses([pkg("MIT")], policy);
  assert.deepEqual(found, [
    "reviewed exception for a package that is not a dependency: cargo:selectors",
  ]);
});

test("the committed policy accepts the npm lockfile and has no stale npm review", () => {
  const real = JSON.parse(readFileSync(".github/security/license-policy.json", "utf8"));
  const packages = npmPackages(JSON.parse(readFileSync("package-lock.json", "utf8")));
  assert.ok(packages.length > 100);
  const found = checkLicenses(packages, real).failures.filter((f) => !f.includes("cargo:"));
  assert.deepEqual(found, []);
  // Nothing in the committed policy waves a licence through without a stated reason.
  for (const entry of real.reviewed) assert.ok(entry.reason.length > 20, entry.license);
  assert.ok(!real.allowed.some((id) => /GPL|SSPL|BUSL|Proprietary/i.test(id) && !/^LGPL/.test(id)));
});
