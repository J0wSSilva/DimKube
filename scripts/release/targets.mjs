// The release targets and the package files each one must produce. Only `windows-x64`
// has been generated on a real machine; the other two are configuration that has never run.
// The patterns are the file names the Tauri 2 bundler writes (productName, version, arch).

export const PRODUCT = "DimKube";

export const TARGETS = {
  "windows-x64": {
    os: "windows",
    triple: "x86_64-pc-windows-msvc",
    runner: "windows-2025",
    executed: true,
    bundles: [
      { kind: "nsis", dir: "nsis", pattern: /^DimKube_(\d[^_]*)_x64-setup\.exe$/ },
      { kind: "msi", dir: "msi", pattern: /^DimKube_(\d[^_]*)_x64_[A-Za-z-]+\.msi$/ },
    ],
  },
  "linux-x64": {
    os: "linux",
    triple: "x86_64-unknown-linux-gnu",
    runner: "ubuntu-24.04",
    executed: false,
    bundles: [{ kind: "deb", dir: "deb", pattern: /^DimKube_(\d[^_]*)_amd64\.deb$/ }],
  },
  "macos-arm64": {
    os: "macos",
    triple: "aarch64-apple-darwin",
    runner: "macos-15",
    executed: false,
    bundles: [{ kind: "dmg", dir: "dmg", pattern: /^DimKube_(\d[^_]*)_aarch64\.dmg$/ }],
  },
};

// The third-party notices travel inside the installer under this name.
export const NOTICES_NAME = "THIRD-PARTY-NOTICES.txt";

// The .deb is named after productName ("DimKube" -> "dim-kube") and keeps
// its legal files here. `copyright` is the Apache-2.0 text (Debian policy name); the notices are
// staged at build time by package.mjs. tauri.linux.conf.json lists the licence; keep both in sync.
export const DEB_PACKAGE = "dim-kube";
export const DEB_DOC_DIR = `/usr/share/doc/${DEB_PACKAGE}`;
