import type { ConnectionInfo, DependencyInfo, DependencyRole } from "../types";

/**
 * The programs outside the app, in the order the backend lists them (`dependencies.rs::WANTED`; a
 * shared fixture holds both lists to the same ids, labels and roles).
 */
export const WANTED_DEPENDENCIES: ReadonlyArray<{
  id: string;
  label: string;
  role: DependencyRole;
}> = [
  { id: "kubectl", label: "kubectl", role: "kubectl" },
  { id: "helm", label: "Helm", role: "helm" },
  { id: "aws", label: "AWS CLI", role: "cloud-cli" },
  { id: "gcloud", label: "Google Cloud CLI", role: "cloud-cli" },
  { id: "az", label: "Azure CLI", role: "cloud-cli" },
  { id: "aws-iam-authenticator", label: "AWS IAM Authenticator", role: "credential-plugin" },
  { id: "gke-gcloud-auth-plugin", label: "GKE auth plugin", role: "credential-plugin" },
  { id: "kubelogin", label: "kubelogin (Azure AD)", role: "credential-plugin" },
];

/** `aws.exe`, `AWS.CMD` and `aws` are the same program. */
export function programId(program: string | null | undefined): string | null {
  if (!program) return null;
  const name = program.toLowerCase().replace(/\.(exe|com|cmd|bat)$/, "");
  return name === "" ? null : name;
}

/** The names of the loaded contexts whose credential plugin is `id`, in the order given. */
export function contextsUsing(
  id: string,
  connections: ReadonlyArray<Pick<ConnectionInfo, "name" | "authentication">>,
): string[] {
  const names = connections
    .filter(
      (connection) =>
        connection.authentication?.method === "exec" &&
        programId(connection.authentication.program) === id,
    )
    .map((connection) => connection.name);
  return [...new Set(names)];
}

export type DependencyLevel = "ok" | "info" | "warn" | "error";

export type DependencyDiagnosis = {
  level: DependencyLevel;
  /** Fixed sentence for a person, never the text of the machine. */
  text: string;
  /** Contexts of the loaded kubeconfigs that name this program as their credential plugin. */
  contexts: string[];
};

const NO_INSTALL =
  "O DimKube não instala nada: instale fora do app e reabra-o para ele ler o PATH.";

/**
 * What a program found, or not found, means for this person. Missing is only an error when
 * something loaded needs it (a kubeconfig that names it as its plugin); otherwise it is said to
 * matter only if the program is used.
 */
export function diagnoseDependency(
  dependency: DependencyInfo,
  connections: ReadonlyArray<Pick<ConnectionInfo, "name" | "authentication">>,
): DependencyDiagnosis {
  const contexts = contextsUsing(dependency.id, connections);
  const used = contexts.length > 0;
  const { status, role, label } = dependency;
  if (status === "found") {
    return {
      level: "ok",
      text: used
        ? `Encontrado. É o plugin de credencial de ${contexts.length === 1 ? "1 contexto carregado" : `${contexts.length} contextos carregados`}.`
        : "Encontrado no PATH.",
      contexts,
    };
  }
  if (status === "script") {
    if (role === "credential-plugin" || role === "kubectl") {
      return {
        level: used || role === "kubectl" ? "error" : "warn",
        text:
          role === "kubectl"
            ? `Só existe como script (.cmd ou .bat). O DimKube executa apenas o ${label} como programa (.exe); ${NO_INSTALL}`
            : `Só existe como script (.cmd ou .bat) e o DimKube não executa scripts como plugin de credencial${used ? ": os contextos abaixo não conseguem autenticar" : ""}. Instale a versão executável (.exe).`,
        contexts,
      };
    }
    return {
      level: "info",
      text: `Encontrado como script (.cmd ou .bat): funciona no terminal local, que o executa, mas o DimKube não o inicia por conta própria.`,
      contexts,
    };
  }
  // Missing.
  if (used) {
    return {
      level: "error",
      text: `Não está no PATH, mas é o plugin de credencial de ${contexts.length === 1 ? "1 contexto carregado" : `${contexts.length} contextos carregados`}: eles não conseguem autenticar. ${NO_INSTALL}`,
      contexts,
    };
  }
  if (role === "kubectl") {
    return {
      level: "warn",
      text: `Não está no PATH. Sem ele o console kubectl e o terminal em container ficam indisponíveis (a listagem e o detalhe de recursos não dependem dele). ${NO_INSTALL} Também dá para informar o caminho do kubectl nessas telas.`,
      contexts,
    };
  }
  return {
    level: "info",
    text:
      role === "credential-plugin"
        ? `Não está no PATH. Só faz falta se um kubeconfig o usar como plugin de credencial (nenhum contexto carregado usa). ${NO_INSTALL}`
        : `Não está no PATH. Só faz falta se você usar o ${label} no terminal local. ${NO_INSTALL}`,
    contexts,
  };
}

/** One sentence for the whole list: what needs attention, or that nothing does. */
export function dependencySummary(items: ReadonlyArray<DependencyDiagnosis>): {
  level: DependencyLevel;
  text: string;
} {
  const errors = items.filter((item) => item.level === "error").length;
  const warns = items.filter((item) => item.level === "warn").length;
  if (errors > 0) {
    return {
      level: "error",
      text:
        errors === 1
          ? "1 programa que contextos carregados precisam está faltando."
          : `${errors} programas que contextos carregados precisam estão faltando.`,
    };
  }
  if (warns > 0) {
    return {
      level: "warn",
      text: warns === 1 ? "1 programa pede atenção." : `${warns} programas pedem atenção.`,
    };
  }
  return { level: "ok", text: "Nenhum programa necessário está faltando." };
}
