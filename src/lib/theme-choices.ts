/**
 * The closed set of themes. No React and no DOM here, so the preferences contract
 * (and the Node tests) can read it. The ids are what the backend stores and what `data-theme` shows;
 * the names in each language are in the message catalogues.
 *
 * - `system` follows the operating system and resolves to `light` or `dark`;
 * - `light` (cream page, cobalt accent) and `dark` (navy, the default);
 * - `brown` (Castanho): a warm dark theme from the fur of the mascot;
 * - `contrast` (Alto contraste): black and white, edges that are drawn, shapes next to colours.
 */
export const THEME_CHOICES = ["system", "light", "dark", "brown", "contrast"] as const;
export type ThemeChoice = (typeof THEME_CHOICES)[number];

/** What the page can be painted with: every choice but `system`, which resolves to one of them. */
export const RESOLVED_THEMES = ["light", "dark", "brown", "contrast"] as const;
export type ResolvedTheme = (typeof RESOLVED_THEMES)[number];

export const isThemeChoice = (value: unknown): value is ThemeChoice =>
  typeof value === "string" && (THEME_CHOICES as readonly string[]).includes(value);
