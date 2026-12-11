import { MISSING } from "./age.ts";
import { createTranslate, type Language } from "./i18n.ts";

/**
 * Status bar label for the time one context may take in a query. The number comes
 * from get_app_config, so the frontend never holds its own copy of it; until that
 * has loaded the label shows a dash.
 */
export function timeoutLabel(deadlineSeconds: number | null, language: Language = "pt-BR"): string {
  const value = deadlineSeconds === null ? MISSING : `${deadlineSeconds} s`;
  return createTranslate(language)("status.timeout", { value });
}
