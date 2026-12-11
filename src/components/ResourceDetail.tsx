import type { TableRow } from "../lib/resources";
import { useEffect, useRef, useState } from "react";
import { LogPanel } from "./LogPanel";
import { MetricsPanel } from "./MetricsPanel";
import { ProblemsPanel } from "./ProblemsPanel";
import { ResourceEditor } from "./ResourceEditor";
import { PatchEditor } from "./PatchEditor";
import { ContainerTerminal } from "./ContainerTerminal";
import { TargetTerminal } from "./TargetTerminal";
import { controllerReference } from "../lib/terminal-contract";
import { PortForwardPanel } from "./PortForwardPanel";
import { DeletePanel } from "./DeletePanel";
import { GitOpsNotice } from "./GitOpsNotice";
import { GitOpsProvider, type GitOpsState } from "../lib/gitops-context";
import { WorkloadPanel } from "./WorkloadPanel";
import type {
  Relation,
  RelationSection,
  RelationState,
  DiscoveredSources,
  ProblemsSnapshot,
  RelationsSnapshot,
  ResourceMetrics,
  ResourceDetailSnapshot,
  GitOpsMark,
  ResourceRef,
  ResourceRow,
} from "../types";
import { invokeCommand } from "../lib/ipc";
import { htmlLang } from "../lib/i18n";
import type { MessageKey } from "../lib/i18n";
import { useI18n, type Said } from "../lib/i18n-context";
import { forwardableReference } from "../lib/port-forward-contract";
import { QueryLane } from "../lib/query-control";
import { catalogKind, type RowRule } from "../lib/resource-contract";
import { useWatch } from "../lib/use-watch";
import { WATCH_LABELS, applyWatchData } from "../lib/watch-contract";
import { nextLifecycle, type Lifecycle } from "../lib/scope-cache";
import { goneBlock, goneFromError, type Gone } from "../lib/object-gone";
import { ObjectGoneProvider } from "../lib/write-guard-context";
import { WriteBlockNote, WriteButton } from "./WriteBlock";

const text = (value: unknown) =>
  typeof value === "string" || typeof value === "number" ? String(value) : "—";

export type DetailTab = {
  id: string;
  key: string;
  row: TableRow;
  capturedAt: number;
  /** Put back from the previous run: its identity only, nothing was queried. */
  restored?: boolean;
  /** Opened from a reference alone (a relation): its row did not come from a listing. */
  unlisted?: boolean;
};

const RELATION_TITLES: Record<RelationSection["id"], MessageKey> = {
  owners: "rd.relOwners",
  owned: "rd.relOwned",
  selected: "rd.relSelected",
  target: "rd.relTarget",
  references: "rd.relReferences",
};

const RELATION_STATES: Record<RelationState, MessageKey> = {
  found: "rd.stFound",
  missing: "rd.stMissing",
  "uid-mismatch": "rd.stMismatch",
  denied: "rd.stDenied",
  unavailable: "rd.stUnavailable",
  skipped: "rd.stSkipped",
};

/** The label of the "state" line of the header, by kind of resource. */
function stateLabel(resource: string, custom: boolean): MessageKey {
  if (["statefulsets", "replicasets"].includes(resource)) return "rd.sReplicasReady";
  if (resource === "daemonsets") return "rd.sNodesReady";
  if (resource === "jobs") return "rd.sCondition";
  if (resource === "cronjobs") return "rd.sNewRuns";
  if (resource === "nodes") return "rd.sReady";
  if (resource === "endpointslices") return "rd.sAddressType";
  if (resource === "ingresses") return "rd.sClass";
  if (resource === "networkpolicies") return "rd.sDirections";
  if (resource === "rolebindings" || resource === "clusterrolebindings") return "rd.sSubjects";
  if (resource === "events") return "rd.sType";
  if (resource === "customresourcedefinitions") return "rd.sEstablished";
  if (resource === "roles" || resource === "clusterroles") return "rd.sRules";
  if (resource === "poddisruptionbudgets") return "rd.sDisruptions";
  if (resource === "horizontalpodautoscalers") return "rd.sScalingActive";
  if (resource === "storageclasses" || resource === "ingressclasses") return "rd.sDefaultClass";
  if (resource === "priorityclasses") return "rd.sPriority";
  if (resource === "runtimeclasses") return "rd.sHandler";
  if (resource === "csidrivers") return "rd.sAttachRequired";
  if (resource === "csinodes") return "rd.sDrivers";
  if (resource === "volumeattachments") return "rd.sAttached";
  if (resource === "volumeattributesclasses") return "rd.sCsiDriver";
  if (resource === "leases") return "rd.sHolder";
  if (resource === "limitranges") return "rd.sLimits";
  if (resource === "resourcequotas") return "rd.sLimitedResources";
  if (resource === "podtemplates") return "rd.sContainers";
  if (resource === "certificatesigningrequests") return "rd.sRequestState";
  if (
    resource === "validatingwebhookconfigurations" ||
    resource === "mutatingwebhookconfigurations"
  )
    return "rd.sWebhookCount";
  if (resource === "validatingadmissionpolicies") return "rd.sFailurePolicy";
  if (resource === "validatingadmissionpolicybindings") return "rd.sValidationActions";
  if (resource === "helmreleases") return "rd.sHelmStatus";
  if (["persistentvolumeclaims", "persistentvolumes"].includes(resource)) return "rd.sPhase";
  if (resource === "serviceaccounts") return "rd.sAutomount";
  if (resource === "configmaps") return "rd.sImmutable";
  return custom ? "rd.sState" : "rd.sStatus";
}

/** The label of the "detail" line of the header, by kind of resource. */
function detailLabel(resource: string, custom: boolean): MessageKey {
  const labels: Record<string, MessageKey> = {
    jobs: "rd.dCompletions",
    cronjobs: "rd.dCron",
    nodes: "rd.dNode",
    endpointslices: "rd.dSlice",
    ingresses: "rd.dIngress",
    networkpolicies: "rd.dNetpol",
    rolebindings: "rd.dBinding",
    clusterrolebindings: "rd.dBinding",
    events: "rd.dEvent",
    customresourcedefinitions: "rd.dCrd",
    clusterroles: "rd.dClusterRole",
    roles: "rd.dRole",
    poddisruptionbudgets: "rd.dPdb",
    horizontalpodautoscalers: "rd.dHpa",
    storageclasses: "rd.dStorageClass",
    ingressclasses: "rd.dIngressClass",
    priorityclasses: "rd.dPriorityClass",
    runtimeclasses: "rd.dRuntimeClass",
    csidrivers: "rd.dCsiDriver",
    csinodes: "rd.dCsiNode",
    volumeattachments: "rd.dVolumeAttachment",
    volumeattributesclasses: "rd.dVolumeAttributesClass",
    leases: "rd.dLease",
    limitranges: "rd.dLimitRange",
    resourcequotas: "rd.dResourceQuota",
    podtemplates: "rd.dPodTemplate",
    certificatesigningrequests: "rd.dCsr",
    validatingwebhookconfigurations: "rd.dValidatingWebhook",
    mutatingwebhookconfigurations: "rd.dMutatingWebhook",
    validatingadmissionpolicies: "rd.dAdmissionPolicy",
    validatingadmissionpolicybindings: "rd.dAdmissionBinding",
    helmreleases: "rd.dHelm",
    persistentvolumes: "rd.dPv",
    persistentvolumeclaims: "rd.dPvc",
    serviceaccounts: "rd.dServiceAccount",
    configmaps: "rd.dConfigMap",
  };
  return labels[resource] ?? (custom ? "rd.dCustom" : "rd.dDefault");
}

/** What each kind of resource needs said about how its header is read (one paragraph each). */
const HELP: Record<string, MessageKey> = {
  roles: "rd.help.roles",
  clusterroles: "rd.help.clusterroles",
  rolebindings: "rd.help.rolebindings",
  clusterrolebindings: "rd.help.clusterrolebindings",
  customresourcedefinitions: "rd.help.customresourcedefinitions",
  events: "rd.help.events",
  poddisruptionbudgets: "rd.help.poddisruptionbudgets",
  horizontalpodautoscalers: "rd.help.horizontalpodautoscalers",
  storageclasses: "rd.help.storageclasses",
  ingressclasses: "rd.help.ingressclasses",
  priorityclasses: "rd.help.priorityclasses",
  runtimeclasses: "rd.help.runtimeclasses",
  csidrivers: "rd.help.csidrivers",
  csinodes: "rd.help.csinodes",
  volumeattachments: "rd.help.volumeattachments",
  volumeattributesclasses: "rd.help.volumeattributesclasses",
  leases: "rd.help.leases",
  limitranges: "rd.help.limitranges",
  resourcequotas: "rd.help.resourcequotas",
  podtemplates: "rd.help.podtemplates",
  certificatesigningrequests: "rd.help.certificatesigningrequests",
  validatingwebhookconfigurations: "rd.help.validatingwebhookconfigurations",
  mutatingwebhookconfigurations: "rd.help.mutatingwebhookconfigurations",
  validatingadmissionpolicies: "rd.help.validatingadmissionpolicies",
  validatingadmissionpolicybindings: "rd.help.validatingadmissionpolicybindings",
  helmreleases: "rd.help.helmreleases",
  persistentvolumes: "rd.help.persistentvolumes",
  persistentvolumeclaims: "rd.help.persistentvolumeclaims",
  serviceaccounts: "rd.help.serviceaccounts",
  configmaps: "rd.help.configmaps",
  networkpolicies: "rd.help.networkpolicies",
  ingresses: "rd.help.ingresses",
  endpointslices: "rd.help.endpointslices",
  nodes: "rd.help.nodes",
  cronjobs: "rd.help.cronjobs",
};

/** The sections of a detail: simple tabs inside the detail; presentation only. */
type DetailView = "overview" | "logs" | "yaml" | "events" | "actions";

/** What each way of noticing says when the object is gone. */
const GONE_TEXT: Record<Gone["state"], Record<Gone["how"], MessageKey>> = {
  removed: { watch: "rd.removed", reload: "rd.removedReload" },
  replaced: { watch: "rd.replaced", reload: "rd.replacedReload" },
};

/** The message shown after a write from this tab: kept as a fact, written when shown. */
type Applied = { patch: boolean; at: number; version: string | null };

export function ResourceDetail({
  tab,
  contextLabel,
  onClose,
  onOpenRelation,
  watchEnabled = false,
  active = true,
}: {
  tab: DetailTab;
  contextLabel: string;
  onClose: () => void;
  /** Opens a found relation in its own detail tab. */
  onOpenRelation?: (reference: ResourceRef) => void;
  /** Continuous updates are on: this tab is a consumer of its object's stream while visible. */
  watchEnabled?: boolean;
  active?: boolean;
}) {
  const ref = tab.row.reference!;
  const { t, tb, say, language } = useI18n();
  const time = (ms: number) => new Date(ms).toLocaleTimeString(htmlLang(language));
  const said = (value: Said | null) => (value === null ? null : say(value));
  const secret = ref.resource === "secrets";
  // A Helm release is read by metadata only: no editor, no actions, no events, no live stream.
  const helm = ref.resource === "helmreleases";
  // Any API outside the catalog is a custom resource, read through its own CRD.
  const custom = catalogKind(ref) === null;
  const [view, setView] = useState<DetailView>("overview");
  const [revealed, setRevealed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [patching, setPatching] = useState(false);
  const [applied, setApplied] = useState<Applied | null>(null);
  const lane = useRef<QueryLane | null>(null);
  if (!lane.current) lane.current = new QueryLane("detail");
  const [snapshot, setSnapshot] = useState<ResourceDetailSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Said | null>(null);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const pending = useRef(false);
  // The stream of this one object (exact name, its namespace): a consumer only while the tab is
  // visible, so closing or leaving the tab releases it.
  const known = catalogKind(ref);
  const rule: RowRule = {
    group: ref.group,
    version: ref.version,
    resource: ref.resource,
    clusterScoped: ref.namespace === null,
    namespace: ref.namespace,
    exactName: ref.name,
  };
  const [liveRow, setLiveRow] = useState<ResourceRow | null | undefined>(undefined);
  // The object left the cluster (or another UID took its name): noticed by the stream or by a
  // reload. The tab keeps what it last saw.
  const [gone, setGone] = useState<Gone | null>(null);
  const lifecycleRef = useRef<Lifecycle>("present");
  const lastSeen = useRef<{ snapshot: ResourceDetailSnapshot; at: number } | null>(null);
  // Kept while the detail is loaded again, so that a failed reload does not drop the warning.
  const [readMarks, setReadMarks] = useState<readonly GitOpsMark[] | null>(null);
  const watched = useWatch(
    watchEnabled && active && !secret && !helm,
    [
      {
        request: {
          connectionId: ref.connectionId,
          ...(known ? { kind: known } : { custom: { group: ref.group, plural: ref.resource } }),
          namespace: ref.namespace,
          query: { exactName: ref.name, labelSelector: "" },
        },
        rule,
      },
    ],
    (_context, update) => {
      if (!update.data) return;
      const data = update.data;
      const before = lifecycleRef.current;
      const next = nextLifecycle(before, data, ref);
      lifecycleRef.current = next;
      // Only a change is news: the time of the notice is the first time, not the last update.
      if (next === "present") {
        if (before !== "present") setGone(null);
      } else if (next !== before) {
        setGone({ state: next, at: Date.now(), how: "watch" });
      }
      // Only the very object (same UID) updates this tab; a replacement or a removal keeps the
      // last values this tab knew instead of showing another object's.
      if (next !== "present") return;
      setLiveRow((previous) =>
        applyWatchData(previous ? [previous] : [], data).find((row) => row.uid === ref.uid),
      );
    },
    "detail:" + tab.id,
  );
  const liveStatus = watched[ref.connectionId];
  // Logs are offered for Pods and for the workloads that own Pods.
  const logsOffered =
    (ref.group === "" && ref.resource === "pods") ||
    (ref.group === "apps" &&
      ["deployments", "replicasets", "statefulsets", "daemonsets"].includes(ref.resource)) ||
    (ref.group === "batch" && ref.resource === "jobs");
  const [sources, setSources] = useState<DiscoveredSources | null>(null);
  const [sourcesLoading, setSourcesLoading] = useState(false);
  const [sourcesError, setSourcesError] = useState<Said | null>(null);
  const metricsOffered = ref.group === "" && (ref.resource === "pods" || ref.resource === "nodes");
  const problemsOffered =
    (ref.group === "" && (ref.resource === "pods" || ref.resource === "nodes")) ||
    (ref.group === "apps" &&
      ["deployments", "replicasets", "statefulsets", "daemonsets"].includes(ref.resource)) ||
    (ref.group === "batch" && ref.resource === "jobs");
  const [problems, setProblems] = useState<ProblemsSnapshot | null>(null);
  const [problemsLoading, setProblemsLoading] = useState(false);
  const [problemsError, setProblemsError] = useState<Said | null>(null);
  const [metrics, setMetrics] = useState<ResourceMetrics | null>(null);
  const [metricsLoading, setMetricsLoading] = useState(false);
  const [metricsError, setMetricsError] = useState<Said | null>(null);
  const [relations, setRelations] = useState<RelationsSnapshot | null>(null);
  const [relationsLoading, setRelationsLoading] = useState(false);
  const [relationsError, setRelationsError] = useState<Said | null>(null);
  useEffect(() => {
    return () => {
      if (pending.current) {
        lane.current!.cancel();
        pending.current = false;
      }
    };
  }, []);
  function conceal() {
    lane.current!.cancel();
    pending.current = false;
    setLoading(false);
    setRelationsLoading(false);
    setMetricsLoading(false);
    setProblemsLoading(false);
    setRelations(null);
    setSnapshot(null);
    setLoadedAt(null);
    lastSeen.current = null;
    setReadMarks(null);
    setRevealed(false);
    setEditing(false);
    setPatching(false);
    setApplied(null);
    setError(null);
  }
  useEffect(() => {
    if (!active && secret) conceal();
    if (!active && pending.current) {
      lane.current!.cancel();
      pending.current = false;
      setLoading(false);
      setRelationsLoading(false);
      setMetricsLoading(false);
      setProblemsLoading(false);
    }
  }, [active, secret]);

  async function load() {
    const ticket = lane.current!.start();
    pending.current = true;
    setLoading(true);
    setError(null);
    setSnapshot(null);
    setRevealed(false);
    setLoadedAt(null);
    try {
      const value = await invokeCommand("get_resource_detail", { reference: ref, ticket });
      if (!lane.current!.current(ticket)) return;
      const at = Date.now();
      setSnapshot(value);
      setLoadedAt(at);
      lastSeen.current = { snapshot: value, at };
      setReadMarks(value.gitops ?? []);
      // The cluster answered with this very object (its identity was checked): it is here.
      lifecycleRef.current = "present";
      setGone(null);
    } catch (failure) {
      if (!lane.current!.current(ticket)) return;
      const state = goneFromError(failure);
      if (state !== null) {
        // The object is not there: say so and put back what this tab had seen, never an error box.
        lifecycleRef.current = state;
        // Already known to be gone in the same way: keep the first time it was noticed.
        const now = Date.now();
        setGone((previous) =>
          previous?.state === state ? previous : { state, at: now, how: "reload" },
        );
        if (lastSeen.current) {
          setSnapshot(lastSeen.current.snapshot);
          setLoadedAt(lastSeen.current.at);
        }
        return;
      }
      // Native rejections are sanitized strings; JS/contract failures use a fixed fallback.
      setError(typeof failure === "string" ? failure : { key: "rd.failDetail" });
    } finally {
      if (lane.current!.current(ticket)) {
        pending.current = false;
        setLoading(false);
      }
    }
  }
  async function loadSources() {
    const ticket = lane.current!.start();
    pending.current = true;
    setSourcesLoading(true);
    setSourcesError(null);
    try {
      const value = await invokeCommand("logs_sources", { reference: ref, ticket });
      if (!lane.current!.current(ticket)) return;
      setSources(value);
    } catch (failure) {
      if (!lane.current!.current(ticket)) return;
      setSourcesError(typeof failure === "string" ? failure : { key: "rd.failSources" });
    } finally {
      if (lane.current!.current(ticket)) {
        pending.current = false;
        setSourcesLoading(false);
      }
    }
  }

  async function loadProblems() {
    const ticket = lane.current!.start();
    pending.current = true;
    setProblemsLoading(true);
    setProblemsError(null);
    setProblems(null);
    try {
      const value = await invokeCommand("get_problems", { reference: ref, ticket });
      if (!lane.current!.current(ticket)) return;
      setProblems(value);
    } catch (failure) {
      if (!lane.current!.current(ticket)) return;
      setProblemsError(typeof failure === "string" ? failure : { key: "rd.failProblems" });
    } finally {
      if (lane.current!.current(ticket)) {
        pending.current = false;
        setProblemsLoading(false);
      }
    }
  }

  async function loadMetrics() {
    const ticket = lane.current!.start();
    pending.current = true;
    setMetricsLoading(true);
    setMetricsError(null);
    setMetrics(null);
    try {
      const value = await invokeCommand("get_metrics", { reference: ref, ticket });
      if (!lane.current!.current(ticket)) return;
      setMetrics(value);
    } catch (failure) {
      if (!lane.current!.current(ticket)) return;
      setMetricsError(typeof failure === "string" ? failure : { key: "rd.failMetrics" });
    } finally {
      if (lane.current!.current(ticket)) {
        pending.current = false;
        setMetricsLoading(false);
      }
    }
  }

  async function loadRelations() {
    const ticket = lane.current!.start();
    pending.current = true;
    setRelationsLoading(true);
    setRelationsError(null);
    setRelations(null);
    try {
      const value = await invokeCommand("get_resource_relations", { reference: ref, ticket });
      if (!lane.current!.current(ticket)) return;
      setRelations(value);
    } catch (failure) {
      if (!lane.current!.current(ticket)) return;
      setRelationsError(typeof failure === "string" ? failure : { key: "rd.failRelations" });
    } finally {
      if (lane.current!.current(ticket)) {
        pending.current = false;
        setRelationsLoading(false);
      }
    }
  }
  const busy = loading || relationsLoading || sourcesLoading || metricsLoading || problemsLoading;
  const detailShown = snapshot !== null && (!secret || revealed);
  const labels =
    detailShown &&
    snapshot.metadata.labels !== null &&
    typeof snapshot.metadata.labels === "object" &&
    !Array.isArray(snapshot.metadata.labels)
      ? Object.entries(snapshot.metadata.labels as Record<string, unknown>)
      : [];
  const views: { id: DetailView; label: string; count?: number }[] = [
    { id: "overview", label: t("rd.tabOverview") },
    ...(logsOffered ? [{ id: "logs" as const, label: t("rd.tabLogs") }] : []),
    { id: "yaml", label: t("rd.tabYaml") },
    ...(helm
      ? []
      : [
          {
            id: "events" as const,
            label: t("rd.tabEvents"),
            ...(detailShown && !snapshot.eventsError ? { count: snapshot.events.length } : {}),
          },
          { id: "actions" as const, label: t("rd.tabActions") },
        ]),
  ];
  const shownView = views.some((entry) => entry.id === view) ? view : "overview";
  const viewId = (id: DetailView) => `${tab.id}-view-${id}`;
  const needDetails = <p className="muted">{secret ? t("rd.helpSecret") : t("rd.loadFirst")}</p>;
  const block = goneBlock(gone, ref.name);
  // What the detail read wins; before that, what the listing (or its stream) said about the row.
  const gitops: GitOpsState = {
    marks: readMarks ?? (liveRow ?? tab.row).managedBy ?? [],
    unread: readMarks === null && !liveRow && (tab.restored === true || tab.unlisted === true),
  };
  return (
    <ObjectGoneProvider connectionId={ref.connectionId} block={block}>
      <GitOpsProvider value={gitops}>
        <section
          className="main__panel resource-detail"
          role="tabpanel"
          id={`${tab.id}-panel`}
          aria-labelledby={tab.id}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              onClose();
            }
          }}
        >
          <header className="rd-header">
            <div className="rd-header__title">
              <h1>{helm ? (tab.row.name ?? ref.name) : ref.name}</h1>
              <p className="rd-header__meta">
                {ref.resource} · {ref.namespace ?? t("rd.clusterScope")} · {contextLabel}
              </p>
            </div>
            <div className="rd-header__actions">
              <button type="button" className="btn" disabled={busy} onClick={() => void load()}>
                {loading ? t("rd.loading") : secret ? t("rd.openSecret") : t("rd.loadDetails")}
              </button>
              <button type="button" className="btn" onClick={onClose}>
                {t("rd.close")} <kbd>Esc</kbd>
              </button>
            </div>
          </header>
          {tab.restored && snapshot === null && (
            <p role="status" className="muted">
              {t("rd.restored")}
            </p>
          )}
          <p className="muted rd-captured">
            {tab.restored ? t("rd.preserves") : t("rd.capturedAt", { time: time(tab.capturedAt) })}
            {watchEnabled ? t("rd.liveSuffix") : "."}
          </p>
          {gone && (
            <p
              role="alert"
              className="live-status live-status--stale rd-gone"
              data-object-gone={gone.state}
            >
              {t(GONE_TEXT[gone.state][gone.how], { uid: ref.uid, time: time(gone.at) })}
            </p>
          )}
          <GitOpsNotice />
          {loading && <p role="status">{t("rd.querying")}</p>}
          {error && <p role="alert">{say(error)}</p>}
          {secret && snapshot && (
            <div className="rd-secret">
              <p role="status">{t("rd.secretLoaded")}</p>
              {!revealed && (
                <button type="button" className="btn" onClick={() => setRevealed(true)}>
                  {t("rd.reveal")}
                </button>
              )}
              <button type="button" className="btn" onClick={conceal}>
                {t("rd.conceal")}
              </button>
            </div>
          )}
          <nav className="rd-tabs" aria-label={t("rd.tabsLabel")}>
            {views.map((entry) => (
              <button
                key={entry.id}
                type="button"
                aria-current={entry.id === shownView ? "true" : undefined}
                aria-controls={viewId(entry.id)}
                className="rd-tabs__tab"
                onClick={() => setView(entry.id)}
              >
                {entry.label}
                {entry.count !== undefined && (
                  <span
                    className="rd-tabs__count"
                    aria-label={t("rd.tabCount", { count: entry.count })}
                  >
                    {entry.count}
                  </span>
                )}
              </button>
            ))}
          </nav>

          <div className="rd-view" id={viewId("overview")} hidden={shownView !== "overview"}>
            <div className="rd-cards">
              <section className="rd-card rd-card--wide" aria-label={t("rd.cardSummary")}>
                <h2>{t("rd.cardSummary")}</h2>
                <dl>
                  <dt>{t("rd.context")}</dt>
                  <dd>{contextLabel}</dd>
                  <dt>ConnectionId</dt>
                  <dd>{ref.connectionId}</dd>
                  <dt>{t("rd.namespace")}</dt>
                  <dd>{ref.namespace ?? t("rd.clusterScope")}</dd>
                  <dt>{t("rd.gvr")}</dt>
                  <dd>
                    {ref.group || "core"} / {ref.version} / {ref.resource}
                  </dd>
                  <dt>{t("rd.name")}</dt>
                  <dd>{ref.name}</dd>
                  <dt>UID</dt>
                  <dd>{ref.uid}</dd>
                  {liveStatus && (
                    <>
                      <dt>{t("rd.live")}</dt>
                      <dd>
                        {tb(WATCH_LABELS[liveStatus.phase])}
                        {liveStatus.message ? " · " + tb(liveStatus.message) : ""}
                      </dd>
                    </>
                  )}
                  <dt>{t(stateLabel(ref.resource, custom))}</dt>
                  <dd>
                    {["statefulsets", "replicasets", "daemonsets"].includes(ref.resource)
                      ? tb((liveRow ?? tab.row).ready ?? "—")
                      : tb((liveRow ?? tab.row).status ?? "—")}
                  </dd>
                  <dt>{t(detailLabel(ref.resource, custom))}</dt>
                  <dd>{tb((liveRow ?? tab.row).detail ?? "—")}</dd>
                </dl>
                {secret && <p>{t("rd.helpSecret")}</p>}
                {custom && (
                  <p>
                    {t("rd.helpCustom", {
                      kind: `${ref.resource}.${ref.group}`,
                      version: ref.version,
                      scope:
                        ref.namespace === null ? t("rd.scopeCluster") : t("rd.scopeNamespaced"),
                    })}
                  </p>
                )}
                {HELP[ref.resource] && <p>{t(HELP[ref.resource])}</p>}
              </section>
              {detailShown && (
                <section className="rd-card" aria-label={t("rd.cardLabels")}>
                  <h2>{t("rd.cardLabels")}</h2>
                  {labels.length === 0 ? (
                    <p className="muted">{t("rd.noLabels")}</p>
                  ) : (
                    <ul className="rd-labels">
                      {labels.map(([key, value]) => (
                        <li key={key}>
                          <span className="rd-labels__key">{key}</span>
                          <span className="rd-labels__value">{text(value)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )}
              {helm && detailShown && (
                <section className="rd-card rd-card--wide" aria-label={t("rd.revisionsLabel")}>
                  <h2>{t("rd.revisions")}</h2>
                  {snapshot.revisionsError && (
                    <p role="alert">
                      {t("rd.revisionsError", { error: tb(snapshot.revisionsError) })}
                    </p>
                  )}
                  {snapshot.revisionsPartial && <p role="alert">{t("rd.revisionsPartial")}</p>}
                  {!snapshot.revisionsError && (snapshot.revisions ?? []).length === 0 && (
                    <p>{t("rd.revisionsNone")}</p>
                  )}
                  {(snapshot.revisions ?? []).length > 0 && (
                    <table aria-label={t("rd.revisionsLabel")}>
                      <thead>
                        <tr>
                          <th>{t("rd.colRevision")}</th>
                          <th>{t("rd.sStatus")}</th>
                          <th>{t("rd.colUpdated")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(snapshot.revisions ?? []).map((entry, index) => (
                          <tr key={`${entry.revision ?? "no-revision"}-${index}`}>
                            <td>
                              {entry.revision ?? "—"}
                              {index === 0 ? ` (${t("rd.revisionLatest")})` : ""}
                            </td>
                            <td>{entry.status ?? "—"}</td>
                            <td>{entry.updated ?? "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </section>
              )}
              {!secret && !helm && (
                <section className="rd-card rd-card--wide" aria-label={t("rd.relationsLabel")}>
                  <h2>{t("rd.relations")}</h2>
                  <p>{t("rd.relationsHelp")}</p>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() => void loadRelations()}
                  >
                    {relationsLoading ? t("rd.relationsLoading") : t("rd.loadRelations")}
                  </button>
                  {relationsLoading && <p role="status">{t("rd.queryingRelations")}</p>}
                  {relationsError && <p role="alert">{say(relationsError)}</p>}
                  {relations?.sections.map((relationSection) => (
                    <div
                      key={relationSection.id}
                      role="group"
                      aria-label={t(RELATION_TITLES[relationSection.id])}
                    >
                      <h3>{t(RELATION_TITLES[relationSection.id])}</h3>
                      {relationSection.error && (
                        <p role="alert">
                          {relationSection.denied ? t("rd.noAccess") : t("rd.unavailableColon")}{" "}
                          {tb(relationSection.error)}
                        </p>
                      )}
                      {relationSection.note && <p>{tb(relationSection.note)}</p>}
                      {relationSection.truncated && <p role="alert">{t("rd.partial")}</p>}
                      {!relationSection.error &&
                        relationSection.items.length === 0 &&
                        !relationSection.note && <p>{t("rd.noneDeclared")}</p>}
                      {relationSection.items.length > 0 && (
                        <table
                          aria-label={t("rd.relationsOf", {
                            title: t(RELATION_TITLES[relationSection.id]),
                          })}
                        >
                          <thead>
                            <tr>
                              <th>{t("rd.colType")}</th>
                              <th>{t("rd.name")}</th>
                              <th>{t("rd.namespace")}</th>
                              <th>{t("rd.colState")}</th>
                              <th>{t("rd.colSource")}</th>
                              <th>{t("rd.colAction")}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {relationSection.items.map((item: Relation, index) => (
                              <tr key={(item.uid ?? "sem-uid") + "-" + index}>
                                <td>{item.kind}</td>
                                <td>
                                  {item.name}
                                  {item.controller ? ` (${t("rd.controller")})` : ""}
                                </td>
                                <td>{item.namespace ?? t("rd.cluster")}</td>
                                <td>{t(RELATION_STATES[item.state])}</td>
                                <td>{tb(item.via)}</td>
                                <td>
                                  {item.reference && onOpenRelation && (
                                    <button
                                      type="button"
                                      className="btn btn--small btn--link"
                                      aria-label={t("rd.openRelation", {
                                        kind: item.kind,
                                        name: item.name,
                                      })}
                                      onClick={() => onOpenRelation(item.reference!)}
                                    >
                                      {t("rd.open")}
                                    </button>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>
                  ))}
                </section>
              )}
              {detailShown && (
                <section className="rd-card rd-card--wide">
                  <p className="muted">{t("rd.queriedAt", { time: time(loadedAt!) })}</p>
                  <h2>{t("rd.conditions")}</h2>
                  {snapshot.conditions.length === 0 ? (
                    <p>{t("rd.noConditions")}</p>
                  ) : (
                    <table aria-label={t("rd.conditionsLabel")}>
                      <thead>
                        <tr>
                          <th>{t("rd.colType")}</th>
                          <th>{t("rd.sStatus")}</th>
                          <th>{t("rd.colReason")}</th>
                          <th>{t("rd.colMessage")}</th>
                          <th>{t("rd.colTransition")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {snapshot.conditions.map((condition, index) => (
                          <tr key={index}>
                            {[
                              condition.type,
                              condition.status,
                              condition.reason,
                              condition.message,
                              condition.lastTransitionTime,
                            ].map((v, i) => (
                              <td key={i}>{text(v)}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </section>
              )}
              {detailShown && (
                <section className="rd-card rd-card--wide">
                  <h2>{t("rd.metadata")}</h2>
                  <pre aria-label={t("rd.metadataLabel")}>
                    {JSON.stringify(snapshot.metadata, null, 2)}
                  </pre>
                </section>
              )}
            </div>
            {problemsOffered && (
              <ProblemsPanel
                problems={problems}
                loading={problemsLoading}
                error={said(problemsError)}
                onLoad={() => void loadProblems()}
              />
            )}
            {metricsOffered && (
              <MetricsPanel
                node={ref.resource === "nodes"}
                metrics={metrics}
                loading={metricsLoading}
                error={said(metricsError)}
                onLoad={() => void loadMetrics()}
              />
            )}
          </div>

          {logsOffered && (
            <div className="rd-view" id={viewId("logs")} hidden={shownView !== "logs"}>
              <LogPanel
                reference={ref}
                contextLabel={contextLabel}
                discovered={sources}
                loading={sourcesLoading}
                error={said(sourcesError)}
                onLoadSources={() => void loadSources()}
              />
            </div>
          )}

          <div className="rd-view" id={viewId("yaml")} hidden={shownView !== "yaml"}>
            {applied && (
              <p role="status">
                {t(
                  applied.patch
                    ? applied.version
                      ? "rd.patchedVersion"
                      : "rd.patched"
                    : applied.version
                      ? "rd.appliedVersion"
                      : "rd.applied",
                  {
                    time: time(applied.at),
                    version: applied.version ?? "",
                  },
                )}
              </p>
            )}
            {!detailShown && needDetails}
            {detailShown && (
              <>
                <h2>YAML</h2>
                {helm && <p>{t("rd.helmReadOnly")}</p>}
                {editing ? (
                  <ResourceEditor
                    reference={ref}
                    original={snapshot.yaml}
                    secret={secret}
                    contextLabel={contextLabel}
                    onClose={() => setEditing(false)}
                    onApplied={(outcome) => {
                      setEditing(false);
                      setApplied({
                        patch: false,
                        at: Date.now(),
                        version: outcome.resourceVersion || null,
                      });
                      void load();
                    }}
                    onReload={() => {
                      setEditing(false);
                      void load();
                    }}
                  />
                ) : patching ? (
                  <PatchEditor
                    reference={ref}
                    original={snapshot.yaml}
                    secret={secret}
                    contextLabel={contextLabel}
                    onClose={() => setPatching(false)}
                    onApplied={(outcome) => {
                      setPatching(false);
                      setApplied({
                        patch: true,
                        at: Date.now(),
                        version: outcome.resourceVersion || null,
                      });
                      void load();
                    }}
                    onReload={() => {
                      setPatching(false);
                      void load();
                    }}
                  />
                ) : (
                  <>
                    {!helm && (
                      <div className="editor__actions">
                        {gone && <WriteBlockNote block={block} id={`${tab.id}-gone-yaml`} />}
                        <WriteButton
                          type="button"
                          className="btn"
                          block={block}
                          noteId={`${tab.id}-gone-yaml`}
                          onClick={() => setEditing(true)}
                        >
                          {t("rd.editYaml")}
                        </WriteButton>
                        <WriteButton
                          type="button"
                          className="btn"
                          block={block}
                          noteId={`${tab.id}-gone-yaml`}
                          onClick={() => setPatching(true)}
                        >
                          {t("rd.patch")}
                        </WriteButton>
                      </div>
                    )}
                    <pre aria-label={t("rd.yamlLabel")}>{snapshot.yaml}</pre>
                  </>
                )}
              </>
            )}
          </div>

          {!helm && (
            <div className="rd-view" id={viewId("events")} hidden={shownView !== "events"}>
              {!detailShown && needDetails}
              {detailShown && (
                <>
                  <h2>{t("rd.events")}</h2>
                  {snapshot.eventsError && (
                    <p role="alert">
                      {t("rd.eventsUnavailable", { error: tb(snapshot.eventsError) })}
                    </p>
                  )}
                  {snapshot.eventsPartial && <p role="alert">{t("rd.eventsPartial")}</p>}
                  {!snapshot.eventsError &&
                    (snapshot.events.length === 0 ? (
                      <p>{t("rd.noEvents")}</p>
                    ) : (
                      <table aria-label={t("rd.eventsLabel")}>
                        <thead>
                          <tr>
                            <th>{t("rd.colType")}</th>
                            <th>{t("rd.colReason")}</th>
                            <th>{t("rd.colMessage")}</th>
                            <th>{t("rd.colCount")}</th>
                            <th>{t("rd.colLast")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {snapshot.events.map((event, index) => (
                            <tr key={index}>
                              {[
                                event.type,
                                event.reason,
                                event.message,
                                event.count,
                                event.lastTimestamp ?? event.eventTime,
                              ].map((v, i) => (
                                <td key={i}>{text(v)}</td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    ))}
                </>
              )}
            </div>
          )}

          {!helm && (
            <div className="rd-view" id={viewId("actions")} hidden={shownView !== "actions"}>
              {!secret && (
                <WorkloadPanel
                  reference={ref}
                  contextLabel={contextLabel}
                  onReload={() => void load()}
                />
              )}
              {snapshot?.containers && snapshot.containers.length > 0 && (
                <ContainerTerminal
                  reference={ref}
                  containers={snapshot.containers}
                  contextLabel={contextLabel}
                />
              )}
              {!secret && controllerReference(ref) && (
                <TargetTerminal reference={ref} contextLabel={contextLabel} />
              )}
              {snapshot && !secret && forwardableReference(ref) !== null && (
                <PortForwardPanel reference={ref} contextLabel={contextLabel} />
              )}
              <DeletePanel
                reference={ref}
                contextLabel={contextLabel}
                onReload={() => void load()}
              />
            </div>
          )}
        </section>
      </GitOpsProvider>
    </ObjectGoneProvider>
  );
}
