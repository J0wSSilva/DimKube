import { readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { checkLicenses, cargoPackages, npmPackages } from "../ci/licenses.mjs";
import { sha256Text } from "./checksums.mjs";
import { TARGETS } from "./targets.mjs";

// The dependency inventory (CycloneDX 1.6) and the third-party notices shipped with a
// release. The licence decision is the one of the security review (`licenses.mjs` and its policy file): an
// inventory is refused, not written, when any dependency fails it. "Required" components are the
// ones reachable through normal (runtime) dependency edges; build- and test-only ones stay listed
// as "excluded" so the inventory is complete without claiming they are shipped.

const LICENSE_FILE = /^(licen[cs]e|copying|notice|unlicen[cs]e)([-_.].*)?$/i;
const HASH_ALGORITHMS = { sha512: "SHA-512", sha384: "SHA-384", sha256: "SHA-256", sha1: "SHA-1" };

export function parseCargoLock(text) {
  const checksums = new Map();
  for (const block of text.replaceAll("\r\n", "\n").split("[[package]]").slice(1)) {
    const name = /^name = "([^"]+)"/m.exec(block)?.[1];
    const version = /^version = "([^"]+)"/m.exec(block)?.[1];
    const checksum = /^checksum = "([0-9a-f]{64})"/m.exec(block)?.[1];
    if (name && version && checksum) checksums.set(`${name}@${version}`, checksum);
  }
  return checksums;
}

function integrityHash(integrity) {
  const match = /^([a-z0-9]+)-([A-Za-z0-9+/]+={0,2})$/.exec(integrity ?? "");
  const alg = match && HASH_ALGORITHMS[match[1]];
  if (!alg) return undefined;
  return { alg, content: Buffer.from(match[2], "base64").toString("hex") };
}

export function npmComponents(lock) {
  return Object.entries(lock.packages)
    .filter(([path, entry]) => path !== "" && !entry.link)
    .map(([path, entry]) => ({
      ecosystem: "npm",
      name: path.replace(/^.*node_modules\//, ""),
      version: entry.version,
      license: typeof entry.license === "string" ? entry.license : undefined,
      required: !entry.dev && !entry.devOptional,
      dir: path,
      distribution: entry.resolved,
      hash: integrityHash(entry.integrity),
    }));
}

function normalDependencies(metadata) {
  const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]));
  const root = metadata.resolve.root;
  if (!root || !nodes.has(root)) throw Error("cargo metadata has no resolved root package");
  const reached = new Set([root]);
  const queue = [root];
  while (queue.length) {
    for (const dep of nodes.get(queue.pop()).deps) {
      if (reached.has(dep.pkg) || !dep.dep_kinds.some((kind) => kind.kind === null)) continue;
      reached.add(dep.pkg);
      queue.push(dep.pkg);
    }
  }
  return reached;
}

export function cargoComponents(metadata, checksums) {
  const reached = normalDependencies(metadata);
  return metadata.packages
    .filter((p) => p.source)
    .map((p) => {
      const sum = checksums.get(`${p.name}@${p.version}`);
      return {
        ecosystem: "cargo",
        name: p.name,
        version: p.version,
        license: p.license ?? undefined,
        required: reached.has(p.id),
        dir: p.manifest_path.replace(/[\\/][^\\/]+$/, ""),
        distribution: p.source.startsWith("registry+")
          ? `https://crates.io/crates/${p.name}/${p.version}`
          : undefined,
        repository: p.repository ?? undefined,
        hash: sum ? { alg: "SHA-256", content: sum } : undefined,
      };
    });
}

const byIdentity = (a, b) => {
  for (const key of ["ecosystem", "name", "version"]) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  }
  return 0;
};

function purl({ ecosystem, name, version }) {
  const encoded = name.startsWith("@") ? `%40${name.slice(1)}` : name;
  return `pkg:${ecosystem}/${encoded}@${version}`;
}

export function buildInventory({ npmLock, cargoMetadata, cargoLock, policy, product }) {
  const { failures } = checkLicenses(
    [...npmPackages(npmLock), ...cargoPackages(cargoMetadata)],
    policy,
  );
  if (failures.length) throw Error(`Licence policy failed:\n${failures.join("\n")}`);
  const components = [
    ...npmComponents(npmLock),
    ...cargoComponents(cargoMetadata, parseCargoLock(cargoLock)),
  ].sort(byIdentity);
  const bom = {
    bomFormat: "CycloneDX",
    specVersion: "1.6",
    version: 1,
    metadata: {
      component: {
        type: "application",
        name: product.name,
        version: product.version,
        licenses: [{ license: { id: product.license } }],
      },
      tools: { components: [{ type: "application", name: "dimkube-release-inventory" }] },
    },
    components: components.map((c) => {
      const references = [];
      if (c.distribution) references.push({ type: "distribution", url: c.distribution });
      if (c.repository) references.push({ type: "vcs", url: c.repository });
      return {
        type: "library",
        "bom-ref": purl(c),
        name: c.name,
        version: c.version,
        purl: purl(c),
        scope: c.required ? "required" : "excluded",
        licenses: c.license ? [{ expression: c.license }] : [],
        ...(c.hash ? { hashes: [c.hash] } : {}),
        ...(references.length ? { externalReferences: references } : {}),
      };
    }),
  };
  return { bom, components };
}

const isReviewed = (c, policy) =>
  policy.reviewed.some((e) => e.ecosystem === c.ecosystem && e.packages.includes(c.name));

export function renderNotices({ product, components, policy, readLicenseFiles }) {
  const shipped = components.filter((c) => c.required);
  const texts = new Map();
  const declaredOnly = [];
  for (const c of shipped) {
    const label = `${c.name}@${c.version}`;
    const files = readLicenseFiles(c).filter((file) => file.text.trim());
    if (files.length === 0) declaredOnly.push(c);
    for (const { text } of files) {
      const normalized = text.replaceAll("\r\n", "\n").trim();
      const key = sha256Text(normalized);
      if (!texts.has(key)) texts.set(key, { text: normalized, users: new Set() });
      texts.get(key).users.add(label);
    }
  }
  const out = [
    `${product.name} ${product.version} is licensed under the ${product.license} licence (see LICENSE).`,
    "",
    `It includes the third-party components below (${shipped.length} runtime dependencies from npm and Cargo). Components that are only used to build or test it are listed as "excluded" in the CycloneDX inventory and are not part of the product.`,
    "",
  ];
  const reviewed = shipped.filter((c) => isReviewed(c, policy));
  if (reviewed.length) {
    out.push("== Components under a reviewed licence (source availability) ==", "");
    out.push("These are used unmodified. Their source is available from the locations below.", "");
    for (const c of reviewed) {
      out.push(
        `- ${c.name}@${c.version} (${c.license}): ${c.distribution ?? c.repository ?? "see the package"}`,
      );
    }
    out.push("");
  }
  out.push("== Licence texts ==", "");
  const ordered = [...texts.values()].sort(
    (a, b) => b.users.size - a.users.size || (a.text < b.text ? -1 : 1),
  );
  for (const { text, users } of ordered) {
    out.push("-".repeat(78), `Used by: ${[...users].sort().join(", ")}`, "-".repeat(78), "");
    out.push(text, "");
  }
  if (declaredOnly.length) {
    out.push("== Declared licence only (the package ships no licence file) ==", "");
    for (const c of declaredOnly) {
      out.push(
        `- ${c.name}@${c.version}: ${c.license} (${c.repository ?? c.distribution ?? "no source URL"})`,
      );
    }
    out.push("");
  }
  return { text: out.join("\n"), declaredOnly, distinctTexts: texts.size, shipped };
}

// Licence texts kept in the repository for runtime crates whose package ships none.
export const SUPPLEMENTS_DIR = ".github/release/license-supplements";

export function loadSupplements(root = ".") {
  const dir = join(root, SUPPLEMENTS_DIR);
  let index;
  try {
    index = JSON.parse(readFileSync(join(dir, "supplements.json"), "utf8"));
  } catch {
    return [];
  }
  return index.supplements.map((entry) => ({
    ...entry,
    text: readFileSync(join(dir, entry.file), "utf8"),
  }));
}

export function readLicenseFilesFrom(root, supplements = loadSupplements(root)) {
  const own = ownLicenseFilesFrom(root);
  return (component) => {
    const files = own(component);
    if (files.some((file) => file.text.trim())) return files;
    const match = supplements.find(
      (s) => component.ecosystem === "cargo" && s.crates[component.name] === component.version,
    );
    return match ? [{ name: match.file, text: match.text }] : files;
  };
}

function ownLicenseFilesFrom(root) {
  return (component) => {
    const dir = component.ecosystem === "npm" ? join(root, component.dir) : component.dir;
    let names;
    try {
      names = readdirSync(dir).filter((name) => LICENSE_FILE.test(name));
    } catch {
      return [];
    }
    return names.sort().flatMap((name) => {
      try {
        return [{ name, text: readFileSync(join(dir, name), "utf8") }];
      } catch {
        return []; // a directory such as LICENSES/ is not a text file
      }
    });
  };
}

export function loadCargoMetadata(triple) {
  const args = ["metadata", "--manifest-path", "src-tauri/Cargo.toml", "--locked"];
  if (triple) args.push("--filter-platform", triple);
  const cargo = spawnSync("cargo", [...args, "--format-version", "1"], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (cargo.status !== 0) throw Error("cargo metadata failed; the Rust inventory was not built");
  return JSON.parse(cargo.stdout);
}

export function loadInventorySources({ root = ".", target, cargoMetadata } = {}) {
  const json = (path) => JSON.parse(readFileSync(join(root, path), "utf8"));
  return {
    npmLock: json("package-lock.json"),
    cargoMetadata: cargoMetadata ?? loadCargoMetadata(TARGETS[target]?.triple),
    cargoLock: readFileSync(join(root, "src-tauri/Cargo.lock"), "utf8"),
    policy: json(".github/security/license-policy.json"),
  };
}
