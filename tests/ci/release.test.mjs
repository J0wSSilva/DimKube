import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SUMS_FILE,
  createSums,
  formatSums,
  parseSums,
  sha256Text,
  verifySums,
} from "../../scripts/release/checksums.mjs";
import {
  SUPPLEMENTS_DIR,
  buildInventory,
  loadCargoMetadata,
  loadSupplements,
  parseCargoLock,
  readLicenseFilesFrom,
  renderNotices,
} from "../../scripts/release/inventory.mjs";
import {
  INVENTORY_FILE,
  LICENSE_FILE,
  MANIFEST_FILE,
  NOTICES_FILE,
  findArtifacts,
  prepareRelease,
  releaseVersion,
  verifyRelease,
} from "../../scripts/release/prepare.mjs";
import { STAGING, bundleConfig, hostTarget, stageNotices } from "../../scripts/release/package.mjs";
import { DEB_DOC_DIR, DEB_PACKAGE, TARGETS } from "../../scripts/release/targets.mjs";

const temp = (label) => mkdtempSync(join(tmpdir(), `dimkube-release-${label}-`));
const abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

// ---- checksums ----------------------------------------------------------------------------

test("sums use the sha256sum text format, sorted, with a known digest", () => {
  assert.equal(sha256Text("abc"), abc);
  const text = formatSums([
    { name: "b.exe", sha256: abc },
    { name: "a.msi", sha256: abc },
  ]);
  assert.equal(text, `${abc}  a.msi\n${abc}  b.exe\n`);
  assert.deepEqual(parseSums(text), [
    { sha256: abc, name: "a.msi" },
    { sha256: abc, name: "b.exe" },
  ]);
  assert.deepEqual(parseSums(text.replaceAll("\n", "\r\n")).length, 2);
});

test("a malformed, duplicated or path-bearing sums file is refused", () => {
  for (const bad of [
    "",
    "\n",
    `${abc} a.msi\n`,
    `${abc.toUpperCase()}  a.msi\n`,
    `${abc.slice(1)}  a.msi\n`,
    `${abc}  *a.msi\n`,
    `${abc}  ../a.msi\n`,
    `${abc}  dir/a.msi\n`,
    `${abc}  dir\\a.msi\n`,
    `${abc}  a.msi\n${abc}  a.msi\n`,
    `${abc}  a.msi\nnot a line\n`,
  ]) {
    assert.throws(() => parseSums(bad), bad);
  }
  assert.throws(() => formatSums([{ name: "../x", sha256: abc }]));
  assert.throws(() => formatSums([{ name: "x", sha256: "nope" }]));
  assert.throws(() =>
    formatSums([
      { name: "x", sha256: abc },
      { name: "x", sha256: abc },
    ]),
  );
});

test("verification catches a changed, deleted, added or unlisted file and a missing sums file", async () => {
  const dir = temp("sums");
  try {
    writeFileSync(join(dir, "a.bin"), "one");
    writeFileSync(join(dir, "b.bin"), "two");
    assert.deepEqual(await verifySums(dir), [`${SUMS_FILE} is missing`]);
    await createSums(dir);
    assert.deepEqual(await verifySums(dir), []);

    writeFileSync(join(dir, "a.bin"), "one!");
    assert.deepEqual(await verifySums(dir), ["a.bin: checksum mismatch"]);
    writeFileSync(join(dir, "a.bin"), "one");
    writeFileSync(join(dir, "c.bin"), "extra");
    assert.deepEqual(await verifySums(dir), [`c.bin: present but not listed in ${SUMS_FILE}`]);
    rmSync(join(dir, "c.bin"));
    rmSync(join(dir, "b.bin"));
    assert.deepEqual(await verifySums(dir), ["b.bin: listed but missing"]);
    writeFileSync(join(dir, SUMS_FILE), "garbage\n");
    assert.match((await verifySums(dir))[0], /Malformed sums line 1/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an empty directory has nothing to checksum", async () => {
  const dir = temp("empty");
  try {
    await assert.rejects(createSums(dir), /No files to checksum/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- inventory and notices ----------------------------------------------------------------

const policy = {
  allowed: ["MIT", "Apache-2.0"],
  reviewed: [
    {
      license: "MPL-2.0",
      ecosystem: "cargo",
      packages: ["selectors"],
      reason: "weak copyleft, unmodified",
    },
  ],
};
const lock = {
  packages: {
    "": { name: "dimkube" },
    "node_modules/react": {
      version: "19.1.0",
      license: "MIT",
      resolved: "https://registry.npmjs.org/react/-/react-19.1.0.tgz",
      integrity: `sha512-${Buffer.from("abc").toString("base64")}`,
    },
    "node_modules/@scope/tool": {
      version: "1.0.0",
      license: "MIT",
      dev: true,
      resolved: "https://registry.npmjs.org/@scope/tool/-/tool-1.0.0.tgz",
    },
  },
};
const cargoPkg = (name, license, over = {}) => ({
  id: `registry+x#${name}@1.0.0`,
  name,
  version: "1.0.0",
  license,
  source: "registry+https://github.com/rust-lang/crates.io-index",
  manifest_path: `C:\\registry\\${name}-1.0.0\\Cargo.toml`,
  repository: `https://github.com/example/${name}`,
  ...over,
});
const root = {
  id: "path+file#dimkube@0.1.0",
  name: "dimkube",
  version: "0.1.0",
  license: "Apache-2.0",
  source: null,
  manifest_path: "x",
};
const edge = (pkg, kind) => ({ pkg, dep_kinds: [{ kind, target: null }] });
const metadata = {
  packages: [
    root,
    cargoPkg("tauri", "MIT"),
    cargoPkg("selectors", "MPL-2.0"),
    cargoPkg("cc", "MIT OR Apache-2.0"),
    cargoPkg("mockito", "MIT"),
    cargoPkg("deep", "MIT"),
  ],
  resolve: {
    root: root.id,
    nodes: [
      {
        id: root.id,
        deps: [
          edge("registry+x#tauri@1.0.0", null),
          edge("registry+x#cc@1.0.0", "build"),
          edge("registry+x#mockito@1.0.0", "dev"),
        ],
      },
      {
        id: "registry+x#tauri@1.0.0",
        deps: [edge("registry+x#selectors@1.0.0", null), edge("registry+x#deep@1.0.0", "dev")],
      },
      { id: "registry+x#selectors@1.0.0", deps: [] },
      { id: "registry+x#cc@1.0.0", deps: [edge("registry+x#deep@1.0.0", null)] },
      { id: "registry+x#mockito@1.0.0", deps: [] },
      { id: "registry+x#deep@1.0.0", deps: [] },
    ],
  },
};
const cargoLock = `version = 4

[[package]]
name = "tauri"
version = "1.0.0"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "${abc}"

[[package]]
name = "dimkube"
version = "0.1.0"
`;
const product = { name: "DimKube", version: "0.1.0", license: "Apache-2.0" };
const sources = { npmLock: lock, cargoMetadata: metadata, cargoLock, policy };

test("the inventory separates runtime from build-only components and records hashes", () => {
  const { bom, components } = buildInventory({ ...sources, product });
  assert.equal(bom.bomFormat, "CycloneDX");
  assert.equal(bom.specVersion, "1.6");
  assert.deepEqual(bom.metadata.component.licenses, [{ license: { id: "Apache-2.0" } }]);
  const scope = Object.fromEntries(bom.components.map((c) => [c.purl, c.scope]));
  assert.deepEqual(scope, {
    "pkg:cargo/cc@1.0.0": "excluded",
    "pkg:cargo/deep@1.0.0": "excluded",
    "pkg:cargo/mockito@1.0.0": "excluded",
    "pkg:cargo/selectors@1.0.0": "required",
    "pkg:cargo/tauri@1.0.0": "required",
    "pkg:npm/%40scope/tool@1.0.0": "excluded",
    "pkg:npm/react@19.1.0": "required",
  });
  assert.equal(components.length, 7);
  const byName = Object.fromEntries(bom.components.map((c) => [c.name, c]));
  assert.deepEqual(byName.tauri.hashes, [{ alg: "SHA-256", content: abc }]);
  assert.deepEqual(byName.react.hashes, [
    { alg: "SHA-512", content: Buffer.from("abc").toString("hex") },
  ]);
  assert.equal(byName.cc.licenses[0].expression, "MIT OR Apache-2.0");
  assert.ok(
    byName.tauri.externalReferences.some((r) => r.url === "https://crates.io/crates/tauri/1.0.0"),
  );
  assert.ok(byName.react.externalReferences.some((r) => r.type === "distribution"));
});

test("the inventory is deterministic and does not mention the machine or the time", () => {
  const first = JSON.stringify(buildInventory({ ...sources, product }).bom);
  const reordered = {
    ...sources,
    cargoMetadata: { ...metadata, packages: [...metadata.packages].reverse() },
  };
  assert.equal(JSON.stringify(buildInventory({ ...reordered, product }).bom), first);
  assert.doesNotMatch(first, /timestamp|serialNumber|C:\\\\|Users/);
});

test("a dependency outside the licence policy refuses the inventory", () => {
  const bad = {
    ...metadata,
    packages: [...metadata.packages, cargoPkg("copyleft", "GPL-3.0-only")],
  };
  assert.throws(
    () => buildInventory({ ...sources, cargoMetadata: bad, product }),
    /Licence policy failed[\s\S]*cargo:copyleft@1\.0\.0/,
  );
  const unlicensed = { ...metadata, packages: [...metadata.packages, cargoPkg("bare", null)] };
  assert.throws(
    () => buildInventory({ ...sources, cargoMetadata: unlicensed, product }),
    /no licence declared/,
  );
  assert.throws(
    () =>
      buildInventory({
        ...sources,
        cargoMetadata: { ...metadata, resolve: { nodes: [] } },
        product,
      }),
    /no resolved root/,
  );
});

test("cargo checksums are read from Cargo.lock only when they are real digests", () => {
  const sums = parseCargoLock(
    `${cargoLock}\r\n[[package]]\nname = "x"\nversion = "1"\nchecksum = "zz"\n`,
  );
  assert.deepEqual([...sums], [["tauri@1.0.0", abc]]);
});

test("notices carry each licence text once, the source of reviewed components and the gaps", () => {
  const { components } = buildInventory({ ...sources, product });
  const files = {
    react: [{ name: "LICENSE", text: "MIT text\r\n" }],
    tauri: [{ name: "LICENSE-MIT", text: "MIT text" }],
    selectors: [{ name: "LICENSE", text: "MPL text" }],
  };
  const notices = renderNotices({
    product,
    components,
    policy,
    readLicenseFiles: (c) => files[c.name] ?? [{ name: "LICENSE", text: "SHOULD NOT BE READ" }],
  });
  assert.equal(notices.shipped.length, 3);
  assert.equal(notices.distinctTexts, 2);
  assert.equal(notices.text.match(/MIT text/g).length, 1);
  assert.match(notices.text, /Used by: react@19\.1\.0, tauri@1\.0\.0/);
  assert.match(
    notices.text,
    /selectors@1\.0\.0 \(MPL-2\.0\): https:\/\/crates\.io\/crates\/selectors\/1\.0\.0/,
  );
  assert.doesNotMatch(notices.text, /SHOULD NOT BE READ|mockito|@scope\/tool/);
  assert.equal(notices.declaredOnly.length, 0);

  const gaps = renderNotices({
    product,
    components,
    policy,
    readLicenseFiles: () => [{ name: "LICENSE", text: "  \n" }],
  });
  assert.equal(gaps.declaredOnly.length, 3);
  assert.match(gaps.text, /Declared licence only[\s\S]*- react@19\.1\.0: MIT/);
  assert.match(gaps.text, /- tauri@1\.0\.0: MIT \(https:\/\/github\.com\/example\/tauri\)/);
  assert.match(gaps.text, /- react@19\.1\.0: MIT \(https:\/\/registry\.npmjs\.org\/react\//);
});

// ---- release directory --------------------------------------------------------------------

function fixtureRepo(version = "0.1.0", over = {}) {
  const dir = temp("repo");
  mkdirSync(join(dir, "src-tauri"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "dimkube", version }));
  writeFileSync(join(dir, "LICENSE"), "Apache License fixture\n");
  writeFileSync(
    join(dir, "src-tauri/Cargo.toml"),
    `[package]\nname = "dimkube"\nversion = "${over.cargo ?? version}"\n\n[dependencies]\nserde = "1"\n`,
  );
  writeFileSync(
    join(dir, "src-tauri/tauri.conf.json"),
    JSON.stringify({ version: over.tauri ?? version }),
  );
  const bundle = join(dir, "bundle");
  mkdirSync(join(bundle, "nsis"), { recursive: true });
  mkdirSync(join(bundle, "msi"), { recursive: true });
  writeFileSync(join(bundle, "nsis", `DimKube_${version}_x64-setup.exe`), "installer bytes");
  writeFileSync(join(bundle, "msi", `DimKube_${version}_x64_pt-BR.msi`), "msi bytes");
  return { dir, bundle };
}
const release = (dir, bundle, extra = {}) =>
  prepareRelease({
    root: dir,
    target: "windows-x64",
    bundleDir: bundle,
    outDir: join(dir, "out"),
    loadSources: () => sources,
    state: { commit: "a".repeat(40), dirty: false },
    ...extra,
  });

test("a release directory holds the packages, inventory, notices, manifest and sums, and verifies", async () => {
  const { dir, bundle } = fixtureRepo();
  try {
    const { manifest, outDir } = await release(dir, bundle);
    assert.deepEqual(
      [
        "DimKube_0.1.0_x64-setup.exe",
        "DimKube_0.1.0_x64_pt-BR.msi",
        INVENTORY_FILE,
        LICENSE_FILE,
        MANIFEST_FILE,
        NOTICES_FILE,
        SUMS_FILE,
      ].sort(),
      (await import("node:fs")).readdirSync(outDir).sort(),
    );
    assert.equal(manifest.version, "0.1.0");
    assert.equal(manifest.target, "windows-x64");
    assert.equal(manifest.triple, "x86_64-pc-windows-msvc");
    assert.equal(manifest.commit, "a".repeat(40));
    assert.equal(manifest.signed, false);
    assert.deepEqual(
      manifest.artifacts.map((a) => a.kind),
      ["nsis", "msi"],
    );
    assert.equal(manifest.artifacts[0].sha256, sha256Text("installer bytes"));
    assert.equal(manifest.artifacts[0].bytes, "installer bytes".length);
    assert.equal(manifest.inventory.components, 7);
    assert.equal(manifest.inventory.required, 3);
    assert.deepEqual(await verifyRelease(outDir), []);
    assert.equal(readFileSync(join(outDir, LICENSE_FILE), "utf8"), "Apache License fixture\n");
    assert.match(
      readFileSync(join(outDir, SUMS_FILE), "utf8"),
      /^[0-9a-f]{64} {2}DimKube_0\.1\.0_x64-setup\.exe$/m,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a release directory that was changed after assembly no longer verifies", async () => {
  const { dir, bundle } = fixtureRepo();
  try {
    const { outDir } = await release(dir, bundle);
    const installer = join(outDir, "DimKube_0.1.0_x64-setup.exe");
    writeFileSync(installer, "installer bytes, tampered");
    assert.deepEqual(await verifyRelease(outDir), [
      "DimKube_0.1.0_x64-setup.exe: checksum mismatch",
    ]);
    writeFileSync(installer, "installer bytes");
    assert.deepEqual(await verifyRelease(outDir), []);

    // A forger who also rewrites the sums is still caught by the manifest, and the reverse.
    const manifestPath = join(outDir, MANIFEST_FILE);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.signed = true;
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const sums = await verifySums(outDir);
    assert.deepEqual(sums, [`${MANIFEST_FILE}: checksum mismatch`]);
    await createSums(outDir);
    // A manifest that claims signatures nobody can check against a trusted key is a failure.
    assert.deepEqual(await verifyRelease(outDir), [
      "the release claims signatures but no trusted public key was given: authenticity is unproven",
    ]);

    manifest.signed = false;
    manifest.artifacts[0].sha256 = "0".repeat(64);
    writeFileSync(manifestPath, JSON.stringify(manifest));
    await createSums(outDir);
    assert.deepEqual(await verifyRelease(outDir), [
      "DimKube_0.1.0_x64-setup.exe: the manifest and SHA256SUMS disagree",
    ]);

    rmSync(manifestPath);
    assert.match((await verifyRelease(outDir)).join("\n"), /release-manifest\.json is missing/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a release is refused for a dirty tree, a mixed version, a missing or extra package or a used directory", async () => {
  const { dir, bundle } = fixtureRepo();
  try {
    await assert.rejects(
      release(dir, bundle, { state: { commit: "b".repeat(40), dirty: true } }),
      /uncommitted changes/,
    );
    const allowed = await release(dir, bundle, {
      state: { commit: "b".repeat(40), dirty: true },
      allowDirty: true,
    });
    assert.equal(allowed.manifest.dirty, true);
    await assert.rejects(release(dir, bundle), /is not empty/);

    rmSync(join(dir, "out"), { recursive: true });
    writeFileSync(join(bundle, "nsis", "DimKube_0.1.1_x64-setup.exe"), "other");
    await assert.rejects(release(dir, bundle), /More than one nsis package/);
    rmSync(join(bundle, "nsis", "DimKube_0.1.1_x64-setup.exe"));
    rmSync(join(bundle, "msi", "DimKube_0.1.0_x64_pt-BR.msi"));
    await assert.rejects(release(dir, bundle), /No msi package for windows-x64/);
    assert.equal(
      existsSync(join(dir, "out")),
      false,
      "nothing is written when a package is missing",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("package names must carry the version of every manifest, and the manifests must agree", () => {
  const { dir, bundle } = fixtureRepo("0.2.0");
  try {
    assert.equal(releaseVersion(dir), "0.2.0");
    writeFileSync(join(bundle, "nsis", "DimKube_0.2.0_x64-setup.exe"), "x");
    rmSync(join(bundle, "nsis", "DimKube_0.2.0_x64-setup.exe"));
    writeFileSync(join(bundle, "nsis", "DimKube_0.1.0_x64-setup.exe"), "stale");
    assert.throws(
      () => findArtifacts({ bundleDir: bundle, target: "windows-x64", version: "0.2.0" }),
      /carries version 0\.1\.0/,
    );
    assert.throws(
      () => findArtifacts({ bundleDir: bundle, target: "plan9", version: "0.2.0" }),
      /Unknown target/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  for (const over of [{ cargo: "0.3.0" }, { tauri: "0.3.0" }, { tauri: "not-a-version" }]) {
    const repo = fixtureRepo("0.2.0", over);
    try {
      assert.throws(
        () => releaseVersion(repo.dir),
        /differs between manifests|Not a semantic version/,
      );
    } finally {
      rmSync(repo.dir, { recursive: true, force: true });
    }
  }
});

// ---- the repository itself ----------------------------------------------------------------

const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const kinds = (conf) => conf.bundle.targets;

test("the packaging configuration matches the release targets and never holds a key", () => {
  const base = json("src-tauri/tauri.conf.json");
  assert.equal(base.bundle.active, true);
  assert.equal(base.bundle.license, "Apache-2.0");
  assert.equal(base.bundle.licenseFile, "../LICENSE");
  assert.equal(
    base.bundle.createUpdaterArtifacts,
    undefined,
    "no updater artefacts: the app has no in-app updater",
  );
  const platforms = { windows: "windows-x64", linux: "linux-x64", macos: "macos-arm64" };
  for (const [os, target] of Object.entries(platforms)) {
    const conf = json(`src-tauri/tauri.${os}.conf.json`);
    const expected = TARGETS[target].bundles.map((b) => b.kind);
    const configured = kinds(conf);
    // The macOS .app is an intermediate of the .dmg; every other configured kind is a release package.
    assert.deepEqual(
      configured.filter((k) => k !== "app"),
      expected,
      os,
    );
    assert.ok(Array.isArray(configured), `${os}: explicit bundle targets`);
  }
  assert.equal(
    json("src-tauri/tauri.windows.conf.json").bundle.windows.nsis.installMode,
    "currentUser",
  );
  // The uninstaller removes the third-party notices the package installs.
  const hooks = json("src-tauri/tauri.windows.conf.json").bundle.windows.nsis.installerHooks;
  assert.equal(hooks, "windows/installer-hooks.nsh");
  const hookSource = readFileSync(`src-tauri/${hooks}`, "utf8");
  assert.match(
    hookSource,
    new RegExp(
      `!macro NSIS_HOOK_POSTUNINSTALL\\s+Delete "\\$INSTDIR\\\\${NOTICES_FILE.replace(".", "\\.")}"\\s+!macroend`,
    ),
  );
  const everything = [
    "tauri.conf.json",
    "tauri.windows.conf.json",
    "tauri.linux.conf.json",
    "tauri.macos.conf.json",
  ]
    .map((name) => readFileSync(`src-tauri/${name}`, "utf8"))
    .join("\n");
  for (const forbidden of [
    /certificateThumbprint"\s*:\s*"/,
    /signCommand/,
    /signingIdentity"\s*:\s*"/,
    /"pubkey"/,
    /"entitlements"/,
    /providerShortName/,
    /PRIVATE KEY/,
    /password/i,
  ]) {
    assert.doesNotMatch(everything, forbidden, String(forbidden));
  }
});

test("the repository tracks no certificate, key store or key file", () => {
  const listed = spawnSync("git", ["ls-files", "-z"], { encoding: "utf8" });
  assert.equal(listed.status, 0);
  const forbidden =
    /\.(pfx|p12|pem|key|keystore|jks|p8|cer|crt|der|gpg|asc|mobileprovision|provisionprofile)$/i;
  // The only key material is the synthetic loopback TLS fixture, documented as such in its README.
  const found = listed.stdout
    .split("\0")
    .filter((file) => forbidden.test(file) && !file.startsWith("tests/fixtures/tls/"));
  assert.deepEqual(found, []);
  assert.match(
    readFileSync("tests/fixtures/tls/README.md", "utf8"),
    /chave privada sintética publicada como fixture/,
  );
});

test("the release workflow runs only by hand, pinned, secret-free and matching the targets", () => {
  assert.equal(existsSync(".github/release/release.workflow.yml"), false, "one copy only");
  const source = readFileSync(".github/workflows/release.yml", "utf8").replaceAll("\r\n", "\n");
  assert.match(source, /^ {6}fail-fast: true$/m);
  assert.match(source, /^on:\n {2}workflow_dispatch:\n/m);
  assert.doesNotMatch(source, /^\s*(push|pull_request|schedule|release):/m);
  assert.match(source, /^permissions:\n {2}contents: read\n/m);
  assert.doesNotMatch(
    source,
    /secrets\.|GITHUB_TOKEN|id-token|write\b|gh release|action-gh-release|npm publish|git push|git tag/,
  );
  for (const [, ref] of source.matchAll(/uses:\s*\S+@(\S+)/g)) assert.match(ref, /^[0-9a-f]{40}$/);
  for (const [target, { runner }] of Object.entries(TARGETS)) {
    assert.match(source, new RegExp(`target: ${target}\\n\\s+runner: ${runner}\\b`));
  }
  assert.match(source, /prepare\.mjs prepare --target \$\{\{ matrix\.target \}\}/);
  assert.match(source, /prepare\.mjs verify release\/\$\{\{ matrix\.target \}\}/);
});

test("the real lockfiles produce an inventory that passes the licence policy", () => {
  const triple = TARGETS["windows-x64"].triple;
  const real = {
    npmLock: json("package-lock.json"),
    cargoMetadata: loadCargoMetadata(triple),
    cargoLock: readFileSync("src-tauri/Cargo.lock", "utf8"),
    policy: json(".github/security/license-policy.json"),
  };
  const { bom } = buildInventory({
    ...real,
    product: { name: "DimKube", version: releaseVersion(), license: "Apache-2.0" },
  });
  const required = new Set(bom.components.filter((c) => c.scope === "required").map((c) => c.name));
  for (const name of ["react", "react-dom", "@xterm/xterm", "tauri", "kube", "tokio"]) {
    assert.ok(required.has(name), `${name} is a runtime component`);
  }
  for (const name of ["vitest", "playwright", "typescript", "tauri-build"]) {
    assert.ok(!required.has(name), `${name} is not shipped`);
  }
  assert.ok(bom.components.length > 500);
  assert.ok(bom.components.filter((c) => c.hashes).length > 500);
  assert.ok(bom.components.every((c) => c.licenses.length === 1));
});

// ---- licence supplements ----------------------------------------------------------

test("every shipped crate without its own licence file has a pinned upstream text, so no notice is declared-only", () => {
  const supplements = loadSupplements(".");
  assert.deepEqual(supplements.flatMap((s) => Object.keys(s.crates)).sort(), [
    "alloc-stdlib",
    "kube",
    "kube-client",
    "kube-core",
    "selectors",
    "webview2-com",
    "webview2-com-macros",
    "webview2-com-sys",
  ]);
  for (const s of supplements) {
    assert.match(s.source, /^https:\/\/(github\.com|www\.mozilla\.org)\//, s.file);
    assert.ok(s.text.trim().length > 500, `${s.file} has a real licence text`);
  }
  const texts = Object.fromEntries(supplements.map((s) => [s.file, s.text]));
  assert.match(texts["alloc-stdlib.txt"], /Copyright \(c\) 2016 Dropbox, Inc\./);
  assert.match(texts["webview2-rs.txt"], /Copyright \(c\) 2021 Bill Avery/);
  assert.match(texts["kube.txt"], /Copyright 2018 The kube-rs Authors\./);
  assert.match(texts["kube.txt"], /Apache License\s+Version 2\.0/);
  assert.match(texts["mpl-2.0.txt"], /Mozilla Public License Version 2\.0/);

  const triple = TARGETS["windows-x64"].triple;
  const real = {
    npmLock: json("package-lock.json"),
    cargoMetadata: loadCargoMetadata(triple),
    cargoLock: readFileSync("src-tauri/Cargo.lock", "utf8"),
    policy: json(".github/security/license-policy.json"),
  };
  const { components } = buildInventory({
    ...real,
    product: { name: "DimKube", version: releaseVersion(), license: "Apache-2.0" },
  });
  const notices = renderNotices({
    product: { name: "DimKube", version: releaseVersion(), license: "Apache-2.0" },
    components,
    policy: real.policy,
    readLicenseFiles: readLicenseFilesFrom("."),
  });
  assert.deepEqual(
    notices.declaredOnly.map((c) => `${c.name}@${c.version}`),
    [],
  );
  assert.doesNotMatch(notices.text, /Declared licence only/);
  // The covered versions and licences are the ones in the lockfile; a bump must come back here.
  for (const s of supplements) {
    for (const [name, version] of Object.entries(s.crates)) {
      const c = components.find((x) => x.ecosystem === "cargo" && x.name === name);
      assert.ok(c, `${name} is a dependency`);
      assert.equal(c.version, version, `${name}: supplement is for ${version}`);
      assert.equal(c.license, s.license, `${name}: licence matches the manifest`);
    }
  }
  assert.ok(SUPPLEMENTS_DIR.startsWith(".github/release/"));
});

test("a supplement covers only the exact version it was checked for and never replaces a crate's own file", () => {
  const supplement = { file: "x.txt", text: "X licence text", crates: { demo: "1.0.0" } };
  const read = readLicenseFilesFrom(".", [supplement]);
  const demo = (version) => ({ ecosystem: "cargo", name: "demo", version, dir: "/nonexistent" });
  assert.deepEqual(read(demo("1.0.0")), [{ name: "x.txt", text: "X licence text" }]);
  assert.deepEqual(read(demo("1.0.1")), []);
  assert.deepEqual(read({ ...demo("1.0.0"), ecosystem: "npm" }), []);
  const dir = temp("own");
  try {
    writeFileSync(join(dir, "LICENSE"), "Own text");
    assert.deepEqual(read({ ...demo("1.0.0"), dir }), [{ name: "LICENSE", text: "Own text" }]);
    writeFileSync(join(dir, "LICENSE"), "  \n");
    assert.deepEqual(read({ ...demo("1.0.0"), dir }), [{ name: "x.txt", text: "X licence text" }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- installer notices and the gated signing draft --------------------------------

test("the installer carries the same third-party notices as the release directory", () => {
  assert.equal(json("package.json").scripts["release:package"], "node scripts/release/package.mjs");
  assert.equal(hostTarget("win32", "x64"), "windows-x64");
  assert.equal(hostTarget("linux", "x64"), "linux-x64");
  assert.equal(hostTarget("darwin", "arm64"), "macos-arm64");
  assert.throws(() => hostTarget("win32", "arm64"), /No release target/);
  assert.throws(() => hostTarget("freebsd", "x64"), /No release target/);
  const { file, notices } = stageNotices({ target: "windows-x64" });
  assert.ok(file.replaceAll("\\", "/").endsWith(`${STAGING}/THIRD-PARTY-NOTICES.txt`));
  assert.equal(readFileSync(file, "utf8"), notices.text);
  assert.match(notices.text, /Copyright \(c\) 2021 Bill Avery/);
  for (const target of ["windows-x64", "macos-arm64"]) {
    assert.deepEqual(bundleConfig(file, target), {
      bundle: { resources: { [file]: NOTICES_FILE } },
    });
  }
  // The resource is added at build time only: tauri.conf.json must not list a file that may not exist.
  for (const name of ["tauri.conf.json", "tauri.windows.conf.json"]) {
    assert.equal(json(`src-tauri/${name}`).bundle?.resources, undefined, name);
  }
  assert.match(
    readFileSync(".github/workflows/release.yml", "utf8"),
    /run: npm run release:package/,
  );
});

// ---- legal files inside the .deb -----------------------------------

test("the .deb installs the Apache-2.0 licence and the third-party notices under /usr/share/doc", () => {
  // The package name is productName in kebab case; the doc directory must match it, or the
  // files would sit in a folder dpkg does not tie to the package.
  assert.equal(
    DEB_PACKAGE,
    json("src-tauri/tauri.conf.json")
      .productName.replace(/(?<=[a-z])(?=[A-Z])/g, "-")
      .toLowerCase(),
  );
  assert.equal(DEB_DOC_DIR, `/usr/share/doc/${DEB_PACKAGE}`);

  // The licence is static: tauri.linux.conf.json maps it, relative to src-tauri, to "copyright".
  const files = json("src-tauri/tauri.linux.conf.json").bundle.linux.deb.files;
  assert.deepEqual(files, { [`${DEB_DOC_DIR}/copyright`]: "../LICENSE" });
  const licence = readFileSync(join("src-tauri", files[`${DEB_DOC_DIR}/copyright`]), "utf8");
  assert.equal(licence, readFileSync("LICENSE", "utf8"));
  assert.match(licence, /Apache License\s+Version 2\.0/);
  assert.equal(json("src-tauri/tauri.conf.json").bundle.license, "Apache-2.0");
  // The Tauri bundler already adds libwebkit2gtk-4.1-0 and libgtk-3-0 to Depends; listing them
  // again here wrote each of them twice in the 0.1.1 package.
  assert.equal(json("src-tauri/tauri.linux.conf.json").bundle.linux.deb.depends, undefined);
  // That mapping must not leak into the other platforms' configuration.
  for (const name of ["tauri.conf.json", "tauri.windows.conf.json", "tauri.macos.conf.json"]) {
    assert.equal(json(`src-tauri/${name}`).bundle?.linux, undefined, name);
  }

  // The notices are generated, so package.mjs adds them at build time for the linux target
  // (the same bytes as the other installers) and does not duplicate them as a resource.
  const { file, notices } = stageNotices({ target: "linux-x64" });
  assert.equal(readFileSync(file, "utf8"), notices.text);
  assert.deepEqual(bundleConfig(file, "linux-x64"), {
    bundle: { linux: { deb: { files: { [`${DEB_DOC_DIR}/${NOTICES_FILE}`]: file } } } },
  });
  assert.equal(bundleConfig(file, "linux-x64").bundle.resources, undefined);
  // tauri.conf.json must not list the generated file: it may not exist for `cargo check`.
  assert.doesNotMatch(readFileSync("src-tauri/tauri.linux.conf.json", "utf8"), /THIRD-PARTY/);
});

test("the signing draft is inactive, pinned, gated by an environment and holds only the documented secrets", () => {
  assert.equal(existsSync(".github/workflows/sign.yml"), false);
  const source = readFileSync(".github/release/sign.workflow.yml", "utf8").replaceAll("\r\n", "\n");
  assert.match(source, /^on:\n {2}workflow_dispatch:\n/m);
  assert.doesNotMatch(source, /^\s*(push|pull_request|schedule|release):/m);
  assert.match(source, /^permissions:\n {2}contents: read\n {2}actions: read\n/m);
  assert.match(source, /^ {4}environment: release-signing$/m);
  assert.deepEqual(
    [...new Set([...source.matchAll(/secrets\.([A-Z_]+)/g)].map((m) => m[1]))].sort(),
    ["TAURI_SIGNING_PRIVATE_KEY", "TAURI_SIGNING_PRIVATE_KEY_PASSWORD"],
  );
  assert.doesNotMatch(
    source,
    /GITHUB_TOKEN|id-token|: write\b|gh release|action-gh-release|npm publish|git push|git tag|BEGIN [A-Z ]*PRIVATE KEY/,
  );
  for (const [, ref] of source.matchAll(/uses:\s*\S+@(\S+)/g)) assert.match(ref, /^[0-9a-f]{40}$/);
  for (const command of ["sign.mjs sign", "prepare.mjs verify", "update.mjs build"]) {
    assert.ok(source.includes(command), command);
  }
  // The first verify has no key (integrity of the unsigned input); the one after signing has it.
  assert.match(
    source,
    /DIMKUBE_UPDATER_PUBKEY: ""\n\s+run: node scripts\/release\/prepare\.mjs verify/,
  );
});
