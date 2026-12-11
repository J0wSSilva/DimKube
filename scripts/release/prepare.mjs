import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import {
  SUMS_FILE,
  SUMS_SIGNATURE_FILE,
  createSums,
  parseSums,
  sha256File,
  sha256Text,
  verifySums,
} from "./checksums.mjs";
import {
  buildInventory,
  loadInventorySources,
  readLicenseFilesFrom,
  renderNotices,
} from "./inventory.mjs";
import { SignatureError, keyIdOf, verifyMinisign } from "./minisign.mjs";
import { parseTrustedComment } from "./update.mjs";
import { PRODUCT, TARGETS } from "./targets.mjs";

// Turns what `tauri build` wrote into a reviewable release directory for one target:
// the packages, a CycloneDX dependency inventory, third-party notices, a manifest and SHA256SUMS.
// It builds nothing, signs nothing and publishes nothing: a fresh directory is unsigned ("signed":
// false) and sign.mjs adds the updater signatures afterwards, with a key from the CI vault.
// verifyRelease checks integrity always and authenticity when it is given the trusted public key.

export const INVENTORY_FILE = "dependency-inventory.cdx.json";
export const NOTICES_FILE = "THIRD-PARTY-NOTICES.txt";
export const MANIFEST_FILE = "release-manifest.json";
export const LICENSE_FILE = "LICENSE";
export const UNSIGNED =
  "none: sign.mjs adds updater signatures; Authenticode and notarisation need certificates the repository does not hold";

export function readVersions(root = ".") {
  const read = (path) => readFileSync(join(root, path), "utf8");
  const cargo = /^\[package\][^[]*?^version = "([^"]+)"/ms.exec(read("src-tauri/Cargo.toml"))?.[1];
  return {
    "package.json": JSON.parse(read("package.json")).version,
    "src-tauri/Cargo.toml": cargo,
    "src-tauri/tauri.conf.json": JSON.parse(read("src-tauri/tauri.conf.json")).version,
  };
}

export function releaseVersion(root = ".") {
  const versions = readVersions(root);
  const distinct = new Set(Object.values(versions));
  if (distinct.has(undefined) || distinct.size !== 1) {
    const detail = Object.entries(versions)
      .map(([file, version]) => `${file}=${version}`)
      .join(", ");
    throw Error(`The product version differs between manifests: ${detail}`);
  }
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test([...distinct][0])) {
    throw Error(`Not a semantic version: ${[...distinct][0]}`);
  }
  return [...distinct][0];
}

export function findArtifacts({ bundleDir, target, version }) {
  const definition = TARGETS[target];
  if (!definition) throw Error(`Unknown target ${target}; expected one of ${Object.keys(TARGETS)}`);
  return definition.bundles.map(({ kind, dir, pattern }) => {
    const folder = join(bundleDir, dir);
    const names = existsSync(folder) ? readdirSync(folder).filter((n) => pattern.test(n)) : [];
    if (names.length === 0) throw Error(`No ${kind} package for ${target} in ${folder}`);
    if (names.length > 1) throw Error(`More than one ${kind} package in ${folder}: ${names}`);
    const found = pattern.exec(names[0])[1];
    if (found !== version) {
      throw Error(`${names[0]} carries version ${found}, the manifests say ${version}`);
    }
    return { kind, name: names[0], path: join(folder, names[0]) };
  });
}

function gitState(root) {
  const git = (...args) => spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  const head = git("rev-parse", "HEAD");
  if (head.status !== 0) throw Error("Could not read the Git commit for the release manifest");
  return { commit: head.stdout.trim(), dirty: git("status", "--porcelain").stdout.trim() !== "" };
}

// The inventory and the third-party notices for one target. package.mjs calls this too, so the
// notices inside the installer and the ones in the release directory are the same bytes.
export function buildReleaseDocuments({
  root = ".",
  target,
  version,
  loadSources = loadInventorySources,
}) {
  const product = { name: PRODUCT, version, license: "Apache-2.0" };
  const sources = loadSources({ root, target });
  const { bom, components } = buildInventory({ ...sources, product });
  const notices = renderNotices({
    product,
    components,
    policy: sources.policy,
    readLicenseFiles: readLicenseFilesFrom(root),
  });
  return { bom, components, notices };
}

export async function prepareRelease({
  root = ".",
  target,
  bundleDir = join(root, "src-tauri/target/release/bundle"),
  outDir = join(root, "release", target),
  allowDirty = false,
  loadSources = loadInventorySources,
  state = gitState(root),
}) {
  if (state.dirty && !allowDirty) {
    throw Error("The working tree has uncommitted changes; commit them or pass --allow-dirty");
  }
  const version = releaseVersion(root);
  const artifacts = findArtifacts({ bundleDir, target, version });
  if (existsSync(outDir) && readdirSync(outDir).length) {
    throw Error(`${outDir} is not empty; releases are never mixed`);
  }
  const { bom, components, notices } = buildReleaseDocuments({
    root,
    target,
    version,
    loadSources,
  });

  mkdirSync(outDir, { recursive: true });
  for (const { name, path } of artifacts) copyFileSync(path, join(outDir, name));
  const inventoryText = `${JSON.stringify(bom, null, 2)}\n`;
  writeFileSync(join(outDir, INVENTORY_FILE), inventoryText);
  writeFileSync(join(outDir, NOTICES_FILE), notices.text);
  copyFileSync(join(root, LICENSE_FILE), join(outDir, LICENSE_FILE));

  const described = [];
  for (const { kind, name } of artifacts) {
    const path = join(outDir, name);
    described.push({ name, kind, bytes: statSync(path).size, sha256: await sha256File(path) });
  }
  const manifest = {
    schema: 1,
    product: PRODUCT,
    version,
    target,
    triple: TARGETS[target].triple,
    commit: state.commit,
    dirty: state.dirty,
    signed: false,
    signing: UNSIGNED,
    artifacts: described,
    inventory: {
      file: INVENTORY_FILE,
      sha256: sha256Text(inventoryText),
      components: components.length,
      required: components.filter((c) => c.required).length,
    },
    notices: {
      file: NOTICES_FILE,
      sha256: await sha256File(join(outDir, NOTICES_FILE)),
      distinctLicenceTexts: notices.distinctTexts,
      declaredOnly: notices.declaredOnly.map((c) => `${c.name}@${c.version}`),
    },
  };
  writeFileSync(join(outDir, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
  await createSums(outDir);
  return { manifest, outDir };
}

// Re-checks a release directory from its bytes: sums first, then the manifest against them. With
// the trusted public key it also checks authenticity: the signature over SHA256SUMS (which covers the
// manifest, the inventory, the notices and the packages) and the signature of every package. Without
// a key only integrity is proven, and a manifest that claims "signed" is reported as unauthenticated.
export async function verifyRelease(dir, { publicKey } = {}) {
  const failures = await verifySums(dir);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(dir, MANIFEST_FILE), "utf8"));
  } catch {
    return [...failures, `${MANIFEST_FILE} is missing or is not JSON`];
  }
  let sums = [];
  try {
    sums = parseSums(readFileSync(join(dir, SUMS_FILE), "utf8"));
  } catch {
    return failures; // verifySums already reported it
  }
  const listed = new Map(sums.map((entry) => [entry.name, entry.sha256]));
  const claimed = [
    ...manifest.artifacts,
    { name: manifest.inventory?.file, sha256: manifest.inventory?.sha256 },
    { name: manifest.notices?.file, sha256: manifest.notices?.sha256 },
  ];
  for (const { name, sha256 } of claimed) {
    if (listed.get(name) !== sha256)
      failures.push(`${name}: the manifest and ${SUMS_FILE} disagree`);
  }
  if (!TARGETS[manifest.target]) failures.push(`unknown target ${manifest.target}`);
  const sumsSignature = existsSync(join(dir, SUMS_SIGNATURE_FILE));
  if (manifest.signed === false) {
    if (sumsSignature)
      failures.push(`${SUMS_SIGNATURE_FILE} exists but the manifest says unsigned`);
    if (publicKey) failures.push("a signed release was required but this one is unsigned");
  } else if (manifest.signed === true) {
    failures.push(...verifySignatures({ dir, manifest, listed, publicKey }));
  } else {
    failures.push('the manifest "signed" field is neither true nor false');
  }
  return failures;
}

function verifySignatures({ dir, manifest, listed, publicKey }) {
  if (!publicKey) {
    return [
      "the release claims signatures but no trusted public key was given: authenticity is unproven",
    ];
  }
  const failures = [];
  let keyId;
  try {
    keyId = keyIdOf(publicKey);
  } catch (error) {
    return [`the trusted public key is unusable: ${error.message}`];
  }
  if (manifest.signing?.keyId !== keyId) {
    failures.push(`the manifest names key ${manifest.signing?.keyId}, the trusted key is ${keyId}`);
  }
  const check = (name, bytes, signatureName, expected) => {
    let comment;
    try {
      comment = verifyMinisign(bytes, readFileSync(join(dir, signatureName), "utf8"), publicKey);
    } catch (error) {
      const reason = error instanceof SignatureError ? error.message : `unreadable (${error.code})`;
      failures.push(`${name}: signature rejected: ${reason}`);
      return;
    }
    const bound = parseTrustedComment(comment);
    for (const [field, value] of Object.entries(expected)) {
      if (bound.get(field) !== value) {
        failures.push(`${name}: signed with ${field} ${bound.get(field)}, expected ${value}`);
      }
    }
  };
  try {
    check(SUMS_FILE, readFileSync(join(dir, SUMS_FILE)), SUMS_SIGNATURE_FILE, {
      file: SUMS_FILE,
      version: manifest.version,
    });
  } catch {
    failures.push(`${SUMS_FILE} is unreadable`);
  }
  for (const { name } of manifest.artifacts) {
    const signatureName = `${name}.sig`;
    if (!listed.has(signatureName)) {
      failures.push(`${signatureName}: the package signature is missing from ${SUMS_FILE}`);
      continue;
    }
    try {
      check(name, readFileSync(join(dir, name)), signatureName, {
        file: name,
        version: manifest.version,
      });
    } catch {
      failures.push(`${name}: unreadable`);
    }
  }
  return failures;
}

function options(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--allow-dirty") out.allowDirty = true;
    else if (arg.startsWith("--")) out[arg.slice(2)] = argv[++i];
    else out._.push(arg);
  }
  return out;
}

if (process.argv[1]?.replaceAll("\\", "/").endsWith("/prepare.mjs")) {
  const [command, ...rest] = process.argv.slice(2);
  const args = options(rest);
  if (command === "prepare" && args.target) {
    const { manifest, outDir } = await prepareRelease({
      target: args.target,
      bundleDir: args["bundle-dir"],
      outDir: args.out,
      allowDirty: args.allowDirty,
    });
    console.log(
      `Prepared ${manifest.product} ${manifest.version} for ${manifest.target} in ${resolve(outDir)}`,
    );
    for (const a of manifest.artifacts) console.log(`  ${a.sha256}  ${a.name} (${a.bytes} bytes)`);
  } else if (command === "verify" && args._[0]) {
    const publicKey = args["pubkey-file"]
      ? readFileSync(args["pubkey-file"], "utf8")
      : process.env.DIMKUBE_UPDATER_PUBKEY || undefined;
    const failures = await verifyRelease(args._[0], { publicKey });
    if (failures.length) {
      console.error(failures.join("\n"));
      process.exit(1);
    }
    console.log(
      publicKey
        ? "Release directory verified: sums, manifest, files and signatures agree, and the signatures are by the trusted key."
        : "Release directory verified for integrity only (sums, manifest and files agree). No trusted key was given, so authenticity is unproven.",
    );
  } else {
    console.error(
      "Usage: node scripts/release/prepare.mjs prepare --target <windows-x64|linux-x64|macos-arm64> [--bundle-dir DIR] [--out DIR] [--allow-dirty]\n       node scripts/release/prepare.mjs verify <directory> [--pubkey-file FILE]",
    );
    process.exit(2);
  }
}
