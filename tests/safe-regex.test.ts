// Run with: node --test "tests/*.test.ts"
// The regular-expression engine of the list filter. It is a Thompson NFA, so no
// pattern can make a match take exponential time; these tests pin the syntax it accepts, the errors
// it gives, every limit, and (differentially, against the browser's RegExp) that it answers the same.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BudgetExceeded,
  MAX_DEPTH,
  MAX_PATTERN_LENGTH,
  MAX_PROGRAM,
  MAX_REPEAT,
  MAX_TEXT,
  MAX_TEXT_LIMIT,
  SafeRegexError,
  compileSafeRegex,
  type Budget,
  type SafeRegexErrorCode,
} from "../src/lib/safe-regex.ts";

const matches = (pattern: string, text: string) => compileSafeRegex(pattern).test(text);

function refused(pattern: string): SafeRegexError {
  try {
    compileSafeRegex(pattern);
  } catch (error) {
    assert.ok(error instanceof SafeRegexError, `${pattern}: ${String(error)}`);
    return error;
  }
  assert.fail(`${JSON.stringify(pattern)} should have been refused`);
}

test("literals match anywhere in the text and ignore case", () => {
  assert.equal(matches("web", "my-web-1"), true);
  assert.equal(matches("WEB", "my-web-1"), true);
  assert.equal(matches("web", "WEB"), true);
  assert.equal(matches("web", "w-e-b"), false);
  assert.equal(matches("a.c", "xabcx"), true);
  assert.equal(matches("a.c", "ac"), false);
  assert.equal(matches("é", "CAFÉ"), true);
  assert.equal(matches("😀", "a😀b"), true);
  assert.equal(matches("a.b", "a😀b"), true, "a dot is one code point, not one UTF-16 unit");
});

test("anchors pin the pattern to the start and the end", () => {
  assert.equal(matches("^web", "web-1"), true);
  assert.equal(matches("^web", "my-web"), false);
  assert.equal(matches("web$", "my-web"), true);
  assert.equal(matches("web$", "web-1"), false);
  assert.equal(matches("^web$", "web"), true);
  assert.equal(matches("^web$", "webs"), false);
  assert.equal(matches("^$", ""), true);
  assert.equal(matches("^$", "a"), false);
  assert.equal(matches("a|^b", "xb"), false);
  assert.equal(matches("a|^b", "bx"), true);
  assert.equal(matches("(^a)b", "ab"), true);
  assert.equal(matches("x(^a)", "xa"), false);
});

test("classes, ranges, negation and the shorthands", () => {
  assert.equal(matches("pod-[0-9]+$", "pod-12"), true);
  assert.equal(matches("pod-[0-9]+$", "pod-x"), false);
  assert.equal(matches("[^a-c]", "abc"), false);
  assert.equal(matches("[^a-c]", "abd"), true);
  assert.equal(matches("^[A-Z]+$", "abc"), true, "case is ignored in classes too");
  assert.equal(matches("^[^A-Z]+$", "abc"), false);
  assert.equal(matches("^\\d+$", "2026"), true);
  assert.equal(matches("^\\D+$", "2026"), false);
  assert.equal(matches("^\\w+$", "a_B9"), true);
  assert.equal(matches("^\\w+$", "a-b"), false);
  assert.equal(matches("^\\W$", "-"), true);
  assert.equal(matches("\\s", "a b"), true);
  assert.equal(matches("\\S", "   "), false);
  assert.equal(matches("[\\d.]+", "v1.2"), true);
  assert.equal(matches("^[\\D]$", "5"), false, "a negated shorthand inside a class");
  assert.equal(matches("^[\\W_]$", "_"), true);
  assert.equal(matches("[a-]", "-"), true, "a dash before the closing bracket is a literal");
  assert.equal(matches("[-a]", "-"), true);
  assert.equal(matches("[]a]", "]"), true, "a bracket first in a class is a literal");
  assert.equal(matches("[\\]]", "]"), true);
  assert.equal(matches("[\\-x]", "-"), true);
  assert.equal(matches("a\\.b", "a.b"), true);
  assert.equal(matches("a\\.b", "axb"), false);
  assert.equal(matches("\\(\\)", "()"), true);
  assert.equal(matches("\\\\", "a\\b"), true);
  assert.equal(matches("a\\/b", "a/b"), true);
});

test("alternation, groups and non-capturing groups", () => {
  assert.equal(matches("^(web|api)-\\d+$", "api-3"), true);
  assert.equal(matches("^(web|api)-\\d+$", "db-3"), false);
  assert.equal(matches("^(?:web|api)$", "web"), true);
  assert.equal(matches("a|b|c", "zzc"), true);
  assert.equal(matches("a||b", "x"), true, "an empty branch matches the empty text");
  assert.equal(matches("(a|b)*c", "ababc"), true);
  assert.equal(matches("()", "x"), true);
  assert.equal(matches("(a)(b)(c)", "abc"), true);
});

test("quantifiers: star, plus, question and counts", () => {
  assert.equal(matches("^ab*c$", "ac"), true);
  assert.equal(matches("^ab+c$", "ac"), false);
  assert.equal(matches("^ab?c$", "abbc"), false);
  assert.equal(matches("^a{3}$", "aaa"), true);
  assert.equal(matches("^a{3}$", "aa"), false);
  assert.equal(matches("^a{2,}$", "aaaaa"), true);
  assert.equal(matches("^a{2,}$", "a"), false);
  assert.equal(matches("^a{2,4}$", "aaaaa"), false);
  assert.equal(matches("^a{2,4}$", "aaaa"), true);
  assert.equal(matches("^a{0}b$", "b"), true);
  assert.equal(matches("^(ab){2}$", "abab"), true);
  assert.equal(matches("^a*?b$", "aab"), true, "a lazy marker changes nothing for yes or no");
  assert.equal(matches("^(a*)*$", "aaa"), true);
  assert.equal(matches("^(a*)+$", ""), true);
  assert.equal(matches("^(a|b?)*$", "abba"), true);
});

test("a brace that is not a count is a literal, as in the browser", () => {
  assert.equal(matches("a{", "a{"), true);
  assert.equal(matches("a{x}", "a{x}"), true);
  assert.equal(matches("a{,3}", "a{,3}"), true);
  assert.equal(matches("a{1", "a{1"), true);
  assert.equal(matches("{", "{"), true);
  assert.equal(matches("}", "}"), true);
});

test("an empty or whitespace text and unusual characters are handled", () => {
  assert.equal(matches("a", ""), false);
  assert.equal(matches("a*", ""), true);
  assert.equal(matches("^\\s*$", "   "), true);
  assert.equal(matches("x", "\u0000x"), true);
  assert.equal(matches(".", "\n"), false);
  assert.equal(refused("\\u").code, "unsupported");
});

test("errors: each kind of invalid pattern is refused with its code and position", () => {
  const cases: [string, SafeRegexErrorCode, number | null][] = [
    ["", "empty", 0],
    ["(", "syntax", 1],
    ["a(b", "syntax", 2],
    ["a)", "syntax", 2],
    ["[a", "syntax", 1],
    ["[", "syntax", 1],
    ["[z-a]", "syntax", 1],
    ["[\\d-z]x[", "syntax", null],
    ["[a-\\d]", "syntax", 1],
    ["*a", "syntax", 1],
    ["+", "syntax", 1],
    ["?a", "syntax", 1],
    ["a**", "syntax", 3],
    ["a+*", "syntax", 3],
    ["a++", "syntax", 3],
    ["a???", "syntax", 4],
    ["a{2}{3}", "syntax", 5],
    ["^*", "syntax", 1],
    ["$+", "syntax", 1],
    ["a{3,2}", "syntax", 2],
    ["{2}", "syntax", 1],
    ["a\\", "syntax", 2],
    ["[a\\", "syntax", 1],
    ["(?=a)", "unsupported", 1],
    ["(?!a)", "unsupported", 1],
    ["(?<=a)", "unsupported", 1],
    ["(?<name>a)", "unsupported", 1],
    ["(?i)a", "unsupported", 1],
    ["(a)\\1", "unsupported", 4],
    ["\\b", "unsupported", 1],
    ["\\B", "unsupported", 1],
    ["\\p{L}", "unsupported", 1],
    ["\\k<a>", "unsupported", 1],
    ["\\x41", "unsupported", 1],
    ["\\n", "unsupported", 1],
    ["[\\n]", "unsupported", 1],
    ["a{101}", "repeat-limit", 2],
    ["a{0,101}", "repeat-limit", 2],
    ["a{1000000000000}", "repeat-limit", 2],
  ];
  for (const [pattern, code, position] of cases) {
    const error = refused(pattern);
    assert.equal(error.code, code, pattern);
    if (position !== null) assert.equal(error.position, position, pattern);
  }
});

test("limits: pattern length, repeat count, program size and nesting are all capped", () => {
  assert.doesNotThrow(() => compileSafeRegex("a".repeat(MAX_PATTERN_LENGTH)));
  assert.equal(refused("a".repeat(MAX_PATTERN_LENGTH + 1)).code, "too-long");
  assert.equal(refused("😀".repeat(MAX_PATTERN_LENGTH + 1)).code, "too-long");
  assert.doesNotThrow(() => compileSafeRegex(`a{${MAX_REPEAT}}`));
  assert.equal(refused(`a{${MAX_REPEAT + 1}}`).code, "repeat-limit");
  // Nested counts multiply: 100 x 100 x 100 would be a million instructions. It stops at the cap.
  assert.equal(refused("((a{100}){100}){100}").code, "too-complex");
  assert.equal(refused("(a{50}){50}").code, "too-complex");
  assert.equal(refused("a{100}b{100}c{100}d{100}e{100}f").code, "too-complex");
  assert.doesNotThrow(() => compileSafeRegex("a{100}b{100}"));
  assert.equal(compileSafeRegex("a{100}").size, 101);
  assert.ok(compileSafeRegex("a{100}b{100}").size <= MAX_PROGRAM);
  // Nesting
  const deep = (n: number) => "(".repeat(n) + "a" + ")".repeat(n);
  assert.doesNotThrow(() => compileSafeRegex(deep(MAX_DEPTH)));
  assert.equal(refused(deep(MAX_DEPTH + 1)).code, "too-deep");
  // A pattern of the maximum length made only of nesting stays refused, with no stack overflow.
  assert.equal(refused("(".repeat(MAX_PATTERN_LENGTH)).code, "too-deep");
});

test("pathological patterns finish at once and give the right answer (no ReDoS)", () => {
  const hostile = [
    ["(a+)+$", "a".repeat(1000) + "!"],
    ["^(a+)+$", "a".repeat(1000) + "!"],
    ["(a|aa)+$", "a".repeat(1000) + "!"],
    ["(a|a)*$", "a".repeat(1000) + "!"],
    ["^(a*)*$", "a".repeat(1000) + "b"],
    ["(.*a){20}", "a".repeat(1000) + "b"],
    ["^(([a-z])+.)+[A-Z]([a-z])+$", "a".repeat(1000) + "!"],
    ["(x+x+)+y", "x".repeat(1000)],
    ["^(\\w+\\s?)*$", "word ".repeat(200) + "!"],
    ["(a?){100}a{100}", "a".repeat(100)],
    ["(a*)*b", "a".repeat(1000)],
  ] as const;
  const started = performance.now();
  for (const [pattern, text] of hostile) {
    const compiled = compileSafeRegex(pattern);
    compiled.test(text);
  }
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 3000, `eleven hostile matches took ${elapsed.toFixed(0)} ms`);
  // The answers are right, not merely fast.
  assert.equal(matches("(a+)+$", "a".repeat(1000) + "!"), false);
  assert.equal(matches("(a+)+$", "a".repeat(1000)), true);
  assert.equal(matches("^(a*)*$", "a".repeat(1000) + "b"), false);
  assert.equal(matches("(a?){100}a{100}", "a".repeat(100)), true);
  assert.equal(matches("(a?){100}a{100}", "a".repeat(99)), false);
});

test("a text longer than the limit matches nothing, so a huge text cannot make a match slow", () => {
  const huge = "a".repeat(MAX_TEXT * 50) + "needle";
  assert.equal(matches("needle", huge), false);
  assert.equal(matches("a", "a".repeat(MAX_TEXT + 1)), false);
  assert.equal(matches("a", "😀".repeat(MAX_TEXT + 1)), false, "counted in code points");
  assert.equal(matches("😀", "😀".repeat(MAX_TEXT)), true);
  assert.equal(matches("needle", "a".repeat(MAX_TEXT - 6) + "needle"), true);
  assert.equal(matches("needle", "a".repeat(MAX_TEXT - 5) + "needle"), false);
  const started = performance.now();
  compileSafeRegex("(a|aa)+$").test(huge + "!");
  compileSafeRegex("(a|aa)+$").test("a".repeat(MAX_TEXT));
  assert.ok(performance.now() - started < 1500);
});

test("the work of a match is counted, and a shared budget stops a costly pattern", () => {
  const budget: Budget = { remaining: 1_000_000 };
  const pattern = compileSafeRegex("a{50}b");
  pattern.test("a".repeat(200), budget);
  const spent = 1_000_000 - budget.remaining;
  assert.ok(spent > 0 && spent < 200 * 120, `one match spent ${spent} steps`);
  // The cost grows with the program, never explosively: doubling the text roughly doubles it.
  const twice: Budget = { remaining: 1_000_000 };
  pattern.test("a".repeat(400), twice);
  const spentTwice = 1_000_000 - twice.remaining;
  assert.ok(spentTwice < spent * 3, `${spentTwice} vs ${spent}`);
  const tiny: Budget = { remaining: 10 };
  assert.throws(() => pattern.test("a".repeat(200), tiny), BudgetExceeded);
  assert.ok(tiny.remaining < 0);
  // A match found early can still cost; a budget of zero refuses even a short text.
  assert.throws(() => compileSafeRegex("zzz").test("abcdef", { remaining: 0 }), BudgetExceeded);
});

for (const caseSensitive of [false, true])
  test(`differential: on random patterns of the supported subset it agrees with RegExp (${caseSensitive ? "case sensitive" : "case ignored"})`, () => {
    // A small deterministic generator (mulberry32) keeps the test repeatable.
    let seed = 0x13579bdf;
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)];
    const atoms = [
      "a",
      "b",
      "c",
      "A",
      "-",
      "1",
      ".",
      "[ab]",
      "[^a]",
      "[a-c]",
      "\\d",
      "\\w",
      "\\s",
      "\\.",
    ];
    const quant = ["", "", "", "*", "+", "?", "{2}", "{1,3}", "{2,}", "*?", "+?"];
    const build = (depth: number): string => {
      const parts: string[] = [];
      const count = 1 + Math.floor(random() * 3);
      for (let index = 0; index < count; index += 1) {
        let atom: string;
        const roll = random();
        if (depth < 2 && roll < 0.25) atom = `(${build(depth + 1)})`;
        else if (depth < 2 && roll < 0.35) atom = `(?:${build(depth + 1)}|${build(depth + 1)})`;
        else atom = pick(atoms);
        parts.push(atom + pick(quant));
      }
      let text = parts.join("");
      if (random() < 0.15) text = `${text}|${pick(atoms)}`;
      if (random() < 0.2) text = `^${text}`;
      if (random() < 0.2) text = `${text}$`;
      return text;
    };
    const alphabet = ["a", "b", "c", "A", "B", "-", "1", "2", " ", "."];
    const texts = ["", "a", "ab", "abc", "AbC", "a-1", "1 2", "..", "aaaa", "abcabc"];
    for (let round = 0; round < 40; round += 1) {
      let text = "";
      for (let index = Math.floor(random() * 12); index > 0; index -= 1) text += pick(alphabet);
      texts.push(text);
    }
    let compared = 0;
    for (let round = 0; round < 1500; round += 1) {
      const pattern = build(0);
      let native: RegExp;
      try {
        native = new RegExp(pattern, caseSensitive ? "" : "i");
      } catch {
        continue;
      }
      let compiled;
      try {
        compiled = compileSafeRegex(pattern, { caseSensitive });
      } catch (error) {
        assert.ok(error instanceof SafeRegexError);
        assert.ok(
          ["too-complex", "syntax", "repeat-limit", "too-deep", "too-long", "unsupported"].includes(
            error.code,
          ),
        );
        continue;
      }
      for (const text of texts) {
        assert.equal(
          compiled.test(text),
          native.test(text),
          `/${pattern}/${caseSensitive ? "" : "i"} on ${JSON.stringify(text)}`,
        );
        compared += 1;
      }
    }
    assert.ok(compared > 20000, `only ${compared} comparisons ran`);
  });

// The log screen asks the same engine for a case-sensitive match and for lines
// longer than a name. Neither may weaken the guarantee: the work stays at most size x text.
test("case sensitivity is a choice of the caller, and the default is unchanged", () => {
  assert.equal(compileSafeRegex("error").test("ERROR: x"), true);
  assert.equal(compileSafeRegex("error", {}).test("ERROR: x"), true);
  assert.equal(compileSafeRegex("error", { caseSensitive: false }).test("ERROR: x"), true);
  const exact = compileSafeRegex("error", { caseSensitive: true });
  assert.equal(exact.test("ERROR: x"), false);
  assert.equal(exact.test("an error"), true);
  assert.equal(exact.caseSensitive, true);
  // Classes, shorthands and negation follow the same rule.
  assert.equal(compileSafeRegex("^[a-c]+$", { caseSensitive: true }).test("ABC"), false);
  assert.equal(compileSafeRegex("^[A-C]+$", { caseSensitive: true }).test("ABC"), true);
  assert.equal(compileSafeRegex("^[A-C]+$").test("abc"), true);
  assert.equal(compileSafeRegex("^[^a]+$", { caseSensitive: true }).test("AAA"), true);
  assert.equal(compileSafeRegex("^[^a]+$").test("AAA"), false);
  assert.equal(compileSafeRegex("^\\w+$", { caseSensitive: true }).test("Mixed_Case1"), true);
  // A non-ASCII letter is compared as it is: "É" is not "é" when the case matters.
  assert.equal(compileSafeRegex("é", { caseSensitive: true }).test("É"), false);
  assert.equal(compileSafeRegex("é").test("É"), true);
});

test("the text limit can be raised, but never past the hard limit, and it still bounds the work", () => {
  const line = "x".repeat(MAX_TEXT + 1);
  assert.equal(compileSafeRegex("x$").test(line), false, "default limit");
  const wide = compileSafeRegex("x$", { maxText: 16 * 1024 + 64 });
  assert.equal(wide.maxText, 16 * 1024 + 64);
  assert.equal(wide.test(line), true);
  assert.equal(wide.test("x".repeat(16 * 1024 + 65)), false, "one past the limit matches nothing");
  assert.equal(wide.test("x".repeat(16 * 1024 + 64)), true, "exactly the limit still matches");
  assert.equal(compileSafeRegex("x", { maxText: 10 ** 9 }).maxText, MAX_TEXT_LIMIT);
  assert.equal(compileSafeRegex("x", { maxText: -5 }).maxText, 1);
  assert.equal(compileSafeRegex("x", { maxText: 0 }).maxText, MAX_TEXT, "zero means the default");
  assert.equal(compileSafeRegex("x", { maxText: Number.NaN }).maxText, MAX_TEXT);
  assert.equal(compileSafeRegex("x", { maxText: 2.9 }).maxText, 2);
  // A hostile pattern over a whole raised-limit line is still answered, and counted in steps.
  const budget: Budget = { remaining: 100_000_000 };
  const started = performance.now();
  assert.equal(wide.test("a".repeat(16 * 1024), budget), false);
  assert.equal(
    compileSafeRegex("(a+)+$", { maxText: 16 * 1024 + 64 }).test(
      "a".repeat(16 * 1024) + "!",
      budget,
    ),
    false,
  );
  assert.equal(
    compileSafeRegex("(a|aa)+$", { maxText: 16 * 1024 + 64, caseSensitive: true }).test(
      "a".repeat(16 * 1024) + "!",
      budget,
    ),
    false,
  );
  assert.ok(performance.now() - started < 3000, "three whole-line hostile matches stay fast");
  assert.ok(budget.remaining < 100_000_000, "the steps were counted");
});
