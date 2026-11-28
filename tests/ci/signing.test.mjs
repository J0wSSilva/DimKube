import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SUMS_FILE, SUMS_SIGNATURE_FILE } from "../../scripts/release/checksums.mjs";
import {
  SignatureError,
  keyIdOf,
  parsePublicKey,
  parseSignature,
  verifyMinisign,
} from "../../scripts/release/minisign.mjs";
import { MANIFEST_FILE, prepareRelease, verifyRelease } from "../../scripts/release/prepare.mjs";
import { MissingKeyError, signRelease, tauriSigner } from "../../scripts/release/sign.mjs";
import {
  UpdateError,
  buildUpdateMetadata,
  channelOf,
  checkUpdateMetadata,
  compareSemver,
  parseTrustedComment,
  verifyUpdate,
} from "../../scripts/release/update.mjs";
import { memorySigner, newKeyPair, signBytes } from "./support/minisign-signer.mjs";

const temp = (label) => mkdtempSync(join(tmpdir(), `dimkube-signing-${label}-`));
const NAME = (version) => `DimKube_${version}_x64-setup.exe`;

// ---- minisign -----------------------------------------------------------------------------

// Produced once by the official `tauri signer sign --app-version 0.1.1` with a throwaway key whose
// private half was deleted straight away. Only public data is kept here: it proves the verifier
// agrees with the real signer, not only with the test signer below.
const OFFICIAL = {
  publicKey:
    "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDI1NTI3REMyMjhDMDUxRDMKUldUVFVjQW93bjFTSmR6M2ZjL2ZybHBveWgrMi92NkVvM1RKZ2lKU0pDSTVyYUFjQzJWL1RqSUMK",
  signature:
    "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVUVFVjQW93bjFTSmIyMThIRW9INnhoWlUyU3R6VzFaeUczVUkrL3dSY0RyVlplQktCdFY0bXdFOVB3dVQvekI2TjQxMVZyU3ZPVktUd3p2Q2xCbVAyczFBeUZqT08wTmdnPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzkzNjQ2MTkwCWZpbGU6cGF5bG9hZC5iaW4JdmVyc2lvbjowLjEuMQpUbGsvSkptMndwajZMemdjS2s5emtpMDJLK3BOTktvK1JkSWlpUFcvaVZQQ0JHblRDQlBwbTFFNkpiekt0SnlBdTg4N2lDNzlHUjNCTU9yZDIzdDhBUT09Cg==",
  payload: Buffer.from("hello-dimkube\n"),
};

test("the verifier accepts a signature written by the official Tauri signer and reads its comment", () => {
  const comment = verifyMinisign(OFFICIAL.payload, OFFICIAL.signature, OFFICIAL.publicKey);
  assert.equal(comment, "timestamp:1793646190\tfile:payload.bin\tversion:0.1.1");
  assert.deepEqual(
    [...parseTrustedComment(comment)],
    [
      ["timestamp", "1793646190"],
      ["file", "payload.bin"],
      ["version", "0.1.1"],
    ],
  );
  assert.equal(keyIdOf(OFFICIAL.publicKey), "d351c028c27d5225");
});

test("a changed byte, key, comment or signature is rejected with a reason", () => {
  const { payload, signature, publicKey } = OFFICIAL;
  const reject = (data, sig, key, pattern) =>
    assert.throws(
      () => verifyMinisign(data, sig, key),
      (error) => {
        assert.ok(error instanceof SignatureError, String(error));
        assert.match(error.message, pattern);
        return true;
      },
    );
  reject(
    Buffer.concat([payload, Buffer.from("!")]),
    signature,
    publicKey,
    /does not match the file/,
  );
  reject(Buffer.alloc(0), signature, publicKey, /does not match the file/);
  const other = newKeyPair();
  reject(payload, signature, other.wrappedPublicKey, /Signed with key/);
  // A signature by another key that claims the same key id is still rejected: the id is a hint.
  const imposter = { ...newKeyPair(), keyId: Buffer.from(parsePublicKey(publicKey).keyId, "hex") };
  const sameId = signBytes(imposter, payload, { comment: "x" });
  reject(payload, sameId, publicKey, /does not match the file/);
  // Rewriting the trusted comment breaks the global signature.
  const text = Buffer.from(signature, "base64")
    .toString()
    .replace("version:0.1.1", "version:9.9.9");
  reject(payload, text, publicKey, /trusted comment does not match/);
  // Truncated, not base64, wrong lengths, wrong algorithm.
  reject(payload, signature.slice(0, 40), publicKey, /minisign file|base64|four lines/i);
  reject(payload, "not a signature", publicKey, /minisign file|base64|four lines/i);
  reject(payload, "", publicKey, /minisign file|base64|four lines/i);
  const lines = Buffer.from(signature, "base64").toString().split("\n");
  const body = Buffer.from(lines[1], "base64");
  body.write("XX", 0, "latin1");
  reject(
    payload,
    [lines[0], body.toString("base64"), lines[2], lines[3]].join("\n"),
    publicKey,
    /Unsupported signature algorithm/,
  );
  reject(
    payload,
    [lines[0], body.subarray(0, 50).toString("base64"), lines[2], lines[3]].join("\n"),
    publicKey,
    /bytes, expected 74/,
  );
  reject(payload, lines.slice(0, 3).join("\n"), publicKey, /four lines/);
});

test("public keys and signatures must be well formed, wrapped or not", () => {
  const pair = newKeyPair();
  assert.equal(parsePublicKey(pair.publicKey).keyId, pair.keyId.toString("hex"));
  assert.equal(parsePublicKey(pair.wrappedPublicKey).keyId, pair.keyId.toString("hex"));
  for (const bad of ["", "abc", "untrusted comment: x\n", "untrusted comment: x\n!!!\n"]) {
    assert.throws(() => parsePublicKey(bad), SignatureError, bad);
  }
  const body = Buffer.concat([Buffer.from("XX"), pair.keyId, Buffer.alloc(32)]).toString("base64");
  assert.throws(() => parsePublicKey(`untrusted comment: x\n${body}\n`), /not an Ed25519/);
  const sig = signBytes(pair, Buffer.from("data"), { comment: "c", wrap: false });
  assert.equal(parseSignature(sig).trustedComment, "c");
  assert.equal(parseSignature(sig.replaceAll("\n", "\r\n")).prehashed, true);
});

test("the legacy (non-prehashed) algorithm verifies and a prehashed one is not confused with it", () => {
  const pair = newKeyPair();
  const data = Buffer.from("legacy");
  const legacy = signBytes(pair, data, { comment: "c", legacy: true });
  assert.equal(verifyMinisign(data, legacy, pair.publicKey), "c");
  // Relabel a prehashed signature as legacy: the signed message differs, so it must fail.
  const prehashed = signBytes(pair, data, { comment: "c", wrap: false }).split("\n");
  const body = Buffer.from(prehashed[1], "base64");
  body.write("Ed", 0, "latin1");
  prehashed[1] = body.toString("base64");
  assert.throws(
    () => verifyMinisign(data, prehashed.join("\n"), pair.publicKey),
    /does not match the file/,
  );
});

// ---- versions and channels ----------------------------------------------------------------

test("versions compare by SemVer precedence and the channel follows the pre-release part", () => {
  const ordered = [
    "0.1.0-alpha",
    "0.1.0-alpha.1",
    "0.1.0-alpha.beta",
    "0.1.0-beta",
    "0.1.0-beta.2",
    "0.1.0-beta.11",
    "0.1.0-rc.1",
    "0.1.0",
    "0.1.1",
    "0.2.0",
    "1.0.0",
    "1.0.1",
    "10.0.0",
  ];
  for (let i = 0; i < ordered.length; i++) {
    for (let j = 0; j < ordered.length; j++) {
      assert.equal(
        compareSemver(ordered[i], ordered[j]),
        Math.sign(i - j),
        `${ordered[i]} vs ${ordered[j]}`,
      );
    }
  }
  assert.equal(channelOf("1.0.0"), "stable");
  assert.equal(channelOf("1.0.0-rc.1"), "prerelease");
  for (const bad of [
    "1",
    "1.0",
    "01.0.0",
    "1.0.0+build",
    "v1.0.0",
    "1.0.0-",
    "1.0.0-01",
    "",
    " 1.0.0",
    null,
    1,
  ]) {
    assert.throws(() => compareSemver(bad, "1.0.0"), UpdateError, String(bad));
  }
});

// ---- update metadata ----------------------------------------------------------------------

const metadataFor = (over = {}, entry = {}) =>
  JSON.stringify({
    version: "0.2.0",
    notes: "n",
    pub_date: "2026-11-02T12:00:00Z",
    platforms: {
      "windows-x86_64": {
        signature: "sig",
        url: `https://downloads.example.org/dimkube/v0.2.0/${NAME("0.2.0")}`,
        ...entry,
      },
    },
    ...over,
  });
const check = (text, over = {}) =>
  checkUpdateMetadata({
    metadataText: text,
    current: "0.1.0",
    channel: "stable",
    platform: "windows-x64",
    ...over,
  });

test("update metadata that is newer, https and names the right package is accepted", () => {
  const offer = check(metadataFor());
  assert.equal(offer.version, "0.2.0");
  assert.equal(offer.file, NAME("0.2.0"));
  assert.equal(offer.url, `https://downloads.example.org/dimkube/v0.2.0/${NAME("0.2.0")}`);
  // A pre-release is offered on its own channel, to a client below it.
  const pre = metadataFor(
    { version: "0.2.0-rc.1" },
    { url: `https://x.example/${NAME("0.2.0-rc.1")}` },
  );
  assert.equal(check(pre, { channel: "prerelease" }).version, "0.2.0-rc.1");
});

test("metadata is refused when it is not newer, is on the wrong channel or is malformed", () => {
  const refuse = (text, pattern, over) =>
    assert.throws(
      () => check(text, over),
      (e) => e instanceof UpdateError && pattern.test(e.message),
    );
  refuse(
    metadataFor({ version: "0.1.0" }, { url: `https://x.example/${NAME("0.1.0")}` }),
    /not newer/,
  );
  refuse(
    metadataFor({ version: "0.0.9" }, { url: `https://x.example/${NAME("0.0.9")}` }),
    /not newer/,
  );
  refuse(
    metadataFor({ version: "0.2.0-rc.1" }, { url: `https://x.example/${NAME("0.2.0-rc.1")}` }),
    /stable channel never offers/,
  );
  refuse(
    metadataFor({ version: "0.1.0-rc.1" }, { url: `https://x.example/${NAME("0.1.0-rc.1")}` }),
    /not newer/,
    { channel: "prerelease" },
  );
  refuse(metadataFor({ version: "latest" }), /Not a semantic version/);
  refuse(metadataFor({ version: undefined }), /Not a semantic version/);
  refuse("not json", /not JSON/);
  refuse("[]", /not an object/);
  refuse("null", /not an object/);
  refuse(`{"version":"0.2.0","platforms":{}}`, /No signed package/);
  refuse(metadataFor({}, { signature: 7 }), /No signed package/);
  refuse(metadataFor({}, { url: undefined }), /No signed package/);
  refuse(metadataFor(), /Unknown channel/, { channel: "nightly" });
  refuse(metadataFor(), /Unknown platform/, { platform: "linux-x64" });
  refuse(`${metadataFor()}${" ".repeat(70_000)}`, /larger than/);
});

test("the package URL must be a bare https URL naming exactly the package of that version", () => {
  const refuse = (url, pattern) =>
    assert.throws(
      () => check(metadataFor({}, { url })),
      (e) => e instanceof UpdateError && pattern.test(e.message),
    );
  refuse(`http://x.example/${NAME("0.2.0")}`, /https/);
  refuse(`ftp://x.example/${NAME("0.2.0")}`, /https/);
  refuse(`https://user:pw@x.example/${NAME("0.2.0")}`, /credentials/);
  refuse(`https://x.example/${NAME("0.2.0")}?x=1`, /query or fragment/);
  refuse(`https://x.example/${NAME("0.2.0")}#frag`, /query or fragment/);
  refuse(`https://x.example/${NAME("0.1.5")}`, /not version 0\.2\.0/);
  refuse("https://x.example/dimkube.exe", /not version/);
  refuse("https://x.example/", /not version/);
  refuse("//x.example/a.exe", /not a URL/);
  refuse(`https://x.example/${NAME("0.2.0")}.zip`, /not version/);
  refuse(`https://x.example/${encodeURIComponent("..\\" + NAME("0.2.0"))}`, /not version/);
});

// ---- the package check --------------------------------------------------------------------

const installer = Buffer.from("MZ installer 0.2.0");
function offered(pair, over = {}) {
  const file = over.file ?? NAME("0.2.0");
  const version = over.version ?? "0.2.0";
  const signature = signBytes(pair, over.bytes ?? installer, {
    comment: `timestamp:1\tfile:${file}\tversion:${version}`,
    ...over.sign,
  });
  return metadataFor({}, { signature });
}
const verify = (metadataText, pair, artifact = installer, over = {}) =>
  verifyUpdate({
    metadataText,
    current: "0.1.0",
    channel: "stable",
    platform: "windows-x64",
    publicKey: pair.wrappedPublicKey,
    artifact,
    ...over,
  });

test("a package signed by the trusted key for this file and version is accepted", () => {
  const pair = newKeyPair();
  const result = verify(offered(pair), pair);
  assert.deepEqual(result, {
    version: "0.2.0",
    url: `https://downloads.example.org/dimkube/v0.2.0/${NAME("0.2.0")}`,
    file: NAME("0.2.0"),
    bytes: installer.length,
  });
});

test("an altered package, another key, a replayed signature or an unbound signature is rejected", () => {
  const pair = newKeyPair();
  const refuse = (fn, pattern) =>
    assert.throws(fn, (e) => e instanceof UpdateError && pattern.test(e.message));
  refuse(
    () => verify(offered(pair), pair, Buffer.concat([installer, Buffer.from("\0")])),
    /does not match the file/,
  );
  refuse(
    () => verify(offered(pair), pair, Buffer.from("MZ installer 0.2.0".replace("MZ", "ZM"))),
    /does not match the file/,
  );
  refuse(() => verify(offered(pair), newKeyPair()), /Signed with key/);
  // A genuine old release signature (version 0.1.1) paired with new metadata (0.2.0).
  refuse(() => verify(offered(pair, { version: "0.1.1" }), pair), /bound to version 0\.1\.1/);
  // A genuine signature of another file under this URL.
  refuse(() => verify(offered(pair, { file: NAME("0.1.1") }), pair), /signed as/);
  // The signer did not bind a version at all.
  const unbound = signBytes(pair, installer, { comment: `timestamp:1\tfile:${NAME("0.2.0")}` });
  refuse(() => verify(metadataFor({}, { signature: unbound }), pair), /bound to version \(none\)/);
  // Metadata rules still apply to a good signature.
  refuse(() => verify(offered(pair), pair, installer, { current: "0.2.0" }), /not newer/);
  refuse(() => verify(offered(pair), pair, installer, { current: "9.0.0" }), /not newer/);
});

test("update metadata is built from a signed release only, over https, with a strict date", () => {
  const release = {
    version: "0.2.0",
    target: "windows-x64",
    signed: true,
    artifacts: [
      { kind: "nsis", name: NAME("0.2.0") },
      { kind: "msi", name: "DimKube_0.2.0_x64_pt-BR.msi" },
    ],
  };
  const signatures = { [NAME("0.2.0")]: "c2ln\n" };
  const base = {
    release,
    signatures,
    baseUrl: "https://downloads.example.org/dimkube/",
    notes: "Notes",
    pubDate: "2026-11-02T12:00:00Z",
  };
  const { metadata, channel } = buildUpdateMetadata(base);
  assert.equal(channel, "stable");
  assert.deepEqual(metadata, {
    version: "0.2.0",
    notes: "Notes",
    pub_date: "2026-11-02T12:00:00Z",
    platforms: {
      "windows-x86_64": {
        signature: "c2ln",
        url: `https://downloads.example.org/dimkube/v0.2.0/${NAME("0.2.0")}`,
      },
    },
  });
  assert.equal(
    buildUpdateMetadata({ ...base, release: { ...release, version: "0.2.0-rc.1" } }).channel,
    "prerelease",
  );
  const refuse = (over, pattern) =>
    assert.throws(
      () => buildUpdateMetadata({ ...base, ...over }),
      (e) => e instanceof UpdateError && pattern.test(e.message),
    );
  refuse({ release: { ...release, signed: false } }, /not signed/);
  refuse({ baseUrl: "http://downloads.example.org" }, /https/);
  refuse({ baseUrl: "downloads" }, /not a URL/);
  refuse({ pubDate: "yesterday" }, /RFC 3339/);
  refuse({ pubDate: undefined }, /RFC 3339/);
  refuse({ signatures: {} }, /No signature for/);
  refuse({ release: { ...release, target: "linux-x64" } }, /no update package/);
  refuse({ release: { ...release, artifacts: [release.artifacts[1]] } }, /no nsis package/);
});

// ---- a signed release directory -----------------------------------------------------------

const policy = { allowed: ["MIT"], reviewed: [] };
const sources = {
  npmLock: { packages: { "": {}, "node_modules/react": { version: "19.1.0", license: "MIT" } } },
  cargoMetadata: { packages: [], resolve: { root: "r", nodes: [{ id: "r", deps: [] }] } },
  cargoLock: "version = 4\n",
  policy,
};

async function preparedRelease(over = {}) {
  const root = temp("repo");
  mkdirSync(join(root, "src-tauri"), { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "dimkube", version: "0.2.0" }));
  writeFileSync(join(root, "LICENSE"), "Apache fixture\n");
  writeFileSync(
    join(root, "src-tauri/Cargo.toml"),
    `[package]\nname = "dimkube"\nversion = "0.2.0"\n`,
  );
  writeFileSync(join(root, "src-tauri/tauri.conf.json"), JSON.stringify({ version: "0.2.0" }));
  const bundle = join(root, "bundle");
  mkdirSync(join(bundle, "nsis"), { recursive: true });
  mkdirSync(join(bundle, "msi"), { recursive: true });
  writeFileSync(join(bundle, "nsis", NAME("0.2.0")), installer);
  writeFileSync(join(bundle, "msi", "DimKube_0.2.0_x64_pt-BR.msi"), "msi bytes");
  const out = join(root, "out");
  await prepareRelease({
    root,
    target: "windows-x64",
    bundleDir: bundle,
    outDir: out,
    loadSources: () => sources,
    state: { commit: "b".repeat(40), dirty: false },
    ...over,
  });
  return { root, out };
}

test("signing a release adds package and sums signatures, the manifest says so, and it verifies with the key", async () => {
  const { root, out } = await preparedRelease();
  try {
    const pair = newKeyPair();
    assert.deepEqual(await verifyRelease(out), []);
    const result = await signRelease({
      dir: out,
      publicKey: pair.publicKey,
      signer: memorySigner(pair),
    });
    assert.equal(result.keyId, pair.keyId.toString("hex"));
    assert.deepEqual(result.signatures, [
      `${NAME("0.2.0")}.sig`,
      "DimKube_0.2.0_x64_pt-BR.msi.sig",
      SUMS_SIGNATURE_FILE,
    ]);
    const manifest = JSON.parse(readFileSync(join(out, MANIFEST_FILE), "utf8"));
    assert.equal(manifest.signed, true);
    assert.equal(manifest.signing.keyId, pair.keyId.toString("hex"));
    assert.ok(existsSync(join(out, SUMS_SIGNATURE_FILE)));
    // The package signatures are listed in the sums; the sums signature is not (it signs them).
    const sums = readFileSync(join(out, SUMS_FILE), "utf8");
    assert.match(sums, new RegExp(`${NAME("0.2.0")}\\.sig$`, "m"));
    assert.doesNotMatch(sums, /SHA256SUMS\.sig/);
    assert.deepEqual(await verifyRelease(out, { publicKey: pair.publicKey }), []);
    assert.deepEqual(await verifyRelease(out, { publicKey: pair.wrappedPublicKey }), []);
    // Without the key a signed release is unauthenticated, which is a failure, not a pass.
    assert.match((await verifyRelease(out)).join("\n"), /no trusted public key was given/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("every kind of tampering with a signed release directory is rejected", async () => {
  const pair = newKeyPair();
  const cases = {
    "a package byte": (out) =>
      writeFileSync(join(out, NAME("0.2.0")), Buffer.concat([installer, Buffer.from("x")])),
    "the msi": (out) => writeFileSync(join(out, "DimKube_0.2.0_x64_pt-BR.msi"), "evil"),
    "the manifest": (out) =>
      writeFileSync(
        join(out, MANIFEST_FILE),
        readFileSync(join(out, MANIFEST_FILE), "utf8").replace('"0.2.0"', '"0.2.1"'),
      ),
    "the inventory": (out) => writeFileSync(join(out, "dependency-inventory.cdx.json"), "{}"),
    "the notices": (out) => writeFileSync(join(out, "THIRD-PARTY-NOTICES.txt"), "none"),
    SHA256SUMS: (out) =>
      writeFileSync(
        join(out, SUMS_FILE),
        readFileSync(join(out, SUMS_FILE), "utf8").replace(/^./, (c) => (c === "0" ? "1" : "0")),
      ),
    "a package signature": (out) =>
      writeFileSync(
        join(out, `${NAME("0.2.0")}.sig`),
        readFileSync(join(out, "DimKube_0.2.0_x64_pt-BR.msi.sig")),
      ),
    "a removed package signature": (out) => rmSync(join(out, `${NAME("0.2.0")}.sig`)),
    "a removed sums signature": (out) => rmSync(join(out, SUMS_SIGNATURE_FILE)),
    "a sums signature from another file": (out) =>
      writeFileSync(
        join(out, SUMS_SIGNATURE_FILE),
        readFileSync(join(out, `${NAME("0.2.0")}.sig`)),
      ),
    "an extra file": (out) => writeFileSync(join(out, "extra.dll"), "payload"),
    "the signed flag": (out) =>
      writeFileSync(
        join(out, MANIFEST_FILE),
        readFileSync(join(out, MANIFEST_FILE), "utf8").replace('"signed": true', '"signed": false'),
      ),
    "a garbage signed flag": (out) =>
      writeFileSync(
        join(out, MANIFEST_FILE),
        readFileSync(join(out, MANIFEST_FILE), "utf8").replace('"signed": true', '"signed": "yes"'),
      ),
  };
  for (const [label, tamper] of Object.entries(cases)) {
    const { root, out } = await preparedRelease();
    try {
      await signRelease({ dir: out, publicKey: pair.publicKey, signer: memorySigner(pair) });
      assert.deepEqual(
        await verifyRelease(out, { publicKey: pair.publicKey }),
        [],
        "untouched copy verifies",
      );
      tamper(out);
      const failures = await verifyRelease(out, { publicKey: pair.publicKey });
      assert.ok(failures.length > 0, `${label} was not detected`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("a package re-signed by an attacker's key, or a consistent forgery of everything, fails against the trusted key", async () => {
  const trusted = newKeyPair();
  const attacker = newKeyPair();
  const { root, out } = await preparedRelease();
  try {
    // The attacker rebuilds a whole directory consistently (sums, manifest, signatures) with their key.
    await signRelease({ dir: out, publicKey: attacker.publicKey, signer: memorySigner(attacker) });
    assert.deepEqual(await verifyRelease(out, { publicKey: attacker.publicKey }), []);
    const failures = (await verifyRelease(out, { publicKey: trusted.publicKey })).join("\n");
    assert.match(failures, /trusted key is/);
    assert.match(failures, /signature rejected/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an unsigned release fails when a signature is required, and a stray sums signature is refused", async () => {
  const pair = newKeyPair();
  const { root, out } = await preparedRelease();
  try {
    assert.match((await verifyRelease(out, { publicKey: pair.publicKey })).join("\n"), /unsigned/);
    writeFileSync(join(out, SUMS_SIGNATURE_FILE), "x");
    assert.match((await verifyRelease(out)).join("\n"), /manifest says unsigned/);
    assert.match((await verifyRelease(out, { publicKey: "garbage" })).join("\n"), /unsigned/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("signing refuses a wrong key, a broken signer, a signature bound elsewhere, a dirty tree and a second run", async () => {
  const pair = newKeyPair();
  const other = newKeyPair();
  const run = async (over, pattern, prepare = {}) => {
    const { root, out } = await preparedRelease(prepare);
    try {
      await assert.rejects(
        signRelease({
          dir: out,
          publicKey: pair.publicKey,
          signer: memorySigner(pair),
          ...over({ out }),
        }),
        pattern,
      );
      // Nothing is claimed signed after a refusal.
      const manifest = JSON.parse(readFileSync(join(out, MANIFEST_FILE), "utf8"));
      assert.equal(manifest.signed, false, "the manifest still says unsigned");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  await run(() => ({ signer: memorySigner(other) }), /does not verify against the trusted key/);
  await run(
    () => ({ signer: memorySigner(pair, { file: "other.exe" }) }),
    /not bound to this file name and version/,
  );
  await run(
    () => ({ signer: memorySigner(pair, { version: "9.9.9" }) }),
    /not bound to this file name and version/,
  );
  await run(() => ({ signer: async () => "garbage" }), /does not verify|minisign file|base64/i);
  await run(() => ({ publicKey: "garbage" }), /minisign file|base64|four lines/i);
  await run(() => ({}), /dirty tree is never signed/, {
    state: { commit: "c".repeat(40), dirty: true },
    allowDirty: true,
  });
  const { root, out } = await preparedRelease();
  try {
    await signRelease({ dir: out, publicKey: pair.publicKey, signer: memorySigner(pair) });
    await assert.rejects(
      signRelease({ dir: out, publicKey: pair.publicKey, signer: memorySigner(pair) }),
      /already signed/,
    );
    writeFileSync(join(out, NAME("0.2.0")), "changed");
    await assert.rejects(
      signRelease({ dir: out, publicKey: pair.publicKey, signer: memorySigner(pair) }),
      /already signed/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a signed release directory produces update metadata a client accepts, and rejects after tampering", async () => {
  const pair = newKeyPair();
  const { root, out } = await preparedRelease();
  try {
    await signRelease({ dir: out, publicKey: pair.publicKey, signer: memorySigner(pair) });
    const release = JSON.parse(readFileSync(join(out, MANIFEST_FILE), "utf8"));
    const signatures = Object.fromEntries(
      release.artifacts.map((a) => [a.name, readFileSync(join(out, `${a.name}.sig`), "utf8")]),
    );
    const { metadata } = buildUpdateMetadata({
      release,
      signatures,
      baseUrl: "https://downloads.example.org/dimkube",
      pubDate: "2026-11-02T12:00:00Z",
    });
    const metadataText = JSON.stringify(metadata);
    const artifact = readFileSync(join(out, NAME("0.2.0")));
    const accept = (text, bytes) =>
      verifyUpdate({
        metadataText: text,
        current: "0.1.0",
        channel: "stable",
        platform: "windows-x64",
        publicKey: pair.publicKey,
        artifact: bytes,
      });
    assert.equal(accept(metadataText, artifact).version, "0.2.0");
    assert.throws(
      () => accept(metadataText, Buffer.concat([artifact, Buffer.from("x")])),
      UpdateError,
    );
    const swapped = {
      ...metadata,
      platforms: {
        "windows-x86_64": {
          ...metadata.platforms["windows-x86_64"],
          signature: signatures["DimKube_0.2.0_x64_pt-BR.msi"],
        },
      },
    };
    assert.throws(() => accept(JSON.stringify(swapped), artifact), UpdateError);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---- the CI entry point, without a key ----------------------------------------------------

test("the real signer refuses to start without a key from the environment and never prints one", () => {
  assert.throws(() => tauriSigner({ env: {} }), MissingKeyError);
  assert.throws(
    () => tauriSigner({ env: { TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "pw" } }),
    /No signing key/,
  );
  const env = { ...process.env, TAURI_SIGNING_PRIVATE_KEY: "", TAURI_SIGNING_PRIVATE_KEY_PATH: "" };
  const run = spawnSync(process.execPath, ["scripts/release/sign.mjs", "sign", "--dir", tmpdir()], {
    env,
    encoding: "utf8",
  });
  assert.equal(run.status, 3);
  assert.match(run.stderr, /No signing key/);
  assert.match(run.stderr, /distribution stays blocked/);
  const noArgs = spawnSync(process.execPath, ["scripts/release/sign.mjs"], {
    env,
    encoding: "utf8",
  });
  assert.equal(noArgs.status, 2);
  const update = spawnSync(
    process.execPath,
    [
      "scripts/release/update.mjs",
      "verify",
      "--metadata",
      "m.json",
      "--artifact",
      "a.exe",
      "--current",
      "0.1.0",
    ],
    { env: { ...env, DIMKUBE_UPDATER_PUBKEY: "" }, encoding: "utf8" },
  );
  assert.equal(update.status, 3);
  assert.match(update.stderr, /No public key/);
  assert.equal(readdirSync(tmpdir()).includes("SHA256SUMS.sig"), false);
});

// ---- the command line, end to end ---------------------------------------------------------

test("the command line verifies, signs-checks and builds update metadata the same way the functions do", async () => {
  const pair = newKeyPair();
  const { root, out } = await preparedRelease();
  const keyFile = join(root, "trusted.pub");
  writeFileSync(keyFile, pair.publicKey);
  const env = { ...process.env, DIMKUBE_UPDATER_PUBKEY: "" };
  const cli = (script, ...args) =>
    spawnSync(process.execPath, [`scripts/release/${script}.mjs`, ...args], {
      env,
      encoding: "utf8",
    });
  try {
    const plain = cli("prepare", "verify", out);
    assert.equal(plain.status, 0);
    assert.match(plain.stdout, /integrity only/);
    const needKey = cli("prepare", "verify", out, "--pubkey-file", keyFile);
    assert.equal(needKey.status, 1, "an unsigned release does not satisfy a required key");
    assert.match(needKey.stderr, /unsigned/);

    await signRelease({ dir: out, publicKey: pair.publicKey, signer: memorySigner(pair) });
    const trusted = cli("prepare", "verify", out, "--pubkey-file", keyFile);
    assert.equal(trusted.status, 0, trusted.stderr);
    assert.match(trusted.stdout, /by the trusted key/);
    const envKey = spawnSync(process.execPath, ["scripts/release/prepare.mjs", "verify", out], {
      env: { ...process.env, DIMKUBE_UPDATER_PUBKEY: pair.wrappedPublicKey },
      encoding: "utf8",
    });
    assert.equal(envKey.status, 0, envKey.stderr);
    const noKey = cli("prepare", "verify", out);
    assert.equal(noKey.status, 1);
    assert.match(noKey.stderr, /authenticity is unproven/);
    const other = join(root, "other.pub");
    writeFileSync(other, newKeyPair().publicKey);
    assert.equal(cli("prepare", "verify", out, "--pubkey-file", other).status, 1);

    const date = "2026-11-02T12:00:00Z";
    const built = cli(
      "update",
      "build",
      "--dir",
      out,
      "--base-url",
      "https://downloads.example.org/dimkube",
      "--pub-date",
      date,
      "--out",
      join(root, "update"),
    );
    assert.equal(built.status, 0, built.stderr);
    // Without --out the metadata goes beside the release directory, so the directory still verifies.
    const sibling = cli(
      "update",
      "build",
      "--dir",
      out,
      "--base-url",
      "https://downloads.example.org/dimkube",
      "--pub-date",
      date,
    );
    assert.equal(sibling.status, 0, sibling.stderr);
    assert.ok(existsSync(`${out}-update/latest.json`));
    assert.equal(cli("prepare", "verify", out, "--pubkey-file", keyFile).status, 0);
    const latest = join(root, "update", "latest.json");
    assert.ok(existsSync(latest));
    const installerFile = join(out, NAME("0.2.0"));
    const accept = cli(
      "update",
      "verify",
      "--metadata",
      latest,
      "--artifact",
      installerFile,
      "--current",
      "0.1.0",
      "--pubkey-file",
      keyFile,
    );
    assert.equal(accept.status, 0, accept.stderr);
    assert.match(accept.stdout, /Update accepted: DimKube_0\.2\.0_x64-setup\.exe 0\.2\.0/);
    const older = cli(
      "update",
      "verify",
      "--metadata",
      latest,
      "--artifact",
      installerFile,
      "--current",
      "0.2.0",
      "--pubkey-file",
      keyFile,
    );
    assert.equal(older.status, 1);
    assert.match(older.stderr, /not newer/);
    const wrongKey = cli(
      "update",
      "verify",
      "--metadata",
      latest,
      "--artifact",
      installerFile,
      "--current",
      "0.1.0",
      "--pubkey-file",
      other,
    );
    assert.equal(wrongKey.status, 1);
    assert.match(wrongKey.stderr, /Package rejected/);
    writeFileSync(installerFile, "tampered");
    const tampered = cli(
      "update",
      "verify",
      "--metadata",
      latest,
      "--artifact",
      installerFile,
      "--current",
      "0.1.0",
      "--pubkey-file",
      keyFile,
    );
    assert.equal(tampered.status, 1);
    assert.match(tampered.stderr, /does not match the file/);
    assert.equal(
      cli("prepare", "verify", out, "--pubkey-file", keyFile).status,
      1,
      "the directory no longer verifies either",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
