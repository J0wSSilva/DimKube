// A regular-expression engine for the list filter that cannot be made to hang.
//
// The browser's own `RegExp` backtracks, so a pattern such as `(a+)+$` against a long text takes
// exponential time and freezes the screen, and a script cannot interrupt it. This module compiles a
// small, well-defined subset to a program and runs it as a Thompson NFA simulation (a "Pike VM"
// without captures): every text position advances all live threads together, so the work is at most
// `program size x text length`, whatever the pattern. On top of that the pattern, the program, the
// repeat counts, the nesting and the text are all capped, and a caller can pass a shared `Budget`
// of steps so a whole list of rows is bounded too.
//
// Syntax: literals, `.`, classes `[a-z_]` and `[^...]` (with `\d \w \s` and their negations inside),
// `\d \w \s \D \W \S`, escaped punctuation, `^` and `$` anchors, groups `( )` and `(?: )`,
// alternation `|`, and the quantifiers `* + ?` and `{n}`, `{n,}`, `{n,m}` (a trailing `?` is
// accepted and changes nothing, since only "does it match" matters). NOT supported, and refused with
// a clear error: back-references, lookaround, named groups, flags, `\b`, Unicode property escapes
// and any letter or digit escape that is not listed. Matching ignores case and is unanchored (it
// finds the pattern anywhere in the text), like the plain-text filter.

/** Longest pattern accepted, in characters. */
export const MAX_PATTERN_LENGTH = 200;
/** Largest repeat count in `{n,m}`. */
export const MAX_REPEAT = 100;
/** Most instructions a compiled program may have: bounds memory and the work per character. */
export const MAX_PROGRAM = 500;
/** Deepest nesting of groups. */
export const MAX_DEPTH = 16;
/** Longest text matched, in code points. A longer text matches nothing (it is not a real name or label). */
export const MAX_TEXT = 1024;
/** Most a caller may raise `maxText` to (the log screen matches whole lines). */
export const MAX_TEXT_LIMIT = 32 * 1024;

/**
 * What a caller may change without touching the engine's guarantees: whether letters must match in
 * case (default: no, as before), and how long a text may be before it matches nothing (default
 * `MAX_TEXT`, never more than `MAX_TEXT_LIMIT`). The work stays at most `size x maxText` steps.
 */
export type SafeRegexOptions = { caseSensitive?: boolean; maxText?: number };

export type SafeRegexErrorCode =
  "empty" | "too-long" | "syntax" | "unsupported" | "repeat-limit" | "too-complex" | "too-deep";

/** Why a pattern was refused. `position` is the 1-based character where it went wrong, or 0. */
export class SafeRegexError extends Error {
  readonly code: SafeRegexErrorCode;
  readonly position: number;
  constructor(code: SafeRegexErrorCode, position = 0) {
    super(`${code}@${position}`);
    this.name = "SafeRegexError";
    this.code = code;
    this.position = position;
  }
}

/** A count of steps shared by several matches; once it runs out matching stops being possible. */
export type Budget = { remaining: number };

/** What `SafeRegex.test` throws when the shared budget is gone. */
export class BudgetExceeded extends Error {
  constructor() {
    super("budget");
    this.name = "BudgetExceeded";
  }
}

type Range = readonly [number, number];
type ClassSet = { ranges: readonly Range[]; negated: boolean };

type Node =
  | { type: "empty" }
  | { type: "char"; code: number }
  | { type: "any" }
  | { type: "class"; set: ClassSet }
  | { type: "begin" }
  | { type: "end" }
  | { type: "cat"; items: Node[] }
  | { type: "alt"; items: Node[] }
  | { type: "repeat"; node: Node; min: number; max: number }; // max -1 = unbounded

const DIGIT: readonly Range[] = [[48, 57]];
const WORD: readonly Range[] = [
  [48, 57],
  [65, 90],
  [95, 95],
  [97, 122],
];
const SPACE: readonly Range[] = [
  [9, 13],
  [32, 32],
];

/** Code points outside the given ranges, as ranges (for `\D \W \S` inside a class). */
function complement(ranges: readonly Range[]): Range[] {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const result: Range[] = [];
  let next = 0;
  for (const [low, high] of sorted) {
    if (low > next) result.push([next, low - 1]);
    next = Math.max(next, high + 1);
  }
  if (next <= 0x10ffff) result.push([next, 0x10ffff]);
  return result;
}

const isAlnum = (code: number) =>
  (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);

class Parser {
  private index = 0;
  private depth = 0;
  private readonly chars: number[];
  constructor(pattern: string) {
    this.chars = Array.from(pattern, (char) => char.codePointAt(0) as number);
  }

  parse(): Node {
    const node = this.alternation();
    if (this.index < this.chars.length) throw new SafeRegexError("syntax", this.index + 1); // stray ")"
    return node;
  }

  private peek(): number | undefined {
    return this.chars[this.index];
  }

  private alternation(): Node {
    const items = [this.concatenation()];
    while (this.peek() === 124) {
      this.index += 1;
      items.push(this.concatenation());
    }
    return items.length === 1 ? items[0] : { type: "alt", items };
  }

  private concatenation(): Node {
    const items: Node[] = [];
    for (;;) {
      const code = this.peek();
      if (code === undefined || code === 124 || code === 41) break;
      items.push(this.quantified());
    }
    if (items.length === 0) return { type: "empty" };
    return items.length === 1 ? items[0] : { type: "cat", items };
  }

  private quantified(): Node {
    const atomStart = this.index;
    const atom = this.atom();
    const code = this.peek();
    let min: number;
    let max: number;
    if (code === 42) [min, max] = [0, -1];
    else if (code === 43) [min, max] = [1, -1];
    else if (code === 63) [min, max] = [0, 1];
    else if (code === 123) {
      const counted = this.counted();
      if (counted === null) return atom; // a "{" that is not a count is a literal; see atom()
      [min, max] = counted;
    } else return atom;
    if (code !== 123) this.index += 1;
    if (atom.type === "begin" || atom.type === "end")
      throw new SafeRegexError("syntax", atomStart + 1);
    if (this.peek() === 63) this.index += 1; // lazy marker: no effect on "does it match"
    const next = this.peek();
    if (next === 42 || next === 43 || next === 63 || next === 123)
      throw new SafeRegexError("syntax", this.index + 1); // "a**", "a++" (possessive): not supported
    return { type: "repeat", node: atom, min, max };
  }

  /** `{n}`, `{n,}` or `{n,m}` at the cursor; null (cursor untouched) when it is not a count. */
  private counted(): [number, number] | null {
    let cursor = this.index + 1;
    const number = (): number | null => {
      const start = cursor;
      let value = 0;
      while (cursor < this.chars.length && this.chars[cursor] >= 48 && this.chars[cursor] <= 57) {
        value = Math.min(value * 10 + (this.chars[cursor] - 48), 1_000_000);
        cursor += 1;
      }
      return cursor === start ? null : value;
    };
    const min = number();
    if (min === null) return null;
    let max: number = min;
    if (this.chars[cursor] === 44) {
      cursor += 1;
      const upper = number();
      max = upper === null ? -1 : upper;
    }
    if (this.chars[cursor] !== 125) return null;
    if (min > MAX_REPEAT || max > MAX_REPEAT)
      throw new SafeRegexError("repeat-limit", this.index + 1);
    if (max !== -1 && max < min) throw new SafeRegexError("syntax", this.index + 1);
    this.index = cursor + 1;
    return [min, max];
  }

  private atom(): Node {
    const position = this.index + 1;
    const code = this.chars[this.index];
    this.index += 1;
    switch (code) {
      case 40: {
        if (this.peek() === 63) {
          if (this.chars[this.index + 1] !== 58) throw new SafeRegexError("unsupported", position);
          this.index += 2;
        }
        this.depth += 1;
        if (this.depth > MAX_DEPTH) throw new SafeRegexError("too-deep", position);
        const inner = this.alternation();
        if (this.peek() !== 41) throw new SafeRegexError("syntax", position); // never closed
        this.index += 1;
        this.depth -= 1;
        return inner;
      }
      case 91:
        return { type: "class", set: this.charClass(position) };
      case 46:
        return { type: "any" };
      case 94:
        return { type: "begin" };
      case 36:
        return { type: "end" };
      case 92:
        return this.escape(position);
      case 42:
      case 43:
      case 63:
        throw new SafeRegexError("syntax", position); // nothing to repeat
      case 123: {
        // "{" is a literal unless it is a well-formed count with nothing before it.
        this.index -= 1;
        if (this.counted() !== null) throw new SafeRegexError("syntax", position);
        this.index += 1;
        return { type: "char", code: 123 };
      }
      default:
        return { type: "char", code: code as number };
    }
  }

  private escape(position: number): Node {
    const code = this.chars[this.index];
    if (code === undefined) throw new SafeRegexError("syntax", position);
    this.index += 1;
    const shorthand = shorthandSet(code);
    if (shorthand) return { type: "class", set: shorthand };
    if (isAlnum(code)) throw new SafeRegexError("unsupported", position);
    return { type: "char", code };
  }

  private charClass(position: number): ClassSet {
    let negated = false;
    if (this.peek() === 94) {
      negated = true;
      this.index += 1;
    }
    const ranges: Range[] = [];
    let first = true;
    for (;;) {
      const code = this.chars[this.index];
      if (code === undefined) throw new SafeRegexError("syntax", position); // never closed
      this.index += 1;
      if (code === 93 && !first) break;
      first = false;
      const low = this.classAtom(code, ranges, position);
      if (low === null) continue; // a shorthand such as \d added its own ranges
      if (
        this.peek() === 45 &&
        this.chars[this.index + 1] !== 93 &&
        this.index + 1 < this.chars.length
      ) {
        this.index += 1;
        const rawHigh = this.chars[this.index];
        this.index += 1;
        const high = this.classAtom(rawHigh, ranges, position, true);
        if (high === null) throw new SafeRegexError("syntax", position);
        if (high < low) throw new SafeRegexError("syntax", position);
        ranges.push([low, high]);
      } else {
        ranges.push([low, low]);
      }
    }
    return { ranges, negated };
  }

  /** One class member: its code point, or null after adding the ranges of a shorthand. */
  private classAtom(
    code: number,
    ranges: Range[],
    position: number,
    inRange = false,
  ): number | null {
    if (code !== 92) return code;
    const next = this.chars[this.index];
    if (next === undefined) throw new SafeRegexError("syntax", position);
    this.index += 1;
    const shorthand = shorthandSet(next);
    if (shorthand) {
      if (inRange) throw new SafeRegexError("syntax", position);
      ranges.push(...(shorthand.negated ? complement(shorthand.ranges) : shorthand.ranges));
      return null;
    }
    if (isAlnum(next)) throw new SafeRegexError("unsupported", position);
    return next;
  }
}

function shorthandSet(code: number): ClassSet | null {
  switch (code) {
    case 100:
      return { ranges: DIGIT, negated: false };
    case 68:
      return { ranges: DIGIT, negated: true };
    case 119:
      return { ranges: WORD, negated: false };
    case 87:
      return { ranges: WORD, negated: true };
    case 115:
      return { ranges: SPACE, negated: false };
    case 83:
      return { ranges: SPACE, negated: true };
    default:
      return null;
  }
}

// Instructions of the compiled program.
const CHAR = 0;
const ANY = 1;
const CLASS = 2;
const SPLIT = 3;
const JUMP = 4;
const BEGIN = 5;
const END = 6;
const MATCH = 7;

type Instruction =
  | { op: typeof CHAR; code: number }
  | { op: typeof ANY }
  | { op: typeof CLASS; set: ClassSet }
  | { op: typeof SPLIT; first: number; second: number }
  | { op: typeof JUMP; target: number }
  | { op: typeof BEGIN }
  | { op: typeof END }
  | { op: typeof MATCH };

function compile(root: Node): Instruction[] {
  const program: Instruction[] = [];
  const emit = (instruction: Instruction): number => {
    if (program.length >= MAX_PROGRAM) throw new SafeRegexError("too-complex");
    program.push(instruction);
    return program.length - 1;
  };
  const gen = (node: Node): void => {
    switch (node.type) {
      case "empty":
        return;
      case "char":
        emit({ op: CHAR, code: node.code });
        return;
      case "any":
        emit({ op: ANY });
        return;
      case "class":
        emit({ op: CLASS, set: node.set });
        return;
      case "begin":
        emit({ op: BEGIN });
        return;
      case "end":
        emit({ op: END });
        return;
      case "cat":
        node.items.forEach(gen);
        return;
      case "alt": {
        const jumps: number[] = [];
        node.items.forEach((item, position) => {
          if (position === node.items.length - 1) return gen(item);
          const split = emit({ op: SPLIT, first: 0, second: 0 });
          (program[split] as { first: number }).first = program.length;
          gen(item);
          jumps.push(emit({ op: JUMP, target: 0 }));
          (program[split] as { second: number }).second = program.length;
        });
        for (const jump of jumps) (program[jump] as { target: number }).target = program.length;
        return;
      }
      case "repeat": {
        for (let count = 0; count < node.min; count += 1) gen(node.node);
        if (node.max === -1) {
          // x* : L1: split L2, L3; L2: x; jump L1; L3:
          const split = emit({ op: SPLIT, first: 0, second: 0 });
          (program[split] as { first: number }).first = program.length;
          gen(node.node);
          emit({ op: JUMP, target: split });
          (program[split] as { second: number }).second = program.length;
        } else {
          // x{0,k}: each optional copy may skip all the remaining ones.
          const splits: number[] = [];
          for (let count = node.min; count < node.max; count += 1) {
            const split = emit({ op: SPLIT, first: 0, second: 0 });
            (program[split] as { first: number }).first = program.length;
            splits.push(split);
            gen(node.node);
          }
          for (const split of splits)
            (program[split] as { second: number }).second = program.length;
        }
        return;
      }
    }
  };
  gen(root);
  emit({ op: MATCH });
  return program;
}

function inRanges(ranges: readonly Range[], code: number): boolean {
  for (const [low, high] of ranges) if (code >= low && code <= high) return true;
  return false;
}

/**
 * The code points a text is matched as (lower case unless the match is case sensitive); null when
 * the text is longer than `maxText`.
 */
function toCodes(text: string, maxText: number, fold: boolean): number[] | null {
  if (text.length > maxText * 2) return null;
  const codes: number[] = [];
  for (const char of fold ? text.toLowerCase() : text) {
    if (codes.length >= maxText) return null;
    codes.push(char.codePointAt(0) as number);
  }
  return codes;
}

function matchesClass(set: ClassSet, code: number, fold: boolean): boolean {
  // A folded text is lower-cased, so a class written in upper case is checked against both forms.
  let found = inRanges(set.ranges, code);
  if (!found && fold) {
    const upper = String.fromCodePoint(code).toUpperCase();
    if (upper.length === (code > 0xffff ? 2 : 1))
      found = inRanges(set.ranges, upper.codePointAt(0) as number);
  }
  return set.negated ? !found : found;
}

/** A compiled pattern. Build it with `compileSafeRegex`; `test` is the only way to run it. */
export class SafeRegex {
  readonly source: string;
  readonly caseSensitive: boolean;
  readonly maxText: number;
  private readonly program: Instruction[];
  private readonly literal: number[];

  constructor(source: string, program: Instruction[], options: SafeRegexOptions = {}) {
    this.source = source;
    this.program = program;
    this.caseSensitive = options.caseSensitive === true;
    const wanted = options.maxText ?? MAX_TEXT;
    this.maxText = Math.min(MAX_TEXT_LIMIT, Math.max(1, Math.floor(wanted) || MAX_TEXT));
    this.literal = program.map((instruction) =>
      instruction.op === CHAR
        ? this.caseSensitive
          ? instruction.code
          : (String.fromCodePoint(instruction.code).toLowerCase().codePointAt(0) as number)
        : -1,
    );
  }

  /** Number of instructions (what the work per character is proportional to). */
  get size(): number {
    return this.program.length;
  }

  /**
   * True when the pattern matches anywhere in the text (case ignored unless `caseSensitive`). Every thread step costs one
   * unit of `budget`; when the budget cannot pay for the run, `BudgetExceeded` is thrown and the
   * result is unknown. Without a budget the run is still bounded by `size x MAX_TEXT`.
   */
  test(text: string, budget?: Budget): boolean {
    const codes = toCodes(text, this.maxText, !this.caseSensitive);
    if (codes === null) return false;
    const program = this.program;
    const size = program.length;
    let current = new Int32Array(size);
    let next = new Int32Array(size);
    let currentCount = 0;
    let nextCount = 0;
    // `mark[pc]` holds the step at which pc was last added, so a state enters a step only once.
    const mark = new Int32Array(size).fill(-1);
    const stack = new Int32Array(size * 2 + 2);
    let matched = false;
    let steps = 0;
    const length = codes.length;

    const add = (start: number, step: number, target: Int32Array, count: number): number => {
      let top = 0;
      stack[top++] = start;
      while (top > 0) {
        const pc = stack[--top];
        if (mark[pc] === step) continue;
        mark[pc] = step;
        steps += 1;
        const instruction = program[pc];
        switch (instruction.op) {
          case JUMP:
            stack[top++] = instruction.target;
            break;
          case SPLIT:
            stack[top++] = instruction.second;
            stack[top++] = instruction.first;
            break;
          case BEGIN:
            if (step === 0) stack[top++] = pc + 1;
            break;
          case END:
            if (step === length) stack[top++] = pc + 1;
            break;
          case MATCH:
            matched = true;
            break;
          default:
            target[count++] = pc;
        }
      }
      return count;
    };

    for (let step = 0; step <= length && !matched; step += 1) {
      // Unanchored search: a new thread may start at every position.
      currentCount = add(0, step, current, currentCount);
      if (matched) break;
      if (step === length) break;
      const code = codes[step];
      nextCount = 0;
      steps += currentCount;
      // The next step's marks are keyed `step + 1`, which `add` receives below.
      for (let thread = 0; thread < currentCount; thread += 1) {
        const pc = current[thread];
        const instruction = program[pc];
        let advance = false;
        if (instruction.op === CHAR) advance = this.literal[pc] === code;
        else if (instruction.op === ANY) advance = code !== 10 && code !== 13;
        else if (instruction.op === CLASS)
          advance = matchesClass(instruction.set, code, !this.caseSensitive);
        if (advance) nextCount = add(pc + 1, step + 1, next, nextCount);
        if (matched) break;
      }
      if (budget) {
        budget.remaining -= steps;
        steps = 0;
        if (budget.remaining < 0) throw new BudgetExceeded();
      }
      [current, next] = [next, current];
      currentCount = nextCount;
    }
    if (budget) {
      budget.remaining -= steps;
      if (budget.remaining < 0) throw new BudgetExceeded();
    }
    return matched;
  }
}

/** Compiles a pattern or throws a `SafeRegexError` that says which limit or rule it broke. */
export function compileSafeRegex(source: string, options?: SafeRegexOptions): SafeRegex {
  if (source === "") throw new SafeRegexError("empty");
  if (Array.from(source).length > MAX_PATTERN_LENGTH) throw new SafeRegexError("too-long");
  const tree = new Parser(source).parse();
  return new SafeRegex(source, compile(tree), options);
}
