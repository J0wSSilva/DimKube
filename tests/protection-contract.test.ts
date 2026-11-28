// Run with: node --test "tests/*.test.ts"
// The protection of a context. The closed lists (modes, unlock periods, the limit) are the
// same on both sides of the IPC, the answers of the backend are checked field by field, and the
// preferences contract refuses a protection that is not one.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  MAX_PROTECTED,
  PROTECTION_MODES,
  UNLOCK_MINUTES,
  isProtectionMode,
  parseConnectionProtection,
  parseProtectionStatuses,
} from "../src/lib/protection-contract.ts";
import { DEFAULT_PREFERENCES, parsePreferences } from "../src/lib/preferences-contract.ts";
import type { Preferences } from "../src/types";

const rust = readFileSync("src-tauri/src/protection.rs", "utf8");
const preferencesRust = readFileSync("src-tauri/src/preferences.rs", "utf8");

const key = (source: string, name: string) => JSON.stringify([source, name]);

test("the unlock periods, the limit and the mode words are the ones the backend has", () => {
  const minutes = /UNLOCK_MINUTES: \[u64; \d+\] = \[([^\]]+)\]/.exec(rust);
  assert.ok(minutes, "UNLOCK_MINUTES not found in protection.rs");
  assert.deepEqual(
    minutes[1].split(",").map((part) => Number(part.trim())),
    [...UNLOCK_MINUTES],
  );
  const limit = /MAX_PROTECTED: usize = (\d+)/.exec(rust);
  assert.equal(Number(limit?.[1]), MAX_PROTECTED);
  for (const mode of PROTECTION_MODES) assert.ok(rust.includes(`"${mode}"`), mode);
  assert.deepEqual([...PROTECTION_MODES], ["protected", "readonly"]);
  // The screen never offers forever: the longest period is an hour.
  assert.equal(Math.max(...UNLOCK_MINUTES), 60);
});

test("the schema version of the preferences file is the one the screen waits for", () => {
  assert.match(preferencesRust, /SCHEMA_VERSION: u32 = 7;/);
});

test("only the two modes are modes", () => {
  assert.equal(isProtectionMode("protected"), true);
  assert.equal(isProtectionMode("readonly"), true);
  for (const value of ["normal", "", "Protected", "read-only", null, undefined, 1, {}, []]) {
    assert.equal(isProtectionMode(value), false, String(value));
  }
});

test("one status is read field by field", () => {
  assert.deepEqual(
    parseConnectionProtection({ connectionId: "c-1", mode: "protected", unlockedSeconds: 300 }),
    { connectionId: "c-1", mode: "protected", unlockedSeconds: 300 },
  );
  assert.deepEqual(
    parseConnectionProtection({ connectionId: "c-1", mode: "readonly", unlockedSeconds: null }),
    { connectionId: "c-1", mode: "readonly", unlockedSeconds: null },
  );
  assert.deepEqual(
    parseConnectionProtection({ connectionId: "c-1", mode: "normal", unlockedSeconds: null }),
    { connectionId: "c-1", mode: "normal", unlockedSeconds: null },
  );
});

test("a status that breaks a rule is refused whole", () => {
  const ok = { connectionId: "c-1", mode: "protected", unlockedSeconds: 60 };
  const bad: unknown[] = [
    null,
    "protected",
    [],
    {},
    { ...ok, extra: 1 },
    { connectionId: "c-1", mode: "protected" },
    { ...ok, connectionId: "" },
    { ...ok, connectionId: "x".repeat(65) },
    { ...ok, connectionId: 1 },
    { ...ok, mode: "locked" },
    { ...ok, mode: null },
    { ...ok, unlockedSeconds: 0 },
    { ...ok, unlockedSeconds: -1 },
    { ...ok, unlockedSeconds: 1.5 },
    { ...ok, unlockedSeconds: 3601 },
    { ...ok, unlockedSeconds: "60" },
    { ...ok, unlockedSeconds: Number.NaN },
    // Only a protected context can be unlocked.
    { ...ok, mode: "readonly" },
    { ...ok, mode: "normal" },
  ];
  for (const value of bad) {
    assert.throws(
      () => parseConnectionProtection(value),
      /proteção inválida/,
      JSON.stringify(value),
    );
  }
  // The longest period is allowed to the second.
  assert.equal(parseConnectionProtection({ ...ok, unlockedSeconds: 3600 }).unlockedSeconds, 3600);
});

test("the list of statuses is a list of distinct connections", () => {
  assert.deepEqual(parseProtectionStatuses([]), []);
  const one = { connectionId: "a", mode: "readonly", unlockedSeconds: null };
  const two = { connectionId: "b", mode: "protected", unlockedSeconds: 10 };
  assert.deepEqual(parseProtectionStatuses([one, two]), [one, two]);
  assert.throws(() => parseProtectionStatuses([one, one]), /proteção inválida/);
  assert.throws(() => parseProtectionStatuses({}), /proteção inválida/);
  assert.throws(() => parseProtectionStatuses(null), /proteção inválida/);
  assert.throws(() => parseProtectionStatuses([one, { ...two, mode: "x" }]), /proteção inválida/);
  assert.throws(
    () =>
      parseProtectionStatuses(
        Array.from({ length: 10_001 }, (_, index) => ({ ...one, connectionId: `c-${index}` })),
      ),
    /proteção inválida/,
  );
});

function view(protection: unknown) {
  return {
    preferences: { ...DEFAULT_PREFERENCES, protection },
    schemaVersion: 3,
    migratedFrom: null,
    dropped: 0,
    problem: null,
    backup: null,
  };
}

test("the preferences carry the protection and nothing but valid entries", () => {
  assert.deepEqual(DEFAULT_PREFERENCES.protection, {});
  const protection = {
    [key("a/config", "prod")]: "readonly",
    [key("a/config", "stage")]: "protected",
  };
  const parsed = parsePreferences(view(protection)).preferences as Preferences;
  assert.deepEqual(parsed.protection, protection);
  assert.deepEqual(parsePreferences(view({})).preferences.protection, {});
});

test("a protection of the wrong shape makes the preferences answer invalid", () => {
  const bad: unknown[] = [
    undefined,
    null,
    [],
    "protected",
    { "not a key": "readonly" },
    { [key("a", "b")]: "normal" },
    { [key("a", "b")]: "" },
    { [key("a", "b")]: 1 },
    { [key("a", "b")]: null },
    { [JSON.stringify(["a"])]: "protected" },
  ];
  for (const protection of bad) {
    assert.throws(() => parsePreferences(view(protection)), /preferências inválida/);
  }
  const tooMany = Object.fromEntries(
    Array.from({ length: MAX_PROTECTED + 1 }, (_, index) => [key("a", `c-${index}`), "protected"]),
  );
  assert.throws(() => parsePreferences(view(tooMany)), /preferências inválida/);
  const atTheLimit = Object.fromEntries(
    Array.from({ length: MAX_PROTECTED }, (_, index) => [key("a", `c-${index}`), "readonly"]),
  );
  assert.equal(
    Object.keys(parsePreferences(view(atTheLimit)).preferences.protection).length,
    MAX_PROTECTED,
  );
});

test("a preferences answer without the protection field is refused (an older backend)", () => {
  const { protection: _left, ...without } = DEFAULT_PREFERENCES;
  assert.throws(
    () =>
      parsePreferences({
        preferences: without,
        schemaVersion: 2,
        migratedFrom: null,
        dropped: 0,
        problem: null,
        backup: null,
      }),
    /preferências inválida/,
  );
});
