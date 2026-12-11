/**
 * The screen opened first. No React and no DOM here, so the preferences contract (and
 * the Node tests) can read it. The ids are what the backend stores; the names in each language are in
 * the message catalogues (`startScreen.<id>`).
 *
 * - `list` is the resource list the app has always opened on, the default;
 * - `health` is the Health tab: what the selected contexts report as wrong, read once the app is up.
 *
 * Choosing `health` changes only which tab is selected after the opening calls. It reads the same
 * clusters, with the same permissions, only the ones already selected and trusted, and never writes.
 */
export const START_SCREENS = ["list", "health"] as const;
export type StartScreen = (typeof START_SCREENS)[number];

export const DEFAULT_START_SCREEN: StartScreen = "list";

export const isStartScreen = (value: unknown): value is StartScreen =>
  typeof value === "string" && (START_SCREENS as readonly string[]).includes(value);
