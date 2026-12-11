import type { Density } from "./lib/density.ts";
import type { StartScreen } from "./lib/start-screen.ts";
import type { ThemeChoice } from "./lib/theme-choices.ts";

/** Shapes returned by the Tauri commands in src-tauri/src/lib.rs. */

export type KubeContexts = {
  contexts: string[];
  current: string | null;
};

/** Public metadata only. IDs are session handles, not context names or credentials. */
export type ConnectionInfo = {
  id: string;
  name: string;
  source: string;
  trusted: boolean;
  current: boolean;
  error?: string | null;
  authentication?: {
    method: "exec" | "legacy" | "credentials";
    program: string | null;
    /** How the program is found (never the path): path, absolute, relative or network. */
    location?: string | null;
    /** How many arguments the plugin gets. */
    arguments?: number;
    /** Names of the environment variables the file gives the plugin, never their values. */
    variables?: string[];
    /** How many names are not shown: not plain names, or past the limit of the list. */
    hiddenVariables?: number;
    /** Fixed codes: interpreter, env-refused, env-redirect, token-file, insecure-tls, proxy. */
    notices?: string[];
    issue: string | null;
  };
};

export type ReloadResult = { connections: ConnectionInfo[]; errors: string[] };

export type ClusterVersion = {
  context: string;
  major: string;
  minor: string;
  gitVersion: string;
  supported: boolean;
};

/** Values owned by the backend (get_app_config); the UI never defines them. */
export type AppConfig = {
  /** Limit for one request. */
  timeoutSeconds: number;
  /** Limit for everything one context does in a query; the status bar shows this one. */
  contextDeadlineSeconds: number;
  supportedMin: number;
  supportedMax: number;
  pageSize: number;
  maxPages: number;
  /** Continuous-update streams open at once, in total and per connection. */
  maxStreams: number;
  maxStreamsPerConnection: number;
};

export type ResourceKind =
  | "pods"
  | "deployments"
  | "statefulsets"
  | "replicasets"
  | "daemonsets"
  | "jobs"
  | "cronjobs"
  | "nodes"
  | "endpointslices"
  | "ingresses"
  | "networkpolicies"
  | "configmaps"
  | "serviceaccounts"
  | "secrets"
  | "persistentvolumeclaims"
  | "persistentvolumes"
  | "storageclasses"
  | "horizontalpodautoscalers"
  | "poddisruptionbudgets"
  | "roles"
  | "clusterroles"
  | "rolebindings"
  | "clusterrolebindings"
  | "services"
  | "namespaces"
  | "events"
  | "customresourcedefinitions"
  | "ingressclasses"
  | "priorityclasses"
  | "runtimeclasses"
  | "csidrivers"
  | "csinodes"
  | "volumeattachments"
  | "volumeattributesclasses"
  | "leases"
  | "limitranges"
  | "resourcequotas"
  | "podtemplates"
  | "certificatesigningrequests"
  | "validatingwebhookconfigurations"
  | "mutatingwebhookconfigurations"
  | "validatingadmissionpolicies"
  | "validatingadmissionpolicybindings"
  | "helmreleases";

/** Registry handle created by the backend; never substitute a context label. */
export type ConnectionId = string;

/** Complete target within this session. Core resources use an empty group. */
export type ResourceRef = {
  connectionId: ConnectionId;
  group: string;
  version: string;
  resource: string;
  namespace: string | null;
  name: string;
  uid: string;
};

/** A container of a Pod; only its name and role, to choose whose logs to read. */
export type ContainerInfo = { name: string; kind: "container" | "init" | "ephemeral" };

export type GitOpsTool = "argocd" | "fluxKustomization" | "fluxHelmRelease";

/** A GitOps tool that the object's own metadata names as its manager. */
export type GitOpsMark = {
  tool: GitOpsTool;
  owner: { name: string; namespace: string | null };
  evidence: "annotation" | "label";
  reconcileDisabled: boolean;
};

export type ResourceDetailSnapshot = {
  reference: ResourceRef;
  /** Pods only: the containers the Pod declares. */
  containers?: ContainerInfo[];
  /** Kind the cluster declares for the object; the events must name the same one. */
  kind?: string;
  yaml: string;
  metadata: Record<string, unknown>;
  conditions: Record<string, unknown>[];
  /** Absent when nothing marks the object. */
  gitops?: GitOpsMark[];
  events: Record<string, unknown>[];
  eventsError: string | null;
  eventsPartial: boolean;
  /** Helm releases only: the revisions of the release, by metadata, newest first. */
  revisions?: HelmRevision[];
  revisionsError?: string;
  revisionsPartial?: boolean;
};

/** One revision of a Helm release as its record's labels and timestamp say. */
export type HelmRevision = {
  revision: number | null;
  status: string | null;
  updated: string | null;
};

export type ServerQuery = { exactName: string; labelSelector: string };

export type ListResourcesRequest = {
  kind: ResourceKind;
  contexts: ConnectionId[];
  namespace: string | null;
  query?: ServerQuery;
  cursors?: Record<ConnectionId, string>;
};

/** One table row from list_resources. Missing values are null, never absent. */
export type ResourceRow = {
  reference: ResourceRef | null;
  uid: string | null;
  name: string | null;
  namespace: string | null;
  status: string | null;
  detail: string | null;
  ready: string | null;
  restarts: number | null;
  ageSeconds: number | null;
  /** The object's labels (metadata only, at most 64); absent when it has none. */
  labels?: Record<string, string>;
  /** Who the object's metadata names as its GitOps manager; absent when nothing marks it. */
  managedBy?: GitOpsMark[];
};

/** A custom resource type as named by its CRD: group and plural. The backend picks the version. */
export type CustomTarget = { group: string; plural: string };

export type CustomScope = "Namespaced" | "Cluster";

/** What the CRD and API discovery of one connection agree on for a custom target. */
export type ResolvedApi = {
  group: string;
  version: string;
  plural: string;
  kind: string;
  scope: CustomScope;
  servedVersions: string[];
};

export type ListCustomRequest = {
  target: CustomTarget;
  contexts: ConnectionId[];
  namespace: string | null;
  query?: ServerQuery;
  cursors?: Record<ConnectionId, string>;
};

/** A listed view: a catalog kind, or the instances of a custom target (`cr:group/plural`). */
export type ViewKey = ResourceKind | `cr:${string}`;

/** One context's outcome. A failing context carries its own fixed message. */
export type ContextResult = {
  context: string;
  ok: boolean;
  rows: ResourceRow[];
  error: string | null;
  /** More server rows exist, whether another page is available or the ceiling was reached. */
  partial: boolean;
  /** The cluster answered but refused the list (HTTP 403): reachable, not a connection failure. */
  denied: boolean;
  /** Session handle bound to this query and connection. Null at end or page ceiling. */
  continuation: string | null;
  /** Custom listings only: the API resolved for this connection, null when it could not be. */
  api?: ResolvedApi | null;
};

export type RelationState =
  "found" | "missing" | "uid-mismatch" | "denied" | "unavailable" | "skipped";

/** Where a relation comes from; only declared data creates one. */
export type RelationVia =
  | "ownerReferences"
  | "spec.selector"
  | "spec.podSelector"
  | "scaleTargetRef"
  | "spec.serviceAccountName"
  | "spec.imagePullSecrets"
  | "spec.volumes"
  | "spec.containers.env"
  | "spec.containers.envFrom";

export type Relation = {
  kind: string;
  name: string;
  namespace: string | null;
  uid: string | null;
  state: RelationState;
  via: RelationVia;
  controller: boolean;
  /** Only for a found object whose identity is complete; opens like any listed resource. */
  reference: ResourceRef | null;
};

export type RelationSectionId = "owners" | "owned" | "selected" | "target" | "references";

export type RelationSection = {
  id: RelationSectionId;
  items: Relation[];
  /** More objects exist than the section lists. */
  truncated: boolean;
  note: string | null;
  error: string | null;
  denied: boolean;
};

export type RelationsSnapshot = { reference: ResourceRef; sections: RelationSection[] };

export type WatchPhase =
  | "listing"
  | "live"
  | "reconnecting"
  | "relisting"
  | "stale"
  | "partial"
  | "denied"
  | "unavailable"
  | "stopped";
export type WatchData =
  | { kind: "snapshot"; rows: ResourceRow[] }
  | { kind: "delta"; upserts: ResourceRow[]; removed: string[] };
export type WatchPoll = {
  seq: number;
  phase: WatchPhase;
  attempt: number;
  message: string | null;
  phaseSince: number;
  lastSync: number | null;
  data: WatchData | null;
  closed: boolean;
};
export type WatchStarted = { id: string };

export type LogState =
  "connecting" | "streaming" | "ended" | "failed" | "denied" | "not-found" | "stopped";

/** One origin of log lines: a container of a Pod. */
export type LogSource = { index: number; namespace: string; pod: string; container: string };

export type LogLine = {
  /** Index in the session's sources: the origin of the line. */
  src: number;
  text: string;
  /** A message of the reader itself (a reconnection), never a line of the container. */
  notice: boolean;
};

/**
 * A line of the screen: one the backend sent, or (`end`) the marker the reader puts where an origin's
 * stream stopped. A marker carries no text of the container and is never filtered.
 */
export type LogViewLine = LogLine & {
  end?: { state: LogState; message: string | null };
};

export type LogSourceState = { state: LogState; message: string | null; reconnects: number };

export type LogPoll = {
  seq: number;
  /** The session as a whole: streaming while any source streams, ended when all ended. */
  state: LogState;
  message: string | null;
  sources: LogSourceState[];
  lines: LogLine[];
  /** Lines this reader never saw because it read too slowly. */
  lost: number;
  /** Lines cut at the maximum length since the stream began. */
  truncated: number;
  closed: boolean;
};

export type LogOptions = {
  sources: { reference: ResourceRef; container: string }[];
  tailLines: number;
  sinceSeconds: number | null;
  previous: boolean;
  timestamps: boolean;
};

export type LogRequest = {
  sources: { reference: ResourceRef; container: string }[];
  tailLines: number;
  previous: boolean;
  timestamps: boolean;
  sinceSeconds?: number;
};

export type DiscoveredPod = { reference: ResourceRef; containers: ContainerInfo[] };

/** The Pods (and containers) a Pod or a workload offers to read logs from. */
export type DiscoveredSources = {
  pods: DiscoveredPod[];
  /** More Pods exist than the list shows. */
  truncated: boolean;
  note: string | null;
};

export type MetricsState = "available" | "api-missing" | "denied" | "not-collected" | "unavailable";

/** A figure the cluster did not report or declare is null, never 0. */
export type Quantities = { cpuNano: number | null; memoryBytes: number | null };

export type ContainerMetrics = {
  name: string;
  kind: "container" | "init" | "ephemeral";
  reported: boolean;
  usage: Quantities;
  requests: Quantities;
  limits: Quantities;
};

export type ResourceMetrics = {
  reference: ResourceRef;
  state: MetricsState;
  message: string | null;
  collectedAt: string | null;
  windowSeconds: number | null;
  containers: ContainerMetrics[];
  usage: Quantities;
  /** Some regular container did not report, so `usage` covers only part of the Pod. */
  usagePartial: boolean;
  requests: Quantities;
  limits: Quantities;
  allocatable: Quantities;
  capacity: Quantities;
};

export type ProblemSeverity = "error" | "warning" | "info";
/** One field of the object (or one event) and the value the cluster reported for it. */
export type ProblemEvidence = { source: string; value: string };
/** An unconfirmed possibility from a fixed catalog, with what to check to confirm or discard it. */
export type ProblemHypothesis = { text: string; check: string };
export type ProblemObservation = {
  id: string;
  severity: ProblemSeverity;
  summary: string;
  evidence: ProblemEvidence[];
  hypotheses: ProblemHypothesis[];
};
export type ProblemsSnapshot = {
  reference: ResourceRef;
  kind: string;
  observations: ProblemObservation[];
  truncated: boolean;
  /** The fields that were looked at: an empty result covers only these. */
  analyzed: string[];
  eventsError: string | null;
  eventsPartial: boolean;
};

export type KubectlOrigin = "configured" | "path";
export type KubectlVersion = {
  gitVersion: string;
  major: string;
  minor: string;
  platform: string;
  /** Whether the client minor is in the range this build was tested against. */
  tested: boolean;
};
export type KubectlInfo = { path: string; origin: KubectlOrigin; version: KubectlVersion };
/** The command as the backend would run it; nothing has been executed. */
export type KubectlPreview = {
  path: string;
  origin: KubectlOrigin;
  connectionId: string;
  context: string;
  namespace: string;
  argv: string[];
  display: string;
};

export type KubectlRunState = "running" | "exited" | "failed" | "cancelled" | "stopped";
export type KubectlStream = "stdout" | "stderr";
export type KubectlLine = { stream: KubectlStream; text: string };
/** A command the backend started: its id and the exact preview it ran. */
export type KubectlRunStarted = {
  id: string;
  preview: KubectlPreview;
  /** The command went into the history (it is on, and the user did not opt out). */
  recorded: boolean;
};
export type KubectlRunPoll = {
  seq: number;
  state: KubectlRunState;
  /** Only when the process exited by itself. */
  exitCode: number | null;
  /** The process was ended by a signal (Unix). */
  signaled: boolean;
  /** Fixed text of the console; never the process's own output. */
  message: string | null;
  durationMs: number;
  lines: KubectlLine[];
  /** Lines this reader never saw because it read too slowly. */
  lost: number;
  /** Lines cut at the maximum length, since the start. */
  truncated: number;
  closed: boolean;
};

/** A command the console remembered: the target and the words, never the output. */
export type KubectlHistoryEntry = {
  id: string;
  /** Seconds since the Unix epoch. */
  at: number;
  context: string;
  namespace: string;
  args: string[];
};
/** Words of a command in which `${name}` is a parameter. */
export type KubectlFavorite = { id: string; name: string; args: string[] };
export type KubectlStoreView = {
  historyEnabled: boolean;
  /** Newest first. */
  history: KubectlHistoryEntry[];
  favorites: KubectlFavorite[];
  /** Fixed text when the saved file could not be read or written. */
  warning: string | null;
};

export type EditIssue = {
  severity: "error" | "warning";
  code: string;
  message: string;
  line: number | null;
  column: number | null;
  path: string | null;
};

export type EditChange = {
  path: string;
  op: "added" | "removed" | "changed";
  before: string | null;
  after: string | null;
  /** The values are hidden (a Secret's data and annotations). */
  masked: boolean;
  /** The cluster decides this field: editing it has no effect. */
  ignored: boolean;
};

/** The backend's review of an edited YAML against the loaded object; nothing is sent. */
export type EditReview = {
  valid: boolean;
  changed: boolean;
  issues: EditIssue[];
  changes: EditChange[];
  changesTruncated: boolean;
  sensitive: boolean;
};

export type ApplyState =
  | "valid"
  | "applied"
  | "deleted"
  | "terminating"
  | "skipped"
  | "conflict"
  | "exists"
  | "hpa"
  | "stale"
  | "replaced"
  | "invalid"
  | "denied"
  | "gone"
  | "failed"
  | "unknown";

/** What a creation names: the type, the name and the namespace as the backend resolved them. */
export type CreateTarget = {
  apiVersion: string;
  kind: string;
  name: string;
  namespace: string | null;
  /** `unknown`: a custom resource, whose CRD decides the scope when the server checks it. */
  scope: "namespaced" | "cluster" | "unknown";
};

/** The backend's review of a YAML to create: the editor's review plus the resolved target. */
export type CreateReview = EditReview & { target: CreateTarget | null };

/** A partial patch: a JSON merge patch, or a strategic merge patch (built-in types only). */
export type PatchStrategy = "merge" | "strategic";

/** What the cluster did with an edit: one of a fixed set of states (see `resource_apply.rs`). */
export type ApplyOutcome = {
  state: ApplyState;
  message: string;
  details: { field: string | null; message: string }[];
  resourceVersion: string | null;
  /** The object an operation created (a Job from a CronJob), to be followed. */
  created?: { name: string; uid: string } | null;
  /** What a creation was checked or made for, as the server resolved it. */
  target?: CreateTarget | null;
};

export type WorkloadPlan = {
  kind: string;
  /** `spec.replicas`; null for a DaemonSet. */
  replicas: number | null;
  paused: boolean;
  scalable: boolean;
  restartable: boolean;
  /** The HPAs that target this workload; they decide the replicas on their own. */
  hpas: {
    name: string;
    min: number | null;
    max: number | null;
    current: number | null;
    desired: number | null;
  }[];
  /** The HPAs could not be listed: whether one interferes is unknown. */
  hpasError: string | null;
  hpasPartial: boolean;
};

export type RolloutState = "complete" | "progressing" | "failed" | "paused" | "unknown";

/** `rollout` is a workload; `job` counts succeeded, active and failed executions. */
export type RolloutSubject = "rollout" | "job";

export type RolloutStatus = {
  subject: RolloutSubject;
  state: RolloutState;
  summary: string;
  desired: number | null;
  updated: number | null;
  ready: number | null;
  available: number | null;
  conditions: { type: string; status: string; reason: string | null; message: string | null }[];
};

export type Revision = {
  revision: number;
  replicaSet: string;
  images: string[];
  changeCause: string | null;
  created: string | null;
  /** The revision the Deployment runs now. */
  current: boolean;
};

export type RolloutHistory = {
  paused: boolean;
  currentRevision: number | null;
  revisions: Revision[];
  /** The ReplicaSet list was cut: older revisions may be missing. */
  partial: boolean;
  historyLimit: number | null;
};

export type BatchStarted = { id: string; total: number };

/** The result of one item of a batch delete. */
export type BatchItem = {
  index: number;
  resource: string;
  namespace: string | null;
  name: string;
  outcome: ApplyOutcome;
};

export type BatchPoll = {
  results: BatchItem[];
  total: number;
  done: boolean;
  cancelled: boolean;
};

/** What a controller shortcut opened: the session and the Pod and container the backend picked. */
export type OpenedWorkload = { id: string; pod: string; container: string };

export type ShellInfo = { id: string; label: string; path: string; default: boolean };

export type DependencyRole = "kubectl" | "helm" | "cloud-cli" | "credential-plugin";

/** A program outside the app, found by looking at the file system (never started). */
export type DependencyInfo = {
  id: string;
  label: string;
  role: DependencyRole;
  /** `script`: only a .cmd or .bat of that name exists (Windows). */
  status: "found" | "script" | "missing";
  /** Absolute path of what was found; null exactly when it is missing. */
  path: string | null;
};

export type TerminalState = "running" | "exited" | "stopped";

/** What a terminal printed since the position asked for, or that it is over. */
export type TerminalPoll = {
  seq: number;
  state: TerminalState;
  exitCode: number | null;
  signal: string | null;
  /** Fixed text from the app, never the program's own output. */
  message: string | null;
  /** The bytes, base64. */
  data: string;
  lost: number;
  closed: boolean;
};

export type LoopbackAddress = "127.0.0.1" | "::1";

/** A port a Pod declares, or a Service port with the ready Pods behind it. */
export type PortChoice = {
  name: string | null;
  port: number;
  protocol: string;
  /** Pods: the container that declares it. Services: the targetPort as declared. */
  target: string | null;
  /** Services only: how many ready Pods serve this port. */
  endpoints: number | null;
};

/** What a Pod or a Service offers for a port-forward, read when asked. */
export type ForwardPlan = {
  kind: "pod" | "service";
  ports: PortChoice[];
  /** The Pod that would receive the traffic. */
  pod: string | null;
  /** Why nothing can be forwarded now, if so. */
  problem: string | null;
};

/** `searching`: a followed Service lost its Pod and looks for another ready one (with a limit). */
export type ForwardState = "listening" | "searching" | "target-lost" | "stopped";

/** One move of a followed Service from a Pod to another: nothing moves without leaving this. */
export type ForwardSwitch = {
  /** Unix time in seconds. */
  at: number;
  fromPod: string;
  fromUid: string;
  toPod: string;
  toUid: string;
  /** Why the Pod it moved away from was given up. */
  reason: string;
};

/** The kind of the last problem of a live port-forward, so the screen can offer the fitting action. */
export type ForwardIssue =
  "denied" | "unauthorized" | "websocket" | "refused" | "limit" | "timeout" | "other";

/** One port-forward of this window, as the app is running it now. */
export type ForwardInfo = {
  id: string;
  reference: ResourceRef;
  kind: "pod" | "service";
  /** The Pod that receives the traffic. */
  pod: string;
  /** The UID of that Pod: the identity the session is bound to. */
  podUid: string;
  remotePort: number;
  /** The Service port that was asked for (Services only). */
  servicePort: number | null;
  address: LoopbackAddress;
  localPort: number;
  state: ForwardState;
  /** The last thing that went wrong, or why the session ended. */
  message: string | null;
  /** The kind of the last problem of a live session; null once it ended or after a good probe. */
  issue: ForwardIssue | null;
  active: number;
  total: number;
  failed: number;
  bytesIn: number;
  bytesOut: number;
  /** A Service that moves to another ready Pod when its Pod is gone. A Pod is never followed. */
  follow: boolean;
  /** How many times it moved (all of them, not only the kept ones). */
  switches: number;
  /** The latest moves, oldest first (at most 10): from which Pod to which, when and why. */
  history: ForwardSwitch[];
};

/** A port-forward the user saved: a reference only, started one at a time. */
export type SavedForward = {
  id: string;
  label: string;
  /** `["source","context"]` as JSON text: the identity of the context, not a connection id. */
  context: string;
  namespace: string;
  kind: "pod" | "service";
  name: string;
  remotePort: number;
  /** 0 lets the system choose a free port. */
  localPort: number;
  address: LoopbackAddress;
  follow: boolean;
};

/** What the screen sends to save a forward; the backend makes the id. */
export type NewSavedForward = Omit<SavedForward, "id">;

/** What starting a saved forward would do, read from the cluster when asked. */
export type SavedPlan = {
  id: string;
  /** The connection the saved context is loaded as now. */
  connectionId: string;
  kind: "pod" | "service";
  /** The Pod that would receive the traffic, and its UID: what the user confirms. */
  pod: string;
  podUid: string;
  remotePort: number;
  servicePort: number | null;
  address: LoopbackAddress;
  localPort: number;
  localPortFree: boolean;
  follow: boolean;
};

/** What reconnecting an ended port-forward would do, read from the cluster when asked. */
export type ReconnectPlan = {
  id: string;
  kind: "pod" | "service";
  /** The Pod that would receive the traffic, and its UID: what the user confirms. */
  pod: string;
  podUid: string;
  previousPod: string;
  previousPodUid: string;
  /** Whether it is the very Pod the session was opened for. */
  samePod: boolean;
  remotePort: number;
  servicePort: number | null;
  address: LoopbackAddress;
  previousLocalPort: number;
  /** Whether that local port can be taken now; if not, another has to be chosen. */
  previousPortFree: boolean;
};

/** What a deliberate retry of the access found. */
export type ProbeOutcome = {
  ok: boolean;
  message: string;
  forward: ForwardInfo;
};

/** The closed palette a connection can be marked with (ids; the colours are tokens per theme). */
export type ConnectionColor =
  "red" | "orange" | "yellow" | "green" | "teal" | "blue" | "purple" | "pink";

/** A colour of the palette, a favourite star, or both. A connection with neither has no mark. */
export type ConnectionMark = {
  color: ConnectionColor | null;
  favorite: boolean;
};

/** How the user likes to work, as the backend keeps it (schema in `preferences.rs`). */
export type Preferences = {
  language: "pt-BR" | "en";
  theme: ThemeChoice;
  /** The height of a table row; kept on this machine, never part of a workspace file. */
  density: Density;
  /** The screen opened first; kept on this machine, never part of a workspace file. */
  startScreen: StartScreen;
  /** `["source","context"]` as JSON text to the name shown instead of the context's. */
  aliases: Record<string, string>;
  /** Table (a resource kind, or `custom`) to the ids of the columns it hides. */
  columns: Record<string, string[]>;
  /** Action id to key combination. */
  shortcuts: Record<string, string>;
  /** `["source","context"]` as JSON text to its colour and favourite mark. */
  connections: Record<string, ConnectionMark>;
  /** `["source","context"]` as JSON text to `protected` or `readonly`; no entry is a normal context. */
  protection: Record<string, ProtectionMode>;
  /** The saved port-forwards: references only; never part of a workspace file. */
  forwards: SavedForward[];
};

/** How a context is guarded against changes: see `protection.rs`. */
export type ProtectionMode = "protected" | "readonly";

/** What the backend says about one marked connection: its mode and the time left of an unlock. */
export type ConnectionProtection = {
  connectionId: string;
  mode: "normal" | ProtectionMode;
  /** Whole seconds left of an unlock; only a protected context can have one. */
  unlockedSeconds: number | null;
};

export type PreferencesProblemKind = "unreadable" | "too-large" | "newer" | "save-failed";

export type PreferencesView = {
  preferences: Preferences;
  schemaVersion: number;
  /** The version the saved file had before it was migrated; saved with the next change. */
  migratedFrom: number | null;
  /** Entries of the saved file that broke a rule and were left out. */
  dropped: number;
  problem: { kind: PreferencesProblemKind; message: string } | null;
  /** File name of the copy kept of a saved file that could not be used. */
  backup: string | null;
};

export type PreferencesReset =
  "all" | "aliases" | "columns" | "shortcuts" | "connections" | "appearance";

export type PreferencesChange =
  | { kind: "alias"; key: string; alias: string | null }
  | { kind: "columns"; view: string; hidden: string[] }
  | { kind: "language"; value: Preferences["language"] }
  | { kind: "theme"; value: Preferences["theme"] }
  | { kind: "density"; value: Preferences["density"] }
  | { kind: "startScreen"; value: Preferences["startScreen"] }
  | { kind: "shortcut"; action: string; combo: string | null }
  | { kind: "connectionColor"; key: string; color: ConnectionColor | null }
  | { kind: "connectionFavorite"; key: string; favorite: boolean }
  | { kind: "connectionProtection"; key: string; mode: ProtectionMode | null }
  | { kind: "savedForwardAdd"; forward: NewSavedForward }
  | { kind: "savedForwardRemove"; id: string }
  | { kind: "reset"; scope: PreferencesReset };

export type WorkspaceSectionId = "appearance" | "aliases" | "columns" | "shortcuts" | "connections";

/** One thing a workspace import would change. For columns and shortcuts `label` is the id. */
export type WorkspaceLine = {
  label: string;
  before: string | null;
  after: string | null;
};

export type WorkspaceSectionPlan = {
  section: WorkspaceSectionId;
  added: number;
  changed: number;
  unchanged: number;
  /** New entries that do not fit the limit of the section. */
  skipped: number;
  lines: WorkspaceLine[];
  /** Changes beyond the lines listed. */
  moreLines: number;
};

/** What a workspace file would change, shown before anything is applied. */
export type WorkspacePreview = {
  id: number;
  fileName: string;
  name: string | null;
  fileVersion: number;
  migratedFrom: number | null;
  sections: WorkspaceSectionPlan[];
  ignored: number;
  ignoredReasons: string[];
  /** Entries that would be added or replaced, over every section. */
  changes: number;
};

/** Which parts of the preferences an export carries. */
export type WorkspaceExportSections = {
  appearance: boolean;
  aliases: boolean;
  columns: boolean;
  shortcuts: boolean;
  connections: boolean;
};

export type DiagnosticStatus = "ok" | "warn" | "fail" | "skipped";

/** One result of the diagnostics. The code is fixed; the screen words it in the language in use. */
export type DiagnosticCheck = {
  id: string;
  status: DiagnosticStatus;
  code: string;
  /** A `host:port`, a program file name, a count, an HTTP status or a version. Never a secret. */
  value: string | null;
  /** Where the address of a network step lies. */
  scope: "loopback" | "private" | "public" | null;
};

/** The way from this computer to the cluster of one connection, step by step. */
export type ConnectivityReport = {
  connectionId: string;
  via: "direct" | "proxy" | "unknown";
  verdict: DiagnosticStatus;
  steps: DiagnosticCheck[];
};

/** What this computer has (or lacks) for the app: programs, proxy, loaded connections. */
export type EnvironmentReport = {
  platform: "windows" | "macos" | "linux";
  verdict: DiagnosticStatus;
  checks: DiagnosticCheck[];
};

/** The tabs that come back on reopening: both only show what the app already has. */
export type SessionTool = "port-forwards" | "preferences";

/** One object tab, as its identity only; `connection` is `[source, name]` (the key of an alias). */
export type SessionTab = {
  connection: string;
  group: string;
  version: string;
  resource: string;
  namespace: string | null;
  name: string;
  uid: string;
};

export type SessionActive =
  { kind: "list" } | { kind: "tool"; name: SessionTool } | { kind: "detail"; index: number };

/** What the screen is put back to: selection, table and tabs. Never the content of an object. */
export type SavedSession = {
  selected: string[];
  namespace: string | null;
  kind: string;
  custom: CustomTarget | null;
  tools: SessionTool[];
  tabs: SessionTab[];
  active: SessionActive;
};

export type SessionProblemKind = "unreadable" | "too-large" | "newer" | "save-failed";

export type SessionView = {
  /** Whether the app remembers the session at all. */
  remember: boolean;
  session: SavedSession;
  /** Entries of the saved file that broke a rule and were left out. */
  dropped: number;
  problem: { kind: SessionProblemKind; message: string } | null;
};
