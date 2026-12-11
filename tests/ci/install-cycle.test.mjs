import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SENTINEL,
  assertSafeInstallDir,
  installerArgs,
  listing,
  runInstallCycle,
  uninstallerArgs,
} from "../../scripts/release/install-cycle.mjs";

// A fake Windows host: the installers are small files, the registry is a string and every call is
// recorded.

const last = (path) => path.split(/[\\/]/).at(-1);

function install(state, dir, name) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "dimkube.exe"), name);
  writeFileSync(join(dir, "uninstall.exe"), "u");
  writeFileSync(
    join(dir, "THIRD-PARTY-NOTICES.txt"),
    "Copyright (c) 2021 Bill Avery\nDropbox, Inc.\n",
  );
  state.version = name === "old-setup.exe" ? "0.1.0" : "0.1.1";
  state.registry = "HKCU\\...\\DimKube";
  state.shortcuts = ["DimKube.lnk"];
}

function uninstall(state, dir) {
  rmSync(join(dir, "dimkube.exe"), { force: true });
  // The fixed NSIS uninstaller also removes the notices; uninstall.exe stays.
  rmSync(join(dir, "THIRD-PARTY-NOTICES.txt"), { force: true });
  state.registry = "";
  state.shortcuts = [];
  state.version = undefined;
}

function world(over = {}) {
  const base = mkdtempSync(join(tmpdir(), "dimkube-cycle-"));
  const state = {
    version: undefined,
    registry: "",
    shortcuts: [],
    running: [],
    calls: [],
    ...over.state,
  };
  mkdirSync(join(base, "pkg"));
  const oldSetup = join(base, "pkg", "old-setup.exe");
  const newSetup = join(base, "pkg", "new-setup.exe");
  writeFileSync(oldSetup, "old");
  writeFileSync(newSetup, "new");
  const host = {
    platform: "win32",
    appData: join(base, "roaming", "id"),
    localData: join(base, "local", "id"),
    registry: () => state.registry,
    installedVersion: () => state.version,
    shortcuts: () => state.shortcuts,
    processes: () => state.running,
    leftoverInstallDir: () => state.leftoverDir,
    deleteLeftover: () => {
      state.registry = "";
      state.leftoverDeleted = true;
    },
    run(program, args) {
      const name = last(program);
      state.calls.push([name, ...args]);
      const dir = (args.find((a) => /^(\/D|_\?)=/.test(a)) ?? "").replace(/^(\/D|_\?)=/, "");
      if (over.run?.[name]) return over.run[name](state, dir, host);
      if (name === "uninstall.exe") uninstall(state, dir);
      else install(state, dir, name);
      return { status: 0 };
    },
  };
  const run = (options = {}) =>
    runInstallCycle({
      oldSetup,
      newSetup,
      installDir: join(base, "install"),
      expectOld: "0.1.0",
      expectNew: "0.1.1",
      host,
      ...options,
    });
  return { base, state, host, run, dir: join(base, "install") };
}
const cleanup = (w) => rmSync(w.base, { recursive: true, force: true });

test("the NSIS arguments keep /D last and unquoted, and the uninstaller runs in place", () => {
  assert.deepEqual(installerArgs("C:\\Temp\\a b\\app"), ["/S", "/D=C:\\Temp\\a b\\app"]);
  assert.deepEqual(uninstallerArgs("C:\\Temp\\app"), ["/S", "_?=C:\\Temp\\app"]);
});

test("only a new empty folder under the temp directory is accepted as the install folder", () => {
  const base = mkdtempSync(join(tmpdir(), "dimkube-safe-"));
  try {
    assert.equal(assertSafeInstallDir(join(base, "new")), join(base, "new"));
    mkdirSync(join(base, "empty"));
    assert.ok(assertSafeInstallDir(join(base, "empty")));
    writeFileSync(join(base, "empty", "x"), "1");
    assert.throws(() => assertSafeInstallDir(join(base, "empty")), /not empty/);
    const defaults = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "DimKube") : "C:\\x";
    for (const bad of [
      tmpdir(),
      join(tmpdir(), ".."),
      "C:\\Program Files\\DimKube",
      defaults,
      join(base, "..", "..", "elsewhere"),
      "relative-name",
    ]) {
      assert.throws(() => assertSafeInstallDir(bad), /not a folder inside/, bad);
    }
    assert.throws(() => assertSafeInstallDir(join(base, 'q"uote')), /characters/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a clean cycle installs, updates in place, uninstalls and leaves nothing behind", () => {
  const w = world();
  try {
    const report = w.run();
    const text = report.steps.join("\n");
    assert.deepEqual(report.skipped, []);
    assert.match(text, /install: 0\.1\.0[\s\S]*update: 0\.1\.0 -> 0\.1\.1[\s\S]*uninstall/);
    assert.match(text, /preferences: the stand-in file survived the update/);
    assert.match(text, /survived a silent uninstall/);
    assert.deepEqual(
      w.state.calls.map((c) => c[0]),
      ["old-setup.exe", "new-setup.exe", "uninstall.exe"],
    );
    assert.ok(
      w.state.calls.every((c) => c[0] !== "dimkube.exe"),
      "the product is never started",
    );
    assert.equal(existsSync(w.dir), false, "the throwaway folder is gone");
    assert.equal(existsSync(w.host.appData), false, "the stand-in folder is gone");
  } finally {
    cleanup(w);
  }
});

test("the cycle refuses to start when DimKube is registered, running or has shortcuts", () => {
  for (const [state, pattern] of [
    [{ registry: "HKCU\\...\\DimKube" }, /already registered/],
    [{ shortcuts: ["DimKube.lnk"] }, /Shortcuts already exist/],
    [{ running: ['"dimkube.exe","1"'] }, /is running/],
  ]) {
    const w = world({ state });
    try {
      assert.throws(() => w.run(), pattern);
      assert.deepEqual(w.state.calls, [], "no package was executed");
      assert.equal(existsSync(w.host.appData), false);
    } finally {
      cleanup(w);
    }
  }
  const w = world();
  try {
    assert.throws(() => w.run({ host: { ...w.host, platform: "linux" } }), /for Windows/);
    assert.throws(() => w.run({ oldSetup: join(w.base, "missing.exe") }), /does not exist/);
    assert.throws(() => w.run({ installDir: "C:\\Program Files\\DimKube" }), /not a folder inside/);
    assert.deepEqual(w.state.calls, []);
  } finally {
    cleanup(w);
  }
});

test("real user data is never written: an existing app-data folder is left alone and the check is skipped", () => {
  const w = world();
  try {
    mkdirSync(w.host.appData, { recursive: true });
    writeFileSync(join(w.host.appData, "preferences.json"), "user data");
    const report = w.run();
    assert.match(report.skipped.join("\n"), /already holds user data/);
    assert.equal(readFileSync(join(w.host.appData, "preferences.json"), "utf8"), "user data");
    assert.equal(existsSync(join(w.host.appData, SENTINEL)), false);
  } finally {
    cleanup(w);
  }
});

test("each way the installer can misbehave fails the cycle and still cleans up", () => {
  const bare = (dir, notices) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "dimkube.exe"), "x");
    writeFileSync(join(dir, "uninstall.exe"), "u");
    if (notices !== undefined) writeFileSync(join(dir, "THIRD-PARTY-NOTICES.txt"), notices);
  };
  const cases = {
    "an uninstaller that deletes the preferences": [
      {
        "uninstall.exe": (state, dir, host) => {
          rmSync(join(host.appData, SENTINEL));
          uninstall(state, dir);
          return { status: 0 };
        },
      },
      /deleted or changed the preferences/,
    ],
    "an uninstaller that leaves the third-party notices behind": [
      {
        "uninstall.exe": (state, dir) => {
          uninstall(state, dir);
          writeFileSync(join(dir, "THIRD-PARTY-NOTICES.txt"), "left behind");
          return { status: 0 };
        },
      },
      /THIRD-PARTY-NOTICES.txt is still in the install folder/,
    ],
    "an uninstaller that leaves any other file behind": [
      {
        "uninstall.exe": (state, dir) => {
          uninstall(state, dir);
          writeFileSync(join(dir, "stray.dll"), "x");
          return { status: 0 };
        },
      },
      /left files behind: stray.dll/,
    ],
    "an update that rewrites the preferences": [
      {
        "new-setup.exe": (state, dir, host) => {
          install(state, dir, "new-setup.exe");
          writeFileSync(join(host.appData, SENTINEL), "{}");
          return { status: 0 };
        },
      },
      /changed the preferences stand-in/,
    ],
    "an update that keeps the old version": [
      {
        "new-setup.exe": (state, dir) => {
          install(state, dir, "old-setup.exe");
          return { status: 0 };
        },
      },
      /registered version is 0\.1\.0, expected 0\.1\.1/,
    ],
    "an update that adds a shortcut": [
      {
        "new-setup.exe": (state, dir) => {
          install(state, dir, "new-setup.exe");
          state.shortcuts = ["DimKube.lnk", "Desktop DimKube.lnk"];
          return { status: 0 };
        },
      },
      /update changed the shortcuts/,
    ],
    "a failing second installer": [{ "new-setup.exe": () => ({ status: 5 }) }, /exited with 5/],
    "a leftover registry entry": [
      {
        "uninstall.exe": (state, dir) => {
          uninstall(state, dir);
          state.registry = "HKCU\\...\\DimKube";
          return { status: 0 };
        },
      },
      /registry differs after uninstall/,
    ],
    "a leftover shortcut": [
      {
        "uninstall.exe": (state, dir) => {
          uninstall(state, dir);
          state.shortcuts = ["DimKube.lnk"];
          return { status: 0 };
        },
      },
      /shortcuts left behind/,
    ],
    "a program left in place": [
      {
        "uninstall.exe": (state) => {
          state.registry = "";
          state.shortcuts = [];
          return { status: 0 };
        },
      },
      /still there after uninstall/,
    ],
    "a first installer without the notices": [
      {
        "old-setup.exe": (state, dir) => {
          bare(dir);
          return { status: 0 };
        },
      },
      /notices are not in the install folder/,
    ],
    "notices without the M13-03 licence texts": [
      {
        "old-setup.exe": (state, dir) => {
          bare(dir, "old notices");
          return { status: 0 };
        },
      },
      /lack the M13-03 licence texts/,
    ],
  };
  for (const [label, [run, pattern]] of Object.entries(cases)) {
    const w = world({ run });
    try {
      assert.throws(() => w.run(), pattern, label);
      assert.equal(existsSync(w.dir), false, `${label}: the throwaway folder is removed`);
      assert.equal(existsSync(join(w.host.appData, SENTINEL)), false, `${label}: no stand-in left`);
    } finally {
      cleanup(w);
    }
  }
});

test("a changed WebView2 profile folder fails the cycle, and the profile is only ever listed", () => {
  const w = world();
  try {
    mkdirSync(w.host.localData, { recursive: true });
    writeFileSync(join(w.host.localData, "cache.bin"), "12345");
    assert.equal(listing(w.host.localData), listing(w.host.localData));
    w.run();
    assert.equal(readFileSync(join(w.host.localData, "cache.bin"), "utf8"), "12345");
  } finally {
    cleanup(w);
  }
  const touch = world({
    run: {
      "uninstall.exe": (state, dir, host) => {
        writeFileSync(join(host.localData, "new.bin"), "1");
        uninstall(state, dir);
        return { status: 0 };
      },
    },
  });
  try {
    mkdirSync(touch.host.localData, { recursive: true });
    assert.throws(() => touch.run(), /WebView2 profile folder changed/);
  } finally {
    cleanup(touch);
  }
});

const KEPT = [
  "HKEY_CURRENT_USER\\Software\\DimKube contributors",
  "HKEY_CURRENT_USER\\Software\\DimKube contributors\\DimKube",
].join("\n");

const leaving = (keys, where) => ({
  "uninstall.exe": (state, dir) => {
    uninstall(state, dir);
    state.registry = keys;
    state.leftoverDir = where ?? dir;
    return { status: 0 };
  },
});

test("the key the NSIS uninstaller keeps is tolerated only while it points into the throwaway folder, and is then removed", () => {
  const w = world({ run: leaving(KEPT) });
  try {
    const report = w.run();
    assert.match(report.skipped.join("\n"), /NSIS uninstaller leaves/);
    assert.equal(w.state.leftoverDeleted, true);
    assert.equal(w.state.registry, "");
  } finally {
    cleanup(w);
  }
  const elsewhere = world({ run: leaving(KEPT, "C:\\Program Files\\Other") });
  try {
    assert.throws(() => elsewhere.run(), /points at C:/);
    assert.equal(
      elsewhere.state.leftoverDeleted,
      undefined,
      "a key that is not ours is never deleted",
    );
  } finally {
    cleanup(elsewhere);
  }
  const other = world({ run: leaving("HKEY_CURRENT_USER\\Software\\Other\\DimKube") });
  try {
    assert.throws(() => other.run(), /registry differs after uninstall/);
  } finally {
    cleanup(other);
  }
});
