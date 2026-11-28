import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SignatureError, verifyMinisign } from "./minisign.mjs";
import { TARGETS } from "./targets.mjs";

// The update metadata and the reference check a client applies to it. The format
// is the Tauri static-JSON one (`version`, `notes`, `pub_date`, `platforms.<os-arch>.{signature,url}`),
// so it works unchanged with `tauri-plugin-updater` the day that plugin is added; the app itself
// does not check for updates in this release (no key, no endpoint, no plugin), so this module is
// what a maintainer runs before publishing and what a future client must agree with.
//
// The rules, each of them a refusal and not a warning:
//   * the metadata is small, valid JSON with a strict semantic version;
//   * the channel gate: `stable` never offers a pre-release;
//   * only a strictly newer version is offered (no downgrade, no replay of the installed one);
//   * the package URL is https, carries no credentials, query or fragment, and names exactly the
//     package file of that version;
//   * the package bytes carry a signature by the trusted key, and the signature is bound (inside its
//     authenticated trusted comment) to that same file name and version, so a valid old signature
//     cannot be paired with new metadata.

export const MAX_METADATA_BYTES = 64 * 1024;
export const CHANNELS = ["stable", "prerelease"];
// What each Tauri updater platform key points at. The NSIS installer is the Windows update package.
export const UPDATE_PLATFORMS = {
  "windows-x64": { key: "windows-x86_64", bundle: "nsis" },
};

const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?$/;

export class UpdateError extends Error {
  constructor(message) {
    super(message);
    this.name = "UpdateError";
  }
}

export function parseSemver(version) {
  const match = typeof version === "string" ? SEMVER.exec(version) : null;
  if (!match) throw new UpdateError(`Not a semantic version: ${JSON.stringify(version)}`);
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] ? match[4].split(".") : [],
  };
}

// SemVer 2.0.0 precedence (build metadata is not accepted at all).
export function compareSemver(a, b) {
  const x = parseSemver(a);
  const y = parseSemver(b);
  for (const part of ["major", "minor", "patch"]) {
    if (x[part] !== y[part]) return x[part] < y[part] ? -1 : 1;
  }
  if (x.pre.length === 0 || y.pre.length === 0) {
    return x.pre.length === y.pre.length ? 0 : x.pre.length === 0 ? 1 : -1;
  }
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) < Number(q) ? -1 : 1;
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

export const channelOf = (version) => (parseSemver(version).pre.length ? "prerelease" : "stable");

// "timestamp:1793646190<TAB>file:name<TAB>version:0.1.1", as `tauri signer sign --app-version` writes it.
export function parseTrustedComment(comment) {
  const fields = new Map();
  for (const part of String(comment).split("\t")) {
    const at = part.indexOf(":");
    if (at > 0) fields.set(part.slice(0, at), part.slice(at + 1));
  }
  return fields;
}

function packagePattern(platform) {
  const definition = TARGETS[platform];
  const bundle = definition?.bundles.find((b) => b.kind === UPDATE_PLATFORMS[platform]?.bundle);
  if (!bundle) throw new UpdateError(`No update package is defined for ${platform}`);
  return bundle.pattern;
}

function packageUrl(text, platform, version) {
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new UpdateError(`The package URL is not a URL: ${JSON.stringify(text)}`);
  }
  if (url.protocol !== "https:") throw new UpdateError("The package URL must use https");
  if (url.username || url.password) throw new UpdateError("The package URL carries credentials");
  if (url.search || url.hash) throw new UpdateError("The package URL has a query or fragment");
  const file = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
  const found = packagePattern(platform).exec(file)?.[1];
  if (found !== version) {
    throw new UpdateError(`The package URL names ${JSON.stringify(file)}, not version ${version}`);
  }
  return { url: url.href, file };
}

// Metadata-only checks (no package bytes yet): what a client can decide before it downloads.
export function checkUpdateMetadata({ metadataText, current, channel = "stable", platform }) {
  if (!CHANNELS.includes(channel)) throw new UpdateError(`Unknown channel ${channel}`);
  if (!UPDATE_PLATFORMS[platform]) throw new UpdateError(`Unknown platform ${platform}`);
  if (Buffer.byteLength(metadataText) > MAX_METADATA_BYTES) {
    throw new UpdateError(`The update metadata is larger than ${MAX_METADATA_BYTES} bytes`);
  }
  let metadata;
  try {
    metadata = JSON.parse(metadataText);
  } catch {
    throw new UpdateError("The update metadata is not JSON");
  }
  if (metadata === null || typeof metadata !== "object" || Array.isArray(metadata)) {
    throw new UpdateError("The update metadata is not an object");
  }
  const version = metadata.version;
  parseSemver(version);
  if (channel === "stable" && channelOf(version) === "prerelease") {
    throw new UpdateError(`The stable channel never offers the pre-release ${version}`);
  }
  if (compareSemver(version, current) <= 0) {
    throw new UpdateError(`Version ${version} is not newer than the installed ${current}`);
  }
  const entry = metadata.platforms?.[UPDATE_PLATFORMS[platform].key];
  if (!entry || typeof entry.url !== "string" || typeof entry.signature !== "string") {
    throw new UpdateError(`No signed package for ${UPDATE_PLATFORMS[platform].key}`);
  }
  const { url, file } = packageUrl(entry.url, platform, version);
  return { version, url, file, signature: entry.signature };
}

// Full check: metadata, then the package bytes against the trusted key. Returns what to install.
export function verifyUpdate({ metadataText, current, channel, platform, publicKey, artifact }) {
  const offer = checkUpdateMetadata({ metadataText, current, channel, platform });
  let comment;
  try {
    comment = verifyMinisign(artifact, offer.signature, publicKey);
  } catch (error) {
    if (error instanceof SignatureError)
      throw new UpdateError(`Package rejected: ${error.message}`);
    throw error;
  }
  const bound = parseTrustedComment(comment);
  if (bound.get("file") !== offer.file) {
    throw new UpdateError(
      `Package rejected: signed as ${JSON.stringify(bound.get("file"))}, offered as ${JSON.stringify(offer.file)}`,
    );
  }
  if (bound.get("version") !== offer.version) {
    throw new UpdateError(
      `Package rejected: the signature is bound to version ${bound.get("version") ?? "(none)"}, the metadata says ${offer.version}`,
    );
  }
  return { version: offer.version, url: offer.url, file: offer.file, bytes: artifact.length };
}

// Builds the metadata for one channel from a prepared AND signed release directory's manifest.
export function buildUpdateMetadata({ release, signatures, baseUrl, notes = "", pubDate }) {
  if (release.signed !== true) throw new UpdateError("The release is not signed");
  const platform = release.target;
  const update = UPDATE_PLATFORMS[platform];
  if (!update) throw new UpdateError(`${platform} has no update package`);
  const artifact = release.artifacts.find((a) => a.kind === update.bundle);
  if (!artifact) throw new UpdateError(`The release has no ${update.bundle} package`);
  const signature = signatures[artifact.name];
  if (!signature) throw new UpdateError(`No signature for ${artifact.name}`);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(pubDate ?? "")) {
    throw new UpdateError("pub_date must be an RFC 3339 UTC time such as 2026-11-02T12:00:00Z");
  }
  let base;
  try {
    base = new URL(baseUrl);
  } catch {
    throw new UpdateError("The base URL is not a URL");
  }
  if (base.protocol !== "https:") throw new UpdateError("The base URL must use https");
  const prefix = base.href.replace(/\/+$/, "");
  const metadata = {
    version: release.version,
    notes,
    pub_date: pubDate,
    platforms: {
      [update.key]: {
        signature: signature.trim(),
        url: `${prefix}/v${release.version}/${encodeURIComponent(artifact.name)}`,
      },
    },
  };
  return { metadata, channel: channelOf(release.version) };
}

export const METADATA_FILES = { stable: "latest.json", prerelease: "prerelease.json" };

if (process.argv[1]?.replaceAll("\\", "/").endsWith("/update.mjs")) {
  const [command, ...rest] = process.argv.slice(2);
  const args = {};
  for (let i = 0; i < rest.length; i += 2) args[rest[i].replace(/^--/, "")] = rest[i + 1];
  const keyText = () => {
    const text = args["pubkey-file"]
      ? readFileSync(args["pubkey-file"], "utf8")
      : process.env.DIMKUBE_UPDATER_PUBKEY;
    if (!text) {
      console.error(
        "No public key: pass --pubkey-file or set DIMKUBE_UPDATER_PUBKEY (no key exists in this repository).",
      );
      process.exit(3);
    }
    return text;
  };
  try {
    if (command === "build" && args.dir && args["base-url"] && args["pub-date"]) {
      const release = JSON.parse(readFileSync(join(args.dir, "release-manifest.json"), "utf8"));
      const signatures = Object.fromEntries(
        release.artifacts.map((a) => [
          a.name,
          readFileSync(join(args.dir, `${a.name}.sig`), "utf8"),
        ]),
      );
      const notes = args.notes ? readFileSync(args.notes, "utf8").trim() : "";
      const { metadata, channel } = buildUpdateMetadata({
        release,
        signatures,
        baseUrl: args["base-url"],
        notes,
        pubDate: args["pub-date"],
      });
      // Beside the release directory, never inside it: SHA256SUMS lists every file of that directory.
      mkdirSync(args.out ?? `${args.dir.replace(/[\/]+$/, "")}-update`, { recursive: true });
      const out = join(
        args.out ?? `${args.dir.replace(/[\/]+$/, "")}-update`,
        METADATA_FILES[channel],
      );
      writeFileSync(out, `${JSON.stringify(metadata, null, 2)}\n`);
      console.log(`Wrote ${out} (channel ${channel}, version ${release.version}).`);
    } else if (command === "verify" && args.metadata && args.artifact && args.current) {
      const platform = args.platform ?? "windows-x64";
      const publicKey = keyText();
      const result = verifyUpdate({
        metadataText: readFileSync(args.metadata, "utf8"),
        current: args.current,
        channel: args.channel ?? "stable",
        platform,
        publicKey,
        artifact: readFileSync(args.artifact),
      });
      console.log(`Update accepted: ${result.file} ${result.version} (${result.bytes} bytes).`);
    } else {
      console.error(
        "Usage: node scripts/release/update.mjs build --dir <release dir> --base-url <https://…> --pub-date <YYYY-MM-DDTHH:MM:SSZ> [--notes FILE] [--out DIR, default <release dir>-update]\n       node scripts/release/update.mjs verify --metadata FILE --artifact FILE --current X.Y.Z [--channel stable|prerelease] [--platform windows-x64] [--pubkey-file FILE]",
      );
      process.exit(2);
    }
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
