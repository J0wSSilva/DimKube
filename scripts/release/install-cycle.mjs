import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";

// Install -> update -> uninstall of the NSIS package in a throwaway directory, for the
// maintainer's Windows machine. It starts nothing from the product (dimkube.exe is never run) and
// is built to leave the machine as it found it:
//   * it refuses to start if DimKube is already installed, running, or has shortcuts, or if the
//     chosen directory is not a new empty folder under the system temp directory;
//   * it never reads or changes the user's own data: the app-data folder is only touched when it did
//     not exist beforehand (a synthetic preferences file stands in for the user's), and the
//     WebView2 profile under %LOCALAPPDATA% is only listed (names and sizes), before and after;
//   * every step is compared with a snapshot (registry, shortcuts, files) and a difference fails.
// The checks live here, behind a `host` object, so they are tested against a fake installer.

export const IDENTIFIER = "io.github.j0wssilva.dimkube";
export const SENTINEL = "m13-03-sentinel.json";
// Measured on the NSIS uninstaller: it removes the Uninstall entry but keeps this key, whose
// default value is the install folder. It is the only difference tolerated, and only while the value
// points into the throwaway folder; the cycle removes it afterwards.
export const LEFTOVER_KEY = "HKCU\\Software\\DimKube contributors";
const LEFTOVER_LINES = new Set([
  "HKEY_CURRENT_USER\\Software\\DimKube contributors",
  "HKEY_CURRENT_USER\\Software\\DimKube contributors\\DimKube",
]);
// Windows itself keeps a Start tile cache entry for the app id (`...\Start\TileProperties\W~<id>`)
// once dimkube.exe has run on the machine. The installer never writes it, so it is not a trace of
// an installation and is left out of the registry comparison.
const WINDOWS_TILE_CACHE = /\\Start\\TileProperties\\/i;
const UNINSTALL_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall";

export function installerArgs(dir) {
  // NSIS: /S silent, and /D=<dir> must be the LAST argument, unquoted, even with spaces.
  return ["/S", `/D=${dir}`];
}

export function uninstallerArgs(dir) {
  // `_?=<dir>` makes the NSIS uninstaller run in place and wait, instead of copying itself to %TEMP%.
  return ["/S", `_?=${dir}`];
}

export function assertSafeInstallDir(
  dir,
  { temp = tmpdir(), exists = existsSync, list = readdirSync } = {},
) {
  const resolved = resolve(dir);
  const root = resolve(temp);
  if (
    !resolved.toLowerCase().startsWith(root.toLowerCase() + sep) ||
    relative(root, resolved).includes("..")
  ) {
    throw Error(`${resolved} is not a folder inside ${root}`);
  }
  if (/[\r\n"]/.test(resolved))
    throw Error("The folder name has characters the installer cannot take");
  if (exists(resolved) && list(resolved).length) throw Error(`${resolved} is not empty`);
  return resolved;
}

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Names and sizes only, recursively: enough to prove nobody touched a folder, nothing is read.
export function listing(dir) {
  const rows = [];
  const walk = (current) => {
    for (const name of readdirSync(current).sort()) {
      const path = join(current, name);
      const stat = statSync(path);
      rows.push(`${relative(dir, path)}\t${stat.isDirectory() ? "dir" : stat.size}`);
      if (stat.isDirectory()) walk(path);
    }
  };
  walk(dir);
  return digest(rows.join("\n"));
}

export function realHost(env = process.env) {
  const appData = join(env.APPDATA, IDENTIFIER);
  const localData = join(env.LOCALAPPDATA, IDENTIFIER);
  const reg = (args) => spawnSync("reg", args, { encoding: "utf8" });
  return {
    platform: process.platform,
    appData,
    localData,
    run(program, args) {
      // The one place a package is executed. windowsVerbatimArguments keeps /D=<dir> unquoted.
      const run = spawnSync(program, args, {
        windowsVerbatimArguments: true,
        encoding: "utf8",
        timeout: 300_000,
      });
      return { status: run.status, error: run.error?.message };
    },
    registry() {
      const out = reg(["query", "HKCU\\Software", "/s", "/f", "DimKube", "/k"]).stdout ?? "";
      const apps = reg(["query", UNINSTALL_KEY, "/s", "/f", "DimKube", "/d"]).stdout ?? "";
      return [...out.split(/\r?\n/), ...apps.split(/\r?\n/)]
        .filter((l) => /DimKube/i.test(l) && !WINDOWS_TILE_CACHE.test(l))
        .sort()
        .join("\n");
    },
    leftoverInstallDir() {
      const out = reg(["query", `${LEFTOVER_KEY}\\DimKube`, "/ve"]).stdout ?? "";
      return /REG_SZ\s+(.+?)\s*$/m.exec(out)?.[1];
    },
    deleteLeftover() {
      reg(["delete", LEFTOVER_KEY, "/f"]);
    },
    installedVersion() {
      const out = reg(["query", `${UNINSTALL_KEY}\\DimKube`, "/v", "DisplayVersion"]).stdout ?? "";
      return /DisplayVersion\s+REG_SZ\s+(\S+)/.exec(out)?.[1];
    },
    shortcuts() {
      const roots = [
        join(env.APPDATA, "Microsoft", "Windows", "Start Menu", "Programs"),
        join(env.USERPROFILE ?? "", "Desktop"),
      ];
      return roots
        .flatMap((root) =>
          existsSync(root)
            ? readdirSync(root)
                .filter((n) => /dimkube/i.test(n))
                .map((n) => join(root, n))
            : [],
        )
        .sort();
    },
    processes() {
      return (spawnSync("tasklist", ["/fo", "csv", "/nh"], { encoding: "utf8" }).stdout ?? "")
        .split(/\r?\n/)
        .filter((line) => /^"dimkube\.exe"/i.test(line));
    },
  };
}

// Returns a report; throws on the first failed check after trying to put the machine back.
export function runInstallCycle({
  oldSetup,
  newSetup,
  installDir,
  expectOld,
  expectNew,
  host = realHost(),
}) {
  if (host.platform !== "win32") throw Error("The install cycle is for Windows");
  const dir = assertSafeInstallDir(installDir);
  for (const [label, path] of [
    ["old", oldSetup],
    ["new", newSetup],
  ]) {
    if (!existsSync(path)) throw Error(`The ${label} package ${path} does not exist`);
  }
  const report = { steps: [], skipped: [] };
  const step = (name, detail = "") => report.steps.push(detail ? `${name}: ${detail}` : name);
  const must = (condition, message) => {
    if (!condition) throw Error(message);
  };

  // -- preconditions: nothing of the user's may be involved ---------------------------------
  const registryBefore = host.registry();
  must(registryBefore === "", `DimKube is already registered for this user:\n${registryBefore}`);
  const shortcutsBefore = host.shortcuts();
  must(shortcutsBefore.length === 0, `Shortcuts already exist: ${shortcutsBefore.join(", ")}`);
  must(host.processes().length === 0, "dimkube.exe is running; close it first");
  const localBefore = existsSync(host.localData) ? listing(host.localData) : "absent";
  const appDataExisted = existsSync(host.appData);
  if (appDataExisted)
    report.skipped.push(
      "app-data preservation check: the folder already holds user data, so no stand-in file was written",
    );
  step("preconditions", "not installed, no shortcuts, not running");

  let installed = false;
  let createdAppData = false;
  let leftover = false;
  try {
    // -- install the old version ------------------------------------------------------------
    const first = host.run(oldSetup, installerArgs(dir));
    must(first.status === 0, `The old installer exited with ${first.status} ${first.error ?? ""}`);
    installed = true;
    must(existsSync(join(dir, "dimkube.exe")), "dimkube.exe is not in the install folder");
    must(existsSync(join(dir, "uninstall.exe")), "uninstall.exe is not in the install folder");
    must(
      existsSync(join(dir, "THIRD-PARTY-NOTICES.txt")),
      "the third-party notices are not in the install folder",
    );
    const notices = readFileSync(join(dir, "THIRD-PARTY-NOTICES.txt"), "utf8");
    must(
      /Bill Avery/.test(notices) && /Dropbox/.test(notices),
      "the installed notices lack the M13-03 licence texts",
    );
    must(
      host.installedVersion() === expectOld,
      `registered version is ${host.installedVersion()}, expected ${expectOld}`,
    );
    const exeBefore = digest(readFileSync(join(dir, "dimkube.exe")));
    const shortcutsInstalled = host.shortcuts();
    step("install", `${expectOld} into the throwaway folder; notices present`);

    // -- a stand-in for the user's preferences ---------------------------------------------
    const stand = JSON.stringify({
      schema: "m13-03 stand-in",
      note: "synthetic, not a real preference",
    });
    if (!appDataExisted) {
      mkdirSync(host.appData, { recursive: true });
      createdAppData = true;
      writeFileSync(join(host.appData, SENTINEL), stand);
    }

    // -- update in place ------------------------------------------------------------------
    const second = host.run(newSetup, installerArgs(dir));
    must(
      second.status === 0,
      `The new installer exited with ${second.status} ${second.error ?? ""}`,
    );
    must(
      host.installedVersion() === expectNew,
      `registered version is ${host.installedVersion()}, expected ${expectNew}`,
    );
    must(existsSync(join(dir, "dimkube.exe")), "dimkube.exe vanished in the update");
    must(existsSync(join(dir, "THIRD-PARTY-NOTICES.txt")), "the notices vanished in the update");
    must(
      host.shortcuts().join("|") === shortcutsInstalled.join("|"),
      "the update changed the shortcuts",
    );
    const exeAfter = digest(readFileSync(join(dir, "dimkube.exe")));
    step(
      "update",
      `${expectOld} -> ${expectNew} over the same folder; dimkube.exe ${exeBefore === exeAfter ? "unchanged" : "replaced"}`,
    );
    if (createdAppData) {
      must(
        existsSync(join(host.appData, SENTINEL)) &&
          readFileSync(join(host.appData, SENTINEL), "utf8") === stand,
        "the update changed the preferences stand-in",
      );
      step("preferences", "the stand-in file survived the update byte for byte");
    }

    // -- uninstall -------------------------------------------------------------------------
    const gone = host.run(join(dir, "uninstall.exe"), uninstallerArgs(dir));
    must(gone.status === 0, `The uninstaller exited with ${gone.status} ${gone.error ?? ""}`);
    installed = false;
    must(!existsSync(join(dir, "dimkube.exe")), "dimkube.exe is still there after uninstall");
    // The notices are installed by the package, so the uninstaller must remove them.
    // `uninstall.exe` itself stays in this mode (`_?=` keeps the uninstaller from deleting itself);
    // nothing else may.
    must(
      !existsSync(join(dir, "THIRD-PARTY-NOTICES.txt")),
      "THIRD-PARTY-NOTICES.txt is still in the install folder after uninstall",
    );
    const remains = readdirSync(dir).filter((name) => name.toLowerCase() !== "uninstall.exe");
    must(remains.length === 0, `the uninstaller left files behind: ${remains.join(", ")}`);
    const registryNow = host.registry();
    const registryAfter = registryNow
      .split("\n")
      .filter((line) => !LEFTOVER_LINES.has(line))
      .join("\n");
    must(registryAfter === registryBefore, `registry differs after uninstall:\n${registryAfter}`);
    if (registryNow !== registryAfter) {
      const where = host.leftoverInstallDir?.();
      must(
        where?.toLowerCase() === dir.toLowerCase(),
        `the leftover registry key points at ${where}, not at the throwaway folder`,
      );
      leftover = true;
      report.skipped.push(
        "finding: the NSIS uninstaller leaves HKCU\\Software\\DimKube contributors\\DimKube (default value = install folder); this script removes it",
      );
    }
    must(host.shortcuts().length === 0, `shortcuts left behind: ${host.shortcuts().join(", ")}`);
    if (createdAppData) {
      must(
        existsSync(join(host.appData, SENTINEL)) &&
          readFileSync(join(host.appData, SENTINEL), "utf8") === stand,
        "the uninstaller deleted or changed the preferences stand-in",
      );
      step(
        "preferences",
        "the stand-in file survived a silent uninstall (app data is kept by default)",
      );
    }
    step("uninstall", "program, registry entries and shortcuts removed");
    const localAfter = existsSync(host.localData) ? listing(host.localData) : "absent";
    must(localAfter === localBefore, "the WebView2 profile folder changed");
    step(
      "webview2 profile",
      `${localBefore === "absent" ? "absent before and after" : "listing identical before and after"}`,
    );
  } finally {
    if (installed && existsSync(join(dir, "uninstall.exe")))
      host.run(join(dir, "uninstall.exe"), uninstallerArgs(dir));
    if (createdAppData) {
      rmSync(join(host.appData, SENTINEL), { force: true });
      try {
        rmdirSync(host.appData); // only if empty: a real file would make this throw and stay
      } catch {
        report.skipped.push("app-data folder was not empty at cleanup and was left alone");
      }
    }
    if (leftover) host.deleteLeftover();
    rmSync(dir, { recursive: true, force: true });
  }
  return report;
}

if (process.argv[1]?.replaceAll("\\", "/").endsWith("/install-cycle.mjs")) {
  const args = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 2) args[argv[i].replace(/^--/, "")] = argv[i + 1];
  if (!args.old || !args.new || !args["old-version"] || !args["new-version"]) {
    console.error(
      "Usage: node scripts/release/install-cycle.mjs --old OLD-setup.exe --new NEW-setup.exe --old-version X.Y.Z --new-version X.Y.Z [--dir EMPTY-FOLDER-UNDER-TEMP]",
    );
    process.exit(2);
  }
  try {
    const parent = args.dir ? undefined : mkdtempSync(join(tmpdir(), "dimkube-install-"));
    const dir = args.dir ?? join(parent, "app");
    let report;
    try {
      report = runInstallCycle({
        oldSetup: resolve(args.old),
        newSetup: resolve(args.new),
        installDir: dir,
        expectOld: args["old-version"],
        expectNew: args["new-version"],
      });
    } finally {
      if (parent) rmSync(parent, { recursive: true, force: true });
    }
    for (const line of report.steps) console.log(`ok  ${line}`);
    for (const line of report.skipped) console.log(`skip ${line}`);
  } catch (error) {
    console.error(`FAILED: ${error.message}`);
    process.exit(1);
  }
}
