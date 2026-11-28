import type { Command } from "../lib/command-catalog";
import type { MessageKey } from "../lib/i18n";
import { useT } from "../lib/i18n-context";
import { SEQUENCES } from "../lib/key-sequences";
import { SEQUENCE_PREFIX_ACTION, SHORTCUT_ACTIONS } from "../lib/shortcuts";
import "./CommandPalette.css";

type Props = {
  /** The combination every action answers to now (the person's own, where they changed it). */
  combos: Readonly<Record<string, string>>;
  /** The palette commands, to name what each "G then a key" goes to. */
  commands: readonly Command[];
};

/**
 * The help of the keyboard: the combinations as they are now, the keys of the palette and
 * the "G then a key" sequences. It is the content of a dialog (`Modal`), which holds the focus,
 * closes with Esc and gives the focus back; every row is plain text, so it reads linearly.
 */
export function ShortcutsHelp({ combos, commands }: Props) {
  const t = useT();
  const prefix = combos[SEQUENCE_PREFIX_ACTION];
  const nameOf = (id: string) => commands.find((command) => command.id === id)!.label;
  return (
    <div className="shortcuts-help">
      <p className="muted">{t("help.intro", { combo: combos["open-palette"] })}</p>

      <table className="shortcuts-help__table">
        <caption>{t("help.combos")}</caption>
        <thead>
          <tr>
            <th scope="col">{t("shortcuts.action")}</th>
            <th scope="col">{t("shortcuts.keys")}</th>
          </tr>
        </thead>
        <tbody>
          {SHORTCUT_ACTIONS.filter((action) => action.id !== SEQUENCE_PREFIX_ACTION).map(
            (action) => (
              <tr key={action.id} data-action={action.id}>
                <th scope="row">{t(`shortcut.${action.id}` as MessageKey)}</th>
                <td>
                  <kbd>{combos[action.id]}</kbd>
                </td>
              </tr>
            ),
          )}
        </tbody>
      </table>

      <table className="shortcuts-help__table" data-help="sequences">
        <caption>{t("help.sequences", { prefix })}</caption>
        <thead>
          <tr>
            <th scope="col">{t("help.goesTo")}</th>
            <th scope="col">{t("shortcuts.keys")}</th>
          </tr>
        </thead>
        <tbody>
          {SEQUENCES.map((sequence) => (
            <tr key={sequence.command} data-command={sequence.command}>
              <th scope="row">{nameOf(sequence.command)}</th>
              <td>
                <kbd>{prefix}</kbd> {t("help.then")} <kbd>{sequence.key}</kbd>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted">{t("help.sequencesNote", { prefix })}</p>

      <table className="shortcuts-help__table" data-help="palette">
        <caption>{t("help.palette")}</caption>
        <tbody>
          {(
            [
              ["↑ ↓", "help.paletteMove"],
              ["PageUp PageDown", "help.palettePage"],
              ["Enter", "help.paletteRun"],
              ["Esc", "help.paletteClose"],
            ] as const
          ).map(([keys, text]) => (
            <tr key={keys}>
              <th scope="row">{t(text)}</th>
              <td>
                <kbd>{keys}</kbd>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted">{t("help.writeNote")}</p>
    </div>
  );
}
