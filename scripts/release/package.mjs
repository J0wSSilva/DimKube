import { mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { buildReleaseDocuments, releaseVersion } from "./prepare.mjs";
import { DEB_DOC_DIR, NOTICES_NAME, TARGETS } from "./targets.mjs";

// `npm run release:package`. Generates the third-party notices first and gives them to
// `tauri build` as a bundle resource, so the installer carries them (they used to
// exist only in the release directory). On Windows and macOS the resource is added through `--config`, not through
// tauri.conf.json, because Tauri insists that a listed resource exists even for `cargo check`.
// Everything after `--` on the command line goes to `tauri build` (for example `--bundles nsis`).

export const STAGING = "src-tauri/target/release-resources";

export function hostTarget(platform = process.platform, arch = process.arch) {
  const key = `${{ win32: "windows", linux: "linux", darwin: "macos" }[platform]}-${arch === "arm64" ? "arm64" : "x64"}`;
  if (!TARGETS[key]) throw Error(`No release target for ${platform}/${arch}`);
  return key;
}

export function stageNotices({ root = ".", target = hostTarget() } = {}) {
  const { notices } = buildReleaseDocuments({ root, target, version: releaseVersion(root) });
  const dir = resolve(root, STAGING);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, NOTICES_NAME);
  writeFileSync(file, notices.text);
  return { file, notices };
}

// Windows and macOS carry the notices as a bundle resource next to the program. The .deb installs
// them under /usr/share/doc/dim-kube, where Debian users look for legal
// files; there the licence itself comes from tauri.linux.conf.json (bundle.linux.deb.files).
export function bundleConfig(file, target = hostTarget()) {
  if (TARGETS[target]?.os === "linux") {
    return { bundle: { linux: { deb: { files: { [`${DEB_DOC_DIR}/${NOTICES_NAME}`]: file } } } } };
  }
  return { bundle: { resources: { [file]: NOTICES_NAME } } };
}

if (process.argv[1]?.replaceAll("\\", "/").endsWith("/package.mjs")) {
  const target = hostTarget();
  const { file, notices } = stageNotices({ target });
  console.log(
    `Staged ${NOTICES_NAME} (${notices.shipped.length} runtime components) for the installer.`,
  );
  const run = spawnSync(
    process.execPath,
    [
      "node_modules/@tauri-apps/cli/tauri.js",
      "build",
      "--config",
      JSON.stringify(bundleConfig(file, target)),
      ...process.argv.slice(2),
    ],
    { stdio: "inherit" },
  );
  process.exit(run.status ?? 1);
}
