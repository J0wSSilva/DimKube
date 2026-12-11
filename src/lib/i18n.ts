import { en } from "./messages/en.ts";
import { ptBR, type MessageKey } from "./messages/pt-BR.ts";

export type { MessageKey };
export type Language = "pt-BR" | "en";
export type Params = Record<string, string | number>;
/** A text, or the two forms of a text that depends on a count (`one` only when the count is 1). */
export type { Message } from "./messages/types.ts";
import type { Message } from "./messages/types.ts";

export const LANGUAGES: readonly Language[] = ["pt-BR", "en"];

const CATALOGS: Record<Language, Record<MessageKey, Message>> = { "pt-BR": ptBR, en };

export type Translate = (key: MessageKey, params?: Params) => string;

/** The `{names}` a message asks for, in order of appearance, without repeats. */
export function placeholders(message: Message): string[] {
  const forms = typeof message === "string" ? [message] : [message.one, message.other];
  const names = new Set<string>();
  for (const form of forms) {
    for (const match of form.matchAll(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g)) names.add(match[1]);
  }
  return [...names];
}

/**
 * The translate function of a language. A text with a `count` picks its singular form only for
 * exactly 1 (so "0 contextos" in both languages). A `{name}` the call does not give stays as
 * written, so a missing value is visible instead of silent.
 */
export function createTranslate(language: Language): Translate {
  const catalog = CATALOGS[language];
  return (key, params = {}) => {
    const message = catalog[key];
    // A key that is not in the catalog (an id built at run time) shows as itself, never as a crash.
    if (message === undefined) return key;
    const text =
      typeof message === "string" ? message : params.count === 1 ? message.one : message.other;
    return text.replace(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g, (whole, name: string) =>
      name in params ? String(params[name]) : whole,
    );
  };
}

export function catalogOf(language: Language): Record<MessageKey, Message> {
  return CATALOGS[language];
}

/** The `lang` attribute and `Intl` tag of a language. */
export function htmlLang(language: Language): string {
  return language === "en" ? "en" : "pt-BR";
}
