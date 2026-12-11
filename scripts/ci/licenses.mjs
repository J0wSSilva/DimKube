import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

// Every dependency must carry an SPDX licence expression that is either allowed outright
// or reviewed for that exact package. A package with no licence, an unparsable expression or an
// unknown licence fails closed, so a new dependency cannot bring in a licence nobody looked at.

function tokens(expression) {
  return expression.replaceAll("/", " OR ").match(/\(|\)|[^\s()]+/g) ?? [];
}

// OR: one alternative is enough. AND: every operand is needed. WITH binds tighter than both.
export function satisfies(expression, accepts) {
  const list = tokens(expression);
  let at = 0;
  const peek = () => list[at];
  function atom() {
    const token = list[at++];
    if (
      token === undefined ||
      token === ")" ||
      token === "AND" ||
      token === "OR" ||
      token === "WITH"
    )
      throw Error(`Unexpected token in licence expression: ${expression}`);
    if (token === "(") {
      const value = or();
      if (list[at++] !== ")") throw Error(`Unbalanced licence expression: ${expression}`);
      return value;
    }
    if (peek() === "WITH") {
      at++;
      const exception = list[at++];
      if (exception === undefined) throw Error(`Missing licence exception: ${expression}`);
      return accepts(`${token} WITH ${exception}`);
    }
    return accepts(token);
  }
  function and() {
    let value = atom();
    while (peek() === "AND") {
      at++;
      const next = atom();
      value = value && next;
    }
    return value;
  }
  function or() {
    let value = and();
    while (peek() === "OR") {
      at++;
      const next = and();
      value = value || next;
    }
    return value;
  }
  const result = or();
  if (at !== list.length)
    throw Error(`Unexpected trailing text in licence expression: ${expression}`);
  return result;
}

export function checkLicenses(packages, policy) {
  const failures = [];
  const used = new Set();
  for (const { ecosystem, name, version, license } of packages) {
    const label = `${ecosystem}:${name}@${version}`;
    if (!license) {
      failures.push(`${label}: no licence declared`);
      continue;
    }
    const accepts = (id) => {
      if (policy.allowed.includes(id)) return true;
      const entry = policy.reviewed.find(
        (e) => e.license === id && e.ecosystem === ecosystem && e.packages.includes(name),
      );
      if (entry) used.add(`${entry.ecosystem}:${entry.license}:${name}`);
      return Boolean(entry);
    };
    try {
      if (!satisfies(license, accepts)) failures.push(`${label}: licence not allowed (${license})`);
    } catch (error) {
      failures.push(`${label}: ${error.message}`);
    }
  }
  // A reviewed exception for a package that is gone is stale review; drop it from the policy.
  const stale = policy.reviewed.flatMap((e) =>
    e.packages
      .filter((name) => !packages.some((p) => p.ecosystem === e.ecosystem && p.name === name))
      .map(
        (name) =>
          `reviewed exception for a package that is not a dependency: ${e.ecosystem}:${name}`,
      ),
  );
  return { failures: [...failures, ...stale], total: packages.length };
}

export function npmPackages(lock) {
  return Object.entries(lock.packages)
    .filter(([path]) => path !== "")
    .map(([path, entry]) => ({
      ecosystem: "npm",
      name: path.replace(/^.*node_modules\//, ""),
      version: entry.version,
      license: typeof entry.license === "string" ? entry.license : undefined,
    }));
}

export function cargoPackages(metadata) {
  return metadata.packages
    .filter((p) => p.source)
    .map((p) => ({
      ecosystem: "cargo",
      name: p.name,
      version: p.version,
      license: p.license ?? undefined,
    }));
}

if (process.argv[1]?.replaceAll("\\", "/").endsWith("/licenses.mjs")) {
  const json = (path) => JSON.parse(readFileSync(path, "utf8"));
  const policy = json(".github/security/license-policy.json");
  const cargo = spawnSync(
    "cargo",
    ["metadata", "--manifest-path", "src-tauri/Cargo.toml", "--locked", "--format-version", "1"],
    { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
  );
  if (cargo.status !== 0) throw Error("cargo metadata failed; the Rust licences were not checked");
  const packages = [
    ...npmPackages(json("package-lock.json")),
    ...cargoPackages(JSON.parse(cargo.stdout)),
  ];
  const { failures, total } = checkLicenses(packages, policy);
  if (failures.length) {
    console.error(failures.join("\n"));
    process.exit(1);
  }
  console.log(`Licence policy: ${total} dependencies (npm and cargo) are allowed or reviewed.`);
}
