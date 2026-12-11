import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  MAX_WORKSPACE_NAME,
  cleanWorkspaceName,
  parseExported,
  parseWorkspacePreview,
} from "../src/lib/workspace-contract.ts";

const section = (overrides: Record<string, unknown> = {}) => ({
  section: "aliases",
  added: 1,
  changed: 1,
  unchanged: 2,
  skipped: 0,
  lines: [
    { label: "prod · cfg", before: null, after: "Produção" },
    { label: "dev · cfg", before: "Dev", after: "Desenvolvimento" },
  ],
  moreLines: 0,
  ...overrides,
});

const preview = (overrides: Record<string, unknown> = {}) => ({
  id: 3,
  fileName: "equipe.json",
  name: "Equipe A",
  fileVersion: 1,
  migratedFrom: null,
  sections: [section()],
  ignored: 1,
  ignoredReasons: ["1 × alias com texto fora das regras"],
  changes: 2,
  ...overrides,
});

const rejects = (value: unknown, label: string) =>
  assert.throws(() => parseWorkspacePreview(value), /inválida/, label);

test("a complete preview is accepted as it is, and so is the absence of one", () => {
  const full = preview({
    name: null,
    fileVersion: 3,
    migratedFrom: 3,
    sections: [
      section(),
      section({
        section: "appearance",
        added: 0,
        changed: 1,
        unchanged: 0,
        lines: [{ label: "language", before: "pt-BR", after: "en" }],
      }),
      section({ section: "columns", added: 0, changed: 0, unchanged: 0, lines: [] }),
      section({ section: "shortcuts", added: 0, changed: 0, unchanged: 0, skipped: 2, lines: [] }),
    ],
    changes: 3,
  });
  assert.deepEqual(parseWorkspacePreview(structuredClone(full)), full);
  assert.deepEqual(parseWorkspacePreview(preview()), preview());
  assert.equal(parseWorkspacePreview(null), null);
});

test("a preview with an extra, missing or mistyped field is refused", () => {
  const base = preview();
  for (const key of Object.keys(base)) {
    const missing: Record<string, unknown> = { ...base };
    delete missing[key];
    rejects(missing, `without ${key}`);
  }
  rejects({ ...base, extra: 1 }, "extra");
  for (const value of [undefined, "x", 5, [], true]) rejects(value, String(value));
  rejects({ ...base, id: "3" }, "id text");
  rejects({ ...base, id: 0 }, "id 0");
  rejects({ ...base, id: 1.5 }, "id float");
  rejects({ ...base, id: Number.MAX_SAFE_INTEGER + 1 }, "id unsafe");
  rejects({ ...base, fileName: 5 }, "file name");
  rejects({ ...base, fileName: "x".repeat(101) }, "file name long");
  rejects({ ...base, name: 5 }, "name");
  rejects({ ...base, name: "x".repeat(MAX_WORKSPACE_NAME * 4 + 1) }, "name long");
  rejects({ ...base, fileVersion: 0 }, "version 0");
  rejects({ ...base, fileVersion: 1.5 }, "version float");
  rejects({ ...base, migratedFrom: 0 }, "migrated from another version");
  rejects({ ...base, migratedFrom: 2 }, "migrated from another version");
  rejects({ ...base, ignored: -1 }, "ignored negative");
  rejects({ ...base, ignored: 1.5 }, "ignored float");
  rejects({ ...base, ignoredReasons: "x" }, "reasons text");
  rejects({ ...base, ignoredReasons: [5] }, "reason number");
  rejects({ ...base, ignoredReasons: ["x".repeat(201)] }, "reason long");
  rejects({ ...base, ignoredReasons: Array(21).fill("x") }, "too many reasons");
});

test("the sections must be known, unique, few and consistent with their lines and counts", () => {
  rejects(preview({ sections: [] }), "no sections");
  rejects(preview({ sections: "x" }), "sections text");
  rejects(preview({ sections: [section({ section: "tokens" })] }), "unknown section");
  rejects(preview({ sections: [section({ section: 5 })] }), "section number");
  rejects(preview({ sections: [section(), section()], changes: 4 }), "repeated section");
  rejects(
    preview({
      sections: ["appearance", "aliases", "columns", "shortcuts", "aliases"].map((name) =>
        section({ section: name, added: 0, changed: 0, lines: [] }),
      ),
      changes: 0,
    }),
    "five sections",
  );
  rejects(preview({ changes: 3 }), "total that does not add up");
  rejects(preview({ changes: 1 }), "total that does not add up");
  // Every change is either listed or counted as beyond the list.
  rejects(
    preview({ sections: [section({ moreLines: 1 })], changes: 2 }),
    "more lines than changes",
  );
  rejects(preview({ sections: [section({ lines: [] })] }), "fewer lines than changes");
  rejects(
    preview({
      sections: [
        section({
          added: 101,
          changed: 0,
          lines: Array.from({ length: 101 }, () => ({ label: "a", before: null, after: "b" })),
        }),
      ],
      changes: 101,
    }),
    "101 lines",
  );
  const bad: Record<string, unknown>[] = [
    { added: -1 },
    { changed: 1.5 },
    { unchanged: "2" },
    { skipped: null },
    { moreLines: -1 },
    { lines: "x" },
    { extra: 1 },
  ];
  for (const change of bad)
    rejects(preview({ sections: [section(change)] }), JSON.stringify(change));
  const missing: Record<string, unknown> = section();
  delete missing.skipped;
  rejects(preview({ sections: [missing] }), "section without skipped");
});

test("the lines of a section are checked one by one", () => {
  const line = { label: "a", before: null, after: "b" };
  const withLines = (lines: unknown[]) =>
    preview({
      sections: [section({ added: lines.length, changed: 0, lines })],
      changes: lines.length,
    });
  assert.doesNotThrow(() => parseWorkspacePreview(withLines([line, { ...line, before: "x" }])));
  for (const bad of [
    { ...line, extra: 1 },
    { label: "a", before: null },
    { ...line, label: 5 },
    { ...line, label: "x".repeat(401) },
    { ...line, before: 5 },
    { ...line, after: 5 },
    { ...line, after: "x".repeat(401) },
    "a",
    null,
  ]) {
    rejects(withLines([bad]), JSON.stringify(bad));
  }
});

test("the workspace name is cleaned, trimmed and cut like the backend does", () => {
  assert.equal(cleanWorkspaceName("Equipe"), "Equipe");
  assert.equal(cleanWorkspaceName("  Equipe  "), "Equipe");
  assert.equal(cleanWorkspaceName(""), null);
  assert.equal(cleanWorkspaceName("   "), null);
  assert.equal(cleanWorkspaceName("\u0007\u0000\n\t"), null);
  assert.equal(cleanWorkspaceName("a\u202eb\u2066c\u200ed\u200fe\u007ff\u009fg"), "abcdefg");
  assert.equal(cleanWorkspaceName("ç".repeat(60)), "ç".repeat(60));
  assert.equal(cleanWorkspaceName("ç".repeat(61)), "ç".repeat(60));
  assert.equal(cleanWorkspaceName("😀".repeat(70)), "😀".repeat(60));
  // The cut comes before the trim, so a name that ends in spaces after the cut loses them.
  assert.equal(cleanWorkspaceName("a".repeat(59) + "  b"), "a".repeat(59));
});

test("the file name of an export is a plain name, never a path", () => {
  assert.equal(parseExported(null), null);
  assert.equal(parseExported("dimkube-workspace.json"), "dimkube-workspace.json");
  assert.equal(parseExported("com espaço.json"), "com espaço.json");
  for (const bad of [
    "",
    5,
    undefined,
    {},
    "C:\\Users\\ana\\w.json",
    "/home/ana/w.json",
    "pasta/w.json",
    "pasta\\w.json",
    "x".repeat(101),
  ]) {
    assert.throws(() => parseExported(bad), /inválida/, String(bad));
  }
  assert.equal(parseExported("x".repeat(100)), "x".repeat(100));
});

// --- the screen and the backend agree, and the screen cannot reach anything else ----------------------

const rust = readFileSync(new URL("../src-tauri/src/workspace.rs", import.meta.url), "utf8");
const panel = readFileSync(
  new URL("../src/components/WorkspacePanel.tsx", import.meta.url),
  "utf8",
);

test("the name limit is the backend's", () => {
  const limit = /const MAX_TITLE_CHARS: usize = (\d+);/.exec(rust);
  assert.ok(limit);
  assert.equal(Number(limit[1]), MAX_WORKSPACE_NAME);
});

test("the sections the screen knows are the sections the backend produces", () => {
  const produced = [...rust.matchAll(/(?:SectionPlan::new\(|merge\(\s*)"(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(
    [...new Set(produced)].sort(),
    ["appearance"].concat(["aliases", "columns", "shortcuts", "connections"]).sort(),
  );
  for (const name of ["appearance", "aliases", "columns", "shortcuts", "connections"]) {
    assert.match(panel, new RegExp(`${name}:`));
  }
});

test("the workspace screen only talks to the workspace commands and keeps nothing in the WebView", () => {
  const commands = [...panel.matchAll(/invokeCommand\(\s*"(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(commands)].sort(), [
    "workspace_export",
    "workspace_import_cancel",
    "workspace_import_preview",
  ]);
  assert.doesNotMatch(panel, /localStorage|sessionStorage|indexedDB|document\.cookie/);
  assert.doesNotMatch(panel, /FileReader|<input[^>]*type="file"|showOpenFilePicker/);
  // The one other call goes through the preferences hook, which only knows the apply command.
  const hook = readFileSync(new URL("../src/lib/use-preferences.ts", import.meta.url), "utf8");
  assert.match(hook, /invokeCommand\("workspace_import_apply"/);
});

test("the backend declares what it refuses, and a command in a file is never reachable", () => {
  for (const word of [
    "token",
    "secret",
    "password",
    "kubeconfig",
    "command",
    "history",
    "logs",
    "terminal",
    "exec",
  ]) {
    assert.match(rust, new RegExp(`"${word}"`), word);
  }
  // Commands are registered under the names the screen calls.
  const lib = readFileSync(new URL("../src-tauri/src/lib.rs", import.meta.url), "utf8");
  for (const name of [
    "workspace_export",
    "workspace_import_preview",
    "workspace_import_apply",
    "workspace_import_cancel",
  ]) {
    assert.match(lib, new RegExp(`workspace::${name},`), name);
  }
});
