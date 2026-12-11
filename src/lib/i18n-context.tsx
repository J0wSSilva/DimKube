import { createContext, Fragment, useContext, useMemo, type ReactNode } from "react";
import { translateBackend } from "./backend-messages.ts";
import {
  createTranslate,
  type Language,
  type MessageKey,
  type Params,
  type Translate,
} from "./i18n.ts";

/**
 * A message kept in a state until it is shown: a text the backend wrote (shown through `tb`), a
 * catalog key with its values, or several in a row. Keeping the key, not the sentence, is what lets
 * a message follow the language when it is changed while the message is on screen.
 */
export type Said = string | { key: MessageKey; params?: Params } | readonly Said[];

/** `tb` shows a text the backend wrote (Portuguese sentences) in the language of the screen. */
type I18n = {
  language: Language;
  t: Translate;
  tb: (text: string) => string;
  say: (said: Said) => string;
};

function build(language: Language): I18n {
  const t = createTranslate(language);
  const tb = (text: string) => translateBackend(text, language);
  const say = (said: Said): string =>
    typeof said === "string"
      ? tb(said)
      : Array.isArray(said)
        ? (said as readonly Said[]).map(say).join(" ")
        : t((said as { key: MessageKey }).key, (said as { params?: Params }).params);
  return { language, t, tb, say };
}

const DEFAULT: I18n = build("pt-BR");

const I18nContext = createContext<I18n>(DEFAULT);

/** Without a provider a component speaks pt-BR, the language the app starts in. */
export function I18nProvider({ language, children }: { language: Language; children: ReactNode }) {
  const value = useMemo(() => build(language), [language]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18n {
  return useContext(I18nContext);
}

export function useT(): Translate {
  return useContext(I18nContext).t;
}

/**
 * Puts elements where a translated text has `{name}` slots (a `<code>`, a `<strong>`), so the
 * sentence stays one translatable text and the word order is the language's own.
 */
export function rich(text: string, slots: Record<string, ReactNode>): ReactNode[] {
  return text.split(/(\{[a-zA-Z][a-zA-Z0-9]*\})/).map((part, index) => {
    const name = /^\{([a-zA-Z][a-zA-Z0-9]*)\}$/.exec(part)?.[1];
    return name !== undefined && name in slots ? (
      <Fragment key={index}>{slots[name]}</Fragment>
    ) : (
      part
    );
  });
}
