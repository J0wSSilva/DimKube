import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// The IPC boundary has two hand-written lists, the commands the backend registers and
// the table of typed commands the frontend can call. A command in only one of them is either
// dead surface (the backend answers something nobody asks) or a call that fails at run time.
// Both lists are read from the source, so the test needs neither a build nor a window.

// Registered by the backend but with no caller in the frontend. Each entry needs a reason and is
// checked: once the command is typed, called or removed, the entry has to go.
const BACKEND_ONLY: Record<string, string> = {
  list_kube_contexts:
    "legacy listing of context names; replaced by list_connections and kept only by its Rust tests.",
};

function registeredCommands(): string[] {
  const source = readFileSync("src-tauri/src/lib.rs", "utf8");
  const list = source.split("generate_handler![")[1]?.split("])")[0];
  assert.ok(list, "the invoke handler list was not found in lib.rs");
  return list
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => entry.split("::").pop()!);
}

function typedCommands(): string[] {
  const source = readFileSync("src/lib/ipc.ts", "utf8");
  const table = source.split("type Commands = {")[1]?.split(/\n};\n/)[0];
  assert.ok(table, "the Commands table was not found in ipc.ts");
  return [...table.matchAll(/^ {2}([a-z_]+): \{/gm)].map((match) => match[1]);
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(name) && !name.endsWith(".d.ts") ? [path] : [];
  });
}

test("every command the backend registers is typed for the frontend, or is listed with a reason", () => {
  const typed = new Set(typedCommands());
  const missing = registeredCommands().filter(
    (name) => !typed.has(name) && !(name in BACKEND_ONLY),
  );
  assert.deepEqual(
    missing,
    [],
    "registered in lib.rs but absent from the Commands table in ipc.ts",
  );
});

test("every typed command is registered in the backend", () => {
  const registered = new Set(registeredCommands());
  assert.deepEqual(
    typedCommands().filter((name) => !registered.has(name)),
    [],
    "typed in ipc.ts but not registered in lib.rs: the call would fail at run time",
  );
});

test("the lists carry no duplicates", () => {
  for (const list of [registeredCommands(), typedCommands()])
    assert.equal(new Set(list).size, list.length);
});

test("the backend-only list does not keep entries that stopped being true", () => {
  const registered = new Set(registeredCommands());
  const typed = new Set(typedCommands());
  for (const name of Object.keys(BACKEND_ONLY)) {
    assert.ok(registered.has(name), `${name} is no longer registered: drop it from BACKEND_ONLY`);
    assert.ok(!typed.has(name), `${name} is now typed: drop it from BACKEND_ONLY`);
  }
});

test("every typed command has a caller in the frontend", () => {
  const code = sourceFiles("src")
    .map((path) => readFileSync(path, "utf8"))
    .join("\n");
  const unused = typedCommands().filter((name) => !code.includes(`invokeCommand("${name}"`));
  assert.deepEqual(unused, [], "typed in ipc.ts but never invoked");
});

test("no component calls the native bridge directly, so every command crosses the typed table", () => {
  const offenders = sourceFiles("src").filter((path) => {
    if (path.replace(/\\/g, "/").endsWith("src/lib/ipc.ts")) return false;
    const code = readFileSync(path, "utf8");
    return /@tauri-apps\/api\/core|__TAURI_INTERNALS__|@tauri-apps\/api\/event/.test(code);
  });
  assert.deepEqual(offenders, []);
});
