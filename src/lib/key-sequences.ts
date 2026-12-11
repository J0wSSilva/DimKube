/**
 * "G then a key": two keys, one after the other, that go somewhere. The first key
 * is an action of the shortcut table (`go-prefix`, "G" until the person moves it to a combination
 * with Ctrl, Alt or Meta, as WCAG 2.1.4 asks of a shortcut made of one character); the second is
 * fixed here. Pure rules, no React and no DOM: the screen asks `stepSequence` what a key press means.
 *
 * Every sequence names a command of the palette (`command-catalog.ts`), so the palette and the keys
 * can never disagree about where a key goes. None of them writes to a cluster: they only move
 * (a tab, a resource list, the focus). A change to the cluster always goes through its own form and
 * its own confirmation.
 */
import { eventCombo, inTerminal, inTextField } from "./shortcuts.ts";

/** How long the second key may take. */
export const SEQUENCE_WINDOW_MS = 2000;

export type Sequence = {
  /** The second key, in the canonical spelling of `eventCombo` with no modifier. */
  key: string;
  /** The id of the palette command it runs. */
  command: string;
};

/** Order is the order the help and the hint list them. */
export const SEQUENCES: readonly Sequence[] = [
  { key: "L", command: "go.list" },
  { key: "H", command: "go.health" },
  { key: "K", command: "go.kubectl" },
  { key: "T", command: "go.terminal" },
  { key: "F", command: "go.port-forwards" },
  { key: "I", command: "go.diagnostics" },
  { key: ",", command: "go.preferences" },
  { key: "B", command: "go.sidebar" },
  { key: "C", command: "go.contexts" },
  { key: "A", command: "go.content" },
  { key: "P", command: "kind.pods" },
  { key: "D", command: "kind.deployments" },
  { key: "S", command: "kind.services" },
  { key: "N", command: "kind.nodes" },
  { key: "E", command: "kind.events" },
  { key: "M", command: "kind.configmaps" },
];

export function sequenceKeyOf(command: string): string | null {
  return SEQUENCES.find((sequence) => sequence.command === command)?.key ?? null;
}

/** The keys that only change what the next key means. */
const MODIFIER_KEYS = new Set([
  "Shift",
  "Control",
  "Alt",
  "AltGraph",
  "Meta",
  "OS",
  "Super",
  "Hyper",
  "Fn",
  "FnLock",
  "CapsLock",
  "NumLock",
  "ScrollLock",
  "Symbol",
  "SymbolLock",
]);

/** Waiting for the second key since this time (ms), or not waiting. */
export type SequenceState = { startedAt: number } | null;

type KeyEventLike = Parameters<typeof eventCombo>[0] & {
  target: EventTarget | null;
  repeat?: boolean;
};

export type SequenceStep = {
  state: SequenceState;
  /** The command to run, when the key completed a sequence. */
  command: string | null;
  /** The key was part of the sequence (completed or cancelled it): the page must not also act on it. */
  consumed: boolean;
};

/** The first key was pressed: wait for the second. */
export function beginSequence(now: number): SequenceState {
  return { startedAt: now };
}

/** Whether the second key is still welcome. */
export function sequenceOpen(state: SequenceState, now: number): boolean {
  return state !== null && now - state.startedAt <= SEQUENCE_WINDOW_MS;
}

/**
 * What a key press means while a sequence waits for its second key.
 * - A modifier alone (Shift, to type a capital) changes nothing and keeps waiting.
 * - Esc cancels and is consumed. A key that is in no sequence cancels and goes on to do what it
 *   always did (Tab still moves the focus).
 * - Typing in a field or in a terminal cancels at once: those keys belong to the field.
 * - A sequence key with a modifier (Ctrl+L, Shift+H) is not the second key.
 */
export function stepSequence(state: SequenceState, event: KeyEventLike, now: number): SequenceStep {
  const pass = (next: SequenceState): SequenceStep => ({
    state: next,
    command: null,
    consumed: false,
  });
  if (state === null) return pass(null);
  if (!sequenceOpen(state, now)) return pass(null);
  if (event.repeat) return pass(state);
  if (inTerminal(event.target) || inTextField(event.target)) return pass(null);
  if (event.key === "Escape") return { state: null, command: null, consumed: true };
  // A modifier alone (Shift to type a capital) has no combination: wait for the key it goes with.
  if (MODIFIER_KEYS.has(event.key)) return pass(state);
  const combo = eventCombo(event);
  const found = SEQUENCES.find((sequence) => sequence.key === combo);
  if (found) return { state: null, command: found.command, consumed: true };
  return pass(null);
}
