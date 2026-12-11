import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";

// A minisign signer for tests only. Keys live in memory for the length of one test and are
// never written anywhere; the repository holds no signing key. The output matches what
// `tauri signer sign --app-version` writes (see the official-signer vector in signing.test.mjs).

export function newKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  const keyId = randomBytes(8);
  const text = `untrusted comment: minisign public key: ${Buffer.from(keyId).reverse().toString("hex").toUpperCase()}\n${Buffer.concat([Buffer.from("Ed"), keyId, raw]).toString("base64")}\n`;
  return {
    privateKey,
    keyId,
    publicKey: text,
    wrappedPublicKey: Buffer.from(text).toString("base64"),
  };
}

// Returns the signature text for `bytes`. `comment` is the trusted comment; `legacy` signs the
// bytes directly ("Ed") instead of their BLAKE2b-512 hash ("ED").
export function signBytes(pair, bytes, { comment, legacy = false, wrap = true } = {}) {
  const message = legacy ? bytes : createHash("blake2b512").update(bytes).digest();
  const signature = sign(null, message, pair.privateKey);
  const trusted = Buffer.from(comment, "utf8");
  const global = sign(null, Buffer.concat([signature, trusted]), pair.privateKey);
  const body = Buffer.concat([Buffer.from(legacy ? "Ed" : "ED"), pair.keyId, signature]);
  const text = `untrusted comment: signature from tauri secret key\n${body.toString("base64")}\ntrusted comment: ${comment}\n${global.toString("base64")}\n`;
  return wrap ? Buffer.from(text).toString("base64") : text;
}

// A signer for sign.mjs: binds the file name and version the way `--app-version` does.
export function memorySigner(pair, over = {}) {
  return async (path, { version }) =>
    signBytes(pair, readFileSync(path), {
      comment: `timestamp:1\tfile:${over.file ?? basename(path)}\tversion:${over.version ?? version}`,
    });
}
