import { createTranslate } from "./i18n";
import { RESOURCES } from "./resources";

/** Each language is named in itself, in whichever language the screen is in. */
export const LANGUAGE_NAMES = { "pt-BR": "Português (Brasil)", en: "English" } as const;

/**
 * The name a table is shown under (the id for one this version does not know). Resource names are
 * Kubernetes kinds, so only "custom" has a sentence of its own: pass it translated.
 */
export function tableName(
  table: string,
  customLabel = createTranslate("pt-BR")("prefs.customTable"),
): string {
  if (table === "custom") return customLabel;
  return RESOURCES.find((resource) => resource.id === table)?.label ?? table;
}
