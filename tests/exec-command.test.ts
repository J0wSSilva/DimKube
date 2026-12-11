import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  MAX_COMMAND_BYTES,
  MAX_WORD_BYTES,
  MAX_WORDS,
  commandProblem,
  commandWords,
  splitWords,
} from "../src/lib/exec-command.ts";

// The command run directly in a container. The screen splits the text and checks the limits,
// the backend checks them again; the shared fixture is what keeps the two from drifting apart.

type Case = { name: string; words: string[]; valid: boolean };
const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/contracts/exec-command.json", import.meta.url), "utf8"),
) as { cases: Case[] };

test("the screen agrees with the shared cases the backend is held to", () => {
  assert.ok(fixture.cases.length >= 20);
  for (const item of fixture.cases) {
    assert.equal(commandProblem(item.words) === null, item.valid, item.name);
  }
});

test("the limits are the backend's: 32 words, 1024 bytes a word, 8192 bytes in all", () => {
  assert.equal(MAX_WORDS, 32);
  assert.equal(MAX_WORD_BYTES, 1024);
  assert.equal(MAX_COMMAND_BYTES, 8192);
  assert.equal(commandProblem(["ls", "x".repeat(1024)]), null);
  assert.match(commandProblem(["ls", "x".repeat(1025)]) ?? "", /1024 bytes/);
  // Bytes, not characters: 513 two-byte characters are 1026 bytes.
  assert.match(commandProblem(["ls", "ç".repeat(513)]) ?? "", /1024 bytes/);
  assert.equal(commandProblem(["ls", "ç".repeat(512)]), null);
  const big = ["ls", ...Array.from({ length: 9 }, () => "y".repeat(1000))];
  assert.match(commandProblem(big) ?? "", /8192 bytes/);
  assert.equal(commandProblem(["p".repeat(255)]), null);
  assert.match(commandProblem(["p".repeat(256)]) ?? "", /programa deve ser/);
});

test("words are split by spaces and quotes group, with nothing expanded", () => {
  const cases: Array<[string, string[]]> = [
    ["", []],
    ["   ", []],
    ["-la /var/log", ["-la", "/var/log"]],
    ["  a   b  ", ["a", "b"]],
    ["'a b' \"c d\"", ["a b", "c d"]],
    ["a'b c'd", ["ab cd"]],
    ['""', [""]],
    ["'' x", ["", "x"]],
    ['"say \\"hi\\""', ['say "hi"']],
    ['"a\\\\b"', ["a\\b"]],
    // Inside double quotes any other backslash stays; outside quotes it is plain text.
    ['"a\\nb" C:\\temp\\x', ["a\\nb", "C:\\temp\\x"]],
    ["'it''s'", ["its"]],
    ["'\"'", ['"']],
    ['"\'"', ["'"]],
    // Shell syntax is text.
    ["$HOME * ; && | > `id` $(id) ~", ["$HOME", "*", ";", "&&", "|", ">", "`id`", "$(id)", "~"]],
    ["a\tb", ["a\tb"]],
  ];
  for (const [text, words] of cases) {
    assert.deepEqual(splitWords(text), { words }, JSON.stringify(text));
  }
  for (const text of ["'open", '"open', "a 'b", 'a "b\\"', '"x\\"']) {
    const parsed = splitWords(text);
    assert.ok("error" in parsed && /aspa aberta/.test(parsed.error), JSON.stringify(text));
  }
});

test("the program and the arguments become the words sent, or the reason they would not", () => {
  assert.deepEqual(commandWords(" ls ", "-la '/my dir'"), {
    words: ["ls", "-la", "/my dir"],
    error: null,
  });
  assert.deepEqual(commandWords("/bin/true", ""), { words: ["/bin/true"], error: null });
  assert.equal(commandWords("", "-la").words, null);
  assert.match(commandWords("", "-la").error ?? "", /Informe o programa/);
  assert.match(commandWords("ls -la", "").error ?? "", /programa deve ser/);
  assert.match(commandWords("ls", "'open").error ?? "", /aspa aberta/);
  assert.match(commandWords("ls", "a\u0007b").error ?? "", /controle/);
  const many = Array.from({ length: 32 }, (_, n) => String(n)).join(" ");
  assert.match(commandWords("ls", many).error ?? "", /palavras demais/);
});
