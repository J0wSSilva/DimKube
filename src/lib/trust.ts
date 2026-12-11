import type { ConnectionInfo } from "../types";
import { createTranslate, type MessageKey, type Translate } from "./i18n.ts";

/** What the person is told before trusting a kubeconfig: one entry per context of its source. */
export type TrustLine = { id: string; text: string; notices: string[] };

const WHERE: Record<string, MessageKey> = {
  path: "trust.wherePath",
  absolute: "trust.whereAbsolute",
  relative: "trust.whereRelative",
  network: "trust.whereNetwork",
};

const NOTICES: Record<string, MessageKey> = {
  interpreter: "trust.noticeInterpreter",
  "env-refused": "trust.noticeEnvRefused",
  "env-redirect": "trust.noticeEnvRedirect",
  "token-file": "trust.noticeTokenFile",
  "insecure-tls": "trust.noticeInsecureTls",
  proxy: "trust.noticeProxy",
};

/**
 * Trust covers the whole file, so the list covers every context of the sources that are not yet
 * trusted, not only the ones selected: a context nobody picked can still name a program, read a
 * file or turn the certificate check off once the file is trusted.
 */
export function trustLines(
  connections: ConnectionInfo[],
  sources: string[],
  labels: Record<string, string>,
  t: Translate = createTranslate("pt-BR"),
): TrustLine[] {
  const lines: TrustLine[] = [];
  for (const row of connections) {
    const auth = row.authentication;
    if (!sources.includes(row.source) || row.error || !auth) continue;
    const notices = (auth.notices ?? []).filter((code) => code in NOTICES);
    if (auth.method !== "exec" && notices.length === 0) continue;
    const label = labels[row.id] ?? row.name;
    let text = t("trust.noProgram", { label });
    if (auth.method === "exec") {
      const where = auth.location ? t(WHERE[auth.location] ?? "trust.whereUnknown") : null;
      const count = auth.arguments ?? 0;
      const names = auth.variables ?? [];
      const hidden = auth.hiddenVariables ?? 0;
      // The names of the variables come last: they are the only list inside the detail.
      const detail = [
        where,
        count > 0 ? t("trust.arguments", { count }) : null,
        hidden > 0 ? t("trust.hiddenVariables", { count: hidden }) : null,
        names.length > 0 ? t("trust.variables", { names: names.join(", ") }) : null,
      ]
        .filter(Boolean)
        .join(", ");
      const program = auth.program ?? t("trust.undefined");
      text = detail
        ? t("trust.programDetail", { label, program, detail })
        : t("trust.program", { label, program });
    }
    lines.push({ id: row.id, text, notices: notices.map((code) => t(NOTICES[code])) });
  }
  return lines;
}
