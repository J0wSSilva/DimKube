import { LANGUAGES, type Language } from "../lib/i18n";
import { useT } from "../lib/i18n-context";
import { DENSITIES, ROW_HEIGHTS } from "../lib/density";
import { START_SCREENS } from "../lib/start-screen";
import { useResolvedTheme } from "../lib/theme";
import { THEME_CHOICES, type ThemeChoice } from "../lib/theme-choices";
import type { PreferencesApi } from "../lib/use-preferences";

/** What "in use now" says for a fixed choice. */
const NOW = {
  light: "appearance.themeLight",
  dark: "appearance.themeDark",
  brown: "appearance.themeBrown",
  contrast: "appearance.themeContrast",
} as const satisfies Record<Exclude<ThemeChoice, "system">, string>;

/**
 * Language, theme and the density of the tables. All are radio groups, so the arrow keys move between the choices, and a
 * choice applies at once and is saved by the backend like any other preference.
 */
export function AppearanceSection({ prefs }: { prefs: PreferencesApi }) {
  const t = useT();
  const { language, theme, density, startScreen } = prefs.preferences;
  const resolved = useResolvedTheme(theme);
  const now =
    theme === "system"
      ? t(resolved === "light" ? "appearance.themeSystemLight" : "appearance.themeSystemDark")
      : t(NOW[theme]);

  return (
    <section aria-label={t("appearance.title")} className="appearance">
      <h3>{t("appearance.title")}</h3>

      <fieldset className="appearance__group">
        <legend>{t("appearance.language")}</legend>
        {LANGUAGES.map((value: Language) => (
          <label key={value} lang={value}>
            <input
              type="radio"
              name="language"
              value={value}
              checked={language === value}
              onChange={() => void prefs.setLanguage(value)}
            />{" "}
            {t(value === "en" ? "language.en" : "language.pt-BR")}
          </label>
        ))}
        <p className="muted">{t("appearance.languageHelp")}</p>
      </fieldset>

      <fieldset className="appearance__group">
        <legend>{t("appearance.theme")}</legend>
        {THEME_CHOICES.map((value) => (
          <label key={value} className="appearance__choice">
            <input
              type="radio"
              name="theme"
              value={value}
              checked={theme === value}
              onChange={() => void prefs.setTheme(value)}
            />{" "}
            {t(`theme.${value}` as const)}
            {value !== "system" && (
              <>
                {" "}
                <span className="theme-sample" data-theme-sample={value} aria-hidden="true">
                  Aa
                </span>
              </>
            )}
          </label>
        ))}
        <p className="muted">{t("appearance.themeHelp")}</p>
        <p className="muted" aria-live="polite">
          {t("appearance.themeNow", { theme: now })} {t("appearance.terminalNote")}
        </p>
      </fieldset>

      <fieldset className="appearance__group">
        <legend>{t("appearance.density")}</legend>
        {DENSITIES.map((value) => (
          <label key={value}>
            <input
              type="radio"
              name="density"
              value={value}
              checked={density === value}
              onChange={() => void prefs.setDensity(value)}
            />{" "}
            {t(`density.${value}` as const)}
          </label>
        ))}
        <p className="muted">{t("appearance.densityHelp")}</p>
        <p className="muted" aria-live="polite">
          {t("appearance.densityNow", { height: ROW_HEIGHTS[density] })}
        </p>
      </fieldset>

      <fieldset className="appearance__group">
        <legend>{t("appearance.startScreen")}</legend>
        {START_SCREENS.map((value) => (
          <label key={value}>
            <input
              type="radio"
              name="startScreen"
              value={value}
              checked={startScreen === value}
              onChange={() => void prefs.setStartScreen(value)}
            />{" "}
            {t(`startScreen.${value}` as const)}
          </label>
        ))}
        <p className="muted">{t("appearance.startScreenHelp")}</p>
      </fieldset>
    </section>
  );
}
