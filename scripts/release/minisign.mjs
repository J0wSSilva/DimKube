import { createHash, createPublicKey, verify } from "node:crypto";

// Verification of minisign signatures, the format `tauri signer sign` writes and the one the
// Tauri updater checks. Only verification lives here: the app and the repository never hold a
// private key, signing happens in CI with a key from the vault. Verification fails closed: every
// malformed, mismatched or unsigned input is an Error, never a silent `false`.
//
// Layout (minisign.org):
//   public key  "untrusted comment: …" / base64( "Ed" | key id (8) | Ed25519 key (32) )
//   signature   "untrusted comment: …" / base64( "ED"|"Ed" | key id (8) | signature (64) )
//               "trusted comment: …"   / base64( global signature (64) )
// "ED" signs BLAKE2b-512(file), "Ed" signs the file itself. The global signature covers the file
// signature plus the trusted comment, so the comment cannot be rewritten without the key.
// Tauri wraps both text files once more in base64 (the `pubkey` setting and the `.sig` files).

const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const UNTRUSTED = "untrusted comment:";
const TRUSTED = "trusted comment:";

export class SignatureError extends Error {
  constructor(message) {
    super(message);
    this.name = "SignatureError";
  }
}

const strictBase64 = /^[A-Za-z0-9+/]+={0,2}$/;

function decode(line, length, what) {
  const text = (line ?? "").trim();
  if (!strictBase64.test(text)) throw new SignatureError(`${what} is not base64`);
  const bytes = Buffer.from(text, "base64");
  if (bytes.length !== length) {
    throw new SignatureError(`${what} has ${bytes.length} bytes, expected ${length}`);
  }
  return bytes;
}

// The text is either the minisign file itself or Tauri's base64 wrapper around it.
export function unwrapTauri(text) {
  const raw = String(text).replaceAll("\r\n", "\n");
  if (raw.startsWith(UNTRUSTED)) return raw;
  const compact = raw.replace(/\s+/g, "");
  if (!strictBase64.test(compact))
    throw new SignatureError("Not a minisign file nor base64 of one");
  const inner = Buffer.from(compact, "base64").toString("utf8").replaceAll("\r\n", "\n");
  if (!inner.startsWith(UNTRUSTED))
    throw new SignatureError("The base64 text is not a minisign file");
  return inner;
}

export function parsePublicKey(text) {
  const lines = unwrapTauri(text).split("\n").filter(Boolean);
  if (lines.length !== 2) throw new SignatureError("A minisign public key has two lines");
  const body = decode(lines[1], 42, "The public key");
  if (body.subarray(0, 2).toString("latin1") !== "Ed") {
    throw new SignatureError("The public key is not an Ed25519 minisign key");
  }
  const keyId = body.subarray(2, 10);
  const raw = body.subarray(10);
  const key = createPublicKey({
    key: Buffer.concat([SPKI_ED25519_PREFIX, raw]),
    format: "der",
    type: "spki",
  });
  return { keyId: keyId.toString("hex"), key };
}

export function parseSignature(text) {
  const lines = unwrapTauri(text).split("\n");
  while (lines.at(-1) === "") lines.pop();
  if (lines.length !== 4) throw new SignatureError("A minisign signature has four lines");
  if (!lines[0].startsWith(UNTRUSTED)) throw new SignatureError("Missing untrusted comment");
  if (!lines[2].startsWith(TRUSTED)) throw new SignatureError("Missing trusted comment");
  const body = decode(lines[1], 74, "The signature");
  const algorithm = body.subarray(0, 2).toString("latin1");
  if (algorithm !== "ED" && algorithm !== "Ed") {
    throw new SignatureError(`Unsupported signature algorithm ${JSON.stringify(algorithm)}`);
  }
  return {
    prehashed: algorithm === "ED",
    keyId: body.subarray(2, 10).toString("hex"),
    signature: body.subarray(10),
    trustedComment: lines[2].slice(TRUSTED.length).replace(/^ /, ""),
    globalSignature: decode(lines[3], 64, "The global signature"),
  };
}

// Throws unless `signatureText` is a valid signature of `data` by `publicKeyText`; returns the
// trusted comment (the signer's own statement, authenticated by the key) on success.
export function verifyMinisign(data, signatureText, publicKeyText) {
  const message = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const pub = parsePublicKey(publicKeyText);
  const sig = parseSignature(signatureText);
  if (sig.keyId !== pub.keyId) {
    throw new SignatureError(`Signed with key ${sig.keyId}, the trusted key is ${pub.keyId}`);
  }
  const signed = sig.prehashed ? createHash("blake2b512").update(message).digest() : message;
  if (!verify(null, signed, pub.key, sig.signature)) {
    throw new SignatureError("The signature does not match the file");
  }
  const global = Buffer.concat([sig.signature, Buffer.from(sig.trustedComment, "utf8")]);
  if (!verify(null, global, pub.key, sig.globalSignature)) {
    throw new SignatureError("The trusted comment does not match its signature");
  }
  return sig.trustedComment;
}

export function keyIdOf(publicKeyText) {
  return parsePublicKey(publicKeyText).keyId;
}
