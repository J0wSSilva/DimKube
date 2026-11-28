import type { Command } from "../lib/command-catalog";
import { useT } from "../lib/i18n-context";
import { SEQUENCES } from "../lib/key-sequences";
import "./CommandPalette.css";

/**
 * Shown while the first key of "G then a key" waits for its second: the keys and where they go, in
 * a live region so a screen reader says it too. Esc, a wrong key or two seconds end it.
 */
export function SequenceHint({
  prefix,
  commands,
}: {
  prefix: string;
  commands: readonly Command[];
}) {
  const t = useT();
  return (
    <div className="sequence-hint" role="status" aria-live="polite" data-sequence-hint="">
      <p>{t("sequence.waiting", { prefix })}</p>
      <ul>
        {SEQUENCES.map((sequence) => (
          <li key={sequence.command}>
            <kbd>{sequence.key}</kbd>{" "}
            {commands.find((command) => command.id === sequence.command)!.label}
          </li>
        ))}
      </ul>
    </div>
  );
}
