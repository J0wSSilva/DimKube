import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// Static guards for the frontend. The other layers prove what the screens do with
// hostile text; these keep the ways of turning text into markup or code out of the source, so a
// later change cannot reintroduce one without this test saying so.

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(name) && !name.endsWith(".d.ts") ? [path] : [];
  });
}

const FORBIDDEN: [string, RegExp][] = [
  ["dangerouslySetInnerHTML", /dangerouslySetInnerHTML/],
  ["innerHTML / outerHTML", /\.(inner|outer)HTML\b/],
  ["insertAdjacentHTML", /insertAdjacentHTML/],
  ["document.write", /document\.write\s*\(/],
  ["eval", /(^|[^\w.])eval\s*\(/],
  ["new Function", /new\s+Function\s*\(/],
  ["string timers", /set(Timeout|Interval)\s*\(\s*["'`]/],
  ["a remote script or frame", /<(script|iframe)[^>]+src\s*=\s*["']https?:/],
];

test("the frontend source has no way to turn text into markup or code", () => {
  const found: string[] = [];
  for (const path of sourceFiles("src")) {
    const code = readFileSync(path, "utf8");
    for (const [label, pattern] of FORBIDDEN)
      if (pattern.test(code)) found.push(`${path}: ${label}`);
  }
  assert.deepEqual(found, []);
});

test("the page loads no remote origin and the window policy stays closed", () => {
  const html = readFileSync("index.html", "utf8");
  assert.doesNotMatch(html, /(src|href)\s*=\s*["']https?:\/\//);
  const config = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
  const csp: string = config.app?.security?.csp ?? "";
  assert.ok(csp.length > 0, "a content security policy is configured");
  assert.match(csp, /default-src\s+'self'/);
  assert.doesNotMatch(csp, /'unsafe-eval'/);
  assert.doesNotMatch(csp, /script-src[^;]*'unsafe-inline'/);
  assert.doesNotMatch(csp, /(^|\s)\*(\s|;|$)/);
  // Default-src does not cover these three, and the app needs none of them.
  assert.match(csp, /object-src\s+'none'/);
  assert.match(csp, /base-uri\s+'none'/);
  assert.match(csp, /form-action\s+'none'/);
  // Only the app's own origin and the IPC bridge may be connected to.
  const connect =
    csp
      .match(/connect-src([^;]*)/)?.[1]
      .trim()
      .split(/\s+/) ?? [];
  assert.deepEqual(connect.sort(), ["'self'", "http://ipc.localhost", "ipc:"]);
});

test("the terminal emulator handles hyperlinks itself instead of letting xterm open them", () => {
  // xterm recognises OSC 8 links whatever is configured; without a handler a click ends in
  // confirm() and window.open of an address the program inside the terminal chose (a security review finding).
  const source = readFileSync("src/lib/terminal.ts", "utf8");
  assert.match(source, /linkHandler:\s*\{[^}]*activate:\s*\(\)\s*=>\s*undefined/);
  assert.doesNotMatch(source, /allowNonHttpProtocols:\s*true/);
  assert.doesNotMatch(source, /window\.open|WebLinksAddon|web-links/);
});

test("the app does not enable a remote update or opener plugin by accident", () => {
  const capabilities = readdirSync("src-tauri/capabilities").map((name) =>
    JSON.parse(readFileSync(join("src-tauri/capabilities", name), "utf8")),
  );
  const permissions = capabilities.flatMap((capability) => capability.permissions as string[]);
  assert.deepEqual(
    permissions.filter((name) => /^(shell|fs|http|updater|opener|dialog):/.test(name)),
    [],
    "a plugin permission was added: review it in the security milestone before accepting",
  );
  assert.ok(permissions.length > 0);
});

// There is no updater, and the native side keeps the plugins and features it was reviewed
// with. Adding one changes what a compromised page could ask the shell to do, so the test names
// it and a person has to decide again.
test("the native crate has no updater, shell, file-system, http or opener plugin and no extra Tauri feature", () => {
  const manifest = readFileSync("src-tauri/Cargo.toml", "utf8");
  const dependencies = manifest.split(/^\[dependencies\]\s*$/m)[1]?.split(/^\[/m)[0] ?? "";
  const plugins = [...dependencies.matchAll(/^(tauri-plugin-[a-z-]+)\s*=/gm)].map((m) => m[1]);
  assert.deepEqual(plugins, ["tauri-plugin-dialog"]);
  assert.match(dependencies, /^tauri\s*=\s*\{\s*version\s*=\s*"2",\s*features\s*=\s*\[\]\s*\}/m);
  const config = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
  assert.equal(config.plugins?.updater, undefined);
  assert.equal(config.bundle?.createUpdaterArtifacts, undefined);
  assert.equal(config.app?.security?.dangerousDisableAssetCspModification, undefined);
  assert.equal(config.app?.withGlobalTauri, undefined);
  // The frontend reaches the native side only through invoke() of its own commands.
  for (const path of sourceFiles("src")) {
    const code = readFileSync(path, "utf8");
    for (const [, from] of code.matchAll(/from\s+["'](@tauri-apps\/[^"']+)["']/g))
      assert.equal(from, "@tauri-apps/api/core", `${path} imports ${from}`);
  }
});
