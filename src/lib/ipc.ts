import { invoke } from "@tauri-apps/api/core";
import type {
  DiscoveredSources,
  LogPoll,
  LogRequest,
  LogSource,
  WatchPoll,
  WatchStarted,
  AppConfig,
  ClusterVersion,
  ConnectionInfo,
  ConnectionProtection,
  ForwardInfo,
  SavedSession,
  SessionView,
  ProbeOutcome,
  ReconnectPlan,
  SavedPlan,
  ForwardPlan,
  LoopbackAddress,
  ContextResult,
  ApplyOutcome,
  CreateReview,
  PatchStrategy,
  ShellInfo,
  DependencyInfo,
  OpenedWorkload,
  TerminalPoll,
  BatchPoll,
  BatchStarted,
  EditReview,
  RolloutHistory,
  RolloutStatus,
  WorkloadPlan,
  KubectlInfo,
  ConnectivityReport,
  EnvironmentReport,
  KubectlPreview,
  KubectlRunPoll,
  KubectlRunStarted,
  KubectlStoreView,
  ListCustomRequest,
  ListResourcesRequest,
  ResolvedApi,
  ReloadResult,
  ProblemsSnapshot,
  RelationsSnapshot,
  ResourceMetrics,
  ResourceRef,
  ResourceDetailSnapshot,
  PreferencesChange,
  PreferencesView,
  WorkspaceExportSections,
  WorkspacePreview,
} from "../types";
import { parseCustomResults, parseResourceResults } from "./resource-contract";
import type { QueryTicket } from "./query-control";
import {
  parseKubectlInfo,
  parsePreview,
  parseRunPoll,
  parseRunStarted,
  parseStore,
} from "./kubectl-contract";
import { parseBatchPoll, parseBatchStarted } from "./batch-contract";
import { parseCreateOutcome, parseCreateReview, parseOutcome, parseReview } from "./edit-contract";
import {
  parseDependencies,
  parseOpenedWorkload,
  parseShells,
  parseTerminalPoll,
} from "./terminal-contract";
import { parseConnectivityReport, parseEnvironmentReport } from "./diagnostics-contract";
import {
  parseForwards,
  parseOpened,
  parsePlan as parseForwardPlan,
  parseProbe,
  parseReconnectPlan,
  parseReconnected,
  parseSavedPlan,
  parseSavedStarted,
} from "./port-forward-contract";
import { parseHistory, parsePlan, parseRollout } from "./workload-contract";
import { parseMetrics } from "./metrics-contract";
import { parseProblems } from "./problems-contract";
import { parseRelations } from "./relations-contract";
import { parseResourceDetail } from "./resource-detail-contract";
import { parsePreferences } from "./preferences-contract";
import { parseConnectionProtection, parseProtectionStatuses } from "./protection-contract";
import { parseSessionView } from "./session-contract";
import { parseExported, parseWorkspacePreview } from "./workspace-contract";

import { parseStarted, parsePoll, type WatchRequest } from "./watch-contract";
import { parseDiscovered, parseLogPoll, parseLogStarted } from "./logs-contract";
import type { RowRule } from "./resource-contract";

type Commands = {
  watch_start: { args: { request: WatchRequest; consumer: string }; result: WatchStarted };
  watch_poll: {
    args: { id: string; consumer: string; afterSeq: number; waitMs: number };
    result: WatchPoll;
  };
  watch_stop: { args: { id: string; consumer: string }; result: void };
  watch_refresh: { args: { connectionId: string }; result: number };
  logs_start: { args: { request: LogRequest }; result: { id: string; sources: LogSource[] } };
  logs_sources: {
    args: { reference: ResourceRef; ticket: QueryTicket };
    result: DiscoveredSources;
  };
  export_logs: { args: { content: string }; result: string | null };
  logs_poll: { args: { id: string; afterSeq: number; waitMs: number }; result: LogPoll };
  logs_stop: { args: { id: string }; result: void };
  list_connections: { args: undefined; result: ConnectionInfo[] };
  get_app_config: { args: undefined; result: AppConfig };
  reload_connections: { args: undefined; result: ReloadResult };
  import_kubeconfig: { args: undefined; result: ConnectionInfo[] | null };
  renew_authentication: { args: { ids: string[] }; result: ConnectionInfo[] };
  trust_connections: { args: { ids: string[] }; result: ConnectionInfo[] };
  get_cluster_version: { args: { context: string; ticket: QueryTicket }; result: ClusterVersion };
  list_resources: {
    args: { request: ListResourcesRequest; ticket: QueryTicket };
    result: ContextResult[];
  };
  list_custom_resources: {
    args: { request: ListCustomRequest; ticket: QueryTicket };
    result: (ContextResult & { api: ResolvedApi | null })[];
  };
  cancel_queries: { args: { ticket: QueryTicket }; result: void };
  get_resource_detail: {
    args: { reference: ResourceRef; ticket: QueryTicket };
    result: ResourceDetailSnapshot;
  };
  review_edit: {
    args: { reference: ResourceRef; original: string; edited: string };
    result: EditReview;
  };
  apply_edit: {
    args: {
      reference: ResourceRef;
      original: string;
      edited: string;
      dryRun: boolean;
      forceConflicts: boolean;
    };
    result: ApplyOutcome;
  };
  review_create: {
    args: { namespace: string | null; yaml: string };
    result: CreateReview;
  };
  create_resource: {
    args: { connectionId: string; namespace: string | null; yaml: string; dryRun: boolean };
    result: ApplyOutcome;
  };
  review_patch: {
    args: { reference: ResourceRef; original: string; patch: string; strategy: PatchStrategy };
    result: EditReview;
  };
  apply_patch: {
    args: {
      reference: ResourceRef;
      original: string;
      patch: string;
      strategy: PatchStrategy;
      dryRun: boolean;
    };
    result: ApplyOutcome;
  };
  workload_plan: { args: { reference: ResourceRef }; result: WorkloadPlan };
  scale_workload: {
    args: { reference: ResourceRef; replicas: number; from: number; confirmHpa: boolean };
    result: ApplyOutcome;
  };
  restart_workload: { args: { reference: ResourceRef }; result: ApplyOutcome };
  rollout_status: { args: { reference: ResourceRef }; result: RolloutStatus };
  rollout_history: { args: { reference: ResourceRef }; result: RolloutHistory };
  create_job_from_cronjob: { args: { reference: ResourceRef }; result: ApplyOutcome };
  delete_resource: {
    args: { reference: ResourceRef; confirmation: string };
    result: ApplyOutcome;
  };
  delete_batch_start: {
    args: { items: ResourceRef[]; confirmation: string[] };
    result: BatchStarted;
  };
  delete_batch_poll: { args: { id: string; after: number; total: number }; result: BatchPoll };
  delete_batch_cancel: { args: { id: string }; result: void };
  delete_batch_release: { args: { id: string }; result: void };
  diagnose_environment: { args: undefined; result: EnvironmentReport };
  diagnose_connection: { args: { connectionId: string }; result: ConnectivityReport };
  terminal_shells: { args: undefined; result: ShellInfo[] };
  terminal_dependencies: { args: undefined; result: DependencyInfo[] };
  terminal_open_local: {
    args: { shell: string; cwd: string | null; rows: number; cols: number };
    result: string;
  };
  terminal_open_container: {
    args: {
      reference: ResourceRef;
      container: string;
      shell: string;
      /** The program and arguments, only with the shell `direct`; null for a shell. */
      command: string[] | null;
      binaryPath: string | null;
      rows: number;
      cols: number;
    };
    result: string;
  };
  terminal_open_scoped: {
    args: {
      connectionId: string;
      /** Fixed in the private kubeconfig of the shell; null keeps the context's own. */
      namespace: string | null;
      shell: string;
      rows: number;
      cols: number;
    };
    result: string;
  };
  terminal_open_workload: {
    args: {
      reference: ResourceRef;
      /** null: the Pod's default container. */
      container: string | null;
      binaryPath: string | null;
      rows: number;
      cols: number;
    };
    result: OpenedWorkload;
  };
  terminal_write: { args: { id: string; data: string }; result: void };
  terminal_resize: { args: { id: string; rows: number; cols: number }; result: void };
  terminal_poll: {
    args: { id: string; after: number; waitMs: number };
    result: TerminalPoll;
  };
  terminal_close: { args: { id: string }; result: void };
  port_forward_plan: { args: { reference: ResourceRef }; result: ForwardPlan };
  port_forward_open: {
    args: {
      request: {
        reference: ResourceRef;
        remotePort: number;
        /** 0 lets the system choose a free port. */
        localPort: number;
        address: LoopbackAddress;
        /** Follow a Service to another ready Pod when its Pod is gone (a Service only). */
        follow: boolean;
      };
    };
    result: ForwardInfo;
  };
  port_forward_list: { args: undefined; result: ForwardInfo[] };
  port_forward_reconnect_plan: { args: { id: string }; result: ReconnectPlan };
  port_forward_reconnect: {
    args: {
      request: {
        id: string;
        /** The UID of the Pod the user confirmed. */
        podUid: string;
        /** 0 lets the system choose a free port. */
        localPort: number;
      };
    };
    result: ForwardInfo;
  };
  port_forward_saved_plan: { args: { id: string }; result: SavedPlan };
  port_forward_saved_start: {
    args: {
      request: {
        id: string;
        /** The UID of the Pod the user confirmed. */
        podUid: string;
        /** 0 lets the system choose a free port. */
        localPort: number;
      };
    };
    result: ForwardInfo;
  };
  port_forward_probe: { args: { id: string }; result: ProbeOutcome };
  port_forward_close: { args: { id: string }; result: void };
  rollback_deployment: {
    args: { reference: ResourceRef; revision: number };
    result: ApplyOutcome;
  };
  get_resource_relations: {
    args: { reference: ResourceRef; ticket: QueryTicket };
    result: RelationsSnapshot;
  };
  get_metrics: {
    args: { reference: ResourceRef; ticket: QueryTicket };
    result: ResourceMetrics;
  };
  get_problems: {
    args: { reference: ResourceRef; ticket: QueryTicket };
    result: ProblemsSnapshot;
  };
  locate_kubectl: { args: { binaryPath: string | null }; result: KubectlInfo };
  preview_kubectl: {
    args: { connectionId: string; namespace: string; args: string[]; binaryPath: string | null };
    result: KubectlPreview;
  };
  kubectl_run: {
    args: {
      connectionId: string;
      namespace: string;
      args: string[];
      binaryPath: string | null;
      /** Remember the command in the history, if the history is on. */
      record: boolean;
    };
    result: KubectlRunStarted;
  };
  kubectl_store: { args: undefined; result: KubectlStoreView };
  kubectl_history_enable: { args: { enabled: boolean }; result: KubectlStoreView };
  kubectl_history_delete: { args: { id: string }; result: KubectlStoreView };
  kubectl_history_clear: { args: undefined; result: KubectlStoreView };
  kubectl_favorite_save: { args: { name: string; args: string[] }; result: KubectlStoreView };
  kubectl_favorite_delete: { args: { id: string }; result: KubectlStoreView };
  kubectl_poll: { args: { id: string; afterSeq: number; waitMs: number }; result: KubectlRunPoll };
  kubectl_cancel: { args: { id: string }; result: void };
  kubectl_release: { args: { id: string }; result: void };
  preferences_get: { args: undefined; result: PreferencesView };
  preferences_update: { args: { change: PreferencesChange }; result: PreferencesView };
  /** The aliases the WebView kept in its local storage, brought in once. */
  preferences_import_legacy: { args: { json: string }; result: PreferencesView };
  /** The protection of every marked connection, with the time left of its unlock. */
  protection_status: { args: undefined; result: ConnectionProtection[] };
  /** Unlocks a protected connection for one of the listed periods (in memory only). */
  protection_unlock: {
    args: { connectionId: string; minutes: number };
    result: ConnectionProtection;
  };
  protection_lock: { args: { connectionId: string }; result: ConnectionProtection };
  /** Saves the chosen parts after a save dialog; the file name, or null if cancelled. */
  workspace_export: {
    args: { name: string | null; sections: WorkspaceExportSections };
    result: string | null;
  };
  /** Picks a file and shows what it would change. Applies, runs and connects to nothing. */
  workspace_import_preview: { args: undefined; result: WorkspacePreview | null };
  workspace_import_apply: { args: { id: number }; result: PreferencesView };
  workspace_import_cancel: { args: undefined; result: void };
  /** The tabs and selection saved by the last run. Reads a file; connects to nothing. */
  session_state_get: { args: undefined; result: SessionView };
  /** Remembers the screen for the next run; refused whole when any part breaks a rule. */
  session_state_save: { args: { session: SavedSession }; result: void };
  /** Turns the memory of the session on or off; off forgets what was saved at once. */
  session_state_remember: { args: { remember: boolean }; result: SessionView };
  ping: { args: undefined; result: string };
};

/** Command names, arguments and results are coupled at every frontend call site. */
export async function invokeCommand<K extends keyof Commands>(
  command: K,
  ...args: Commands[K]["args"] extends undefined ? [] : [Commands[K]["args"]]
): Promise<Commands[K]["result"]> {
  const value = await invoke<Commands[K]["result"]>(command, args[0]);
  if (command === "watch_start") return parseStarted(value) as Commands[K]["result"];
  if (command === "logs_start") return parseLogStarted(value) as Commands[K]["result"];
  if (command === "logs_sources") {
    const { reference } = args[0] as Commands["logs_sources"]["args"];
    return parseDiscovered(value, reference) as Commands[K]["result"];
  }
  if (command === "logs_poll") {
    const { afterSeq } = args[0] as Commands["logs_poll"]["args"];
    return parseLogPoll(value, afterSeq) as Commands[K]["result"];
  }
  if (command === "get_resource_detail") {
    const { reference } = args[0] as Commands["get_resource_detail"]["args"];
    return parseResourceDetail(value, reference) as Commands[K]["result"];
  }
  if (command === "apply_edit" || command === "apply_patch") {
    const { dryRun } = args[0] as Commands["apply_edit"]["args"];
    return parseOutcome(value, dryRun) as Commands[K]["result"];
  }
  if (command === "create_resource") {
    const { dryRun } = args[0] as Commands["create_resource"]["args"];
    return parseCreateOutcome(value, dryRun) as Commands[K]["result"];
  }
  if (command === "delete_batch_start") {
    const { items } = args[0] as Commands["delete_batch_start"]["args"];
    return parseBatchStarted(value, items.length) as Commands[K]["result"];
  }
  if (command === "delete_batch_poll") {
    const { after, total } = args[0] as Commands["delete_batch_poll"]["args"];
    return parseBatchPoll(value, after, total) as Commands[K]["result"];
  }
  if (command === "diagnose_environment") {
    return parseEnvironmentReport(value) as Commands[K]["result"];
  }
  if (command === "diagnose_connection") {
    const { connectionId } = args[0] as Commands["diagnose_connection"]["args"];
    return parseConnectivityReport(value, connectionId) as Commands[K]["result"];
  }
  if (command === "terminal_open_workload") {
    return parseOpenedWorkload(value) as Commands[K]["result"];
  }
  if (command === "terminal_shells") return parseShells(value) as Commands[K]["result"];
  if (command === "terminal_dependencies") return parseDependencies(value) as Commands[K]["result"];
  if (command === "terminal_poll") {
    const { after } = args[0] as Commands["terminal_poll"]["args"];
    return parseTerminalPoll(value, after) as Commands[K]["result"];
  }
  if (command === "port_forward_plan") return parseForwardPlan(value) as Commands[K]["result"];
  if (command === "port_forward_list") return parseForwards(value) as Commands[K]["result"];
  if (command === "port_forward_reconnect_plan") {
    const { id } = args[0] as Commands["port_forward_reconnect_plan"]["args"];
    return parseReconnectPlan(value, id) as Commands[K]["result"];
  }
  if (command === "port_forward_reconnect") {
    const { request } = args[0] as Commands["port_forward_reconnect"]["args"];
    return parseReconnected(value, request) as Commands[K]["result"];
  }
  if (command === "port_forward_saved_plan") {
    const { id } = args[0] as Commands["port_forward_saved_plan"]["args"];
    return parseSavedPlan(value, id) as Commands[K]["result"];
  }
  if (command === "port_forward_saved_start") {
    const { request } = args[0] as Commands["port_forward_saved_start"]["args"];
    return parseSavedStarted(value, request) as Commands[K]["result"];
  }
  if (command === "port_forward_probe") {
    const { id } = args[0] as Commands["port_forward_probe"]["args"];
    return parseProbe(value, id) as Commands[K]["result"];
  }
  if (command === "port_forward_open") {
    const { request } = args[0] as Commands["port_forward_open"]["args"];
    return parseOpened(value, request) as Commands[K]["result"];
  }
  if (command === "workload_plan") return parsePlan(value) as Commands[K]["result"];
  if (command === "rollout_status") return parseRollout(value) as Commands[K]["result"];
  if (command === "rollout_history") return parseHistory(value) as Commands[K]["result"];
  if (
    command === "scale_workload" ||
    command === "restart_workload" ||
    command === "rollback_deployment" ||
    command === "create_job_from_cronjob" ||
    command === "delete_resource"
  ) {
    return parseOutcome(value, false) as Commands[K]["result"];
  }
  if (command === "review_edit" || command === "review_patch") {
    return parseReview(value) as Commands[K]["result"];
  }
  if (command === "review_create") return parseCreateReview(value) as Commands[K]["result"];
  if (command === "get_resource_relations") {
    const { reference } = args[0] as Commands["get_resource_relations"]["args"];
    return parseRelations(value, reference) as Commands[K]["result"];
  }
  if (command === "get_metrics") {
    const { reference } = args[0] as Commands["get_metrics"]["args"];
    return parseMetrics(value, reference) as Commands[K]["result"];
  }
  if (command === "get_problems") {
    const { reference } = args[0] as Commands["get_problems"]["args"];
    return parseProblems(value, reference) as Commands[K]["result"];
  }
  if (command === "locate_kubectl") return parseKubectlInfo(value) as Commands[K]["result"];
  if (command === "preview_kubectl") {
    return parsePreview(
      value,
      args[0] as Commands["preview_kubectl"]["args"],
    ) as Commands[K]["result"];
  }
  if (command === "kubectl_run") {
    return parseRunStarted(
      value,
      args[0] as Commands["kubectl_run"]["args"],
    ) as Commands[K]["result"];
  }
  if (
    command === "kubectl_store" ||
    command === "kubectl_history_enable" ||
    command === "kubectl_history_delete" ||
    command === "kubectl_history_clear" ||
    command === "kubectl_favorite_save" ||
    command === "kubectl_favorite_delete"
  ) {
    return parseStore(value) as Commands[K]["result"];
  }
  if (command === "kubectl_poll") {
    const { afterSeq } = args[0] as Commands["kubectl_poll"]["args"];
    return parseRunPoll(value, afterSeq) as Commands[K]["result"];
  }
  if (
    command === "preferences_get" ||
    command === "preferences_update" ||
    command === "preferences_import_legacy"
  ) {
    return parsePreferences(value) as Commands[K]["result"];
  }
  if (command === "protection_status") {
    return parseProtectionStatuses(value) as Commands[K]["result"];
  }
  if (command === "protection_unlock" || command === "protection_lock") {
    return parseConnectionProtection(value) as Commands[K]["result"];
  }
  if (command === "session_state_get" || command === "session_state_remember") {
    return parseSessionView(value) as Commands[K]["result"];
  }
  if (command === "workspace_export") return parseExported(value) as Commands[K]["result"];
  if (command === "workspace_import_preview") {
    return parseWorkspacePreview(value) as Commands[K]["result"];
  }
  if (command === "workspace_import_apply") return parsePreferences(value) as Commands[K]["result"];
  if (command === "list_resources") {
    const { request } = args[0] as Commands["list_resources"]["args"];
    return parseResourceResults(value, request) as Commands[K]["result"];
  }
  if (command === "list_custom_resources") {
    const { request } = args[0] as Commands["list_custom_resources"]["args"];
    return parseCustomResults(value, request) as Commands[K]["result"];
  }
  return value;
}

/** Poll validation needs the exact scope captured by the consumer, not a mutable current view. */
export async function pollWatch(
  id: string,
  consumer: string,
  afterSeq: number,
  context: string,
  rule: RowRule,
) {
  return parsePoll(
    await invokeCommand("watch_poll", { id, consumer, afterSeq, waitMs: 25_000 }),
    context,
    rule,
    afterSeq,
  );
}
