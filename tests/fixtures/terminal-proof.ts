import "@xterm/xterm/css/xterm.css";
import { decodeBase64, openTerminal, type TerminalSize } from "../../src/lib/terminal";

/** What a test needs to see of the emulator: what it sent, its sizes, and what it shows. */
type Proof = {
  inputs: string[];
  sizes: TerminalSize[];
  /** The size the program was last told. */
  lastSize: () => TerminalSize;
  replay: () => Promise<void>;
  /** Feeds the terminal text as if a program had printed it. */
  write: (text: string) => void;
  lines: () => string[];
  /** The keys the page itself saw, in order: the ones the emulator left to the app. */
  pageKeys: string[];
};

const inputs: string[] = [];
const sizes: TerminalSize[] = [];
const pageKeys: string[] = [];
// Like the app: Ctrl+PageDown leads out of the terminal, so the emulator must not send it on.
const leavesTerminal = (event: KeyboardEvent) => event.ctrlKey && event.key === "PageDown";
window.addEventListener("keydown", (event) => pageKeys.push(event.key));
const host = document.getElementById("host") as HTMLElement;
const session = openTerminal(
  host,
  {
    onInput: (data) => inputs.push(data),
    onResize: (size) => sizes.push(size),
  },
  "Terminal de prova",
  { isAppKey: leavesTerminal, screenReader: location.search.includes("screenreader") },
);
sizes.push(session.size());

const proof: Proof = {
  inputs,
  sizes,
  pageKeys,
  lastSize: () => sizes[sizes.length - 1],
  lines: () => session.lines(),
  write: (text) => session.write(new TextEncoder().encode(text)),
  replay: async () => {
    const response = await fetch("./conpty-session.base64");
    const bytes = decodeBase64((await response.text()).trim());
    if (!bytes) throw new Error("captura inválida");
    session.write(bytes);
  },
};
(window as unknown as { __proof: Proof }).__proof = proof;
