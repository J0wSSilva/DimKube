import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { SUMS_FILE, SUMS_SIGNATURE_FILE, createSums } from "./checksums.mjs";
import { SignatureError, keyIdOf, verifyMinisign } from "./minisign.mjs";
import { MANIFEST_FILE, verifyRelease } from "./prepare.mjs";
import { parseTrustedComment } from "./update.mjs";

// Adds the updater signatures to a prepared release directory. The private key is
// never read here: the signer is a function, and the real one (`tauriSigner`) hands the work to
// `tauri signer sign`, which takes the key and its password from the environment of a CI job
// (TAURI_SIGNING_PRIVATE_KEY[_PATH], TAURI_SIGNING_PRIVATE_KEY_PASSWORD). Nothing here creates,
// stores or logs a key, and the repository holds none.
//
// What it writes, in this order: `<package>.sig` for each package, the manifest (signed: true, key
// id, one entry per signature), a new SHA256SUMS (now listing the signatures), and
// SHA256SUMS.sig, the signature over SHA256SUMS that authenticates everything the sums list. Every
// signature is verified against the trusted public key at once, so a wrong key or a broken signer
// stops the run before anything is claimed signed.

const TAURI_CLI = "node_modules/@tauri-apps/cli/tauri.js";

export const SIGNING_ENV = ["TAURI_SIGNING_PRIVATE_KEY", "TAURI_SIGNING_PRIVATE_KEY_PATH"];

export class MissingKeyError extends Error {
  constructor() {
    super(
      `No signing key: set ${SIGNING_ENV.join(" or ")} (and TAURI_SIGNING_PRIVATE_KEY_PASSWORD) from the CI vault. ` +
        "The maintainer has not provided a key and none exists in this repository, so distribution stays blocked.",
    );
    this.name = "MissingKeyError";
  }
}

// Signs one file with the Tauri CLI; returns the signature text (the base64 form the updater reads).
export function tauriSigner({ env = process.env, cli = TAURI_CLI } = {}) {
  if (!SIGNING_ENV.some((name) => env[name])) throw new MissingKeyError();
  return (path, { version }) => {
    const run = spawnSync(
      process.execPath,
      [cli, "signer", "sign", "--app-version", version, path],
      { env, encoding: "utf8" },
    );
    if (run.status !== 0 || !existsSync(`${path}.sig`)) {
      // The CLI's own message can name the key location; it never prints the key.
      throw Error(`tauri signer sign failed for ${path} (exit ${run.status})`);
    }
    return readFileSync(`${path}.sig`, "utf8");
  };
}

export async function signRelease({ dir, publicKey, signer }) {
  const keyId = keyIdOf(publicKey);
  const manifestPath = join(dir, MANIFEST_FILE);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (manifest.signed !== false) throw Error("The release is already signed");
  const before = await verifyRelease(dir);
  if (before.length) throw Error(`The release directory is not sound:\n${before.join("\n")}`);
  if (manifest.dirty) throw Error("A release built from a dirty tree is never signed");

  const sign = async (name, version) => {
    const path = join(dir, name);
    const text = await signer(path, { version });
    let comment;
    try {
      comment = verifyMinisign(readFileSync(path), text, publicKey);
    } catch (error) {
      if (error instanceof SignatureError) {
        throw Error(
          `${name}: the signer's output does not verify against the trusted key: ${error.message}`,
        );
      }
      throw error;
    }
    const bound = parseTrustedComment(comment);
    if (bound.get("file") !== name || bound.get("version") !== version) {
      throw Error(`${name}: the signature is not bound to this file name and version`);
    }
    writeFileSync(`${path}.sig`, text.endsWith("\n") ? text : `${text}\n`);
    return text;
  };

  const signatures = [];
  for (const { name } of manifest.artifacts) {
    await sign(name, manifest.version);
    signatures.push(`${name}.sig`);
  }
  const signed = {
    ...manifest,
    signed: true,
    signing: {
      scheme: "minisign Ed25519 (BLAKE2b-512 prehashed), as written by tauri signer sign",
      keyId,
      packageSignatures: signatures,
      sumsSignature: SUMS_SIGNATURE_FILE,
      notes:
        "These are updater signatures. Authenticode and notarisation are separate and are not claimed here.",
    },
  };
  writeFileSync(manifestPath, `${JSON.stringify(signed, null, 2)}\n`);
  await createSums(dir);
  await sign(SUMS_FILE, manifest.version);
  // The signature of SHA256SUMS sits beside it, not in it; sign() wrote SHA256SUMS.sig.
  const after = await verifyRelease(dir, { publicKey });
  if (after.length) throw Error(`The signed directory does not verify:\n${after.join("\n")}`);
  return { keyId, signatures: [...signatures, SUMS_SIGNATURE_FILE] };
}

if (process.argv[1]?.replaceAll("\\", "/").endsWith("/sign.mjs")) {
  const [command, ...rest] = process.argv.slice(2);
  const args = {};
  for (let i = 0; i < rest.length; i += 2) args[rest[i].replace(/^--/, "")] = rest[i + 1];
  try {
    if (command !== "sign" || !args.dir) {
      console.error(
        "Usage: node scripts/release/sign.mjs sign --dir <release dir> [--pubkey-file FILE]\n" +
          "The private key comes from TAURI_SIGNING_PRIVATE_KEY[_PATH] and the public key from DIMKUBE_UPDATER_PUBKEY or --pubkey-file.",
      );
      process.exit(2);
    }
    const signer = tauriSigner();
    const publicKey = args["pubkey-file"]
      ? readFileSync(args["pubkey-file"], "utf8")
      : process.env.DIMKUBE_UPDATER_PUBKEY;
    if (!publicKey) {
      console.error("No trusted public key: set DIMKUBE_UPDATER_PUBKEY or pass --pubkey-file.");
      process.exit(3);
    }
    const result = await signRelease({ dir: resolve(args.dir), publicKey, signer });
    console.log(`Signed with key ${result.keyId}: ${result.signatures.join(", ")}`);
  } catch (error) {
    console.error(error.message);
    process.exit(error instanceof MissingKeyError ? 3 : 1);
  }
}
