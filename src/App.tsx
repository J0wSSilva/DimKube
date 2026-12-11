import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invokeCommand } from "./lib/ipc";
import { useWatch } from "./lib/use-watch";
import { trustLines } from "./lib/trust";
import { catalogRule, customRule } from "./lib/resource-contract";
import { applyWatchData, WATCH_LABELS } from "./lib/watch-contract";
import { ScopeClock, scopeKey } from "./lib/scope-cache";
import { afterOperation, refreshStreams } from "./lib/live-refresh";
import { QueryLane } from "./lib/query-control";
import { ContextErrorNotice } from "./components/ContextErrorNotice";
import { BatchDelete } from "./components/BatchDelete";
import { Icon } from "./components/Icon";
import { Mascot } from "./components/Mascot";
import { TerminalPanel, type TerminalLaunch } from "./components/TerminalPanel";
import { ResourceTable } from "./components/ResourceTable";
import { ContextRail } from "./components/ContextRail";
import { Sidebar } from "./components/Sidebar";
import { StatusBar } from "./components/StatusBar";
import { TabBar } from "./components/TabBar";
import { SplitControls, SplitDivider } from "./components/SplitView";
import {
  LIST_TAB,
  SPLIT_DEFAULT,
  defaultSide,
  nextSide,
  paneOrder,
  validSide,
} from "./lib/split-view";
import { KubectlPanel } from "./components/KubectlPanel";
import { PortForwardsTab } from "./components/PortForwardsTab";
import { HealthTab } from "./components/HealthTab";
import { SavedForwardsContext } from "./lib/saved-forwards-context";
import { CreateResource } from "./components/CreateResource";
import { ResourceDetail, type DetailTab } from "./components/ResourceDetail";
import { VersionBanner } from "./components/VersionBanner";
import {
  RESOURCES,
  collectRows,
  appendPage,
  countLabel,
  crdTarget,
  customTargetFromKey,
  customViewKey,
  filterRowsChecked,
  ignoresNamespace,
  isClusterScoped,
  namespaceOptions,
  resourceLabel,
  resourceRowKey,
  type TableRow,
  summarizeContexts,
  type ResultsByContext,
} from "./lib/resources";
import type {
  AppConfig,
  ClusterVersion,
  ConnectionInfo,
  ContextResult,
  CustomTarget,
  ProtectionMode,
  ResourceKind,
  ServerQuery,
  ViewKey,
} from "./types";
import { marksById } from "./lib/connection-marks";
import { contextStatuses, listTabColor, type VersionKnown } from "./lib/context-shell";
import { aliasKey, connectionLabels, initialSelection, trustedSelection } from "./lib/connections";
import { cleanAlias } from "./lib/preferences-contract";
import { labelKeysOf, tableColumns } from "./lib/columns";
import { MAX_FILTER_LENGTH, parseListFilter } from "./lib/list-filter";
import { usePreferences, type PreferencesApi } from "./lib/use-preferences";
import { useProtection } from "./lib/use-protection";
import { WriteGuardProvider } from "./lib/write-guard-context";
import { htmlLang } from "./lib/i18n";
import { I18nProvider, useI18n } from "./lib/i18n-context";
import { ShortcutsContext, useShortcuts } from "./lib/shortcuts-context";
import { SEQUENCE_PREFIX_ACTION, actionFor, resolveShortcuts } from "./lib/shortcuts";
import { buildCommands, type Command } from "./lib/command-catalog";
import {
  SEQUENCE_WINDOW_MS,
  beginSequence,
  sequenceKeyOf,
  stepSequence,
  type SequenceState,
} from "./lib/key-sequences";
import { CommandPalette } from "./components/CommandPalette";
import { SequenceHint } from "./components/SequenceHint";
import { ShortcutsHelp } from "./components/ShortcutsHelp";
import { useTheme } from "./lib/theme";
import { DensityContext, useApplyDensity } from "./lib/density-context";
import { ColumnMenu } from "./components/ColumnMenu";
import { Modal } from "./components/Modal";
import { PreferencesTab } from "./components/PreferencesTab";
import { useSession } from "./lib/use-session";
import { planRestore, snapshotSession } from "./lib/session-contract";
import { DiagnosticsTab, type DiagnosticsRequest } from "./components/DiagnosticsTab";
import { displayPath } from "./lib/display-path";
import "./styles/layout.css";

const KINDS: ResourceKind[] = RESOURCES.map((resource) => resource.id);

type ResultsByKind = Partial<Record<ViewKey, ResultsByContext>>;
type VersionState = { status: "ok"; version: ClusterVersion } | { status: "error" };

const EMPTY_RESULTS: ResultsByKind = {};
const NO_COLUMNS: string[] = [];
const NO_RESULTS: ResultsByContext = {};
const NO_WAITING: string[] = [];
const CANCELLED_MESSAGE = "Consulta cancelada. Atualize (F5) para consultar de novo.";

const DEBOUNCE_MS = 250;
const KUBECTL_TAB = "kubectl-tab";
const PORT_FORWARDS_TAB = "port-forwards-tab";
const TERMINAL_TAB = "terminal-tab";
const CREATE_TAB = "create-tab";
const DIAGNOSTICS_TAB = "diagnostics-tab";
const HEALTH_TAB = "health-tab";
/** Where focus goes when a modal closes and what had it is gone: the tab in front. */
const FALLBACK_FOCUS = '[role="tab"][aria-selected="true"]';
const NO_COMMANDS: Command[] = [];

/**
 * Owns what the whole screen depends on: the preferences, and from them the language, the theme
 * and the shortcuts. Everything else lives in `AppBody`.
 */
function App() {
  const prefs = usePreferences();
  const { language, theme, density, shortcuts } = prefs.preferences;
  useTheme(theme);
  useApplyDensity(density);
  useEffect(() => {
    document.documentElement.lang = htmlLang(language);
  }, [language]);
  const resolved = useMemo(() => resolveShortcuts(shortcuts), [shortcuts]);
  return (
    <I18nProvider language={language}>
      <ShortcutsContext.Provider value={resolved}>
        <DensityContext.Provider value={density}>
          <AppBody prefs={prefs} />
        </DensityContext.Provider>
      </ShortcutsContext.Provider>
    </I18nProvider>
  );
}

function AppBody({ prefs }: { prefs: PreferencesApi }) {
  const { t, tb, language } = useI18n();
  const { combos } = useShortcuts();
  const [now, setNow] = useState(() => Date.now());
  const [pingReply, setPingReply] = useState("");

  const [connections, setConnections] = useState<ConnectionInfo[]>([]);
  const allContexts = useMemo(() => connections.map((row) => row.id), [connections]);
  const aliases = prefs.preferences.aliases;
  const aliasError =
    prefs.saveError !== null || prefs.view.problem?.kind === "save-failed"
      ? t("sidebar.aliasSaveError")
      : "";
  const contextLabels = useMemo(
    () => connectionLabels(connections, aliases),
    [connections, aliases],
  );
  // The saved port-forwards and what saving and finding them needs.
  const { addSavedForward, removeSavedForward } = prefs;
  const savedForwards = useMemo(
    () => ({
      saved: prefs.preferences.forwards,
      contexts: connections,
      keyOf: (connectionId: string) => {
        const row = connections.find((candidate) => candidate.id === connectionId);
        return row ? aliasKey(row) : null;
      },
      save: addSavedForward,
      remove: removeSavedForward,
    }),
    [prefs.preferences.forwards, connections, addSavedForward, removeSavedForward],
  );
  const contextMarks = useMemo(
    () => marksById(connections, prefs.preferences.connections),
    [connections, prefs.preferences.connections],
  );
  // The backend is the one that blocks a change in a protected context; this shows what it says.
  const guard = useProtection(
    useMemo(
      () => JSON.stringify([connections.map((row) => row.id), prefs.preferences.protection]),
      [connections, prefs.preferences.protection],
    ),
  );
  const [protectionError, setProtectionError] = useState("");
  const changeProtection = async (row: ConnectionInfo, mode: ProtectionMode | null) => {
    const saved = await prefs.setConnectionProtection(aliasKey(row), mode);
    setProtectionError(saved ? "" : t("protect.saveError"));
    await guard.refresh();
  };
  const [connectionsBusy, setConnectionsBusy] = useState(false);
  const connectionOperation = useRef(false);
  const catalogEpoch = useRef(0);
  const [kubeconfigError, setKubeconfigError] = useState("");
  const [contextsReady, setContextsReady] = useState(false);
  // The memory of the screen between runs: read once with the connections, written after every change.
  const session = useSession();
  // Set once the saved session was put back; nothing is written before, or it would erase what it reads.
  const [sessionReady, setSessionReady] = useState(false);
  // How many things of the saved session could not come back (shown until dismissed).
  const [restoredSkipped, setRestoredSkipped] = useState(0);

  // The selections that drive every query.
  const [selectedContexts, setSelectedContexts] = useState<string[]>([]);
  const queryContexts = useMemo(
    () => trustedSelection(connections, selectedContexts),
    [connections, selectedContexts],
  );
  const untrusted = connections.filter(
    (row) => selectedContexts.includes(row.id) && !row.trusted && !row.error,
  );
  const [namespace, setNamespace] = useState<string | null>(null);
  const [kind, setKind] = useState<ResourceKind>("pods");
  // Instances of a custom resource type opened from its CRD; they replace the kind's table.
  const [custom, setCustom] = useState<CustomTarget | null>(null);
  const view: ViewKey = custom ? customViewKey(custom) : kind;
  const [search, setSearch] = useState("");
  // Label columns by table: in memory only, like the sort of a table.
  const [labelColumns, setLabelColumns] = useState<Record<string, string[]>>({});
  const [serverDraft, setServerDraft] = useState<ServerQuery>({ exactName: "", labelSelector: "" });
  const [serverQuery, setServerQuery] = useState<ServerQuery>(serverDraft);
  const [pageErrors, setPageErrors] = useState<Record<string, string>>({});
  const [namespaceCatalog, setNamespaceCatalog] = useState<ResultsByContext>({});
  const [statusFilter, setStatusFilter] = useState("");
  const [contextFilter, setContextFilter] = useState("");
  const [detailTabs, setDetailTabs] = useState<DetailTab[]>([]);
  const [activeTab, setActiveTab] = useState("namespace-tab");
  const [kubectlOpen, setKubectlOpen] = useState(false);
  const [portForwardsOpen, setPortForwardsOpen] = useState(false);
  const [healthOpen, setHealthOpen] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [terminalLaunch, setTerminalLaunch] = useState<TerminalLaunch | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  // The command palette, the keyboard help and "G then a key": screen state only.
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [sequence, setSequence] = useState<SequenceState>(null);
  const [paletteNote, setPaletteNote] = useState("");
  /** A dialog is over the page: what is behind it is inert and no shortcut acts on it. */
  const overlayOpen = preferencesOpen || paletteOpen || helpOpen;
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [diagnosticsRequest, setDiagnosticsRequest] = useState<DiagnosticsRequest | null>(null);
  const diagnosticsSeq = useRef(0);
  const nextTab = useRef(0);
  // The split view: the tab shown next to the selected one, and the share of the left pane.
  // Screen state only; the saved session does not carry it.
  const [sideRaw, setSideRaw] = useState<string | null>(null);
  const [splitRatio, setSplitRatio] = useState(SPLIT_DEFAULT);
  const [splitNote, setSplitNote] = useState("");
  const bodyRef = useRef<HTMLDivElement>(null);
  // The panes in the order they sit on screen (the order of the panels below).
  const panelIds = [
    LIST_TAB,
    ...(healthOpen ? [HEALTH_TAB] : []),
    ...(kubectlOpen ? [KUBECTL_TAB] : []),
    ...(createOpen ? [CREATE_TAB] : []),
    ...(diagnosticsOpen ? [DIAGNOSTICS_TAB] : []),
    ...(portForwardsOpen ? [PORT_FORWARDS_TAB] : []),
    ...(terminalOpen ? [TERMINAL_TAB] : []),
    ...detailTabs.map((tab) => tab.id),
  ];
  const side = validSide(sideRaw, activeTab, panelIds);
  const panes = paneOrder(activeTab, side, panelIds);
  // What is on screen: the selected tab and, in a split, the side one. Streams follow this.
  const shown = (id: string) => id === activeTab || id === side;
  const listVisible = shown(LIST_TAB);
  // The side tab follows the selected one: selecting the side tab swaps the two, and a side tab
  // that is gone ends the split. Settled while rendering (not in an effect), so the stream of a
  // tab that stays on screen is never released and opened again in between.
  const [seenActive, setSeenActive] = useState(activeTab);
  if (seenActive !== activeTab) setSeenActive(activeTab);
  const settledSide =
    seenActive !== activeTab
      ? nextSide(sideRaw, seenActive, activeTab, panelIds)
      : sideRaw !== null && !panelIds.includes(sideRaw)
        ? null
        : sideRaw;
  if (settledSide !== sideRaw) setSideRaw(settledSide);
  /** Layout of a pane that is on screen in a split: its weight of the width and its side. */
  const paneProps = (id: string) =>
    panes === null || !shown(id)
      ? {}
      : {
          "data-pane": id === panes[0] ? "left" : "right",
          style: { flex: `${id === panes[0] ? splitRatio : 100 - splitRatio} 1 0%` },
        };
  /** The divider sits right after the left pane, so the reading order is the one on screen. */
  const dividerAfter = (id: string) =>
    panes !== null && panes[0] === id ? (
      <SplitDivider
        ratio={splitRatio}
        onChange={setSplitRatio}
        containerRef={bodyRef}
        controls={id === LIST_TAB ? "namespace-tab-panel" : `${id}-panel`}
      />
    ) : null;
  const focusTarget = useRef<{ tab: string; row?: string } | null>(null);
  // Set when a shortcut asks for the search field while another tab is open.
  const pendingSearchFocus = useRef(false);
  useEffect(() => {
    if (activeTab === "namespace-tab" && pendingSearchFocus.current) {
      pendingSearchFocus.current = false;
      document.querySelector<HTMLElement>(".toolbar__search")?.focus();
    }
  }, [activeTab]);

  useEffect(() => {
    const target = focusTarget.current;
    if (!target) return;
    focusTarget.current = null;
    const row =
      target.row &&
      Array.from(document.querySelectorAll<HTMLElement>("[data-resource-key]")).find(
        (element) =>
          element.dataset.resourceKey === target.row && element.getClientRects().length > 0,
      );
    (row || document.getElementById(target.tab))?.focus();
  }, [activeTab, sideRaw, detailTabs]);

  function openDetail(row: TableRow, unlisted?: boolean) {
    const key = resourceRowKey(row);
    if (!key) return;
    const existing = detailTabs.find((tab) => tab.key === key);
    const id = existing?.id ?? `detail-tab-${++nextTab.current}`;
    if (!existing)
      setDetailTabs((previous) => [
        ...previous,
        { id, key, row, capturedAt: fetchedAt ?? Date.now(), unlisted },
      ]);
    focusTarget.current = { tab: id };
    // With a split open and the list selected, the object opens next to the list (master and
    // detail), in the side pane; anywhere else it opens in the selected pane, as always.
    if (side !== null && activeTab === LIST_TAB) setSideRaw(id);
    else setActiveTab(id);
  }

  // Opens the instances of the type a CRD row defines. The backend validates the target
  // against the CRD itself; the name only tells it which CRD to read.
  function openInstances(row: TableRow) {
    const target = crdTarget(row);
    if (!target) return;
    invalidate();
    setWaiting(NO_WAITING);
    setPageErrors({});
    setSearch("");
    setStatusFilter("");
    setContextFilter("");
    setCustom(target);
    setActiveTab("namespace-tab");
  }

  function openKubectl() {
    setKubectlOpen(true);
    focusTarget.current = { tab: KUBECTL_TAB };
    setActiveTab(KUBECTL_TAB);
  }

  function openHealth() {
    setHealthOpen(true);
    focusTarget.current = { tab: HEALTH_TAB };
    setActiveTab(HEALTH_TAB);
  }

  function closeHealth() {
    setHealthOpen(false);
    if (activeTab === HEALTH_TAB) {
      focusTarget.current = { tab: "namespace-tab" };
      setActiveTab("namespace-tab");
    }
  }

  function openPortForwards() {
    setPortForwardsOpen(true);
    focusTarget.current = { tab: PORT_FORWARDS_TAB };
    setActiveTab(PORT_FORWARDS_TAB);
  }

  function closePortForwards() {
    setPortForwardsOpen(false);
    if (activeTab === PORT_FORWARDS_TAB) {
      focusTarget.current = { tab: "namespace-tab" };
      setActiveTab("namespace-tab");
    }
  }

  function openCreate() {
    setCreateOpen(true);
    focusTarget.current = { tab: CREATE_TAB };
    setActiveTab(CREATE_TAB);
  }

  function closeCreate() {
    setCreateOpen(false);
    if (activeTab === CREATE_TAB) {
      focusTarget.current = { tab: "namespace-tab" };
      setActiveTab("namespace-tab");
    }
  }

  // Preferences are a modal dialog over the screen, not a tab: nothing of it is in the session.
  function openPreferences() {
    setPreferencesOpen(true);
  }

  function closePreferences() {
    setPreferencesOpen(false);
  }

  /** Opens the diagnostics; with a connection (from a failure notice) it also runs for it. */
  function openDiagnostics(connectionId?: string) {
    if (connectionId) {
      diagnosticsSeq.current += 1;
      setDiagnosticsRequest({ connectionId, seq: diagnosticsSeq.current });
    }
    setDiagnosticsOpen(true);
    focusTarget.current = { tab: DIAGNOSTICS_TAB };
    setActiveTab(DIAGNOSTICS_TAB);
  }

  function closeDiagnostics() {
    setDiagnosticsOpen(false);
    if (activeTab === DIAGNOSTICS_TAB) {
      focusTarget.current = { tab: "namespace-tab" };
      setActiveTab("namespace-tab");
    }
  }

  function openTerminal() {
    setTerminalOpen(true);
    focusTarget.current = { tab: TERMINAL_TAB };
    setActiveTab(TERMINAL_TAB);
  }

  function openContextTerminal(row: ConnectionInfo, namespace: string | null) {
    setTerminalLaunch((previous) => ({
      n: (previous?.n ?? 0) + 1,
      connectionId: row.id,
      namespace,
      name: contextLabels[row.id] ?? row.name,
    }));
    openTerminal();
  }

  function closeTerminal() {
    setTerminalOpen(false);
    if (activeTab === TERMINAL_TAB) {
      focusTarget.current = { tab: "namespace-tab" };
      setActiveTab("namespace-tab");
    }
  }

  function closeKubectl() {
    setKubectlOpen(false);
    if (activeTab === KUBECTL_TAB) {
      focusTarget.current = { tab: "namespace-tab" };
      setActiveTab("namespace-tab");
    }
  }

  function closeDetail(id: string) {
    const index = detailTabs.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    const remaining = detailTabs.filter((tab) => tab.id !== id);
    if (id === activeTab) {
      const next = remaining[Math.min(index, remaining.length - 1)]?.id ?? "namespace-tab";
      focusTarget.current = {
        tab: next,
        row: next === "namespace-tab" ? detailTabs[index].key : undefined,
      };
      setActiveTab(next);
    } else {
      // Closing a background tab must not leave focus on a removed close button.
      focusTarget.current = { tab: activeTab };
    }
    setDetailTabs(remaining);
  }

  // Everything below is indexed by context, so one failing context stays isolated.
  const [results, setResults] = useState<ResultsByKind>(EMPTY_RESULTS);
  const [versions, setVersions] = useState<Record<string, VersionState>>({});
  // The contexts whose answer to the running table query has not arrived yet. Each context
  // leaves the list when its own answer is applied, so "loading" ends with the last one.
  const [waiting, setWaiting] = useState<string[]>(NO_WAITING);
  const loading = waiting.length > 0;
  const [watchEnabled, setWatchEnabled] = useState(false);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const [config, setConfig] = useState<AppConfig | null>(null);

  // Only the newest query may write results; older ones are dropped on arrival.
  const generation = useRef(0);
  // Orders list answers and live data of one scope; invalidated per connection.
  const [clock] = useState(() => new ScopeClock());
  const liveStatuses = useRef<Record<string, { phase: string } | undefined>>({});
  const [watchEpoch, setWatchEpoch] = useState(0);
  const [lanes] = useState(() => ({
    foreground: new QueryLane("foreground"),
    catalog: new QueryLane("catalog"),
  }));
  const invalidate = useCallback(
    (catalog = false) => {
      generation.current++;
      lanes.foreground.cancel();
      if (catalog) {
        catalogEpoch.current++;
        lanes.catalog.cancel();
        namespaceFetches.current.clear();
      }
    },
    [lanes],
  );
  useEffect(() => () => invalidate(true), [invalidate]);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // The opening calls run once. StrictMode runs effects twice in development;
  // the ref survives that, so each call (and any exec credential plugin it
  // triggers) happens a single time.
  const openedRef = useRef(false);
  useEffect(() => {
    if (openedRef.current) return;
    openedRef.current = true;
    void (async () => {
      try {
        const [result, saved] = await Promise.all([
          invokeCommand("list_connections"),
          session.load(),
        ]);
        setConnections(result);
        // Putting the screen back asks nothing of any cluster: it only sets what the user had chosen.
        const plan = planRestore(saved, result);
        setSelectedContexts(
          plan && plan.selected.length > 0 ? plan.selected : initialSelection(result),
        );
        if (plan) {
          setNamespace(plan.namespace);
          setKind(plan.kind);
          setCustom(plan.custom);
          const restored = plan.tabs.map(({ row }) => ({
            id: `detail-tab-${++nextTab.current}`,
            key: resourceRowKey(row)!,
            row,
            capturedAt: Date.now(),
            restored: true,
          }));
          setDetailTabs(restored);
          setPortForwardsOpen(plan.tools.includes("port-forwards"));
          // A session written before Preferences became a modal may still name it: it is ignored.
          if (plan.active.kind === "tool" && plan.active.name === "port-forwards") {
            setActiveTab(PORT_FORWARDS_TAB);
          } else if (plan.active.kind === "detail") {
            setActiveTab(restored[plan.active.index].id);
          }
          setRestoredSkipped(plan.skipped);
        }
        setSessionReady(true);
      } catch (err) {
        setKubeconfigError(String(err));
      } finally {
        setContextsReady(true);
      }
    })();
    void (async () => {
      try {
        setConfig(await invokeCommand("get_app_config"));
      } catch {
        setConfig(null);
      }
    })();
  }, []);

  function changeAlias(row: ConnectionInfo, value: string) {
    void prefs.setAlias(aliasKey(row), cleanAlias(value));
  }

  async function updateSources(reload = false, renew = false) {
    if (connectionOperation.current) return;
    connectionOperation.current = true;
    setConnectionsBusy(true);
    // Invalidate foreground AND background work before opening the file picker.
    invalidate(true);
    void afterOperation(clock, allContexts);
    setResults(EMPTY_RESULTS);
    setPageErrors({});
    setNamespaceCatalog({});
    setVersions({});
    setFetchedAt(null);
    setWaiting(NO_WAITING);
    if (reload) {
      setConnections((previous) => previous.map((row) => ({ ...row, trusted: false })));
      setNamespace(null);
    }
    try {
      const reloaded = reload ? await invokeCommand("reload_connections") : null;
      const result = reloaded
        ? reloaded.connections
        : renew
          ? await invokeCommand("renew_authentication", { ids: queryContexts })
          : await invokeCommand("import_kubeconfig");
      if (result !== null) {
        const newIds = result.filter((row) => !allContexts.includes(row.id)).map((row) => row.id);
        setConnections(result);
        setSelectedContexts((previous) =>
          !reload && !renew && newIds.length
            ? newIds
            : previous.filter((id) => result.some((row) => row.id === id)),
        );
        setKubeconfigError(reloaded?.errors.join(" ") ?? "");
      }
    } catch (error) {
      setKubeconfigError(String(error));
      if (reload) {
        setConnections((previous) =>
          previous.map((row) => ({
            ...row,
            trusted: false,
            error: "Reload incompleto. Recarregue a fonte antes de confiar.",
          })),
        );
      }
    } finally {
      connectionOperation.current = false;
      setConnectionsBusy(false);
      // Streams of replaced connections ended: a new connection starts its own.
      setWatchEpoch((value) => value + 1);
    }
  }

  async function trustSelected() {
    if (connectionOperation.current || untrusted.length === 0) return;
    connectionOperation.current = true;
    setConnectionsBusy(true);
    try {
      setConnections(
        await invokeCommand("trust_connections", {
          ids: untrusted.map((row) => row.id),
        }),
      );
      setKubeconfigError("");
    } catch (error) {
      setKubeconfigError(String(error));
    } finally {
      connectionOperation.current = false;
      setConnectionsBusy(false);
    }
  }

  // The namespace catalog has its own cancellation lane, independent of the table.
  const query = useCallback(
    async (
      kinds: ViewKey[],
      contexts: string[],
      withVersions: boolean,
      quiet = false,
      cursors?: Record<string, string>,
    ) => {
      if (connectionOperation.current) return;
      const lane = quiet ? lanes.catalog : lanes.foreground;
      const ticket = lane.start();
      const epoch = catalogEpoch.current;
      const id = quiet ? generation.current : ++generation.current;
      const stamp = clock.begin();
      if (contexts.length === 0) {
        if (!quiet) setWaiting(NO_WAITING);
        return;
      }
      if (!quiet) {
        paging.current = cursors !== undefined;
        setWaiting(contexts);
        setPageErrors({});
      }

      // One request per context and kind, all under the same ticket: each answer is applied
      // when it arrives, so a slow cluster never holds back the others, and a newer ticket
      // (or `cancel_queries`) ends every request still open at once.
      const current = () =>
        lane.current(ticket) &&
        epoch === catalogEpoch.current &&
        (quiet || id === generation.current);
      const remaining: Record<string, number> = Object.fromEntries(
        contexts.map((context) => [context, kinds.length]),
      );
      const fallback = (context: string, reason: string): ContextResult => ({
        context,
        ok: false,
        rows: [],
        error: reason,
        partial: false,
        denied: false,
        continuation: null,
      });

      function arrived(
        k: ViewKey,
        context: string,
        outcome: PromiseSettledResult<ContextResult[]>,
      ) {
        if (!current()) return;
        const found =
          outcome.status === "fulfilled"
            ? outcome.value.find((result) => result.context === context)
            : undefined;
        if (quiet) {
          if (found)
            setNamespaceCatalog((previous) =>
              lane.current(ticket) && epoch === catalogEpoch.current
                ? { ...previous, [context]: found }
                : previous,
            );
          return;
        }
        const result =
          found ??
          fallback(
            context,
            outcome.status === "rejected" ? String(outcome.reason) : "Sem resposta do contexto.",
          );
        if (cursors && !result.ok) {
          const reason = result.error ?? "Falha ao carregar página.";
          setPageErrors((previous) => ({ ...previous, [context]: reason }));
        }
        setResults((previous) => {
          if (!current()) return previous;
          // An answer requested before newer data of the scope was applied is older than
          // it: it never overwrites what a newer list or a healthy stream delivered.
          if (
            !clock.acceptList(
              context,
              scopeKey(context, k, isClusterScoped(k) ? null : namespace, serverQuery),
              stamp,
              k === kindRef.current && liveStatuses.current[context]?.phase === "live",
            )
          )
            return previous;
          return {
            ...previous,
            [k]: {
              ...previous[k],
              [context]: cursors ? appendPage(previous[k]?.[context], result) : result,
            },
          };
        });
        setFetchedAt(Date.now());
        remaining[context]--;
        if (remaining[context] === 0)
          setWaiting((previous) => {
            if (!current()) return previous;
            const rest = previous.filter((name) => name !== context);
            return rest.length === 0 ? NO_WAITING : rest;
          });
      }

      const listings = kinds.flatMap((k) =>
        contexts.map(async (context) => {
          const target = customTargetFromKey(k);
          const scoped = quiet
            ? {}
            : {
                query: serverQuery,
                ...(cursors && cursors[context] !== undefined
                  ? { cursors: { [context]: cursors[context] } }
                  : {}),
              };
          const settled = await (
            target
              ? invokeCommand("list_custom_resources", {
                  ticket,
                  request: { target, contexts: [context], namespace, ...scoped },
                })
              : invokeCommand("list_resources", {
                  ticket,
                  request: {
                    kind: k as ResourceKind,
                    contexts: [context],
                    namespace: isClusterScoped(k) ? null : namespace,
                    ...scoped,
                  },
                })
          ).then(
            (value): PromiseSettledResult<ContextResult[]> => ({ status: "fulfilled", value }),
            (reason): PromiseSettledResult<ContextResult[]> => ({ status: "rejected", reason }),
          );
          arrived(k, context, settled);
        }),
      );
      const checks = withVersions
        ? contexts.map(async (context) => {
            const settled = await invokeCommand("get_cluster_version", { context, ticket }).then(
              (version): VersionState => ({ status: "ok", version }),
              (): VersionState => ({ status: "error" }),
            );
            if (!current()) return;
            setVersions((previous) => (current() ? { ...previous, [context]: settled } : previous));
          })
        : [];
      await Promise.all([...listings, ...checks]);
      if (!quiet && current()) {
        setWaiting((previous) => (previous.length === 0 ? previous : NO_WAITING));
      }
    },
    [namespace, serverQuery, lanes, clock],
  );

  const kindRef = useRef<ViewKey>(view);
  // Whether the running table query is a next-page load: cancelling it keeps the pages already held.
  const paging = useRef(false);
  useEffect(() => {
    kindRef.current = view;
  });

  // Changing the selected contexts queries the selected kind plus the versions,
  // nothing else. A short debounce lets several clicks in the context menu become
  // a single query. `pending` tells the effects below to wait for it.
  const pending = useRef(false);
  useEffect(() => {
    if (!contextsReady || connectionsBusy) return;
    // Results of a query for the previous selection are stale from now on, and
    // the table shows its loading state until the new query answers.
    invalidate();
    if (queryContexts.length === 0) {
      pending.current = false;
      setWaiting(NO_WAITING);
      return;
    }
    pending.current = true;
    setWaiting(queryContexts);
    const timer = setTimeout(() => {
      pending.current = false;
      void query([kindRef.current], queryContexts, true);
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      invalidate();
    };
  }, [contextsReady, queryContexts, connectionsBusy, query, invalidate]);

  // Switching to a kind that has not been listed for the selected contexts lists
  // it then, and only it. A kind already listed is shown as it is; F5 refreshes it.
  useEffect(() => {
    if (
      !contextsReady ||
      connectionsBusy ||
      loading ||
      pending.current ||
      queryContexts.length === 0
    )
      return;
    const missing = queryContexts.filter((context) => !(results[view] ?? NO_RESULTS)[context]);
    if (missing.length > 0)
      void query(
        [view],
        missing,
        missing.some((context) => !versions[context]),
      );
  }, [contextsReady, connectionsBusy, loading, queryContexts, view, results, query, versions]);

  // The namespace options come from the namespaces list, loaded when the namespace
  // menu is first opened for the selected contexts, quietly in the background.
  const [namespaceMenuOpen, setNamespaceMenuOpen] = useState(false);
  // The server query and the filters of the loaded rows sit behind one button of the toolbar.
  const [filtersOpen, setFiltersOpen] = useState(false);
  const namespaceFetches = useRef(new Set<string>());
  useEffect(() => {
    if (!namespaceMenuOpen || !contextsReady || connectionsBusy || pending.current) return;
    const missing = queryContexts.filter(
      (context) =>
        !namespaceCatalog[context] &&
        !namespaceFetches.current.has(`${catalogEpoch.current}/${context}`),
    );
    if (missing.length === 0) return;
    const epoch = catalogEpoch.current;
    missing.forEach((context) => namespaceFetches.current.add(`${epoch}/${context}`));
    void query(["namespaces"], missing, false, true).finally(() =>
      missing.forEach((context) => namespaceFetches.current.delete(`${epoch}/${context}`)),
    );
  }, [
    namespaceMenuOpen,
    contextsReady,
    connectionsBusy,
    queryContexts,
    namespaceCatalog,
    query,
    loading,
  ]);

  // Atualizar (F5) re-queries the selected kind only. It is ignored while a query
  // runs, but still stops the webview from reloading.
  function refresh() {
    if (!listVisible || loading || connectionsBusy || queryContexts.length === 0) return;
    void query([view], queryContexts, false);
    // The streams of these connections list again too, so list and stream agree.
    if (watchEnabled) void refreshStreams(queryContexts);
  }
  // Gives up on the contexts still silent: every request of the query ends at once on the
  // backend, and each of those contexts shows the cancellation as its own notice. A next-page
  // load keeps the pages already held; anything else would show a stale list as a fresh one.
  function cancelWaiting() {
    if (waiting.length === 0) return;
    const silent = waiting;
    const target = view;
    invalidate();
    setWaiting(NO_WAITING);
    if (paging.current) {
      setPageErrors(Object.fromEntries(silent.map((context) => [context, CANCELLED_MESSAGE])));
      return;
    }
    setResults((previous) => ({
      ...previous,
      [target]: {
        ...previous[target],
        ...Object.fromEntries(
          silent.map((context) => [
            context,
            {
              context,
              ok: false,
              rows: [],
              error: CANCELLED_MESSAGE,
              partial: false,
              denied: false,
              continuation: null,
            } satisfies ContextResult,
          ]),
        ),
      },
    }));
  }
  const refreshRef = useRef(refresh);
  useEffect(() => {
    refreshRef.current = refresh;
  });
  // The tab list and what each shortcut does are read through refs, so the listener is added once.
  const combosRef = useRef(combos);
  const modalOpenRef = useRef(false);
  useEffect(() => {
    modalOpenRef.current = overlayOpen;
  });
  const actions = useRef<Record<string, () => void>>({});
  const sequenceRef = useRef<SequenceState>(null);
  const runCommand = useRef<(id: string) => void>(() => {});
  /** What the palette chose, run once the page behind it is usable again (see `runFromPalette`). */
  const pendingRun = useRef<(() => void) | null>(null);
  useEffect(() => {
    combosRef.current = combos;
  });
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.isComposing) return;
      // Behind a modal dialog no shortcut acts on the screen (F5 still never reloads the page).
      if (modalOpenRef.current) {
        if (event.key === "F5") event.preventDefault();
        return;
      }
      // The second key of "G then a key", while one is waiting (key-sequences.ts).
      if (sequenceRef.current !== null) {
        const step = stepSequence(sequenceRef.current, event, Date.now());
        sequenceRef.current = step.state;
        setSequence(step.state);
        if (step.consumed) event.preventDefault();
        if (step.command !== null) {
          runCommand.current(step.command);
          return;
        }
        if (step.consumed) return;
      }
      const action = actionFor(event, combosRef.current);
      if (action !== null && actions.current[action]) {
        event.preventDefault();
        if (!(action === SEQUENCE_PREFIX_ACTION && event.repeat)) actions.current[action]();
      } else if (event.key === "F5") {
        // F5 never reloads the page, whatever it is assigned to: a reload would end the terminals.
        event.preventDefault();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  async function ping() {
    try {
      setPingReply(await invokeCommand("ping"));
    } catch {
      setPingReply("falha");
    }
  }

  const kindResults = results[view] ?? NO_RESULTS;
  const watchScopes = queryContexts.flatMap((connectionId) => {
    const api = kindResults[connectionId]?.api;
    if (custom && !api) return [];
    return [
      {
        request: {
          connectionId,
          ...(custom ? { custom } : { kind }),
          namespace: isClusterScoped(view) ? null : namespace,
          query: serverQuery,
        },
        rule: custom
          ? customRule(api!, namespace, serverQuery.exactName)
          : catalogRule(kind, namespace, serverQuery.exactName),
      },
    ];
  });
  const watchStatuses = useWatch(
    watchEnabled &&
      view !== "helmreleases" &&
      listVisible &&
      contextsReady &&
      !connectionsBusy &&
      !pending.current,
    watchScopes,
    (context, update) => {
      if (!update.data) return;
      const data = update.data;
      clock.applyLive(
        scopeKey(context, view, isClusterScoped(view) ? null : namespace, serverQuery),
      );
      setResults((previous) => ({
        ...previous,
        [view]: {
          ...previous[view],
          [context]: {
            ...previous[view]?.[context],
            context,
            ok: true,
            error: null,
            denied: false,
            partial: update.phase === "partial",
            continuation: null,
            rows: applyWatchData(previous[view]?.[context]?.rows ?? [], data),
          },
        },
      }));
      setFetchedAt(Date.now());
      // Live data is newer than any list still on its way: the context has answered.
      setWaiting((previous) =>
        previous.includes(context) ? previous.filter((name) => name !== context) : previous,
      );
    },
    "list",
    watchEpoch,
  );
  liveStatuses.current = watchStatuses;
  const namespaces = useMemo(
    () => namespaceOptions(namespaceCatalog, queryContexts),
    [namespaceCatalog, queryContexts],
  );
  // Keep an explicit namespace even when RBAC denies namespace discovery.
  const activeNamespace = namespace;

  function changeNamespace(next: string | null) {
    if (next === namespace) return;
    invalidate();
    setResults(EMPTY_RESULTS);
    setPageErrors({});
    setFetchedAt(null);
    setNamespace(next);
  }

  // What a context answered counts only once its answer to the running query has arrived:
  // until then its previous rows (from an older query) stay out of the table.
  const answered = useMemo(
    () => queryContexts.filter((context) => kindResults[context] && !waiting.includes(context)),
    [queryContexts, kindResults, waiting],
  );
  const allRows = useMemo(() => collectRows(kindResults, answered), [kindResults, answered]);
  const parsedSearch = useMemo(() => parseListFilter(search), [search]);
  const searched = useMemo(
    () => filterRowsChecked(allRows, view, activeNamespace, parsedSearch),
    [allRows, view, activeNamespace, parsedSearch],
  );
  const filterIssue = searched.issue;
  const rows = useMemo(
    () =>
      searched.rows.filter(
        (row) =>
          (!statusFilter || row.status === statusFilter) &&
          (!contextFilter || row.context === contextFilter),
      ),
    [searched, statusFilter, contextFilter],
  );
  // The label keys of the loaded rows, the commonest first, offered when a label column is added.
  const labelSuggestions = useMemo(() => labelKeysOf(allRows), [allRows]);

  // Run by the resource menu only while it is open. A kind that was never listed
  // for the selected contexts has no count: it is not fetched just to fill the menu.
  const getCounts = () =>
    Object.fromEntries(
      KINDS.map((k) => [k, countLabel(results[k] ?? NO_RESULTS, queryContexts)]),
    ) as Record<ResourceKind, string | null>;

  const answeredAll = queryContexts.length > 0 && answered.length === queryContexts.length;
  // A context that refused with 403 answered, so it counts as connected.
  const connected = answeredAll
    ? queryContexts.filter((context) => kindResults[context]?.ok || kindResults[context]?.denied)
        .length
    : null;
  const withRows = answered.filter((context) => kindResults[context]?.ok).length;
  const failures = answered.flatMap((context) => {
    const result = kindResults[context];
    return result && !result.ok ? [result] : [];
  });
  const partials = answered.flatMap((context) => {
    const result = kindResults[context];
    return result?.ok && result.partial ? [result] : [];
  });
  const outOfRange = queryContexts.flatMap((context) => {
    const state = versions[context];
    return state?.status === "ok" && !state.version.supported ? [state.version] : [];
  });
  const versionUnknown = queryContexts.filter(
    (context) => versions[context]?.status === "error",
  ).length;

  // The shell: the colour of each context and what each selected one is doing, for the
  // rail, the tabs and the status bar.
  const contextColors = useMemo(
    () => Object.fromEntries(Object.entries(contextMarks).map(([id, mark]) => [id, mark.color])),
    [contextMarks],
  );
  const statuses = contextStatuses({
    connections,
    selected: selectedContexts,
    labels: contextLabels,
    colors: contextColors,
    results: kindResults,
    waiting,
    versions: Object.fromEntries(
      Object.entries(versions).map(([id, state]) => [
        id,
        state.status === "ok"
          ? { status: "ok", text: state.version.gitVersion, outside: !state.version.supported }
          : { status: "error" },
      ]),
    ) as Record<string, VersionKnown>,
  });
  const railStates = Object.fromEntries(statuses.map((status) => [status.id, status.state]));
  // The contexts the Health tab reads: the selected ones that are trusted, each with its own colour.
  const healthContexts = useMemo(
    () =>
      queryContexts.map((id) => ({
        id,
        label: contextLabels[id] ?? id,
        color: contextColors[id] ?? null,
      })),
    [queryContexts, contextLabels, contextColors],
  );

  // The start screen: applied once, after the preferences and the saved session are in, so
  // it never races either of them. It only selects a tab; no focus is taken at start.
  const startApplied = useRef(false);
  const { loaded: prefsLoaded } = prefs;
  const startScreen = prefs.preferences.startScreen;
  useEffect(() => {
    if (startApplied.current || !prefsLoaded || !sessionReady) return;
    startApplied.current = true;
    if (startScreen === "health") {
      setHealthOpen(true);
      setActiveTab(HEALTH_TAB);
    }
  }, [prefsLoaded, sessionReady, startScreen]);

  // The APIs resolved per connection decide the scope of a custom listing; before any answer
  // it is treated as namespaced, and it is cluster-wide only when every answer says so.
  const customApis = custom
    ? queryContexts.flatMap((context) => {
        const api = kindResults[context]?.api;
        return api ? [api] : [];
      })
    : [];
  const customClusterWide =
    customApis.length > 0 && customApis.every((api) => api.scope === "Cluster");
  const viewLabel = custom
    ? customApis[0]?.kind
      ? `${customApis[0].kind}`
      : custom.plural
    : resourceLabel(kind);
  const namespaceLabel = custom
    ? customClusterWide
      ? t("tabs.cluster")
      : (activeNamespace ?? t("menu.all"))
    : ignoresNamespace(kind)
      ? t("tabs.cluster")
      : (activeNamespace ?? t("menu.all"));
  const summary = summarizeContexts(selectedContexts, allContexts, language);
  const subtitle = loading
    ? answered.length > 0
      ? t("app.progress", { answered: answered.length, total: queryContexts.length })
      : t("app.querying")
    : t("app.loaded", { count: rows.length, summary: summary.toLowerCase() });

  // Columns are chosen per table: a catalog kind, or the instances of any custom resource type.
  const columnTable = custom ? "custom" : kind;
  const hiddenColumns = prefs.preferences.columns[columnTable] ?? NO_COLUMNS;
  const shownLabelKeys = labelColumns[columnTable] ?? NO_COLUMNS;
  const allColumns = tableColumns(
    columnTable,
    customClusterWide,
    kind === "customresourcedefinitions" && !custom,
  );

  let content;
  if (selectedContexts.length === 0) {
    content = (
      <>
        <Mascot size={160} className="mascot--welcome" />
        <p className="state-message">{t("app.noContext")}</p>
      </>
    );
  } else if (queryContexts.length === 0) {
    content = <p className="state-message">{t("app.trustFirst")}</p>;
  } else if (loading && rows.length === 0) {
    content = (
      <ResourceTable
        kind={custom ? "custom" : kind}
        clusterWide={customClusterWide}
        rows={[]}
        loading
        fetchedAt={fetchedAt}
        now={now}
        hiddenColumns={hiddenColumns}
        labelColumns={shownLabelKeys}
      />
    );
  } else if (!answeredAll && !loading) {
    content = <p className="state-message">{t("app.useRefresh")}</p>;
  } else if (rows.length > 0) {
    content = (
      <ResourceTable
        kind={custom ? "custom" : kind}
        clusterWide={customClusterWide}
        rows={rows}
        loading={false}
        fetchedAt={fetchedAt}
        now={now}
        contextLabels={contextLabels}
        contextMarks={contextMarks}
        onOpen={openDetail}
        onInstances={kind === "customresourcedefinitions" && !custom ? openInstances : undefined}
        hiddenColumns={hiddenColumns}
        labelColumns={shownLabelKeys}
      />
    );
  } else if (withRows === 0) {
    content = null; // no context returned a list: the notices above say why
  } else if (search.trim() !== "" || statusFilter || contextFilter) {
    content = <p className="state-message">{t("app.noMatch")}</p>;
  } else {
    content = <p className="state-message">{t("app.noItems")}</p>;
  }

  // The screen as the next run will find it. Written a moment after it stops changing; never before
  // the saved session was put back, and never while no connection is known (a failed read of the
  // kubeconfig must not erase the tabs).
  const sessionSnapshot = useMemo(
    () =>
      snapshotSession({
        connections,
        selectedContexts,
        namespace,
        kind,
        custom,
        tools: portForwardsOpen ? ["port-forwards"] : [],
        tabs: detailTabs.flatMap((tab) =>
          tab.row.reference ? [{ id: tab.id, reference: tab.row.reference }] : [],
        ),
        activeTab: activeTab === PORT_FORWARDS_TAB ? "port-forwards" : activeTab,
      }),
    [
      connections,
      selectedContexts,
      namespace,
      kind,
      custom,
      portForwardsOpen,
      detailTabs,
      activeTab,
    ],
  );
  const { save: saveSession, remember: rememberSession } = session;
  useEffect(() => {
    if (sessionReady && rememberSession && connections.length > 0) saveSession(sessionSnapshot);
  }, [sessionReady, rememberSession, connections.length, sessionSnapshot, saveSession]);

  const tabList = [
    {
      id: "namespace-tab",
      label: custom
        ? t("tabs.instances", { plural: custom.plural, namespace: namespaceLabel })
        : `${resourceLabel(kind)} · ${namespaceLabel}`,
      closable: false,
      color: listTabColor(selectedContexts, contextColors),
    },
    ...(healthOpen ? [{ id: HEALTH_TAB, label: t("tabs.health"), closable: true }] : []),
    ...(kubectlOpen ? [{ id: KUBECTL_TAB, label: t("tabs.kubectl"), closable: true }] : []),
    ...(terminalOpen ? [{ id: TERMINAL_TAB, label: t("tabs.terminal"), closable: true }] : []),
    ...(portForwardsOpen
      ? [{ id: PORT_FORWARDS_TAB, label: t("tabs.portForwards"), closable: true }]
      : []),
    ...(createOpen ? [{ id: CREATE_TAB, label: t("tabs.create"), closable: true }] : []),
    ...(diagnosticsOpen
      ? [{ id: DIAGNOSTICS_TAB, label: t("tabs.diagnostics"), closable: true }]
      : []),
    ...detailTabs.map((tab) => ({
      id: tab.id,
      label: `${tab.row.reference!.resource}/${tab.row.reference!.name} · ${contextLabels[tab.row.context] ?? tab.row.context} · ${tab.row.reference!.namespace ?? t("tabs.cluster")} · ${tab.row.reference!.uid}`,
      closable: true,
      color: contextColors[tab.row.context] ?? null,
    })),
  ];

  function closeTab(id: string) {
    if (id === HEALTH_TAB) closeHealth();
    else if (id === KUBECTL_TAB) closeKubectl();
    else if (id === TERMINAL_TAB) closeTerminal();
    else if (id === PORT_FORWARDS_TAB) closePortForwards();
    else if (id === CREATE_TAB) closeCreate();
    else if (id === DIAGNOSTICS_TAB) closeDiagnostics();
    else closeDetail(id);
  }

  function goToTab(step: 1 | -1) {
    const index = tabList.findIndex((tab) => tab.id === activeTab);
    const next = tabList[(Math.max(index, 0) + step + tabList.length) % tabList.length];
    focusTarget.current = { tab: next.id };
    setActiveTab(next.id);
  }

  const labelOf = (id: string) => tabList.find((tab) => tab.id === id)?.label ?? id;
  function announceSplit(first: string, second: string) {
    const [left, right] = paneOrder(first, second, panelIds) ?? [first, second];
    setSplitNote(t("split.on", { left: labelOf(left), right: labelOf(right) }));
  }
  function startSplit() {
    const pick = defaultSide(activeTab, panelIds);
    if (pick === null) return;
    setSideRaw(pick);
    announceSplit(activeTab, pick);
  }
  function pickSide(id: string) {
    setSideRaw(id);
    announceSplit(activeTab, id);
  }
  function endSplit() {
    setSideRaw(null);
    setSplitNote(t("split.off"));
    focusTarget.current = { tab: activeTab };
  }

  // What each shortcut does; the listener above reads it through the ref.
  actions.current = {
    refresh: () => refreshRef.current(),
    "focus-search": () => {
      if (listVisible) document.querySelector<HTMLElement>(".toolbar__search")?.focus();
      else {
        pendingSearchFocus.current = true;
        setActiveTab("namespace-tab");
      }
    },
    "focus-sidebar": () =>
      document
        .getElementById("sidebar")
        ?.querySelector<HTMLElement>("button:not([disabled]), input, select, summary")
        ?.focus(),
    "focus-content": () => document.getElementById(activeTab)?.focus(),
    "focus-contexts": () =>
      document
        .getElementById("context-rail")
        ?.querySelector<HTMLElement>('[role="option"][tabindex="0"]')
        ?.focus(),
    "next-tab": () => goToTab(1),
    "previous-tab": () => goToTab(-1),
    "close-tab": () => {
      const current = tabList.find((tab) => tab.id === activeTab);
      if (current?.closable) closeTab(current.id);
    },
    "open-preferences": () => openPreferences(),
    "open-palette": () => setPaletteOpen(true),
    "open-shortcuts": () => setHelpOpen(true),
    [SEQUENCE_PREFIX_ACTION]: () => {
      sequenceRef.current = beginSequence(Date.now());
      setSequence(sequenceRef.current);
    },
  };

  // The second key has two seconds; then the hint goes and the first key is forgotten.
  useEffect(() => {
    if (sequence === null) return;
    const timer = window.setTimeout(() => {
      sequenceRef.current = null;
      setSequence(null);
    }, SEQUENCE_WINDOW_MS);
    return () => window.clearTimeout(timer);
  }, [sequence]);

  /** Brings a tab to the front with the focus on it (also when it already is the selected one). */
  function showTab(id: string) {
    if (id === activeTab) {
      focusTarget.current = null;
      document.getElementById(id)?.focus();
      return;
    }
    focusTarget.current = { tab: id };
    setActiveTab(id);
  }

  /** The resource type of the list (the sidebar and the palette do the same). */
  function changeKind(next: ResourceKind) {
    if (next === kind && !custom) return;
    invalidate();
    setWaiting(NO_WAITING);
    setPageErrors({});
    setCustom(null);
    setKind(next);
    setActiveTab("namespace-tab");
  }

  // What the palette can do, for the state the screen is in now. Built only while it is needed (the
  // palette or the help is open, or a sequence waits) and when a sequence key arrives.
  function catalog(): Command[] {
    return buildCommands({
      t,
      combos,
      kind,
      customOpen: custom !== null,
      tabs: tabList.map((tab) => ({
        id: tab.id,
        label: tab.label,
        closable: tab.closable,
        detail: detailTabs.some((detail) => detail.id === tab.id),
      })),
      activeTab,
      contexts: connections.map((row) => ({
        id: row.id,
        label: contextLabels[row.id] ?? row.name,
      })),
      selectedContexts,
      theme: prefs.preferences.theme,
      canSplit: tabList.length > 1,
      split: side !== null,
      go: {
        list: () => showTab(LIST_TAB),
        health: () => (healthOpen ? showTab(HEALTH_TAB) : openHealth()),
        kubectl: () => (kubectlOpen ? showTab(KUBECTL_TAB) : openKubectl()),
        terminal: () => (terminalOpen ? showTab(TERMINAL_TAB) : openTerminal()),
        portForwards: () => (portForwardsOpen ? showTab(PORT_FORWARDS_TAB) : openPortForwards()),
        diagnostics: () => (diagnosticsOpen ? showTab(DIAGNOSTICS_TAB) : openDiagnostics()),
        preferences: () => openPreferences(),
        sidebar: () => actions.current["focus-sidebar"](),
        contexts: () => actions.current["focus-contexts"](),
        content: () => actions.current["focus-content"](),
        tab: (id) => showTab(id),
      },
      act: {
        refresh: () => actions.current.refresh(),
        search: () => actions.current["focus-search"](),
        newResource: () => (createOpen ? showTab(CREATE_TAB) : openCreate()),
        toggleSplit: () => (side !== null ? endSplit() : startSplit()),
        closeTab: () => actions.current["close-tab"](),
        nextTab: () => goToTab(1),
        previousTab: () => goToTab(-1),
        shortcuts: () => setHelpOpen(true),
      },
      setKind: (next) => {
        changeKind(next);
        showTab(LIST_TAB);
      },
      selectContexts: (ids) => changeContexts(ids),
      setTheme: (choice) => void prefs.setTheme(choice),
      sequenceKey: sequenceKeyOf,
    });
  }
  const paletteCommands = paletteOpen || helpOpen || sequence !== null ? catalog() : NO_COMMANDS;
  runCommand.current = (id) => {
    const command = catalog().find((item) => item.id === id);
    if (!command) return;
    setPaletteNote(t("palette.ran", { name: command.label }));
    command.run();
  };
  // The palette hands back its choice and closes; the choice runs after the page is usable again
  // (a focus move on an inert page does nothing) and after the palette gave the focus back.
  function runFromPalette(command: Command) {
    pendingRun.current = () => {
      setPaletteNote(t("palette.ran", { name: command.label }));
      command.run();
    };
    setPaletteOpen(false);
  }
  useEffect(() => {
    if (paletteOpen || pendingRun.current === null) return;
    const run = pendingRun.current;
    pendingRun.current = null;
    run();
  }, [paletteOpen]);

  // Selecting contexts (the context menu and the rail do the same): everything that belonged to the
  // old selection is dropped, and the new one is queried.
  function changeContexts(next: string[]) {
    invalidate(true);
    setVersions({});
    setFetchedAt(null);
    setPageErrors({});
    setSelectedContexts(next);
  }

  const filtersActive = [
    serverQuery.exactName,
    serverQuery.labelSelector,
    contextFilter,
    statusFilter,
  ].filter((value) => value !== "").length;

  return (
    <WriteGuardProvider protection={guard.byId} labels={contextLabels}>
      <SavedForwardsContext.Provider value={savedForwards}>
        <div className="app">
          <nav
            className="skip-links"
            aria-label={t("skip.aria")}
            inert={overlayOpen}
            aria-hidden={overlayOpen || undefined}
          >
            <button type="button" onClick={() => actions.current["focus-sidebar"]()}>
              {t("skip.sidebar")}
            </button>
            <button type="button" onClick={() => actions.current["focus-contexts"]()}>
              {t("skip.contexts")}
            </button>
            <button type="button" onClick={() => actions.current["focus-content"]()}>
              {t("skip.content")}
            </button>
          </nav>
          <div className="app__body" inert={overlayOpen} aria-hidden={overlayOpen || undefined}>
            <ContextRail
              contexts={connections}
              labels={contextLabels}
              marks={contextMarks}
              protection={guard.byId}
              states={railStates}
              selected={selectedContexts}
              onChange={changeContexts}
            />
            <Sidebar
              pingReply={pingReply}
              onPing={() => void ping()}
              contexts={connections}
              contextLabels={contextLabels}
              connectionsBusy={connectionsBusy || !contextsReady}
              onImport={() => void updateSources()}
              onReload={() => void updateSources(true)}
              onRenew={() => void updateSources(false, true)}
              aliases={aliases}
              onAliasChange={changeAlias}
              aliasError={aliasError}
              marks={contextMarks}
              onMarkColor={(row, color) => void prefs.setConnectionColor(aliasKey(row), color)}
              onMarkFavorite={(row, favorite) =>
                void prefs.setConnectionFavorite(aliasKey(row), favorite)
              }
              markError={aliasError ? t("sidebar.marksSaveError") : ""}
              protection={guard.byId}
              onProtectionMode={(row, mode) => void changeProtection(row, mode)}
              onProtectionUnlock={(row, minutes) => void guard.unlock(row.id, minutes)}
              onProtectionLock={(row) => void guard.lock(row.id)}
              protectionError={
                protectionError ||
                (guard.error
                  ? guard.error.said !== null
                    ? tb(guard.error.said)
                    : t(guard.error.kind === "read" ? "protect.readError" : "protect.saveError")
                  : "")
              }
              selectedContexts={selectedContexts}
              onContextsChange={changeContexts}
              namespaces={namespaces}
              namespace={activeNamespace}
              onNamespaceChange={changeNamespace}
              onNamespaceMenuOpenChange={setNamespaceMenuOpen}
              onOpenKubectl={openKubectl}
              onOpenTerminal={openTerminal}
              onOpenContextTerminal={openContextTerminal}
              onOpenPortForwards={openPortForwards}
              onOpenHealth={openHealth}
              onOpenCreate={openCreate}
              onOpenPreferences={openPreferences}
              onOpenDiagnostics={() => openDiagnostics()}
              kind={kind}
              getCounts={getCounts}
              onKindChange={changeKind}
            />
            <main className="main" id="main-content">
              <TabBar
                tabs={tabList}
                activeId={activeTab}
                onSelect={setActiveTab}
                onClose={closeTab}
                sideId={side}
                extra={
                  <SplitControls
                    choices={tabList.filter((tab) => tab.id !== activeTab)}
                    side={side}
                    canSplit={tabList.length > 1}
                    onStart={startSplit}
                    onPick={pickSide}
                    onEnd={endSplit}
                  />
                }
              />
              <p className="sr-only" aria-live="polite" data-split-note="">
                {splitNote}
              </p>
              <div
                className="main__body"
                ref={bodyRef}
                data-split={side !== null ? "on" : undefined}
              >
                <div
                  className="main__panel"
                  role="tabpanel"
                  id="namespace-tab-panel"
                  aria-labelledby="namespace-tab"
                  hidden={!shown(LIST_TAB)}
                  {...paneProps(LIST_TAB)}
                >
                  {restoredSkipped > 0 && (
                    <p className="context-error" role="status">
                      {t("session.skipped", { count: restoredSkipped })}{" "}
                      <button
                        type="button"
                        className="btn btn--small"
                        onClick={() => setRestoredSkipped(0)}
                      >
                        {t("session.dismiss")}
                      </button>
                    </p>
                  )}
                  {kubeconfigError && (
                    <div className="context-error" role="alert">
                      <strong>Kubeconfig:</strong> {tb(kubeconfigError)}
                    </div>
                  )}
                  {connections
                    .filter((row) => selectedContexts.includes(row.id) && row.error)
                    .map((row) => (
                      <p key={row.id} className="context-error" role="alert">
                        {contextLabels[row.id]}: {tb(row.error!)} {t("app.reloadHint")}
                      </p>
                    ))}
                  {untrusted.length > 0 && (
                    <section className="connection-trust" aria-label={t("app.trustLabel")}>
                      <strong>{t("app.trustTitle")}</strong>
                      <p>{t("app.trustHelp")}</p>
                      <ul>
                        {[...new Set(untrusted.map((row) => row.source))].map((source) => (
                          <li key={source}>{displayPath(source)}</li>
                        ))}
                      </ul>
                      {trustLines(
                        connections,
                        untrusted.map((row) => row.source),
                        contextLabels,
                        t,
                      ).map((line) => (
                        <div key={line.id}>
                          <p>{line.text}</p>
                          {line.notices.length > 0 && (
                            <ul className="connection-trust__notices">
                              {line.notices.map((notice) => (
                                <li key={notice}>
                                  {t("app.noticeIn", {
                                    context: contextLabels[line.id] ?? line.id,
                                    notice,
                                  })}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      ))}
                      <button
                        type="button"
                        className="btn btn--primary"
                        disabled={connectionsBusy}
                        onClick={() => void trustSelected()}
                      >
                        {t("app.trustConnect")}
                      </button>
                    </section>
                  )}
                  {connections.some(
                    (row) =>
                      selectedContexts.includes(row.id) &&
                      row.authentication?.method !== "credentials" &&
                      row.authentication,
                  ) && (
                    <details className="connection-authentication">
                      <summary>{t("app.authTitle")}</summary>
                      <p>{t("app.authHelp")}</p>
                      <p>{t("app.authRenew")}</p>
                      {connections
                        .filter(
                          (row) =>
                            selectedContexts.includes(row.id) &&
                            row.authentication &&
                            row.authentication.method !== "credentials",
                        )
                        .map((row) => (
                          <p key={row.id}>
                            <strong>{contextLabels[row.id]}</strong>:{" "}
                            {row.authentication?.method === "exec"
                              ? t("app.authPlugin", {
                                  program: row.authentication.program ?? t("app.noExecutable"),
                                })
                              : t("app.authLegacy")}
                            {row.authentication?.issue && (
                              <span role="status"> {tb(row.authentication.issue)}</span>
                            )}
                          </p>
                        ))}
                    </details>
                  )}
                  <div className="toolbar" role="group" aria-label={t("app.toolbar")}>
                    <div className="toolbar__title">
                      <h1>
                        {viewLabel} · {namespaceLabel}
                      </h1>
                      <p className="toolbar__count">
                        {custom && (
                          <>
                            {t("app.instancesOf", { type: `${custom.plural}.${custom.group}` })}
                            {customApis.length > 0 &&
                              ` · ${[...new Set(customApis.map((api) => `${api.group}/${api.version}`))].join(", ")} · ${customClusterWide ? t("app.scopeCluster") : "namespaced"}`}
                            {" · "}
                          </>
                        )}
                        {subtitle}
                      </p>
                    </div>
                    <input
                      type="search"
                      className="toolbar__search"
                      placeholder={t("list.search")}
                      aria-label={t("list.search")}
                      value={search}
                      maxLength={MAX_FILTER_LENGTH}
                      aria-invalid={filterIssue !== null || undefined}
                      aria-describedby={filterIssue ? "list-filter-issue" : undefined}
                      onChange={(event) => setSearch(event.target.value)}
                    />
                    <label className="toolbar__live">
                      <input
                        type="checkbox"
                        checked={watchEnabled && view !== "helmreleases"}
                        disabled={view === "helmreleases"}
                        title={view === "helmreleases" ? t("list.noLiveHelm") : undefined}
                        onChange={(event) => setWatchEnabled(event.target.checked)}
                        aria-label={t("list.live")}
                      />
                      {t("list.live")}
                    </label>
                    <div className="toolbar__actions">
                      {custom && (
                        <button
                          type="button"
                          className="btn btn--small"
                          onClick={() => {
                            invalidate();
                            setWaiting(NO_WAITING);
                            setPageErrors({});
                            setCustom(null);
                          }}
                        >
                          {t("app.backToCrds")}
                        </button>
                      )}
                      <ColumnMenu
                        columns={allColumns}
                        hidden={hiddenColumns}
                        onChange={(hidden) => void prefs.setHiddenColumns(columnTable, hidden)}
                        labelKeys={shownLabelKeys}
                        labelSuggestions={labelSuggestions}
                        onLabelKeysChange={(keys) =>
                          setLabelColumns((previous) => ({ ...previous, [columnTable]: keys }))
                        }
                      />
                      <button
                        type="button"
                        className="btn btn--small"
                        aria-expanded={filtersOpen}
                        aria-controls="list-filters"
                        onClick={() => setFiltersOpen((value) => !value)}
                      >
                        <Icon name="filter" size={14} />
                        {t("list.filters")}
                        {filtersActive > 0 && (
                          <span className="toolbar__badge" aria-hidden="true">
                            {filtersActive}
                          </span>
                        )}
                      </button>
                      <button
                        type="button"
                        className="btn btn--primary btn--small"
                        onClick={refresh}
                        disabled={loading || connectionsBusy || queryContexts.length === 0}
                      >
                        <Icon name="refresh" size={14} />
                        {t("list.refresh")}
                        <kbd>{combos.refresh}</kbd>
                      </button>
                    </div>
                  </div>
                  {filterIssue && (
                    <p id="list-filter-issue" role="alert" className="toolbar__filter-issue">
                      {t("filter.notApplied", {
                        reason: t(`filter.issue.${filterIssue.code}`, {
                          term: filterIssue.term,
                          position: filterIssue.position,
                        }),
                      })}
                    </p>
                  )}
                  {filtersOpen && (
                    <div id="list-filters" className="filters-panel">
                      <form
                        className="main__filters"
                        aria-label={t("app.serverQuery")}
                        onSubmit={(event) => {
                          event.preventDefault();
                          invalidate();
                          setResults(EMPTY_RESULTS);
                          setPageErrors({});
                          setFetchedAt(null);
                          setServerQuery({
                            exactName: serverDraft.exactName.trim(),
                            labelSelector: serverDraft.labelSelector.trim(),
                          });
                        }}
                      >
                        <label>
                          {t("app.exactName")}
                          <input
                            aria-label={t("app.exactName")}
                            value={serverDraft.exactName}
                            maxLength={253}
                            onChange={(event) =>
                              setServerDraft((previous) => ({
                                ...previous,
                                exactName: event.target.value,
                              }))
                            }
                          />
                        </label>
                        <label>
                          {t("app.labels")}
                          <input
                            aria-label={t("app.labels")}
                            placeholder="app=web,tier in (api,worker)"
                            value={serverDraft.labelSelector}
                            maxLength={4096}
                            onChange={(event) =>
                              setServerDraft((previous) => ({
                                ...previous,
                                labelSelector: event.target.value,
                              }))
                            }
                          />
                        </label>
                        <button
                          className="btn btn--small"
                          type="submit"
                          disabled={connectionsBusy || queryContexts.length === 0}
                        >
                          <Icon name="search" size={14} />
                          {t("app.applyQuery")}
                        </button>
                        <p>
                          {t("app.serverLine", {
                            view: viewLabel,
                            scope: kind === "namespaces" ? t("app.scopeCluster") : namespaceLabel,
                            summary,
                            name: serverQuery.exactName || t("app.any"),
                            labels: serverQuery.labelSelector || t("app.all"),
                            size: config?.pageSize ?? 500,
                          })}
                        </p>
                      </form>

                      <div className="main__filters">
                        <label>
                          {t("list.filterContext")}
                          <select
                            aria-label={t("list.filterContextAria")}
                            value={contextFilter}
                            onChange={(event) => setContextFilter(event.target.value)}
                          >
                            <option value="">{t("menu.all")}</option>
                            {[
                              ...new Set([
                                ...queryContexts,
                                ...(contextFilter ? [contextFilter] : []),
                              ]),
                            ].map((id) => (
                              <option key={id} value={id}>
                                {contextLabels[id] ?? id}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          {t("list.filterStatus")}
                          <select
                            aria-label={t("list.filterStatusAria")}
                            value={statusFilter}
                            onChange={(event) => setStatusFilter(event.target.value)}
                          >
                            <option value="">{t("menu.all")}</option>
                            {[
                              ...new Set([
                                ...allRows.flatMap((row) => (row.status ? [row.status] : [])),
                                ...(statusFilter ? [statusFilter] : []),
                              ]),
                            ]
                              .sort()
                              .map((value) => (
                                <option key={value} value={value}>
                                  {tb(value)}
                                </option>
                              ))}
                          </select>
                        </label>
                        <button
                          type="button"
                          className="btn btn--small"
                          onClick={() => {
                            setSearch("");
                            setStatusFilter("");
                            setContextFilter("");
                          }}
                        >
                          {t("list.clear")}
                        </button>
                        <p>{t("app.searchHelp")}</p>
                      </div>
                    </div>
                  )}
                  <div className="main__content">
                    {!loading && answeredAll && rows.length > 0 && view !== "helmreleases" && (
                      <BatchDelete
                        rows={rows}
                        contextLabels={contextLabels}
                        onFinished={() => refresh()}
                      />
                    )}
                    {loading && view !== "helmreleases" && (
                      // The button of the batch comes with the rows; its place is held while they
                      // load, so the list does not drop when they arrive.
                      <div className="editor__actions" aria-hidden="true" data-reserved="batch">
                        <button type="button" className="btn btn--small" tabIndex={-1} disabled>
                          &nbsp;
                        </button>
                      </div>
                    )}
                    {content}
                  </div>
                  <div className="context-dock">
                    {config &&
                      outOfRange.map((version) => (
                        <VersionBanner
                          key={version.context}
                          version={{
                            ...version,
                            context: contextLabels[version.context] ?? version.context,
                          }}
                          config={config}
                        />
                      ))}
                    {loading && (
                      <div className="context-waiting">
                        <p>
                          {t(answered.length > 0 ? "app.stillWaiting" : "app.waiting", {
                            names: waiting
                              .map((context) => contextLabels[context] ?? context)
                              .join(", "),
                          })}
                        </p>
                        <button className="btn btn--small" type="button" onClick={cancelWaiting}>
                          {t("app.cancelWaiting")}
                        </button>
                      </div>
                    )}
                    {failures.map((result) => (
                      <ContextErrorNotice
                        key={result.context}
                        context={contextLabels[result.context] ?? result.context}
                        kind={result.denied ? "denied" : "failure"}
                        message={result.error ?? t("app.contextFailed")}
                        onDiagnose={
                          result.denied ? undefined : () => openDiagnostics(result.context)
                        }
                      />
                    ))}
                    {partials.map((result) => (
                      <ContextErrorNotice
                        key={result.context}
                        context={contextLabels[result.context] ?? result.context}
                        kind="partial"
                        message={
                          result.continuation
                            ? t("app.partialMore")
                            : t("app.partialLimit", { max: config?.maxPages ?? 20 })
                        }
                      />
                    ))}

                    {Object.entries(pageErrors).map(([context, message]) => (
                      <ContextErrorNotice
                        key={context}
                        context={contextLabels[context] ?? context}
                        kind="failure"
                        message={`${tb(message)} ${t("app.pagesKept")}`}
                        onDiagnose={() => openDiagnostics(context)}
                      />
                    ))}
                    {watchEnabled && view !== "helmreleases" && (
                      <div role="status" aria-label={t("app.liveState")}>
                        {Object.entries(watchStatuses).map(([context, status]) => (
                          <p key={context} className={"live-status live-status--" + status.phase}>
                            <strong>
                              {contextLabels[context] ?? context}: {tb(WATCH_LABELS[status.phase])}
                            </strong>
                            {status.attempt > 0 &&
                              ` · ${t("app.attempt", { count: status.attempt })}`}
                            {status.lastSync !== null &&
                              ` · ${t("app.lastSync", { time: new Date(status.lastSync).toLocaleTimeString(htmlLang(language)) })}`}
                            {status.message && ` · ${tb(status.message)}`}
                          </p>
                        ))}
                      </div>
                    )}
                  </div>
                  {queryContexts.some((context) => kindResults[context]?.continuation) && (
                    <button
                      className="btn btn--small"
                      type="button"
                      disabled={loading || connectionsBusy}
                      onClick={() => {
                        const cursors = Object.fromEntries(
                          queryContexts.flatMap((context) => {
                            const cursor = kindResults[context]?.continuation;
                            return cursor ? [[context, cursor]] : [];
                          }),
                        );
                        void query([view], Object.keys(cursors), false, false, cursors);
                      }}
                    >
                      {t("app.nextPage")}
                      <Icon name="chevron-right" size={14} />
                    </button>
                  )}
                  <p className="sr-only" role="status">
                    {loading
                      ? t("app.srWaiting", {
                          names: waiting
                            .map((context) => contextLabels[context] ?? context)
                            .join(", "),
                        })
                      : ""}
                  </p>
                </div>
                {dividerAfter(LIST_TAB)}
                {healthOpen && (
                  <div
                    className="main__detail-host"
                    role="tabpanel"
                    id={`${HEALTH_TAB}-panel`}
                    aria-labelledby={HEALTH_TAB}
                    hidden={!shown(HEALTH_TAB)}
                    {...paneProps(HEALTH_TAB)}
                  >
                    <HealthTab
                      contexts={healthContexts}
                      onOpen={openDetail}
                      onOpenList={() => {
                        focusTarget.current = { tab: LIST_TAB };
                        setActiveTab(LIST_TAB);
                      }}
                    />
                  </div>
                )}
                {dividerAfter(HEALTH_TAB)}
                {kubectlOpen && (
                  <div
                    className="main__detail-host"
                    role="tabpanel"
                    id={`${KUBECTL_TAB}-panel`}
                    aria-labelledby={KUBECTL_TAB}
                    hidden={!shown(KUBECTL_TAB)}
                    {...paneProps(KUBECTL_TAB)}
                  >
                    <KubectlPanel
                      connections={connections}
                      labels={contextLabels}
                      preferred={queryContexts[0] ?? null}
                      defaultNamespace={activeNamespace ?? "default"}
                    />
                  </div>
                )}
                {dividerAfter(KUBECTL_TAB)}
                {createOpen && (
                  <div
                    className="main__detail-host"
                    role="tabpanel"
                    id={`${CREATE_TAB}-panel`}
                    aria-labelledby={CREATE_TAB}
                    hidden={!shown(CREATE_TAB)}
                    {...paneProps(CREATE_TAB)}
                  >
                    <CreateResource
                      connections={connections}
                      labels={contextLabels}
                      preferred={queryContexts[0] ?? null}
                      namespace={activeNamespace ?? null}
                    />
                  </div>
                )}
                {dividerAfter(CREATE_TAB)}
                {diagnosticsOpen && (
                  <div
                    className="main__detail-host"
                    role="tabpanel"
                    id={`${DIAGNOSTICS_TAB}-panel`}
                    aria-labelledby={DIAGNOSTICS_TAB}
                    hidden={!shown(DIAGNOSTICS_TAB)}
                    {...paneProps(DIAGNOSTICS_TAB)}
                  >
                    <DiagnosticsTab
                      connections={connections}
                      labels={contextLabels}
                      preferred={queryContexts[0] ?? null}
                      request={diagnosticsRequest}
                    />
                  </div>
                )}
                {dividerAfter(DIAGNOSTICS_TAB)}
                {portForwardsOpen && (
                  <div
                    className="main__detail-host"
                    role="tabpanel"
                    id={`${PORT_FORWARDS_TAB}-panel`}
                    aria-labelledby={PORT_FORWARDS_TAB}
                    hidden={!shown(PORT_FORWARDS_TAB)}
                    {...paneProps(PORT_FORWARDS_TAB)}
                  >
                    <PortForwardsTab labels={contextLabels} />
                  </div>
                )}
                {dividerAfter(PORT_FORWARDS_TAB)}
                {terminalOpen && (
                  <div
                    className="main__detail-host"
                    role="tabpanel"
                    id={`${TERMINAL_TAB}-panel`}
                    aria-labelledby={TERMINAL_TAB}
                    hidden={!shown(TERMINAL_TAB)}
                    {...paneProps(TERMINAL_TAB)}
                  >
                    <TerminalPanel connections={connections} launch={terminalLaunch} />
                  </div>
                )}
                {dividerAfter(TERMINAL_TAB)}
                {detailTabs.map((tab) => (
                  <Fragment key={tab.id}>
                    <div
                      className="main__detail-host"
                      hidden={!shown(tab.id)}
                      {...paneProps(tab.id)}
                    >
                      <ResourceDetail
                        active={shown(tab.id)}
                        tab={tab}
                        contextLabel={contextLabels[tab.row.context] ?? tab.row.context}
                        onClose={() => closeDetail(tab.id)}
                        watchEnabled={watchEnabled}
                        onOpenRelation={(reference) =>
                          openDetail(
                            {
                              context: reference.connectionId,
                              reference,
                              uid: reference.uid,
                              name: reference.name,
                              namespace: reference.namespace,
                              status: null,
                              detail: null,
                              ready: null,
                              restarts: null,
                              ageSeconds: null,
                            },
                            true,
                          )
                        }
                      />
                    </div>
                    {dividerAfter(tab.id)}
                  </Fragment>
                ))}
              </div>
            </main>
          </div>
          {preferencesOpen && (
            <Modal
              title={t("tabs.preferences")}
              onClose={closePreferences}
              fallbackFocus={FALLBACK_FOCUS}
            >
              <PreferencesTab prefs={prefs} session={session} />
            </Modal>
          )}
          {paletteOpen && (
            <CommandPalette
              commands={paletteCommands}
              toggleCombo={combos["open-palette"]}
              onClose={() => setPaletteOpen(false)}
              onRun={runFromPalette}
            />
          )}
          {helpOpen && (
            <Modal
              title={t("help.title")}
              onClose={() => setHelpOpen(false)}
              fallbackFocus={FALLBACK_FOCUS}
            >
              <ShortcutsHelp combos={combos} commands={paletteCommands} />
            </Modal>
          )}
          {sequence !== null && !overlayOpen && (
            <SequenceHint prefix={combos[SEQUENCE_PREFIX_ACTION]} commands={paletteCommands} />
          )}
          <p className="sr-only" aria-live="polite" data-palette-note="">
            {paletteNote}
          </p>
          <StatusBar
            total={selectedContexts.length}
            connected={connected}
            fetchedAt={fetchedAt}
            now={now}
            deadlineSeconds={config?.contextDeadlineSeconds ?? null}
            versionUnknown={versionUnknown}
            contexts={statuses}
            protection={guard.byId}
          />
        </div>
      </SavedForwardsContext.Provider>
    </WriteGuardProvider>
  );
}

export default App;
