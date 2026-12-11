import { isClusterScoped } from "./resources.ts";
import type { ResourceKind } from "../types";

/**
 * A column has a stable id that preferences refer to; the label changes with the kind (Status is
 * "Condição" for Jobs) and is never stored. The name and the actions column are always shown.
 */
export type BaseColumnId =
  | "name"
  | "namespace"
  | "context"
  | "status"
  | "reason"
  | "ready"
  | "restarts"
  | "detail"
  | "age"
  | "actions";

/** A column that shows one label of the rows: `label:` and the label key. */
export type LabelColumnId = `label:${string}`;

/** Every column of a table: the fixed ones, which preferences know, and the label columns. */
export type ColumnId = BaseColumnId | LabelColumnId;

export type Column = { id: ColumnId; label: string; width?: number };

/** The ids a table may hide: the same closed set the backend accepts. */
export const HIDEABLE_COLUMNS: readonly BaseColumnId[] = [
  "namespace",
  "context",
  "status",
  "reason",
  "ready",
  "restarts",
  "detail",
  "age",
];

export function isHideable(id: string): id is BaseColumnId {
  return (HIDEABLE_COLUMNS as readonly string[]).includes(id);
}

/** Generic names, for places that talk about a column without a table (the preferences tab). */
export const COLUMN_NAMES: Record<BaseColumnId, string> = {
  name: "Nome",
  namespace: "Namespace",
  context: "Contexto",
  status: "Status",
  reason: "Motivo",
  ready: "Ready",
  restarts: "Restarts",
  detail: "Detalhe",
  age: "Criado",
  actions: "Ações",
};

const NAME: Column = { id: "name", label: "Nome" };
const NAMESPACE: Column = { id: "namespace", label: "Namespace", width: 130 };
const CONTEXT: Column = { id: "context", label: "Contexto", width: 150 };
const AGE: Column = { id: "age", label: "Criado", width: 100 };

const POD_COLUMNS: Column[] = [
  NAME,
  CONTEXT,
  { id: "status", label: "Fase", width: 118 },
  { id: "reason", label: "Motivo", width: 200 },
  { id: "ready", label: "Ready", width: 70 },
  { id: "restarts", label: "Restarts", width: 84 },
  AGE,
];

const OTHER_COLUMNS: Column[] = [
  NAME,
  CONTEXT,
  { id: "status", label: "Status", width: 124 },
  { id: "detail", label: "Detalhe", width: 220 },
  AGE,
];

const REPLICA_COLUMNS: Column[] = [
  NAME,
  CONTEXT,
  { id: "ready", label: "Réplicas prontas", width: 140 },
  AGE,
];

/** A release has a revision (the Ready column) and is dated by its latest revision, not created. */
const HELM_COLUMNS: Column[] = [
  NAME,
  CONTEXT,
  { id: "status", label: "Status", width: 140 },
  { id: "ready", label: "Revisão", width: 90 },
  { id: "detail", label: "Revisões guardadas", width: 190 },
  { id: "age", label: "Atualizada", width: 110 },
];

type Override = {
  /** Replaces the label (and the width, when given) of the status column. */
  status?: string;
  statusWidth?: number;
  detail?: string;
  detailWidth?: number;
};

/** Kinds whose detail column is long: wide, unless the table also has an actions column. */
const LONG_DETAIL = 360;

const OVERRIDES: Partial<Record<ResourceKind, Override>> = {
  jobs: { status: "Condição", detail: "Conclusões" },
  cronjobs: { status: "Novos disparos", detail: "Agendamento e execuções" },
  nodes: { status: "Ready", detail: "Agendamento e recursos" },
  endpointslices: { status: "Tipo de endereço", detail: "Service e endpoints do slice" },
  ingresses: { status: "Classe declarada", detail: "Hosts, backend padrão e endereços" },
  networkpolicies: {
    status: "Direções da política",
    statusWidth: 160,
    detail: "Seletor e regras declaradas",
  },
  horizontalpodautoscalers: {
    status: "Escala ativa",
    detail: "Alvo, réplicas, limites e métricas",
    detailWidth: LONG_DETAIL,
  },
  poddisruptionbudgets: {
    status: "Disrupções permitidas",
    detail: "Mínimo, máximo e saudáveis",
    detailWidth: LONG_DETAIL,
  },
  roles: {
    status: "Regras",
    detail: "Regras, verbos e recursos distintos",
    detailWidth: LONG_DETAIL,
  },
  clusterroles: {
    status: "Regras",
    detail: "Regras, verbos, recursos, URLs e agregação",
    detailWidth: LONG_DETAIL,
  },
  rolebindings: {
    status: "Subjects",
    detail: "Referência e subjects por tipo",
    detailWidth: LONG_DETAIL,
  },
  clusterrolebindings: {
    status: "Subjects",
    detail: "Referência e subjects por tipo",
    detailWidth: LONG_DETAIL,
  },
  events: {
    status: "Tipo",
    detail: "Motivo, objeto, ocorrências e última",
    detailWidth: LONG_DETAIL,
  },
  customresourcedefinitions: {
    status: "Estabelecimento",
    statusWidth: 190,
    detail: "Grupo, kind, escopo e versões",
    detailWidth: LONG_DETAIL,
  },
  storageclasses: {
    status: "Classe padrão",
    detail: "Provisionador, recuperação, vínculo e expansão",
    detailWidth: LONG_DETAIL,
  },
  persistentvolumes: {
    status: "Fase",
    detail: "Capacidade, classe, acesso, recuperação e claim",
    detailWidth: LONG_DETAIL,
  },
  persistentvolumeclaims: {
    status: "Fase",
    detail: "Solicitação, capacidade, classe, acesso e volume",
    detailWidth: LONG_DETAIL,
  },
  ingressclasses: {
    status: "Classe padrão",
    detail: "Controlador e parâmetros",
    detailWidth: LONG_DETAIL,
  },
  priorityclasses: {
    status: "Valor",
    detail: "Padrão global e preempção",
    detailWidth: LONG_DETAIL,
  },
  runtimeclasses: {
    status: "Handler do runtime",
    statusWidth: 160,
    detail: "Overhead, seletor de nós e tolerations",
    detailWidth: LONG_DETAIL,
  },
  csidrivers: {
    status: "Anexo exigido",
    statusWidth: 150,
    detail: "Informações do Pod, capacidade, fsGroup e modos",
    detailWidth: LONG_DETAIL,
  },
  csinodes: {
    status: "Quantidade de drivers",
    statusWidth: 170,
    detail: "Drivers declarados",
    detailWidth: LONG_DETAIL,
  },
  volumeattachments: {
    status: "Anexado",
    detail: "Attacher, nó, volume e erro",
    detailWidth: LONG_DETAIL,
  },
  volumeattributesclasses: {
    status: "Driver do CSI",
    statusWidth: 170,
    detail: "Parâmetros declarados",
    detailWidth: LONG_DETAIL,
  },
  leases: {
    status: "Titular",
    statusWidth: 160,
    detail: "Duração, transições e renovação",
    detailWidth: LONG_DETAIL,
  },
  limitranges: {
    status: "Limites declarados",
    statusWidth: 150,
    detail: "Tipos e campos declarados",
    detailWidth: LONG_DETAIL,
  },
  resourcequotas: {
    status: "Recursos limitados",
    statusWidth: 150,
    detail: "Uso por recurso e escopos",
    detailWidth: LONG_DETAIL,
  },
  podtemplates: {
    status: "Quantidade de containers",
    detail: "Containers de init, volumes e política de reinício",
    detailWidth: LONG_DETAIL,
  },
  certificatesigningrequests: {
    status: "Estado do pedido",
    statusWidth: 150,
    detail: "Signatário, usuário, grupos, usos e validade pedida",
    detailWidth: LONG_DETAIL,
  },
  validatingwebhookconfigurations: {
    status: "Quantidade de webhooks",
    statusWidth: 170,
    detail: "failurePolicy, sideEffects, timeout, matchPolicy, regras e operações",
    detailWidth: LONG_DETAIL,
  },
  mutatingwebhookconfigurations: {
    status: "Quantidade de webhooks",
    statusWidth: 170,
    detail:
      "failurePolicy, sideEffects, timeout, matchPolicy, reinvocationPolicy, regras e operações",
    detailWidth: LONG_DETAIL,
  },
  validatingadmissionpolicies: {
    status: "Política de falha",
    statusWidth: 150,
    detail: "Validações, variáveis, paramKind e regras",
    detailWidth: LONG_DETAIL,
  },
  validatingadmissionpolicybindings: {
    status: "Ações de validação",
    statusWidth: 160,
    detail: "Política e paramRef",
    detailWidth: LONG_DETAIL,
  },
  serviceaccounts: { status: "Automount declarado", detail: "Referências declaradas" },
  configmaps: { status: "Imutável", detail: "Chaves por campo" },
};

/** Kinds whose detail column shrinks when the table has an actions column (the CRDs). */
const SHRINKS_WITH_ACTIONS: ResourceKind[] = [
  "horizontalpodautoscalers",
  "poddisruptionbudgets",
  "roles",
  "clusterroles",
  "rolebindings",
  "clusterrolebindings",
  "events",
  "customresourcedefinitions",
];

/**
 * Every column of a table, in order, before any is hidden. `kind` is a catalog kind or `custom` for
 * the instances of a custom resource type; `clusterWide` only matters to `custom`; `instances` is
 * set when the rows carry the "Instâncias" button.
 */
export function tableColumns(
  kind: ResourceKind | "custom",
  clusterWide: boolean,
  instances: boolean,
): Column[] {
  const readiness = kind === "statefulsets" || kind === "replicasets" || kind === "daemonsets";
  const base =
    kind === "pods"
      ? POD_COLUMNS
      : readiness
        ? REPLICA_COLUMNS
        : kind === "helmreleases"
          ? HELM_COLUMNS
          : OTHER_COLUMNS;
  let columns: Column[];
  if (kind === "custom") {
    columns = base.map((column) =>
      column.id === "status"
        ? { ...column, label: "Estado" }
        : column.id === "detail"
          ? { ...column, label: "Metadados", width: 330 }
          : column,
    );
  } else if (kind === "daemonsets") {
    columns = base.map((column) =>
      column.id === "ready" ? { ...column, label: "Nós prontos" } : column,
    );
  } else {
    const override = OVERRIDES[kind];
    columns = override
      ? base.map((column) => {
          if (column.id === "status" && override.status)
            return {
              ...column,
              label: override.status,
              width: override.statusWidth ?? column.width,
            };
          if (column.id === "detail" && override.detail) {
            const shrunk = SHRINKS_WITH_ACTIONS.includes(kind) && instances ? 280 : undefined;
            return {
              ...column,
              label: override.detail,
              width: shrunk ?? override.detailWidth ?? column.width,
            };
          }
          return column;
        })
      : base;
  }
  // Secrets never show a status or a summary.
  if (kind === "secrets")
    columns = columns.filter((column) => column.id !== "status" && column.id !== "detail");
  // Cluster-scoped kinds have no namespace column.
  const showNamespace = kind === "custom" ? !clusterWide : !isClusterScoped(kind);
  if (showNamespace) columns = [columns[0], NAMESPACE, ...columns.slice(1)];
  return instances ? [...columns, { id: "actions", label: "Ações", width: 120 }] : columns;
}

/** The columns left after the ones the user hid; the name and the actions can never be hidden. */
export function visibleColumns(columns: Column[], hidden: readonly string[]): Column[] {
  return columns.filter((column) => !isHideable(column.id) || !hidden.includes(column.id));
}

// Columns by label. Which keys a table shows is chosen on screen and kept in
// memory only (like the sort): the preferences file and the backend contract do not
// change, and a label key never reaches either.

/** Most label columns one table may have: the table must stay readable. */
export const MAX_LABEL_COLUMNS = 6;

const LABEL_NAME = /^[A-Za-z0-9]([-A-Za-z0-9_.]*[A-Za-z0-9])?$/;
const LABEL_PREFIX = /^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/;

/**
 * A valid Kubernetes label key: an optional DNS-subdomain prefix (up to 253 characters, lower case)
 * and a slash, then a name of up to 63 characters. Nothing else can be a column, so a typo never
 * becomes an empty column and no markup, spaces or separators can enter a header or a CSV field.
 */
export function isLabelKey(key: string): boolean {
  if (key.length === 0 || key.length > 317) return false;
  const slash = key.indexOf("/");
  const name = slash < 0 ? key : key.slice(slash + 1);
  if (name.length === 0 || name.length > 63 || !LABEL_NAME.test(name)) return false;
  if (slash < 0) return true;
  const prefix = key.slice(0, slash);
  return prefix.length <= 253 && LABEL_PREFIX.test(prefix);
}

export function labelColumnId(key: string): LabelColumnId {
  return `label:${key}`;
}

/** The key of a label column, or null for any other column. */
export function labelKeyOf(id: string): string | null {
  return id.startsWith("label:") ? id.slice("label:".length) : null;
}

/** The keys that may become columns: valid, without repeats, at most `MAX_LABEL_COLUMNS`. */
export function usableLabelKeys(keys: readonly string[]): string[] {
  const chosen: string[] = [];
  for (const key of keys) {
    if (isLabelKey(key) && !chosen.includes(key) && chosen.length < MAX_LABEL_COLUMNS)
      chosen.push(key);
  }
  return chosen;
}

/** The table's columns with one column per chosen key, placed before the actions column. */
export function withLabelColumns(columns: Column[], keys: readonly string[]): Column[] {
  const chosen = usableLabelKeys(keys);
  if (chosen.length === 0) return columns;
  const extra = chosen.map((key): Column => ({ id: labelColumnId(key), label: key, width: 150 }));
  const actions = columns.findIndex((column) => column.id === "actions");
  return actions < 0
    ? [...columns, ...extra]
    : [...columns.slice(0, actions), ...extra, ...columns.slice(actions)];
}

/** Most label keys offered as suggestions. */
const MAX_SUGGESTIONS = 50;

/**
 * The valid label keys the rows carry, the commonest first (ties by name), at most 50: what the
 * "add a label column" field offers. Own keys only, so a key such as `constructor` is not invented.
 */
export function labelKeysOf(rows: readonly { labels?: Record<string, string> }[]): string[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (!row.labels) continue;
    for (const key of Object.keys(row.labels)) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts]
    .filter(([key]) => isLabelKey(key))
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, MAX_SUGGESTIONS)
    .map(([key]) => key);
}
