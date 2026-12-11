import { useT } from "../lib/i18n-context";

/**
 * Screen reader mode of a terminal. Off by default: it makes the emulator keep an accessible copy
 * of the output (a list of rows and a live region), which costs speed when a program prints a lot.
 * The choice only lasts while the screen is open and applies at once to the terminal that is open.
 */
export function ScreenReaderOption({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  const t = useT();
  return (
    <div className="terminal-panel__option">
      <label>
        <input
          type="checkbox"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
        />{" "}
        {t("sro.mode")}
      </label>
      <p className="terminal-panel__hint">{t("sro.hint")}</p>
    </div>
  );
}
