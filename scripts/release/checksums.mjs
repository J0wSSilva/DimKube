import { createHash } from "node:crypto";
import { createReadStream, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// SHA-256 sums in the `sha256sum` text format ("<hex>  <name>", LF), so a downloader can
// check a package with the tool already on their system. Verification fails closed: a changed,
// missing or unlisted file is an error, and so is a sums file that does not parse.

export const SUMS_FILE = "SHA256SUMS";
// The signature over SHA256SUMS lives next to it and, like it, is not listed in it.
export const SUMS_SIGNATURE_FILE = "SHA256SUMS.sig";
const LINE = /^([0-9a-f]{64}) {2}([^\s*/\\][^/\\\r\n]*)$/;

export function sha256File(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(path)
      .on("error", reject)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("hex")));
  });
}

export function sha256Text(text) {
  return createHash("sha256").update(text).digest("hex");
}

export function formatSums(entries) {
  const names = new Set();
  for (const { name, sha256 } of entries) {
    if (!/^[0-9a-f]{64}$/.test(sha256)) throw Error(`Not a SHA-256 digest for ${name}`);
    if (!LINE.test(`${sha256}  ${name}`)) throw Error(`Unsupported file name in sums: ${name}`);
    if (names.has(name)) throw Error(`Duplicate file name in sums: ${name}`);
    names.add(name);
  }
  return `${[...entries]
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .map(({ name, sha256 }) => `${sha256}  ${name}`)
    .join("\n")}\n`;
}

export function parseSums(text) {
  const entries = [];
  const seen = new Set();
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (lines.length === 0) throw Error("The sums file is empty");
  lines.forEach((line, index) => {
    const match = LINE.exec(line);
    if (!match) throw Error(`Malformed sums line ${index + 1}`);
    if (seen.has(match[2])) throw Error(`Duplicate file name in sums: ${match[2]}`);
    seen.add(match[2]);
    entries.push({ sha256: match[1], name: match[2] });
  });
  return entries;
}

export function listFiles(dir) {
  return readdirSync(dir)
    .filter(
      (name) =>
        name !== SUMS_FILE && name !== SUMS_SIGNATURE_FILE && statSync(join(dir, name)).isFile(),
    )
    .sort();
}

export async function createSums(dir) {
  const entries = [];
  for (const name of listFiles(dir)) {
    entries.push({ name, sha256: await sha256File(join(dir, name)) });
  }
  if (entries.length === 0) throw Error(`No files to checksum in ${dir}`);
  const text = formatSums(entries);
  writeFileSync(join(dir, SUMS_FILE), text);
  return entries;
}

export async function verifySums(dir) {
  const failures = [];
  let entries;
  try {
    entries = parseSums(readFileSync(join(dir, SUMS_FILE), "utf8"));
  } catch (error) {
    return [error.code === "ENOENT" ? `${SUMS_FILE} is missing` : error.message];
  }
  const listed = new Set(entries.map((entry) => entry.name));
  for (const { name, sha256 } of entries) {
    let actual;
    try {
      actual = await sha256File(join(dir, name));
    } catch {
      failures.push(`${name}: listed but missing`);
      continue;
    }
    if (actual !== sha256) failures.push(`${name}: checksum mismatch`);
  }
  for (const name of listFiles(dir)) {
    if (!listed.has(name)) failures.push(`${name}: present but not listed in ${SUMS_FILE}`);
  }
  return failures;
}

if (process.argv[1]?.replaceAll("\\", "/").endsWith("/checksums.mjs")) {
  const [command, dir] = process.argv.slice(2);
  if (!["create", "verify"].includes(command) || !dir) {
    console.error("Usage: node scripts/release/checksums.mjs <create|verify> <directory>");
    process.exit(2);
  }
  if (command === "create") {
    const entries = await createSums(dir);
    console.log(`${SUMS_FILE}: ${entries.length} files`);
  } else {
    const failures = await verifySums(dir);
    if (failures.length) {
      console.error(failures.join("\n"));
      process.exit(1);
    }
    console.log(`${SUMS_FILE}: every file matches and every file is listed.`);
  }
}
