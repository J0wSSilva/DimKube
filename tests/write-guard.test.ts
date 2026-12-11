// Run with: node --test "tests/*.test.ts"
// The screen blocks its write controls while the context is protected and locked, or
// read-only. The backend stays the boundary; these tests hold the screen to the same
// rule and keep any new write control from being added without it.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { catalogOf } from "../src/lib/i18n.ts";
import { ACTION_IDS } from "../src/lib/shortcuts.ts";
import type { ProtectionView } from "../src/lib/use-protection.ts";
import { blockedNames, writeBlockOf } from "../src/lib/write-guard.ts";

const view = (mode: ProtectionView["mode"], remainingSeconds: number | null): ProtectionView => ({
  mode,
  remainingSeconds,
});

test("a context without a mark, or never seen, is not blocked", () => {
  assert.equal(writeBlockOf(undefined, "dev"), null);
  assert.equal(writeBlockOf(view("normal", null), "dev"), null);
});

test("a protected context is blocked until an unlock has time left", () => {
  assert.deepEqual(writeBlockOf(view("protected", null), "prod"), {
    mode: "protected",
    name: "prod",
  });
  assert.equal(writeBlockOf(view("protected", 1), "prod"), null);
  assert.equal(writeBlockOf(view("protected", 3600), "prod"), null);
});

test("a read-only context is blocked whatever time seems to be left", () => {
  assert.deepEqual(writeBlockOf(view("readonly", null), "prod"), {
    mode: "readonly",
    name: "prod",
  });
  // The backend never sends a countdown for read-only, but a stray one must not unlock it.
  assert.deepEqual(writeBlockOf(view("readonly", 600), "prod"), { mode: "readonly", name: "prod" });
});

test("the blocked names are listed once each, in order", () => {
  const blocks: Record<string, ProtectionView> = {
    a: view("protected", null),
    b: view("protected", 30),
    c: view("readonly", null),
  };
  const blockOf = (id: string) => writeBlockOf(blocks[id], id === "c" ? "Prod" : id);
  assert.deepEqual(blockedNames(["a", "b", "c", "a", "z"], blockOf), ["a", "Prod"]);
  assert.deepEqual(blockedNames([], blockOf), []);
});

test("the reasons exist in both languages and name the context and where to unlock", () => {
  for (const language of ["pt-BR", "en"] as const) {
    const catalog = catalogOf(language) as Record<string, string>;
    for (const key of ["guard.protected", "guard.readonly", "guard.protectedOrReadonly"]) {
      assert.match(catalog[key], /\{name\}/, `${language} ${key}`);
    }
    assert.match(catalog["guard.many"], /\{names\}/);
    for (const key of ["guard.protected", "guard.readonly", "guard.many"]) {
      assert.match(catalog[key], new RegExp(catalog["protect.title"]), `${language} ${key}`);
    }
    assert.ok(catalog["guard.optionBlocked"].length > 0);
  }
});

// --- every write control of the screen is a blocked-aware one ------------------------------------

const SRC = join(import.meta.dirname, "..", "src");

function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? files(join(directory, entry.name))
      : /\.tsx?$/.test(entry.name)
        ? [join(directory, entry.name)]
        : [],
  );
}

/** The commands the backend refuses in a blocked context (`Connections::ensure_writable`). */
const WRITE_COMMANDS = [
  "apply_edit",
  "apply_patch",
  "create_resource",
  "delete_resource",
  "delete_batch_start",
  "scale_workload",
  "restart_workload",
  "create_job_from_cronjob",
  "rollback_deployment",
  "terminal_open_container",
  "terminal_open_workload",
  "terminal_open_scoped",
  "port_forward_open",
  "port_forward_reconnect",
  "port_forward_saved_start",
  "port_forward_probe",
];

/** The component that sends each write, and the screen that decides whether it may be asked for. */
const SENDERS: Record<string, string[]> = {
  apply_edit: ["components/ApplyPanel.tsx"],
  apply_patch: ["components/PatchEditor.tsx"],
  create_resource: ["components/CreateResource.tsx"],
  delete_resource: ["components/DeletePanel.tsx"],
  delete_batch_start: ["components/BatchDelete.tsx"],
  scale_workload: ["components/WorkloadPanel.tsx"],
  restart_workload: ["components/WorkloadPanel.tsx"],
  create_job_from_cronjob: ["components/WorkloadPanel.tsx"],
  rollback_deployment: ["components/RevisionHistory.tsx"],
  terminal_open_container: ["components/LiveTerminal.tsx"],
  terminal_open_workload: ["components/LiveTerminal.tsx"],
  terminal_open_scoped: ["components/LiveTerminal.tsx"],
  port_forward_open: ["components/PortForwardPanel.tsx"],
  port_forward_reconnect: ["components/ForwardList.tsx"],
  port_forward_saved_start: ["components/SavedForwards.tsx"],
  port_forward_probe: ["components/ForwardList.tsx"],
};

test("a write command is sent only from the components this test knows", () => {
  const found: Record<string, string[]> = {};
  for (const file of files(SRC)) {
    const name = file
      .slice(SRC.length + 1)
      .split("\\")
      .join("/");
    if (name === "lib/ipc.ts" || name === "types.ts") continue;
    const text = readFileSync(file, "utf8");
    for (const command of WRITE_COMMANDS) {
      if (text.includes(`"${command}"`)) (found[command] ??= []).push(name);
    }
  }
  assert.deepEqual(found, SENDERS, "a new place sends a write: block it and list it here");
});

/** The components whose controls reach a sender above, each of which must use the blocked-aware parts. */
const SCREENS: Record<string, { uses: RegExp[] }> = {
  "components/WriteFlow.tsx": { uses: [/useWriteBlock\(connectionId\)/, /<WriteButton/] },
  "components/DeletePanel.tsx": {
    uses: [/useWriteBlock\(reference\.connectionId\)/, /<WriteButton/],
  },
  "components/BatchDelete.tsx": { uses: [/useBlockOf\(\)/, /<WriteButton/] },
  "components/WorkloadPanel.tsx": {
    uses: [/useWriteBlock\(reference\.connectionId\)/, /<WriteButton/],
  },
  "components/RevisionHistory.tsx": {
    uses: [/useWriteBlock\(reference\.connectionId\)/, /<WriteButton/],
  },
  "components/ContainerTerminal.tsx": {
    uses: [/useWriteBlock\(reference\.connectionId\)/, /<WriteButton/],
  },
  "components/TargetTerminal.tsx": {
    uses: [/useWriteBlock\(reference\.connectionId\)/, /<WriteButton/],
  },
  "components/PortForwardPanel.tsx": {
    uses: [/useWriteBlock\(reference\.connectionId\)/, /<WriteButton/],
  },
  "components/ForwardList.tsx": { uses: [/useBlockOf\(\)/, /<WriteButton/] },
  // Starting a saved forward asks the block of the context it belongs to.
  "components/SavedForwards.tsx": { uses: [/useBlockOf\(\)/, /<WriteButton/] },
  "components/CreateResource.tsx": { uses: [/useBlockOf\(\)/, /noteId=\{note\}/] },
  "components/Sidebar.tsx": { uses: [/writeBlockOf\(protection\[row\.id\]/, /<WriteButton/] },
  // The detail tab turns every write below it off while its object is gone.
  "components/ResourceDetail.tsx": { uses: [/<ObjectGoneProvider/, /<WriteButton/] },
};

test("each screen that reaches a write checks the block and uses the blocked-aware button", () => {
  for (const [name, { uses }] of Object.entries(SCREENS)) {
    const text = readFileSync(join(SRC, name), "utf8");
    for (const pattern of uses) assert.match(text, pattern, `${name} ${pattern}`);
  }
});

test("a component that sends a write never draws it with a plain button", () => {
  // The buttons that matter are the ones in these files that open, confirm or send a write; a plain
  // `<button` may remain only for reading, cancelling, closing and the like (listed by label).
  const allowedPlain: Record<string, string[]> = {
    "components/DeletePanel.tsx": ["common.cancel"],
    "components/BatchDelete.tsx": [
      "common.cancel",
      "bd.back",
      "bd.stop",
      "bd.refreshClose",
      "bd.close",
    ],
    "components/WorkloadPanel.tsx": ["wl.loadState", "common.cancel", "wl.stopFollow", "wl.follow"],
    "components/RevisionHistory.tsx": ["wl.reading", "common.cancel"],
    "components/PortForwardPanel.tsx": ["pf.checking", "pf.usePort", "pf.save"],
    "components/SavedForwards.tsx": ["common.cancel", "pf.readAgain", "pf.savedRemove"],
    "components/WriteFlow.tsx": ["common.cancel"],
  };
  for (const [name, labels] of Object.entries(allowedPlain)) {
    const text = readFileSync(join(SRC, name), "utf8");
    const buttons = [...text.matchAll(/<button\b[\s\S]*?<\/button>/g)].map((match) => match[0]);
    for (const button of buttons) {
      const known = labels.some((label) => button.includes(`"${label}"`));
      assert.ok(known, `${name}: a plain button that is not in the read/cancel list:\n${button}`);
    }
  }
});

test("no keyboard shortcut writes to a cluster: the actions are the ones reviewed", () => {
  assert.deepEqual(
    [...ACTION_IDS],
    [
      "refresh",
      "focus-search",
      "focus-sidebar",
      "focus-content",
      "focus-contexts",
      "next-tab",
      "previous-tab",
      "close-tab",
      "open-preferences",
      // The palette, the help and the first key of "G then a key" only move the screen;
      // tests/command-palette.test.ts reads every command they can reach.
      "open-palette",
      "open-shortcuts",
      "go-prefix",
    ],
  );
});
