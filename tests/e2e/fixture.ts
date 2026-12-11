import type { Page } from "@playwright/test";
import type {
  ConnectionInfo,
  ContextResult,
  PreferencesView,
  ResourceRef,
  SessionView,
} from "../../src/types";
import { DEFAULT_PREFERENCES } from "../../src/lib/preferences-contract";
import { fakePreferences } from "../coverage/preferences-fake";
import { fakeSession } from "../coverage/session-fake";
export type Scenario =
  | "normal"
  | "cancel"
  | "delayed"
  | "missing-default"
  | "import-error"
  | "reimport-namespace"
  | "reload-delayed"
  | "reload-namespace"
  | "reload-error"
  | "reload-changed"
  | "reload-ipc-error"
  | "auth-missing"
  | "auth-expired"
  | "auth-interactive"
  | "auth-hostile"
  | "renew-delayed"
  | "renew-ipc-error"
  | "detail-denied"
  | "detail-recreated"
  | "no-ready-pod"
  | "detail-delayed"
  | "statefulset-denied"
  | "statefulset-absent"
  | "daemonset-denied"
  | "daemonset-absent"
  | "node-denied"
  | "node-absent"
  | "cronjob-denied"
  | "cronjob-absent"
  | "endpointslice-denied"
  | "endpointslice-absent"
  | "networkpolicy-denied"
  | "networkpolicy-absent"
  | "serviceaccount-denied"
  | "serviceaccount-absent"
  | "configmap-denied"
  | "configmap-absent"
  | "secret-denied"
  | "secret-absent"
  | "pvc-denied"
  | "pvc-absent"
  | "pv-denied"
  | "pv-absent"
  | "sc-denied"
  | "sc-absent"
  | "hpa-denied"
  | "hpa-absent"
  | "pdb-denied"
  | "pdb-absent"
  | "role-denied"
  | "role-absent"
  | "clusterrole-denied"
  | "clusterrole-absent"
  | "rolebinding-denied"
  | "rolebinding-absent"
  | "clusterrolebinding-denied"
  | "clusterrolebinding-absent"
  | "event-denied"
  | "event-absent"
  | "crd-denied"
  | "crd-absent"
  | "ingress-denied"
  | "ingress-absent"
  | "job-denied"
  | "job-absent"
  | "replicaset-denied"
  | "replicaset-absent"
  | "detail-partial"
  | "custom-cluster"
  | "custom-removed"
  | "class-empty"
  | "class-denied"
  | "class-absent"
  | "csr-states"
  | "helm-empty"
  | "helm-denied"
  | "helm-absent"
  | "helm-history-denied";
// Transport fixtures exercise UI state only; Rust tests use actual loopback sockets.
export type TransportScenario =
  | "namespace-rbac"
  | "namespace-delayed"
  | "transport-isolation"
  | "slow-peer"
  | "health"
  | "reference-identity"
  | "reference-recreated"
  | "reference-incomplete"
  | "server-pages"
  | "server-page-error"
  | "server-page-delayed"
  | "server-pages-isolation";
export type FixtureWindow = Window & {
  __fixtureCalls: string[];
  __fixtureRequests: { command: string; args: Record<string, unknown> }[];
  __releaseFixture: () => void;
  __TAURI_INTERNALS__: {
    invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
  };
};

type Installation = {
  preferences: ReturnType<typeof fakePreferences>;
  session: ReturnType<typeof fakeSession>;
};

/** Every installFixture call on a page, oldest first; a loaded page talks to the one that loaded it. */
const installations = new WeakMap<Page, Installation[]>();

/** The stand-in for the session store a test installed on this page (it outlives a reload). */
export function sessionBackend(page: Page) {
  const list = installations.get(page);
  const backend = list?.[list.length - 1]?.session;
  if (!backend) throw new Error("installFixture was not called for this page");
  return backend;
}

export async function installFixture(
  page: Page,
  scenario: Scenario | TransportScenario = "normal",
  saved?: Partial<PreferencesView>,
  savedSession?: Partial<SessionView>,
) {
  // The preferences live in the backend, so they outlive a page reload: this stand-in keeps them
  // on the test's side, where a reload cannot reach them, and records every call it gets.
  const backend = fakePreferences(saved);
  // The saved session is also kept on the test side, so a reload finds what the last run left.
  const session = fakeSession(savedSession);
  // A test may install the fixture again on the same page (a second scenario). The functions are
  // exposed once; each call names the installation that loaded the calling page, so what the old
  // page still writes while it unloads (the session saved on pagehide) stays in the old scenario.
  const list = installations.get(page);
  const install = list?.length ?? 0;
  if (list) list.push({ preferences: backend, session });
  else {
    installations.set(page, [{ preferences: backend, session }]);
    const answer =
      (pick: (installation: Installation) => { handle: (c: string, a: unknown) => unknown }) =>
      (from: number, command: string, args: unknown) => {
        const installation = installations.get(page)?.[from];
        if (!installation) return { error: `installFixture ${from} was not called for this page` };
        try {
          return { view: pick(installation).handle(command, args) };
        } catch (error) {
          return { error: String(error) };
        }
      };
    await page.exposeFunction(
      "__sessionRpc",
      answer((installation) => installation.session),
    );
    await page.exposeFunction(
      "__preferencesRpc",
      answer((installation) => installation.preferences),
    );
  }
  // Only this test harness supplies IPC doubles. Production has no mock fallback.
  await page.addInitScript(
    ({ scenario, install }) => {
      const root = window as unknown as FixtureWindow;
      Object.assign(window, { __watchQueue: {}, __watchWake: {}, __watchStarts: [] });
      root.__fixtureCalls = [];
      root.__fixtureRequests = [];
      let rows: ConnectionInfo[] = [
        {
          id: "connection-a",
          name: scenario === "health" ? "dev" : "prod",
          source: "fixture-a/config",
          trusted: false,
          current: false,
          authentication: scenario.startsWith("auth-")
            ? {
                method: "exec",
                program: "fixture-plugin.exe",
                issue:
                  scenario === "auth-interactive"
                    ? "O plugin exige um terminal interativo. Faça login fora do DimKube."
                    : null,
              }
            : undefined,
        },
      ];
      if (scenario === "auth-hostile") {
        // One file, two contexts; the second one is not selected and runs a shell.
        rows[0].authentication = {
          method: "exec",
          program: "aws",
          location: "path",
          arguments: 2,
          variables: ["AWS_PROFILE", "PATH"],
          notices: ["env-redirect"],
          issue: null,
        };
        rows.push({
          id: "connection-c",
          name: "staging",
          source: "fixture-a/config",
          trusted: false,
          current: false,
          authentication: {
            method: "exec",
            program: "powershell.exe",
            location: "absolute",
            arguments: 3,
            notices: ["interpreter", "insecure-tls"],
            issue: null,
          },
        });
      }
      if (
        scenario === "transport-isolation" ||
        scenario === "slow-peer" ||
        scenario === "health" ||
        scenario === "reference-identity" ||
        scenario === "server-pages-isolation"
      )
        rows.push({
          id: "connection-b",
          name:
            scenario === "reference-identity" || scenario === "slow-peer" || scenario === "health"
              ? "prod"
              : "unavailable",
          source: "fixture-b/config",
          trusted: false,
          current: false,
        });
      // The Health scenario: `connection-a` (dev) answers at once with a few synthetic problems;
      // `connection-b` (prod) answers its Pods only when the test releases it (`__releaseHealth`), and
      // refuses its Jobs (HTTP 403), so each context is seen to answer for itself.
      const healthHeld: (() => void)[] = [];
      (window as unknown as { __releaseHealth: () => void }).__releaseHealth = () =>
        healthHeld.splice(0).forEach((release) => release());
      const healthRow = (
        context: string,
        resource: string,
        name: string,
        namespace: string | null,
        extra: Record<string, unknown>,
      ) => ({
        reference: {
          connectionId: context,
          group: ["deployments", "statefulsets", "daemonsets"].includes(resource)
            ? "apps"
            : resource === "jobs"
              ? "batch"
              : "",
          version: "v1",
          resource,
          namespace,
          name,
          uid: `${context}-${name}`,
        },
        uid: `${context}-${name}`,
        name,
        namespace,
        status: null,
        detail: null,
        ready: null,
        restarts: null,
        ageSeconds: 30,
        ...extra,
      });
      const healthAnswer = (args: { kind: string; contexts: string[] }) => {
        const context = args.contexts[0];
        const ok = (found: unknown[]) => ({
          context,
          ok: true,
          rows: found,
          error: null,
          partial: false,
          denied: false,
          continuation: null,
        });
        if (context === "connection-b" && args.kind === "jobs")
          return [
            {
              context,
              ok: false,
              rows: [],
              error: "Acesso negado pelo cluster (HTTP 403).",
              partial: false,
              denied: true,
              continuation: null,
            },
          ];
        const found: unknown[] =
          context === "connection-a"
            ? args.kind === "pods"
              ? [
                  healthRow(context, "pods", "api-7d9", "team-a", {
                    status: "Running",
                    detail: "CrashLoopBackOff",
                    ready: "0/1",
                    restarts: 12,
                  }),
                  healthRow(context, "pods", "worker-1", "team-a", { status: "Failed" }),
                  healthRow(context, "pods", "web-2", "team-b", {
                    status: "Running",
                    ready: "1/2",
                    restarts: 0,
                  }),
                  healthRow(context, "pods", "ok-1", "team-b", {
                    status: "Running",
                    ready: "1/1",
                    restarts: 0,
                  }),
                ]
              : args.kind === "nodes"
                ? [healthRow(context, "nodes", "worker-9", null, { status: "NotReady" })]
                : args.kind === "deployments"
                  ? [
                      healthRow(context, "deployments", "api", "team-a", {
                        status: "Degradado",
                        detail: "1/3 réplicas",
                      }),
                    ]
                  : []
            : args.kind === "pods"
              ? [
                  healthRow(context, "pods", "batch-4", "ops", {
                    status: "Running",
                    detail: "ImagePullBackOff",
                    ready: "0/1",
                  }),
                ]
              : [];
        if (context === "connection-b" && args.kind === "pods")
          return new Promise((resolve) => healthHeld.push(() => resolve([ok(found)])));
        return [ok(found)];
      };
      let podQueries = 0;
      let delayUsed = false;
      let imported = false;
      let reloaded = false;
      let reloadCount = 0;
      let renewed = false;
      const kubectlMemory = {
        historyEnabled: false,
        history: [] as unknown[],
        favorites: [] as unknown[],
        next: 0,
      };
      const kubectlStoreView = () => ({
        historyEnabled: kubectlMemory.historyEnabled,
        history: [...kubectlMemory.history].reverse(),
        favorites: kubectlMemory.favorites,
        warning: null,
      });
      const kubectlPreview = (args: Record<string, unknown>) => {
        const words = args.args as string[];
        const verb = words[0];
        if (verb !== "get" && verb !== "describe" && verb !== "logs") {
          throw (
            "O verbo “" + verb + "” não está na lista de leitura do console (get, describe, logs)."
          );
        }
        if (words.some((word) => word.startsWith("--context"))) {
          throw "A flag --context não é permitida: o contexto, o kubeconfig, o servidor, a identidade e o namespace são fixados pelo DimKube.";
        }
        const argv = [
          "--kubeconfig=<kubeconfig da conexão>",
          "--context=" + (args.connectionId as string),
          "--namespace=" + (args.namespace as string),
          ...words,
        ];
        return {
          path: "C:\\Program Files\\Rancher Desktop\\bin\\kubectl.exe",
          origin: "path",
          connectionId: args.connectionId,
          context: args.connectionId,
          namespace: args.namespace,
          argv,
          display:
            "kubectl " +
            argv.map((word) => (/^[\w@%+=:,./-]+$/.test(word) ? word : '"' + word + '"')).join(" "),
        };
      };
      root.__TAURI_INTERNALS__ = {
        invoke: async (command, args = {}) => {
          if (command.startsWith("session_state_")) {
            const answer = await (
              window as unknown as {
                __sessionRpc: (
                  from: number,
                  command: string,
                  args: unknown,
                ) => Promise<{ view?: unknown; error?: string }>;
              }
            ).__sessionRpc(install, command, args);
            if (answer.error !== undefined) throw answer.error;
            return answer.view;
          }
          if (
            command.startsWith("preferences_") ||
            command.startsWith("workspace_") ||
            command.startsWith("protection_")
          ) {
            const answer = await (
              window as unknown as {
                __preferencesRpc: (
                  from: number,
                  command: string,
                  args: unknown,
                ) => Promise<{ view?: unknown; error?: string }>;
              }
            ).__preferencesRpc(install, command, args);
            if (answer.error !== undefined) throw answer.error;
            return answer.view;
          }
          // The lane of the ticket tells the Health screen from the table; the request replaces `args` below.
          const lane = (args.ticket as { lane?: string } | undefined)?.lane;
          if (command === "list_resources" || command === "list_custom_resources")
            args = args.request as Record<string, unknown>;
          root.__fixtureCalls.push(command);
          root.__fixtureRequests.push({ command, args });
          if (command === "cancel_queries") return;
          if (command === "watch_start") {
            const limit = (window as unknown as { __watchLimit?: string }).__watchLimit;
            if (limit && String(args.consumer).startsWith("detail:")) throw limit;
            const shared = (window as unknown as { __watchStarts: string[] }).__watchStarts;
            shared.push(String(args.consumer));
            return {
              id: "watch-" + shared.length,
              shared: shared.length > 1,
              consumers: shared.length,
            };
          }
          if (command === "watch_stop" || command === "watch_refresh") return 0;
          if (command === "logs_start") {
            const limit = (window as unknown as { __logsLimit?: string }).__logsLimit;
            if (limit) throw limit;
            const request = args.request as {
              sources: { reference: ResourceRef; container: string }[];
            };
            return {
              id: "logs-1",
              sources: request.sources.map((source, index) => ({
                index,
                namespace: source.reference.namespace,
                pod: source.reference.name,
                container: source.container,
              })),
            };
          }
          if (command === "logs_sources") {
            const ref = args.reference as ResourceRef;
            const containers = [
              { name: "app", kind: "container" },
              { name: "sidecar", kind: "container" },
            ];
            const pod = (name: string, uid: string) => ({
              reference: {
                connectionId: ref.connectionId,
                group: "",
                version: "v1",
                resource: "pods",
                namespace: ref.namespace,
                name,
                uid,
              },
              containers,
            });
            return {
              pods:
                ref.resource === "pods"
                  ? [pod(ref.name, ref.uid)]
                  : [pod("web-abc-1", "uid-1"), pod("web-abc-2", "uid-2")],
              truncated: false,
              note: null,
            };
          }
          if (command === "export_logs") {
            (window as unknown as { __exported?: string }).__exported = String(args.content);
            return "logs.txt";
          }
          if (command === "logs_stop") return;
          if (command === "logs_poll") {
            return new Promise((resolve) => {
              const root = window as unknown as {
                __watchQueue: Record<string, unknown[]>;
                __watchWake: Record<string, () => void>;
              };
              const next = () => {
                const queue = (root.__watchQueue.logs ??= []);
                if (queue.length > 0) {
                  // A spent wake-up must not swallow the next answer.
                  delete root.__watchWake.logs;
                  resolve(queue.shift());
                } else root.__watchWake.logs = next;
              };
              next();
            });
          }
          if (command === "watch_poll") {
            // The test pushes answers per consumer; a poll waits for the next one, like a long poll.
            const consumer = String(args.consumer);
            return new Promise((resolve) => {
              const next = () => {
                const root = window as unknown as {
                  __watchQueue: Record<string, unknown[]>;
                  __watchWake: Record<string, () => void>;
                };
                const queue = (root.__watchQueue[consumer] ??= []);
                if (queue.length > 0) resolve(queue.shift());
                else root.__watchWake[consumer] = next;
              };
              next();
            });
          }
          if (command === "get_resource_relations") {
            const ref = args.reference as ResourceRef;
            const owner = (name: string, uid: string, state: string, found: boolean) => ({
              kind: "ReplicaSet",
              name,
              namespace: ref.namespace,
              uid,
              state,
              via: "ownerReferences",
              controller: found,
              reference: found
                ? {
                    connectionId: ref.connectionId,
                    group: "apps",
                    version: "v1",
                    resource: "replicasets",
                    namespace: ref.namespace,
                    name,
                    uid,
                  }
                : null,
            });
            // A test asks for the references of a Pod spec; the rest of the tests
            // keep the sections they always had.
            const spec = (window as unknown as { __relationReferences?: boolean })
              .__relationReferences;
            const named = (
              kind: string,
              resource: string,
              name: string,
              state: string,
              via: string,
            ) => ({
              kind,
              name,
              namespace: ref.namespace,
              uid: state === "found" ? name + "-uid" : null,
              state,
              via,
              controller: false,
              reference:
                state === "found"
                  ? {
                      connectionId: ref.connectionId,
                      group: "",
                      version: "v1",
                      resource,
                      namespace: ref.namespace,
                      name,
                      uid: name + "-uid",
                    }
                  : null,
            });
            const references = {
              id: "references",
              items: [
                named(
                  "ServiceAccount",
                  "serviceaccounts",
                  "web-sa",
                  "found",
                  "spec.serviceAccountName",
                ),
                named("Secret", "secrets", "registry-pull", "skipped", "spec.imagePullSecrets"),
                named("ConfigMap", "configmaps", "web-config", "found", "spec.volumes"),
                named("Secret", "secrets", "web-tls", "skipped", "spec.volumes"),
                named(
                  "PersistentVolumeClaim",
                  "persistentvolumeclaims",
                  "web-data",
                  "missing",
                  "spec.volumes",
                ),
                named(
                  "ConfigMap",
                  "configmaps",
                  "locked-config",
                  "denied",
                  "spec.containers.envFrom",
                ),
              ],
              truncated: false,
              note: null,
              error: null,
              denied: false,
            };
            return {
              reference: ref,
              sections: [
                {
                  id: "owners",
                  items: [
                    owner("web-abc", "rs-uid", "found", true),
                    owner("web-old", "old-uid", "uid-mismatch", false),
                  ],
                  truncated: false,
                  note: null,
                  error: null,
                  denied: false,
                },
                {
                  id: "owned",
                  items: [],
                  truncated: false,
                  note: "Dependentes não são procurados para este tipo: o servidor não filtra por proprietário e varrer outros tipos seria amplo demais.",
                  error: null,
                  denied: false,
                },
                ...(spec ? [references] : []),
              ],
            };
          }
          if (command === "get_metrics") {
            const ref = args.reference as ResourceRef;
            const forced = (window as unknown as { __metricsState?: string }).__metricsState;
            const none = { cpuNano: null, memoryBytes: null };
            const figures = (cpuNano: number | null, memoryBytes: number | null) => ({
              cpuNano,
              memoryBytes,
            });
            const MI = 1024 * 1024;
            const base = {
              reference: ref,
              state: "available",
              message: null,
              collectedAt: "2026-10-26T12:00:00Z",
              windowSeconds: 15,
              containers: [],
              usage: none,
              usagePartial: false,
              requests: none,
              limits: none,
              allocatable: none,
              capacity: none,
            };
            if (forced) {
              const messages: Record<string, string> = {
                "api-missing":
                  "A API de métricas (metrics.k8s.io) não existe neste cluster: instale ou habilite o metrics-server. Nenhum valor é mostrado.",
                denied: "Sem permissão para ler as métricas deste objeto.",
                "not-collected": "O cluster ainda não coletou métricas deste objeto.",
                unavailable: "A API de métricas não respondeu no prazo. Nenhum valor é mostrado.",
              };
              return {
                ...base,
                state: forced,
                message: messages[forced],
                collectedAt: null,
                windowSeconds: null,
              };
            }
            if (ref.resource === "nodes") {
              return {
                ...base,
                usage: figures(850_000_000, 6000 * MI),
                allocatable: figures(3_920_000_000, 15_500 * MI),
                capacity: figures(4_000_000_000, 16 * 1024 * MI),
              };
            }
            return {
              ...base,
              containers: [
                {
                  name: "app",
                  kind: "container",
                  reported: true,
                  usage: figures(20_000_000, 100 * MI),
                  requests: figures(100_000_000, 128 * MI),
                  limits: figures(500_000_000, 256 * MI),
                },
                {
                  name: "sidecar",
                  kind: "container",
                  reported: true,
                  usage: figures(5_000_000, 30 * MI),
                  requests: figures(50_000_000, null),
                  limits: none,
                },
              ],
              usage: figures(25_000_000, 130 * MI),
              requests: figures(150_000_000, null),
            };
          }
          if (command === "get_problems") {
            const ref = args.reference as ResourceRef;
            const clean = (window as unknown as { __problemsClean?: boolean }).__problemsClean;
            return {
              reference: ref,
              kind: "Pod",
              observations: clean
                ? []
                : [
                    {
                      id: "container/app/waiting",
                      severity: "error",
                      summary: "O container app está aguardando: CrashLoopBackOff.",
                      evidence: [
                        {
                          source: "status.containerStatuses[app].state.waiting.reason",
                          value: "CrashLoopBackOff",
                        },
                        {
                          source: "status.containerStatuses[app].state.waiting.message",
                          value: "back-off 2m40s restarting failed container",
                        },
                      ],
                      hypotheses: [
                        {
                          text: "O processo do container pode estar falhando ao iniciar ou logo depois (comando, variáveis, arquivos montados ou dependências).",
                          check:
                            "Ler os logs da instância anterior (seção Logs) e conferir o código de saída do último encerramento.",
                        },
                      ],
                    },
                    {
                      id: "container/app/restarts",
                      severity: "warning",
                      summary: "O container app foi reiniciado 5 vez(es).",
                      evidence: [
                        { source: "status.containerStatuses[app].restartCount", value: "5" },
                        {
                          source: "status.containerStatuses[app].lastState.terminated.reason",
                          value: "Error",
                        },
                        {
                          source: "status.containerStatuses[app].lastState.terminated.exitCode",
                          value: "1",
                        },
                      ],
                      hypotheses: [],
                    },
                    {
                      id: "event/BackOff",
                      severity: "warning",
                      summary: "O cluster registrou eventos de aviso BackOff (7 ocorrência(s)).",
                      evidence: [
                        { source: "event.reason", value: "BackOff" },
                        { source: "event.count (soma)", value: "7" },
                        {
                          source: "event.message (mais recente)",
                          value: "Back-off restarting failed container app",
                        },
                      ],
                      hypotheses: [
                        {
                          text: "O container pode estar reiniciando repetidamente com espera crescente.",
                          check:
                            "Ler os logs da instância anterior e o estado dos containers acima.",
                        },
                      ],
                    },
                  ],
              truncated: false,
              analyzed: [
                "status.phase, status.reason",
                "status.conditions (PodScheduled, Initialized, Ready)",
                "status.containerStatuses, initContainerStatuses e ephemeralContainerStatuses (aguardando, encerrado, reinícios, pronto)",
                "metadata.deletionTimestamp",
                "eventos do tipo Warning ligados ao objeto",
              ],
              eventsError: null,
              eventsPartial: false,
            };
          }
          if (command === "locate_kubectl") {
            const binaryPath = args.binaryPath as string | null;
            return {
              path: binaryPath ?? "C:\\Program Files\\Rancher Desktop\\bin\\kubectl.exe",
              origin: binaryPath ? "configured" : "path",
              version: {
                gitVersion: "v1.37.1",
                major: "1",
                minor: "37",
                platform: "windows/amd64",
                tested: true,
              },
            };
          }
          if (command === "preview_kubectl") return kubectlPreview(args);
          if (command === "kubectl_store") return kubectlStoreView();
          if (command === "kubectl_history_enable") {
            kubectlMemory.historyEnabled = args.enabled as boolean;
            return kubectlStoreView();
          }
          if (command === "kubectl_history_delete") {
            kubectlMemory.history = kubectlMemory.history.filter(
              (item) => (item as { id: string }).id !== args.id,
            );
            return kubectlStoreView();
          }
          if (command === "kubectl_history_clear") {
            kubectlMemory.history = [];
            return kubectlStoreView();
          }
          if (command === "kubectl_favorite_save") {
            kubectlMemory.favorites.push({
              id: "f" + ++kubectlMemory.next,
              name: args.name,
              args: args.args,
            });
            return kubectlStoreView();
          }
          if (command === "kubectl_favorite_delete") {
            kubectlMemory.favorites = kubectlMemory.favorites.filter(
              (item) => (item as { id: string }).id !== args.id,
            );
            return kubectlStoreView();
          }
          if (command === "kubectl_run") {
            const preview = kubectlPreview(args);
            (window as unknown as { __kubectlStarted?: unknown }).__kubectlStarted = args;
            const recorded = Boolean(args.record) && kubectlMemory.historyEnabled;
            if (recorded) {
              kubectlMemory.history.push({
                id: "h" + ++kubectlMemory.next,
                at: 1_800_000_000 + kubectlMemory.next,
                context: "prod",
                namespace: args.namespace,
                args: args.args,
              });
            }
            return { id: "kubectl-1", preview, recorded };
          }
          if (command === "kubectl_cancel") {
            (window as unknown as { __kubectlCancelled?: string }).__kubectlCancelled = String(
              args.id,
            );
            const wake = (window as unknown as { __watchWake: Record<string, () => void> })
              .__watchWake.kubectl;
            wake?.();
            return;
          }
          if (command === "kubectl_release") return;
          if (command === "kubectl_poll") {
            // The test pushes the answers; a poll waits for the next one, like a long poll.
            return new Promise((resolve) => {
              const root = window as unknown as {
                __watchQueue: Record<string, unknown[]>;
                __watchWake: Record<string, () => void>;
              };
              const next = () => {
                const queue = (root.__watchQueue.kubectl ??= []);
                if (queue.length > 0) {
                  delete root.__watchWake.kubectl;
                  resolve(queue.shift());
                } else root.__watchWake.kubectl = next;
              };
              next();
            });
          }
          if (command === "list_custom_resources") {
            const target = args.target as { group: string; plural: string };
            const clusterScoped = scenario === "custom-cluster";
            const api = {
              group: target.group,
              version: "v1",
              plural: target.plural,
              kind: "Widget",
              scope: clusterScoped ? "Cluster" : "Namespaced",
              servedVersions: ["v1", "v1beta1"],
            };
            return (args.contexts as string[]).map((context) =>
              scenario === "custom-removed"
                ? {
                    context,
                    ok: false,
                    rows: [],
                    error: `O CRD ${target.plural}.${target.group} não existe neste cluster: foi removido ou não está instalado.`,
                    partial: false,
                    denied: false,
                    continuation: null,
                    api: null,
                  }
                : {
                    context,
                    ok: true,
                    rows: ["widget-a", "widget-b"].map((name) => {
                      const namespace = clusterScoped
                        ? null
                        : ((args.namespace as string | null) ?? "fixture-team");
                      return {
                        reference: {
                          connectionId: context,
                          group: target.group,
                          version: "v1",
                          resource: target.plural,
                          namespace,
                          name,
                          uid: `${name}-uid`,
                        },
                        uid: `${name}-uid`,
                        name,
                        namespace,
                        status: name === "widget-a" ? "Pronto" : "Não pronto",
                        detail:
                          "Kind: Widget; versão: v1; geração: 2; labels: 1; proprietários: 0; finalizers: 0",
                        ready: null,
                        restarts: null,
                        ageSeconds: 120,
                      };
                    }),
                    error: null,
                    partial: false,
                    denied: false,
                    continuation: null,
                    api,
                  },
            );
          }
          if (command === "rollout_history") {
            return {
              paused: false,
              currentRevision: 3,
              revisions: [
                {
                  revision: 3,
                  replicaSet: "web-3",
                  images: ["web:3"],
                  changeCause: "bump to 3",
                  created: "2026-10-03T10:00:00Z",
                  current: true,
                },
                {
                  revision: 2,
                  replicaSet: "web-2",
                  images: ["web:2"],
                  changeCause: null,
                  created: "2026-10-02T10:00:00Z",
                  current: false,
                },
              ],
              partial: false,
              historyLimit: 10,
            };
          }
          if (command === "rollback_deployment") {
            return {
              state: "applied",
              message:
                "Reversão pedida para a revisão " +
                args.revision +
                ": o template do Pod foi restaurado.",
              details: [],
              resourceVersion: "103",
            };
          }
          if (command === "workload_plan") {
            return {
              kind: "Deployment",
              replicas: 2,
              paused: false,
              scalable: true,
              restartable: true,
              hpas: [{ name: "web-hpa", min: 2, max: 8, current: 2, desired: 3 }],
              hpasError: null,
              hpasPartial: false,
            };
          }
          if (command === "scale_workload") {
            if (!args.confirmHpa)
              return {
                state: "hpa",
                message:
                  "Um HPA controla as réplicas. Confirme para escalar mesmo assim. Nada foi gravado.",
                details: [{ field: "web-hpa", message: "mín. 2 · máx. 8" }],
                resourceVersion: null,
              };
            return {
              state: "applied",
              message: "Escala pedida: de 2 para " + args.replicas + " réplica(s).",
              details: [],
              resourceVersion: "101",
            };
          }
          if (command === "restart_workload") {
            return {
              state: "applied",
              message: "Reinício pedido: o controlador criará novos Pods.",
              details: [],
              resourceVersion: "102",
            };
          }
          if (command === "port_forward_plan") {
            const ref = args.reference as ResourceRef;
            if (ref.resource === "services")
              return {
                kind: "service",
                ports: [
                  { name: "http", port: 80, protocol: "TCP", target: "8080", endpoints: 2 },
                  { name: "admin", port: 81, protocol: "TCP", target: "admin", endpoints: 0 },
                ],
                pod: "web-abc",
                problem: null,
              };
            return {
              kind: "pod",
              ports: [
                { name: "http", port: 8080, protocol: "TCP", target: "app", endpoints: null },
                { name: null, port: 9090, protocol: "TCP", target: "sidecar", endpoints: null },
              ],
              pod: ref.name,
              problem: null,
            };
          }
          if (command === "port_forward_open") {
            const request = args.request as {
              reference: ResourceRef;
              remotePort: number;
              localPort: number;
              address: string;
              follow?: boolean;
            };
            // Port 8080 is held by another program on this synthetic machine.
            if (request.localPort === 8080)
              throw (
                "A porta " +
                request.address +
                ":8080 já está em uso por outro programa. Escolha outra porta ou deixe o DimKube escolher uma livre."
              );
            const service = request.reference.resource === "services";
            const win = window as unknown as { __forwards?: Record<string, unknown>[] };
            const opened = {
              id: "pf-" + ((win.__forwards?.length ?? 0) + 1),
              reference: request.reference,
              kind: service ? "service" : "pod",
              pod: service ? "web-abc" : request.reference.name,
              podUid: service ? "uid-web-abc" : request.reference.uid,
              remotePort: service ? 8080 : request.remotePort,
              servicePort: service ? request.remotePort : null,
              address: request.address,
              localPort: request.localPort || 51313,
              state: "listening",
              message: null,
              issue: null,
              active: 1,
              total: 3,
              failed: 0,
              bytesIn: 4096,
              bytesOut: 512,
              follow: Boolean(request.follow),
              switches: 0,
              history: [],
            };
            win.__forwards = [...(win.__forwards ?? []), opened];
            return opened;
          }
          if (command === "port_forward_list") {
            const win = window as unknown as { __forwards?: Record<string, unknown>[] };
            return win.__forwards ?? [];
          }
          if (command === "port_forward_reconnect_plan") {
            const win = window as unknown as {
              __forwards?: Record<string, unknown>[];
              __busy?: number[];
            };
            const old = (win.__forwards ?? []).find((item) => item.id === args.id)!;
            return {
              id: args.id,
              kind: old.kind,
              pod: old.pod,
              podUid: "uid-recreated",
              previousPod: old.pod,
              previousPodUid: old.podUid,
              samePod: false,
              remotePort: old.remotePort,
              servicePort: old.servicePort,
              address: old.address,
              previousLocalPort: old.localPort,
              previousPortFree: !(win.__busy ?? []).includes(old.localPort as number),
            };
          }
          if (command === "port_forward_reconnect") {
            const request = args.request as { id: string; podUid: string; localPort: number };
            const win = window as unknown as {
              __forwards?: Record<string, unknown>[];
              __busy?: number[];
            };
            if (request.localPort !== 0 && (win.__busy ?? []).includes(request.localPort))
              throw (
                "A porta 127.0.0.1:" +
                request.localPort +
                " já está em uso por outro programa. Escolha outra porta ou deixe o DimKube escolher uma livre."
              );
            const old = (win.__forwards ?? []).find((item) => item.id === request.id)!;
            const fresh = {
              ...old,
              id: "pf-" + (100 + (win.__forwards?.length ?? 0)),
              podUid: request.podUid,
              localPort: request.localPort || 51400,
              state: "listening",
              message: null,
              issue: null,
              active: 0,
              total: 0,
              failed: 0,
              bytesIn: 0,
              bytesOut: 0,
              switches: 0,
              history: [],
            };
            win.__forwards = (win.__forwards ?? []).filter((item) => item.id !== request.id);
            win.__forwards.push(fresh);
            return fresh;
          }
          if (command === "port_forward_probe") {
            const win = window as unknown as {
              __forwards?: Record<string, unknown>[];
              __probeFixed?: boolean;
            };
            const item = (win.__forwards ?? []).find((entry) => entry.id === args.id)!;
            if (win.__probeFixed) {
              item.issue = null;
              item.message = null;
              return {
                ok: true,
                message:
                  "O túnel até o Pod " + item.pod + " abriu e a porta 8080 não foi recusada.",
                forward: item,
              };
            }
            return { ok: false, message: item.message, forward: item };
          }
          if (command === "port_forward_saved_plan" || command === "port_forward_saved_start") {
            // The saved forwards live in the preferences backend; the plan is made up from them.
            const asked =
              command === "port_forward_saved_plan" ? args.id : (args.request as { id: string }).id;
            const answer = await (
              window as unknown as {
                __preferencesRpc: (
                  from: number,
                  command: string,
                  args: unknown,
                ) => Promise<{ view?: { preferences: { forwards: Record<string, unknown>[] } } }>;
              }
            ).__preferencesRpc(install, "preferences_get", undefined);
            const item = answer.view?.preferences.forwards.find((entry) => entry.id === asked);
            if (!item) throw "Port-forward salvo desconhecido ou já removido.";
            const win = window as unknown as {
              __forwards?: Record<string, unknown>[];
              __busy?: number[];
              __savedPod?: { pod: string; uid: string };
            };
            const target = win.__savedPod ?? { pod: "web-abc", uid: "uid-web-abc" };
            const service = item.kind === "service";
            if (command === "port_forward_saved_plan") {
              return {
                id: item.id,
                connectionId: "connection-a",
                kind: item.kind,
                pod: service ? target.pod : item.name,
                podUid: target.uid,
                remotePort: service ? 8080 : item.remotePort,
                servicePort: service ? item.remotePort : null,
                address: item.address,
                localPort: item.localPort,
                localPortFree: !(win.__busy ?? []).includes(item.localPort as number),
                follow: item.follow,
              };
            }
            const request = args.request as { podUid: string; localPort: number };
            if (request.podUid !== target.uid)
              throw (
                "O Pod que receberia o tráfego mudou desde que você revisou (confirmado " +
                request.podUid +
                ", agora " +
                target.uid +
                "). Verifique o destino de novo antes de reconectar."
              );
            const opened = {
              id: "pf-" + (200 + (win.__forwards?.length ?? 0)),
              reference: {
                connectionId: "connection-a",
                group: "",
                version: "v1",
                resource: service ? "services" : "pods",
                namespace: item.namespace,
                name: item.name,
                uid: service ? "connection-a-svc-uid" : target.uid,
              },
              kind: item.kind,
              pod: service ? target.pod : item.name,
              podUid: target.uid,
              remotePort: service ? 8080 : item.remotePort,
              servicePort: service ? item.remotePort : null,
              address: item.address,
              localPort: request.localPort || 51500,
              state: "listening",
              message: null,
              issue: null,
              active: 0,
              total: 0,
              failed: 0,
              bytesIn: 0,
              bytesOut: 0,
              follow: item.follow,
              switches: 0,
              history: [],
            };
            win.__forwards = [...(win.__forwards ?? []), opened];
            return opened;
          }
          if (command === "port_forward_close") {
            const win = window as unknown as { __forwards?: Record<string, unknown>[] };
            win.__forwards = (win.__forwards ?? []).filter((item) => item.id !== args.id);
            return;
          }
          if (command === "diagnose_environment" || command === "diagnose_connection") {
            // Reports are made up here (the Rust tests prove how the real ones are made); a test
            // may replace them, or make the call fail, through `window.__diagnosis`.
            const plan = (
              window as unknown as {
                __diagnosis?: {
                  environment?: unknown;
                  connections?: Record<string, unknown>;
                  fail?: boolean;
                };
              }
            ).__diagnosis;
            if (plan?.fail) throw new Error("synthetic backend failure with a secret-looking text");
            const check = (
              id: string,
              status: string,
              code: string,
              value: string | null = null,
            ) => ({ id, status, code, value, scope: null });
            if (command === "diagnose_environment") {
              return (
                plan?.environment ?? {
                  platform: "windows",
                  verdict: "warn",
                  checks: [
                    check("connections", "ok", "connections-loaded", "2"),
                    check("kubectl", "warn", "kubectl-missing"),
                    check("shells", "ok", "shells-found", "2"),
                    check("proxy", "ok", "proxy-none"),
                  ],
                }
              );
            }
            const id = args.connectionId as string;
            return (
              plan?.connections?.[id] ?? {
                connectionId: id,
                via: "direct",
                verdict: "ok",
                steps: [
                  check("source", "ok", "source-ready"),
                  check("authentication", "ok", "auth-direct"),
                  check("plugin", "skipped", "not-applicable"),
                  check("address", "ok", "server-ok", "cluster.example:6443"),
                  check("proxy", "ok", "proxy-none"),
                  check("dns", "ok", "dns-ok", "1"),
                  { ...check("tcp", "ok", "tcp-ok", "cluster.example:6443"), scope: "private" },
                  check("api", "ok", "api-ok", "v1.35.2"),
                ],
              }
            );
          }
          if (command === "terminal_dependencies") {
            // The programs outside the app: kubectl and Helm found, the Azure CLI only as a
            // launcher script, the rest missing. A journey may replace the answer.
            const override = (root as unknown as { __dependencies?: unknown }).__dependencies;
            if (override !== undefined) return override;
            const wanted: Array<[string, string, string, string, string | null]> = [
              ["kubectl", "kubectl", "kubectl", "found", "C:\\Program Files\\Tools\\kubectl.exe"],
              ["helm", "Helm", "helm", "found", "C:\\Program Files\\Helm\\helm.exe"],
              ["aws", "AWS CLI", "cloud-cli", "missing", null],
              ["gcloud", "Google Cloud CLI", "cloud-cli", "missing", null],
              ["az", "Azure CLI", "cloud-cli", "script", "C:\\Azure CLI\\wbin\\az.cmd"],
              [
                "aws-iam-authenticator",
                "AWS IAM Authenticator",
                "credential-plugin",
                "missing",
                null,
              ],
              ["gke-gcloud-auth-plugin", "GKE auth plugin", "credential-plugin", "missing", null],
              ["kubelogin", "kubelogin (Azure AD)", "credential-plugin", "missing", null],
            ];
            return wanted.map(([id, label, role, status, path]) => ({
              id,
              label,
              role,
              status,
              path,
            }));
          }
          if (command === "terminal_shells") {
            return [
              {
                id: "pwsh",
                label: "PowerShell 7",
                path: "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
                default: true,
              },
              {
                id: "cmd",
                label: "Prompt de Comando",
                path: "C:\\WINDOWS\\System32\\cmd.exe",
                default: false,
              },
            ];
          }
          if (command === "terminal_open_container") return "term-container-1";
          // A shell pointed at a context, and a Pod a controller shortcut picked.
          if (command === "terminal_open_scoped") return "term-scoped-1";
          if (command === "terminal_open_workload") {
            if (scenario === "no-ready-pod")
              throw "Nenhum Pod pronto é controlado por este recurso. Nada foi aberto.";
            return { id: "pty-7", pod: "web-5d8c9f-abcde", container: "app" };
          }
          if (command === "terminal_open_local") return "term-1";
          if (command === "terminal_poll") {
            const polled = (root as unknown as { __terminalPolls?: number }).__terminalPolls ?? 0;
            (root as unknown as { __terminalPolls?: number }).__terminalPolls = polled + 1;
            // The first answer carries the output; after that the poll waits, like the backend's.
            if (polled > 0) return new Promise(() => undefined);
            const text =
              (root as unknown as { __terminalText?: string }).__terminalText ??
              "\u001b[32mPS C:\\Users\\Ana Maria>\u001b[0m ready\r\n";
            return {
              seq: 1,
              state: "running",
              exitCode: null,
              signal: null,
              message: null,
              data: btoa(text),
              lost: 0,
              closed: false,
            };
          }
          if (
            command === "terminal_write" ||
            command === "terminal_resize" ||
            command === "terminal_close"
          )
            return;
          if (command === "delete_batch_start") {
            return { id: "batch-1", total: (args.items as unknown[]).length };
          }
          if (command === "delete_batch_poll") {
            const polls = (root as unknown as { __batchPolls?: number }).__batchPolls ?? 0;
            (root as unknown as { __batchPolls?: number }).__batchPolls = polls + 1;
            const items = (args.items as ResourceRef[] | undefined) ?? [];
            void items;
            const total = args.total as number;
            const done = polls >= 1;
            return {
              total,
              done,
              cancelled: false,
              results: done
                ? Array.from({ length: total - (args.after as number) }, (_, offset) => ({
                    index: (args.after as number) + offset,
                    resource: "pods",
                    namespace: "fixture-team",
                    name: "pod-from-a",
                    outcome: {
                      state: "deleted",
                      message: "Excluído: o servidor confirmou a remoção.",
                      details: [],
                      resourceVersion: null,
                    },
                  }))
                : [],
            };
          }
          if (command === "delete_batch_cancel" || command === "delete_batch_release") return;
          if (command === "delete_resource") {
            return {
              state: "deleted",
              message: "Excluído: o servidor confirmou a remoção.",
              details: [],
              resourceVersion: null,
            };
          }
          if (command === "create_job_from_cronjob") {
            return {
              state: "applied",
              message: "Job report-manual-abcde criado a partir do CronJob. Acompanhe o resultado.",
              details: [],
              resourceVersion: "11",
              created: { name: "report-manual-abcde", uid: "job-uid" },
            };
          }
          if (command === "rollout_status" && (args.reference as ResourceRef).resource === "jobs") {
            const polls = (root as unknown as { __jobPolls?: number }).__jobPolls ?? 0;
            (root as unknown as { __jobPolls?: number }).__jobPolls = polls + 1;
            const done = polls >= 1;
            return {
              subject: "job",
              state: done ? "complete" : "progressing",
              summary: done
                ? "Concluído: 1 de 1 execução(ões) com sucesso."
                : "0 de 1 concluída(s), 1 ativa(s), 0 falha(s).",
              desired: 1,
              updated: done ? 1 : 0,
              ready: done ? 0 : 1,
              available: 0,
              conditions: [],
            };
          }
          if (command === "rollout_status") {
            const polls = (root as unknown as { __rolloutPolls?: number }).__rolloutPolls ?? 0;
            (root as unknown as { __rolloutPolls?: number }).__rolloutPolls = polls + 1;
            const done = polls >= 1;
            return {
              subject: "rollout",
              state: done ? "complete" : "progressing",
              summary: done ? "Rollout concluído." : "1 de 3 réplicas atualizadas.",
              desired: 3,
              updated: done ? 3 : 1,
              ready: done ? 3 : 1,
              available: done ? 3 : 1,
              conditions: [
                { type: "Progressing", status: "True", reason: "ReplicaSetUpdated", message: null },
              ],
            };
          }
          if (command === "review_create") {
            // A stand-in for the backend review (covered in Rust): the type, the name and the
            // namespace are read from simple lines, and markers stand for the refusals.
            const yaml = args.yaml as string;
            const context = args.namespace as string | null;
            const kind = /^kind: (\w+)/m.exec(yaml)?.[1] ?? null;
            const apiVersion = /^apiVersion: (\S+)/m.exec(yaml)?.[1] ?? null;
            const name = /^ {2}name: (\S+)/m.exec(yaml)?.[1] ?? null;
            const own = /^ {2}namespace: (\S+)/m.exec(yaml)?.[1] ?? null;
            const refuse = (code: string, message: string, path: string | null) => ({
              valid: false,
              changed: false,
              issues: [{ severity: "error", code, message, line: null, column: null, path }],
              changes: [],
              changesTruncated: false,
              sensitive: false,
              target: null,
            });
            if (yaml.includes("BROKEN"))
              return {
                ...refuse("syntax", "YAML inválido: bloco não fechado", null),
                issues: [
                  {
                    severity: "error",
                    code: "syntax",
                    message: "YAML inválido: bloco não fechado",
                    line: 1,
                    column: 1,
                    path: null,
                  },
                ],
              };
            if (!kind || !apiVersion) return refuse("kind", "kind é obrigatório.", "kind");
            if (!name) return refuse("name", "metadata.name é obrigatório.", "metadata.name");
            if (own && context && own !== context)
              return refuse(
                "namespace-mismatch",
                `O YAML pede o namespace ${own}, mas o namespace aberto é ${context}.`,
                "metadata.namespace",
              );
            const namespace = own ?? context;
            if (!namespace)
              return refuse(
                "namespace-required",
                "Escolha um namespace no menu ou informe metadata.namespace.",
                "metadata.namespace",
              );
            const secret = kind === "Secret";
            return {
              valid: true,
              changed: true,
              issues: [],
              changes: [
                {
                  path: "metadata.name",
                  op: "added",
                  before: null,
                  after: JSON.stringify(name),
                  masked: false,
                  ignored: false,
                },
                {
                  path: "metadata.namespace",
                  op: "added",
                  before: null,
                  after: JSON.stringify(namespace),
                  masked: false,
                  ignored: false,
                },
                {
                  path: "data.chave",
                  op: "added",
                  before: null,
                  after: secret ? null : '"valor"',
                  masked: secret,
                  ignored: false,
                },
              ],
              changesTruncated: false,
              sensitive: secret,
              target: { apiVersion, kind, name, namespace, scope: "namespaced" },
            };
          }
          if (command === "create_resource") {
            const yaml = args.yaml as string;
            const dryRun = args.dryRun as boolean;
            const kind = /^kind: (\w+)/m.exec(yaml)?.[1] ?? "ConfigMap";
            const apiVersion = /^apiVersion: (\S+)/m.exec(yaml)?.[1] ?? "v1";
            const name = /^ {2}name: (\S+)/m.exec(yaml)?.[1] ?? "x";
            const namespace =
              /^ {2}namespace: (\S+)/m.exec(yaml)?.[1] ?? (args.namespace as string | null);
            const target = { apiVersion, kind, name, namespace, scope: "namespaced" };
            const answer = (state: string, message: string, details: unknown[] = []) => ({
              state,
              message,
              details,
              resourceVersion: state === "applied" ? "501" : null,
              created: state === "applied" ? { name, uid: "created-uid-1" } : null,
              ...(state === "valid" || state === "applied" ? { target } : {}),
            });
            if (yaml.includes("INVALID"))
              return answer("invalid", "O servidor recusou o conteúdo enviado. Nada foi gravado.", [
                { field: "data.chave", message: "Invalid value: INVALID" },
              ]);
            if (yaml.includes("EXISTS"))
              return answer(
                "exists",
                "Já existe um recurso com este tipo, nome e namespace. Nada foi sobrescrito.",
              );
            if (dryRun)
              return answer("valid", "O servidor aceitou o YAML (dry-run). Nada foi gravado.");
            return answer("applied", "Criado: o servidor gravou o recurso.");
          }
          if (command === "review_patch") {
            // A stand-in for the backend review (covered in Rust): each `key: value` line is a
            // field the patch adds; markers stand for the refusals.
            const patch = args.patch as string;
            const refuse = (code: string, message: string) => ({
              valid: false,
              changed: false,
              issues: [{ severity: "error", code, message, line: null, column: null, path: null }],
              changes: [],
              changesTruncated: false,
              sensitive: false,
            });
            if (patch.includes("BROKEN"))
              return refuse("syntax", "YAML inválido: bloco não fechado");
            if (patch.includes("STATUS"))
              return refuse("status", "status é controlado pelo cluster e não pode ser alterado.");
            if (args.strategy === "strategic" && patch.includes("CUSTOM"))
              return refuse(
                "strategic-unsupported",
                "Recursos customizados só aceitam merge patch.",
              );
            const changes = patch.includes("NOCHANGE")
              ? []
              : patch
                  .split("\n")
                  .map((line) => /^\s*([\w.-]+): (.+)$/.exec(line))
                  .filter((found): found is RegExpExecArray => found !== null)
                  .map((found) => ({
                    path: found[1],
                    op: "added",
                    before: null,
                    after: JSON.stringify(found[2]),
                    masked: false,
                    ignored: false,
                  }));
            return {
              valid: true,
              changed: changes.length > 0,
              issues: [],
              changes,
              changesTruncated: false,
              sensitive: false,
            };
          }
          if (command === "apply_patch") {
            const patch = args.patch as string;
            const dryRun = args.dryRun as boolean;
            const answer = (state: string, message: string, details: unknown[] = []) => ({
              state,
              message,
              details,
              resourceVersion: state === "applied" ? "102" : null,
            });
            if (patch.includes("INVALID"))
              return answer("invalid", "O servidor recusou o conteúdo enviado. Nada foi gravado.", [
                { field: "spec.x", message: "Invalid value: INVALID" },
              ]);
            if (patch.includes("STALE"))
              return answer(
                "stale",
                "O recurso mudou no cluster depois de aberto. Nada foi gravado.",
              );
            if (dryRun)
              return answer("valid", "O servidor aceitou o patch (dry-run). Nada foi gravado.");
            return answer("applied", "Aplicado: o servidor gravou as alterações.");
          }
          if (command === "apply_edit") {
            // A stand-in for the backend (covered in Rust): markers in the text pick the answer.
            const edited = args.edited as string;
            const dryRun = args.dryRun as boolean;
            const force = args.forceConflicts as boolean;
            const answer = (state: string, message: string, details: unknown[] = []) => ({
              state,
              message,
              details,
              resourceVersion: state === "applied" ? "101" : null,
            });
            if (edited.includes("INVALID"))
              return answer("invalid", "O servidor recusou o conteúdo enviado. Nada foi gravado.", [
                { field: "spec.x", message: "Invalid value: INVALID" },
              ]);
            if (edited.includes("STALE"))
              return answer(
                "stale",
                "O recurso mudou no cluster depois de aberto. Nada foi gravado.",
              );
            if (dryRun)
              return answer("valid", "O servidor aceitou o YAML (dry-run). Nada foi gravado.");
            if (edited.includes("CONFLICT") && !force)
              return answer(
                "conflict",
                "Outro gerenciador controla campos que você alterou. Nada foi gravado.",
                [{ field: ".spec.x", message: 'conflict with "helm" using v1' }],
              );
            return answer("applied", "Aplicado: o servidor gravou as alterações.");
          }
          if (command === "review_edit") {
            // A stand-in for the backend review (covered in Rust): a marker line stands for a
            // syntax error and any other edit adds one label.
            const edited = args.edited as string;
            const original = args.original as string;
            if (edited.includes("BROKEN")) {
              return {
                valid: false,
                changed: false,
                issues: [
                  {
                    severity: "error",
                    code: "syntax",
                    message: "YAML inválido: bloco não fechado",
                    line: edited.split("\n").findIndex((line) => line.includes("BROKEN")) + 1,
                    column: 1,
                    path: null,
                  },
                ],
                changes: [],
                changesTruncated: false,
                sensitive: false,
              };
            }
            const changes =
              edited === original
                ? []
                : [
                    {
                      path: "metadata.labels.tier",
                      op: "added",
                      before: null,
                      after: '"front"',
                      masked: false,
                      ignored: false,
                    },
                  ];
            return {
              valid: true,
              changed: changes.length > 0,
              issues: [],
              changes,
              changesTruncated: false,
              sensitive: false,
            };
          }
          if (command === "get_resource_detail") {
            // A test sets the sentence the backend answers with (the object is gone, ...).
            const refusal = (window as unknown as { __detailRefusal?: string }).__detailRefusal;
            if (refusal) throw refusal;
            if (scenario === "detail-recreated")
              throw "O recurso foi recriado. Abra o recurso novamente pela listagem.";
            const ref = args.reference as ResourceRef;
            if (ref.resource === "helmreleases") {
              // The metadata of the record and its history; never the release payload.
              const parsed = /^sh.helm.release.v1.(.+).v([0-9]+)$/.exec(ref.name);
              const release = parsed ? parsed[1] : ref.name;
              const latest = parsed ? Number(parsed[2]) : 1;
              const history =
                scenario === "helm-history-denied"
                  ? { revisionsError: "Sem permissão para listar secrets em dev-cluster" }
                  : {
                      revisions: Array.from({ length: latest }, (_, index) => ({
                        revision: latest - index,
                        status: index === 0 ? "deployed" : "superseded",
                        updated: `2026-10-21T11:${String(10 + latest - index).padStart(2, "0")}:00Z`,
                      })),
                    };
              return {
                reference: ref,
                kind: "HelmRelease",
                yaml: `apiVersion: meta.k8s.io/v1
kind: PartialObjectMetadata
metadata:
  name: ${ref.name}
  namespace: ${ref.namespace}
  uid: ${ref.uid}
  labels:
    owner: helm
    name: ${release}
    version: "${latest}"
    status: deployed
`,
                metadata: {
                  name: ref.name,
                  uid: ref.uid,
                  namespace: ref.namespace,
                  labels: {
                    owner: "helm",
                    name: release,
                    version: String(latest),
                    status: "deployed",
                  },
                },
                conditions: [],
                events: [],
                eventsError: null,
                eventsPartial: false,
                ...history,
              };
            }
            const kind = {
              pods: "Pod",
              deployments: "Deployment",
              statefulsets: "StatefulSet",
              replicasets: "ReplicaSet",
              daemonsets: "DaemonSet",
              jobs: "Job",
              cronjobs: "CronJob",
              nodes: "Node",
              endpointslices: "EndpointSlice",
              ingresses: "Ingress",
              networkpolicies: "NetworkPolicy",
              configmaps: "ConfigMap",
              serviceaccounts: "ServiceAccount",
              persistentvolumeclaims: "PersistentVolumeClaim",
              persistentvolumes: "PersistentVolume",
              storageclasses: "StorageClass",
              horizontalpodautoscalers: "HorizontalPodAutoscaler",
              poddisruptionbudgets: "PodDisruptionBudget",
              roles: "Role",
              clusterroles: "ClusterRole",
              rolebindings: "RoleBinding",
              clusterrolebindings: "ClusterRoleBinding",
              secrets: "Secret",
              services: "Service",
              namespaces: "Namespace",
              events: "Event",
              customresourcedefinitions: "CustomResourceDefinition",
              ingressclasses: "IngressClass",
              priorityclasses: "PriorityClass",
              runtimeclasses: "RuntimeClass",
              csidrivers: "CSIDriver",
              csinodes: "CSINode",
              volumeattachments: "VolumeAttachment",
              volumeattributesclasses: "VolumeAttributesClass",
              leases: "Lease",
              limitranges: "LimitRange",
              resourcequotas: "ResourceQuota",
              podtemplates: "PodTemplate",
              certificatesigningrequests: "CertificateSigningRequest",
              validatingwebhookconfigurations: "ValidatingWebhookConfiguration",
              mutatingwebhookconfigurations: "MutatingWebhookConfiguration",
              validatingadmissionpolicies: "ValidatingAdmissionPolicy",
              validatingadmissionpolicybindings: "ValidatingAdmissionPolicyBinding",
              widgets: "Widget",
            }[ref.resource];
            const detail = {
              reference: ref,
              kind,
              containers:
                ref.resource === "pods" && !ref.group
                  ? [
                      { name: "app", kind: "container" },
                      { name: "sidecar", kind: "container" },
                      { name: "init-db", kind: "init" },
                    ]
                  : undefined,
              yaml: `apiVersion: ${ref.group ? ref.group + "/" : ""}${ref.version}\nkind: ${kind}\nmetadata:\n  name: ${ref.name}\n  uid: ${ref.uid}\n`,
              metadata: {
                name: ref.name,
                uid: ref.uid,
                namespace: ref.namespace,
                labels: { app: "web" },
                annotations: { note: "synthetic" },
                ownerReferences: [{ name: "owner", uid: "parent-uid" }],
              },
              conditions: [
                {
                  type: "Ready",
                  status: "False",
                  reason: "Waiting",
                  message: "Aguardando réplica",
                },
              ],
              events:
                scenario === "detail-denied"
                  ? []
                  : [
                      {
                        type: "Warning",
                        reason: "BackOff",
                        message: "Tentando novamente",
                        count: 3,
                        lastTimestamp: "2026-10-22T12:00:00Z",
                        involvedObject: {
                          apiVersion: ref.group ? `${ref.group}/${ref.version}` : ref.version,
                          kind,
                          name: ref.name,
                          namespace: ref.namespace,
                          uid: ref.uid,
                        },
                      },
                    ],
              eventsError:
                scenario === "detail-denied" ? "Acesso negado pelo cluster (HTTP 403)." : null,
              eventsPartial: scenario === "detail-partial",
            };
            if (ref.resource === "endpointslices") {
              detail.conditions = [];
              detail.yaml +=
                "addressType: IPv6\nports:\n  - port: 8080\n    protocol: TCP\nendpoints:\n  - addresses: [2001:db8::1]\n    conditions:\n      ready: false\n      serving: true\n      terminating: true\n    nodeName: worker-1\n    zone: zone-a\n";
            }
            if (ref.resource === "ingresses") {
              detail.conditions = [];
              detail.yaml +=
                "spec:\n  ingressClassName: nginx\n  rules:\n    - host: web.example.test\n      http:\n        paths:\n          - path: /\n            pathType: Prefix\n            backend:\n              service:\n                name: web\n                port:\n                  name: http\n  tls:\n    - secretName: web-tls\nstatus:\n  loadBalancer:\n    ingress:\n      - ip: 192.0.2.1\n";
            }
            if (ref.resource === "secrets") {
              detail.conditions = [];
              detail.events = [];
              detail.yaml += "type: Opaque\ndata:\n  synthetic: c3ludGhldGljLW9ubHk=\n";
            }
            if (ref.resource === "horizontalpodautoscalers") {
              detail.yaml +=
                "spec:\n  scaleTargetRef:\n    kind: Deployment\n    name: web\n  metrics:\n    - type: Resource\n";
            }
            if (ref.resource === "clusterroles") {
              detail.conditions = [];
              detail.yaml +=
                "aggregationRule:\n  clusterRoleSelectors:\n    - matchLabels:\n        synthetic: selector\nrules:\n  - apiGroups:\n      - ''\n    resources:\n      - secrets\n    resourceNames:\n      - synthetic-name\n    verbs:\n      - get\n  - nonResourceURLs:\n      - /healthz\n    verbs:\n      - get\n";
            }
            if (ref.resource === "rolebindings") {
              detail.conditions = [];
              detail.yaml +=
                "roleRef:\n  apiGroup: rbac.authorization.k8s.io\n  kind: ClusterRole\n  name: view\nsubjects:\n  - kind: User\n    name: synthetic-user\n  - kind: Group\n    name: synthetic-group\n  - kind: ServiceAccount\n    name: synthetic-sa\n    namespace: team-a\n";
            }
            if (ref.resource === "clusterrolebindings") {
              detail.conditions = [];
              detail.yaml +=
                "roleRef:\n  apiGroup: rbac.authorization.k8s.io\n  kind: ClusterRole\n  name: view\nsubjects:\n  - kind: User\n    name: synthetic-user\n  - kind: Group\n    name: synthetic-group\n  - kind: ServiceAccount\n    name: synthetic-sa\n    namespace: team-a\n";
            }
            if (ref.resource === "customresourcedefinitions") {
              detail.conditions = [];
              detail.yaml +=
                "spec:\n  group: example.com\n  scope: Namespaced\n  names:\n    kind: Widget\n    plural: widgets\n  conversion:\n    strategy: Webhook\n    webhook:\n      clientConfig:\n        url: https://synthetic-conversion.invalid/convert\n  versions:\n    - name: v1\n      served: true\n      storage: true\n";
            }
            if (ref.resource === "widgets") {
              detail.conditions = [
                { type: "Ready", status: "True", reason: "Synced", message: "sincronizado" },
              ];
              detail.yaml +=
                "spec:\n  size: 3\n  endpoint: https://synthetic-operator.invalid\nstatus:\n  conditions:\n    - type: Ready\n      status: 'True'\n";
            }
            if (ref.resource === "events") {
              detail.conditions = [];
              detail.events = [];
              detail.yaml +=
                "type: Warning\nreason: BackOff\nmessage: synthetic-event-message\ncount: 4\nlastTimestamp: '2026-10-21T11:59:00Z'\ninvolvedObject:\n  kind: Pod\n  name: web-1\n";
            }
            if (ref.resource === "roles") {
              detail.yaml +=
                "rules:\n  - apiGroups:\n      - ''\n    resources:\n      - pods\n    verbs:\n      - get\n      - list\n";
            }
            if (ref.resource === "poddisruptionbudgets") {
              detail.yaml +=
                "spec:\n  minAvailable: 50%\n  selector:\n    matchLabels:\n      app: web\n";
            }
            if (ref.resource === "storageclasses") {
              detail.conditions = [];
              detail.yaml +=
                "provisioner: ebs.csi.aws.com\nparameters:\n  secretName: synthetic-parameter\nmountOptions:\n  - synthetic-option\n";
            }
            if (ref.resource === "persistentvolumes") {
              detail.conditions = [];
              detail.yaml +=
                "spec:\n  claimRef:\n    name: data\n  storageClassName: fast\n  nfs:\n    path: /synthetic\nstatus:\n  phase: Bound\n";
            }
            if (ref.resource === "persistentvolumeclaims") {
              detail.conditions = [];
              detail.yaml +=
                "spec:\n  volumeName: pv-1\n  storageClassName: fast\nstatus:\n  phase: Bound\n";
            }
            if (ref.resource === "serviceaccounts") {
              detail.conditions = [];
              detail.yaml +=
                "automountServiceAccountToken: true\nsecrets:\n  - name: do-not-resolve\nimagePullSecrets:\n  - name: registry\n";
            }
            if (ref.resource === "configmaps") {
              detail.conditions = [];
              detail.yaml +=
                "immutable: true\ndata:\n  app.conf: |\n    linha 1\n    linha 2 çã\nbinaryData:\n  file.bin: AP8=\n";
            }
            if (ref.resource === "networkpolicies") {
              detail.conditions = [];
              detail.yaml +=
                "spec:\n  podSelector: {}\n  policyTypes: [Ingress, Egress]\n  ingress: []\n  egress:\n    - {}\n";
            }
            const classYaml: Record<string, string> = {
              ingressclasses:
                "spec:\n  controller: k8s.io/ingress-nginx\n  parameters:\n    kind: IngressParameters\n    name: external-lb\n    namespace: synthetic-private-ns\n",
              priorityclasses:
                "value: 1000000\npreemptionPolicy: Never\ndescription: synthetic-private-description\n",
              runtimeclasses:
                "handler: runsc\noverhead:\n  podFixed:\n    cpu: 250m\nscheduling:\n  nodeSelector:\n    sandbox: synthetic-private-label\n",
              csidrivers:
                "spec:\n  attachRequired: true\n  tokenRequests:\n    - audience: synthetic-private-audience\n",
              csinodes:
                "spec:\n  drivers:\n    - name: ebs.csi.aws.com\n      nodeID: synthetic-private-node-id\n",
              volumeattachments:
                "spec:\n  attacher: ebs.csi.aws.com\n  nodeName: worker-1\n  source:\n    persistentVolumeName: pv-1\nstatus:\n  attached: true\n",
              volumeattributesclasses:
                "driverName: ebs.csi.aws.com\nparameters:\n  iops: '16000'\n  throughput: synthetic-private-throughput\n",
              leases:
                "spec:\n  holderIdentity: node-1_abc\n  leaseDurationSeconds: 15\n  acquireTime: synthetic-private-acquire\n",
              limitranges:
                "spec:\n  limits:\n    - type: Container\n      default:\n        cpu: synthetic-private-cpu\n",
              resourcequotas:
                "spec:\n  hard:\n    pods: '10'\n  scopeSelector:\n    matchExpressions:\n      - scopeName: PriorityClass\n        operator: In\n        values: [synthetic-private-priority]\n",
              certificatesigningrequests:
                "spec:\n  request: synthetic-private-csr-request\n  signerName: kubernetes.io/kube-apiserver-client\n  username: jane\n  usages:\n    - client auth\nstatus:\n  certificate: synthetic-private-certificate\n",
              validatingwebhookconfigurations:
                "webhooks:\n  - name: pods.example.com\n    clientConfig:\n      url: https://synthetic-private-webhook-url.example.com/validate\n      caBundle: synthetic-private-cabundle\n    namespaceSelector:\n      matchLabels:\n        team: synthetic-private-selector\n",
              mutatingwebhookconfigurations:
                "webhooks:\n  - name: defaults.example.com\n    clientConfig:\n      service:\n        namespace: synthetic-private-ns\n        name: defaults-svc\n        path: /synthetic-private-service-path\n      caBundle: synthetic-private-cabundle\n",
              validatingadmissionpolicies:
                "spec:\n  failurePolicy: Fail\n  validations:\n    - expression: object.spec.replicas <= 5 && 'synthetic-private-cel-expression' != ''\n",
              validatingadmissionpolicybindings:
                "spec:\n  policyName: replica-limit.example.com\n  validationActions: [Deny, Audit]\n  paramRef:\n    name: synthetic-private-param-name\n",
              podtemplates:
                "template:\n  spec:\n    containers:\n      - name: app\n        command: [synthetic-private-command]\n        env:\n          - name: TOKEN\n            value: synthetic-private-env-value\n    restartPolicy: Always\n",
            };
            if (classYaml[ref.resource]) {
              detail.conditions = [];
              detail.yaml += classYaml[ref.resource];
            }
            if (scenario === "detail-delayed")
              return new Promise((resolve) => {
                root.__releaseFixture = () => resolve(detail);
              });
            return detail;
          }
          if (command === "list_connections") {
            if (scenario === "missing-default") throw "Arquivo kubeconfig não encontrado.";
            return rows;
          }
          if (command === "get_app_config")
            return {
              timeoutSeconds: 10,
              contextDeadlineSeconds: 30,
              supportedMin: 34,
              supportedMax: 37,
              pageSize: 500,
              maxPages: 20,
            };
          if (command === "trust_connections") {
            rows = rows.map((row) =>
              (args.ids as string[]).includes(row.id) ? { ...row, trusted: true } : row,
            );
            return rows;
          }
          if (command === "renew_authentication") {
            if (scenario === "renew-ipc-error") throw "Não foi possível renovar a autenticação.";
            renewed = true;
            rows = rows.map((row) => ({ ...row }));
            return rows;
          }
          if (command === "reload_connections") {
            reloadCount++;
            if (scenario === "reload-ipc-error") throw "Não foi possível recarregar as fontes.";
            reloaded = true;
            const error =
              scenario === "reload-error" && reloadCount === 1
                ? "O kubeconfig contém YAML inválido."
                : null;
            rows = rows.map((row) => ({ ...row, trusted: false, error }));
            if (scenario === "reload-changed")
              rows = [
                {
                  id: "connection-new",
                  name: "staging",
                  source: "fixture-a/config",
                  trusted: false,
                  current: false,
                },
              ];
            return { connections: rows, errors: error ? [error] : [] };
          }
          if (command === "import_kubeconfig") {
            if (scenario === "cancel") return null;
            if (scenario === "import-error") throw "O kubeconfig contém YAML inválido.";
            if (scenario === "reimport-namespace") {
              imported = true;
              rows = rows.map((row) => ({ ...row, trusted: false }));
              return rows;
            }
            rows = [
              ...rows.filter((row) => row.id !== "connection-b"),
              {
                id: "connection-b",
                name: "prod",
                source: "fixture-b/config",
                trusted: false,
                current: false,
              },
            ];
            return rows;
          }
          if (command === "get_cluster_version")
            return {
              context: args.context,
              major: "1",
              minor: "34",
              gitVersion: "v1.34.0",
              supported: true,
            };
          if (command === "list_resources" && args.kind === "helmreleases") {
            // One row per release (the latest revision); the reference names its record.
            const releases = [
              {
                name: "web",
                namespace: "team-a",
                revision: 3,
                status: "deployed",
                stored: 3,
                age: 3600,
              },
              {
                name: "db",
                namespace: "team-a",
                revision: 1,
                status: "failed",
                stored: 1,
                age: 7200,
              },
              {
                name: "cache",
                namespace: "team-b",
                revision: 5,
                status: "pending-upgrade",
                stored: 5,
                age: 60,
              },
              {
                name: "old",
                namespace: "team-b",
                revision: 2,
                status: "superseded",
                stored: 2,
                age: 86400,
              },
            ].filter((release) => !args.namespace || release.namespace === args.namespace);
            return (args.contexts as string[]).map((context) => {
              if (scenario === "helm-denied" || scenario === "helm-absent")
                return {
                  context,
                  ok: false,
                  rows: [],
                  partial: false,
                  denied: scenario === "helm-denied",
                  continuation: null,
                  error:
                    scenario === "helm-denied"
                      ? "Sem permissão para listar helmreleases em " + context
                      : "O recurso solicitado não foi encontrado na API do cluster (HTTP 404).",
                };
              return {
                context,
                ok: true,
                error: null,
                partial: false,
                denied: false,
                continuation: null,
                rows:
                  scenario === "helm-empty"
                    ? []
                    : releases.map((release) => ({
                        reference: {
                          connectionId: context,
                          group: "",
                          version: "v1",
                          resource: "helmreleases",
                          namespace: release.namespace,
                          name: `sh.helm.release.v1.${release.name}.v${release.revision}`,
                          uid: `uid-${release.name}-${release.revision}`,
                        },
                        uid: `uid-${release.name}-${release.revision}`,
                        name: release.name,
                        namespace: release.namespace,
                        status: release.status,
                        detail: `Revisões guardadas: ${release.stored}`,
                        ready: String(release.revision),
                        restarts: null,
                        ageSeconds: release.age,
                      })),
              };
            });
          }
          if (command === "list_resources" && scenario === "health" && lane === "health")
            return healthAnswer(args as { kind: string; contexts: string[] });
          if (command === "list_resources") {
            if (args.kind === "pods") podQueries++;
            const clusterClasses: Record<
              string,
              { group: string; name: string; status: string; detail: string; namespace?: string }
            > = {
              ingressclasses: {
                group: "networking.k8s.io",
                name: "nginx",
                status: "Sim",
                detail:
                  "Controlador: k8s.io/ingress-nginx; parâmetros: IngressParameters/external-lb",
              },
              priorityclasses: {
                group: "scheduling.k8s.io",
                name: "critical",
                status: "1000000",
                detail: "Padrão global: Não; preempção: Never",
              },
              runtimeclasses: {
                group: "node.k8s.io",
                name: "gvisor",
                status: "runsc",
                detail: "Overhead: declarado; nodeSelector: 1; tolerations: 2",
              },
              csidrivers: {
                group: "storage.k8s.io",
                name: "ebs.csi.aws.com",
                status: "Sim",
                detail:
                  "Informações do Pod: Não; capacidade: Sim; fsGroupPolicy: File; modos: Persistent, Ephemeral",
              },
              csinodes: {
                group: "storage.k8s.io",
                name: "worker-1",
                status: "2",
                detail: "Drivers: ebs.csi.aws.com, efs.csi.aws.com",
              },
              volumeattachments: {
                group: "storage.k8s.io",
                name: "csi-0a1b2c",
                status: "Sim",
                detail: "Attacher: ebs.csi.aws.com; nó: worker-1; volume: pv-1; erro: Não",
              },
              volumeattributesclasses: {
                group: "storage.k8s.io",
                name: "gold",
                status: "ebs.csi.aws.com",
                detail: "Parâmetros declarados: 2",
              },
              leases: {
                group: "coordination.k8s.io",
                namespace: "team-a",
                name: "kube-scheduler",
                status: "node-1_abc",
                detail: "Duração: 15 s; transições: 3; renovada: 2026-11-14T10:00:00Z",
              },
              limitranges: {
                group: "",
                namespace: "team-a",
                name: "defaults",
                status: "2",
                detail:
                  "Tipos: Container, PersistentVolumeClaim; campos declarados: default, defaultRequest, max, min",
              },
              resourcequotas: {
                group: "",
                namespace: "team-a",
                name: "compute",
                status: "2",
                detail: "Uso: pods 3/10, requests.cpu 1500m/4; escopos: nenhum",
              },
              podtemplates: {
                group: "",
                namespace: "team-a",
                name: "web-template",
                status: "2",
                detail: "Containers de init: 1; volumes: 2; política de reinício: Always",
              },
              certificatesigningrequests: {
                group: "certificates.k8s.io",
                name: "jane",
                status: "Approved,Issued",
                detail:
                  "Signatário: kubernetes.io/kube-apiserver-client; usuário: jane; grupos: 2; usos: client auth, digital signature; validade pedida: 3600 s",
              },
              validatingwebhookconfigurations: {
                group: "admissionregistration.k8s.io",
                name: "pod-policy.example.com",
                status: "2",
                detail:
                  "failurePolicy: Fail, Ignore; sideEffects: None; timeout: 5 s, 10 s; matchPolicy: Equivalent; regras: 3; operações: CREATE, UPDATE",
              },
              mutatingwebhookconfigurations: {
                group: "admissionregistration.k8s.io",
                name: "defaults.example.com",
                status: "1",
                detail:
                  "failurePolicy: Fail; sideEffects: NoneOnDryRun; timeout: 10 s; matchPolicy: Equivalent; reinvocationPolicy: IfNeeded; regras: 1; operações: CREATE",
              },
              validatingadmissionpolicies: {
                group: "admissionregistration.k8s.io",
                name: "replica-limit.example.com",
                status: "Fail",
                detail: "Validações: 2; variáveis: 1; paramKind: ReplicaLimit; regras: 1",
              },
              validatingadmissionpolicybindings: {
                group: "admissionregistration.k8s.io",
                name: "replica-limit-binding.example.com",
                status: "Deny, Audit",
                detail: "Política: replica-limit.example.com; paramRef: declarado",
              },
            };
            // One row per decision a CSR can be in, for the journey that reads them side by side.
            const csrStates = [
              {
                name: "ops-pending",
                status: "Pending",
                detail:
                  "Signatário: kubernetes.io/kubelet-serving; usuário: system:node:worker-1; grupos: 2; usos: digital signature, server auth; validade pedida: não informada",
              },
              {
                name: "dev-approved",
                status: "Approved",
                detail:
                  "Signatário: kubernetes.io/kube-apiserver-client; usuário: dev; grupos: 1; usos: client auth; validade pedida: 86400 s",
              },
              {
                name: "jane",
                status: "Approved,Issued",
                detail:
                  "Signatário: kubernetes.io/kube-apiserver-client; usuário: jane; grupos: 2; usos: client auth, digital signature; validade pedida: 3600 s",
              },
              {
                name: "intruder",
                status: "Denied",
                detail:
                  "Signatário: example.com/custom; usuário: —; grupos: 0; usos: nenhum; validade pedida: não informada",
              },
              {
                name: "broken-signer",
                status: "Failed",
                detail:
                  "Signatário: example.com/custom; usuário: svc; grupos: 0; usos: key encipherment; validade pedida: 600 s",
              },
            ];
            const classKind = clusterClasses[args.kind as string];
            const rowUid = (context: string, name: string) =>
              scenario === "csr-states" ? `${context}-${name}-uid` : `${context}-uid`;
            if (classKind) {
              return (args.contexts as string[]).map((context) => {
                if (scenario === "class-denied" || scenario === "class-absent")
                  return {
                    context,
                    ok: false,
                    rows: [],
                    partial: false,
                    denied: scenario === "class-denied",
                    continuation: null,
                    error:
                      scenario === "class-denied"
                        ? `Sem permissão para listar ${args.kind}.`
                        : "O recurso solicitado não foi encontrado na API do cluster (HTTP 404).",
                  };
                return {
                  context,
                  ok: true,
                  error: null,
                  partial: false,
                  denied: false,
                  continuation: null,
                  rows:
                    scenario === "class-empty"
                      ? []
                      : (scenario === "csr-states" && args.kind === "certificatesigningrequests"
                          ? csrStates.map((state) => ({ ...classKind, ...state }))
                          : [classKind]
                        ).map((classKind) => ({
                          reference: {
                            connectionId: context,
                            group: classKind.group,
                            version: "v1",
                            resource: args.kind as string,
                            namespace: classKind.namespace ?? null,
                            name: classKind.name,
                            uid: rowUid(context, classKind.name),
                          },
                          uid: rowUid(context, classKind.name),
                          name: classKind.name,
                          namespace: classKind.namespace ?? null,
                          status: classKind.status,
                          detail: classKind.detail,
                          ready: null,
                          restarts: null,
                          ageSeconds: 10,
                        })),
                };
              });
            }
            if (scenario === "namespace-rbac" && (args.kind === "namespaces" || !args.namespace)) {
              return (args.contexts as string[]).map((context) => ({
                context,
                ok: false,
                rows: [],
                error: "Sem permissão para listar recursos neste escopo.",
                denied: true,
                continuation: null,
                partial: false,
              }));
            }
            if (
              args.kind === "statefulsets" &&
              (scenario === "statefulset-denied" || scenario === "statefulset-absent")
            ) {
              return (args.contexts as string[]).map((context) => ({
                context,
                ok: false,
                rows: [],
                partial: false,
                denied: scenario === "statefulset-denied",
                continuation: null,
                error:
                  scenario === "statefulset-denied"
                    ? "Sem permissão para listar statefulsets."
                    : "O recurso solicitado não foi encontrado na API do cluster (HTTP 404).",
              }));
            }
            if (
              args.kind === "replicasets" &&
              (scenario === "replicaset-denied" || scenario === "replicaset-absent")
            ) {
              return (args.contexts as string[]).map((context) => ({
                context,
                ok: false,
                rows: [],
                partial: false,
                denied: scenario === "replicaset-denied",
                continuation: null,
                error:
                  scenario === "replicaset-denied"
                    ? "Sem permissão para listar replicasets."
                    : "O recurso solicitado não foi encontrado na API do cluster (HTTP 404).",
              }));
            }
            if (
              args.kind === "daemonsets" &&
              (scenario === "daemonset-denied" || scenario === "daemonset-absent")
            ) {
              return (args.contexts as string[]).map((context) => ({
                context,
                ok: false,
                rows: [],
                partial: false,
                denied: scenario === "daemonset-denied",
                continuation: null,
                error:
                  scenario === "daemonset-denied"
                    ? "Sem permissão para listar daemonsets."
                    : "O recurso solicitado não foi encontrado na API do cluster (HTTP 404).",
              }));
            }
            if (args.kind === "jobs" && (scenario === "job-denied" || scenario === "job-absent")) {
              return (args.contexts as string[]).map((context) => ({
                context,
                ok: false,
                rows: [],
                partial: false,
                denied: scenario === "job-denied",
                continuation: null,
                error:
                  scenario === "job-denied"
                    ? "Sem permissão para listar jobs."
                    : "O recurso solicitado não foi encontrado na API do cluster (HTTP 404).",
              }));
            }
            if (
              args.kind === "cronjobs" &&
              (scenario === "cronjob-denied" || scenario === "cronjob-absent")
            ) {
              return (args.contexts as string[]).map((context) => ({
                context,
                ok: false,
                rows: [],
                partial: false,
                denied: scenario === "cronjob-denied",
                continuation: null,
                error:
                  scenario === "cronjob-denied"
                    ? "Sem permissão para listar cronjobs."
                    : "O recurso solicitado não foi encontrado na API do cluster (HTTP 404).",
              }));
            }
            if (
              args.kind === "endpointslices" &&
              (scenario === "endpointslice-denied" || scenario === "endpointslice-absent")
            ) {
              return (args.contexts as string[]).map((context) => ({
                context,
                ok: false,
                rows: [],
                partial: false,
                denied: scenario === "endpointslice-denied",
                continuation: null,
                error:
                  scenario === "endpointslice-denied"
                    ? "Sem permissão para listar endpointslices."
                    : "O recurso solicitado não foi encontrado na API do cluster (HTTP 404).",
              }));
            }
            if (
              args.kind === "ingresses" &&
              (scenario === "ingress-denied" || scenario === "ingress-absent")
            ) {
              return (args.contexts as string[]).map((context) => ({
                context,
                ok: false,
                rows: [],
                partial: false,
                denied: scenario === "ingress-denied",
                continuation: null,
                error:
                  scenario === "ingress-denied"
                    ? "Sem permissão para listar ingresses."
                    : "O recurso solicitado não foi encontrado na API do cluster (HTTP 404).",
              }));
            }
            if (
              args.kind === "networkpolicies" &&
              (scenario === "networkpolicy-denied" || scenario === "networkpolicy-absent")
            ) {
              return (args.contexts as string[]).map((context) => ({
                context,
                ok: false,
                rows: [],
                partial: false,
                denied: scenario === "networkpolicy-denied",
                continuation: null,
                error:
                  scenario === "networkpolicy-denied"
                    ? "Sem permissão para listar networkpolicies."
                    : "O recurso solicitado não foi encontrado na API do cluster (HTTP 404).",
              }));
            }
            if (
              [
                "configmaps",
                "serviceaccounts",
                "secrets",
                "persistentvolumeclaims",
                "persistentvolumes",
                "storageclasses",
                "horizontalpodautoscalers",
                "poddisruptionbudgets",
                "roles",
                "clusterroles",
                "rolebindings",
                "clusterrolebindings",
                "events",
                "customresourcedefinitions",
              ].includes(args.kind as string) &&
              [
                "hpa-denied",
                "hpa-absent",
                "pdb-denied",
                "pdb-absent",
                "role-denied",
                "role-absent",
                "clusterrole-denied",
                "clusterrole-absent",
                "rolebinding-denied",
                "rolebinding-absent",
                "clusterrolebinding-denied",
                "clusterrolebinding-absent",
                "event-denied",
                "event-absent",
                "crd-denied",
                "crd-absent",
                "sc-denied",
                "sc-absent",
                "pv-denied",
                "pv-absent",
                "pvc-denied",
                "pvc-absent",
                "serviceaccount-denied",
                "serviceaccount-absent",
                "configmap-denied",
                "configmap-absent",
                "secret-denied",
                "secret-absent",
              ].includes(scenario)
            ) {
              return (args.contexts as string[]).map((context) => ({
                context,
                ok: false,
                rows: [],
                partial: false,
                denied: scenario.endsWith("-denied"),
                continuation: null,
                error: scenario.endsWith("-denied")
                  ? `Sem permissão para listar ${args.kind}.`
                  : "O recurso solicitado não foi encontrado na API do cluster (HTTP 404).",
              }));
            }
            if (
              args.kind === "nodes" &&
              (scenario === "node-denied" || scenario === "node-absent")
            ) {
              return (args.contexts as string[]).map((context) => ({
                context,
                ok: false,
                rows: [],
                partial: false,
                denied: scenario === "node-denied",
                continuation: null,
                error:
                  scenario === "node-denied"
                    ? "Sem permissão para listar nodes."
                    : "O recurso solicitado não foi encontrado na API do cluster (HTTP 404).",
              }));
            }
            if (scenario.startsWith("auth-") && !renewed) {
              return (args.contexts as string[]).map((context) => ({
                context,
                ok: false,
                rows: [],
                partial: false,
                denied: false,
                continuation: null,
                error:
                  scenario === "auth-missing"
                    ? "Plugin de autenticação não encontrado. Instale a ferramenta do provedor e confira o PATH do processo DimKube."
                    : scenario === "auth-expired"
                      ? "O plugin devolveu credenciais expiradas. Faça login na ferramenta do provedor fora do DimKube e use Renovar autenticação para tentar novamente."
                      : "O plugin exige um terminal interativo. Faça login fora do DimKube e configure um modo sem terminal antes de recarregar a fonte.",
              }));
            }
            const result: ContextResult[] = (args.contexts as string[]).map((context) => ({
              context,
              ok: true,
              error: null,
              partial: false,
              denied: false,
              continuation: null,
              rows: [
                {
                  reference: null,
                  uid: `${context}-uid`,
                  name:
                    args.kind === "namespaces"
                      ? (scenario === "reimport-namespace" || scenario === "reload-namespace") &&
                        !imported &&
                        !reloaded
                        ? "stale-namespace"
                        : "fixture-team"
                      : args.kind === "customresourcedefinitions"
                        ? "widgets.example.com"
                        : renewed
                          ? "pod-after-renewal"
                          : reloaded
                            ? "pod-after-reload"
                            : context === "connection-a"
                              ? "pod-from-a"
                              : "pod-from-b",
                  namespace: [
                    "namespaces",
                    "nodes",
                    "persistentvolumes",
                    "storageclasses",
                    "clusterroles",
                    "clusterrolebindings",
                    "customresourcedefinitions",
                  ].includes(args.kind as string)
                    ? null
                    : ((args.namespace as string | null) ?? "fixture-team"),
                  status: ["statefulsets", "replicasets", "daemonsets", "secrets"].includes(
                    args.kind as string,
                  )
                    ? null
                    : args.kind === "jobs"
                      ? "Complete"
                      : args.kind === "cronjobs"
                        ? "Suspensos"
                        : args.kind === "nodes"
                          ? "Ready"
                          : args.kind === "endpointslices"
                            ? "IPv6"
                            : args.kind === "ingresses"
                              ? "nginx"
                              : args.kind === "networkpolicies"
                                ? "Ingress, Egress"
                                : ["persistentvolumeclaims", "persistentvolumes"].includes(
                                      args.kind as string,
                                    )
                                  ? "Bound"
                                  : ["rolebindings", "clusterrolebindings"].includes(
                                        args.kind as string,
                                      )
                                    ? "3"
                                    : args.kind === "customresourcedefinitions"
                                      ? "Estabelecido"
                                      : args.kind === "events"
                                        ? "Warning"
                                        : ["roles", "clusterroles"].includes(args.kind as string)
                                          ? "2"
                                          : args.kind === "poddisruptionbudgets"
                                            ? "1"
                                            : args.kind === "horizontalpodautoscalers"
                                              ? "Ativa"
                                              : args.kind === "storageclasses"
                                                ? "Sim"
                                                : args.kind === "serviceaccounts"
                                                  ? "Sim"
                                                  : args.kind === "configmaps"
                                                    ? "Sim"
                                                    : "Running",
                  detail:
                    args.kind === "jobs"
                      ? "2/3 conclusões"
                      : args.kind === "cronjobs"
                        ? "Agenda: @daily; Jobs ativos: 1"
                        : args.kind === "nodes"
                          ? "Agendamento: bloqueado (cordon); Capacidade cpu: 4; Allocatable cpu: 3500m"
                          : args.kind === "endpointslices"
                            ? "Service: web; Endpoints: 2"
                            : args.kind === "ingresses"
                              ? "Hosts: web.example.test; Endereços reportados: 192.0.2.1"
                              : args.kind === "networkpolicies"
                                ? "Pods: todos no namespace; Regras Ingress: 0; Regras Egress: 1"
                                : args.kind === "clusterroles"
                                  ? "Regras: 2; verbos distintos: 3; recursos distintos: 2; URLs não de recurso distintas: 1; agregação: declarada"
                                  : ["rolebindings", "clusterrolebindings"].includes(
                                        args.kind as string,
                                      )
                                    ? "Referência: ClusterRole/view; subjects: 3; usuários: 1; grupos: 1; ServiceAccounts: 1; outros: 0"
                                    : args.kind === "customresourcedefinitions"
                                      ? "Grupo: example.com; kind: Widget; escopo: Namespaced; versões: v1 (servida, armazenada)"
                                      : args.kind === "events"
                                        ? "Motivo: BackOff; objeto: Pod/web-1; ocorrências: 4; última: 2026-10-21T11:59:00Z"
                                        : args.kind === "roles"
                                          ? "Regras: 2; verbos distintos: 3; recursos distintos: 2"
                                          : args.kind === "poddisruptionbudgets"
                                            ? "Mínimo disponível: 50%; máximo indisponível: —; saudáveis: 3 atual, 2 desejado; pods esperados: 4"
                                            : args.kind === "horizontalpodautoscalers"
                                              ? "Alvo: Deployment/web; réplicas: 2 atual, 3 desejado; limites: 2–5; métricas declaradas: 1"
                                              : args.kind === "storageclasses"
                                                ? "Provisionador: ebs.csi.aws.com; recuperação: Delete; vínculo: WaitForFirstConsumer; expansão: Sim"
                                                : args.kind === "persistentvolumes"
                                                  ? "Capacidade: 10Gi; classe: fast; acesso: RWO; recuperação: Retain; claim: team-a/data"
                                                  : args.kind === "persistentvolumeclaims"
                                                    ? "Solicitado: 5Gi; capacidade: 5Gi; classe: fast; acesso: RWO; volume: pv-1"
                                                    : args.kind === "serviceaccounts"
                                                      ? "secrets: 1; imagePullSecrets: 1"
                                                      : args.kind === "configmaps"
                                                        ? "data: 1; binaryData: 1"
                                                        : null,
                  ready: args.kind === "secrets" ? null : "1/1",
                  restarts: args.kind === "secrets" ? null : 0,
                  ageSeconds: 10,
                },
              ],
            }));
            if (args.kind === "pods")
              for (const outcome of result) {
                const row = outcome.rows[0];
                if (scenario === "reference-recreated" && podQueries > 1) row.uid = "new-uid";
                if (scenario === "reference-incomplete") row.uid = null;
                if (scenario === "reference-identity") {
                  row.name = "api";
                  row.uid = "same-uid";
                  row.namespace = "team-a";
                  outcome.rows.push({ ...row, namespace: "team-b", status: "Pending" });
                }
              }
            if (scenario.startsWith("server-page")) {
              const query = args.query as { exactName: string; labelSelector: string } | undefined;
              const cursors = args.cursors as Record<string, string> | undefined;
              for (const outcome of result) {
                const next = !!cursors?.[outcome.context];
                const hasNext =
                  !next &&
                  !(scenario === "server-pages-isolation" && outcome.context === "connection-b");
                outcome.partial = hasNext;
                outcome.continuation = hasNext ? `cursor-${outcome.context}` : null;
                const row = outcome.rows[0];
                row.name = query?.exactName || (next ? "pod-page-two" : "pod-page-one");
                row.uid = `${outcome.context}-${query?.labelSelector || "unfiltered"}-${next ? "two" : "one"}`;
                if (scenario === "server-page-error" && next) {
                  outcome.ok = false;
                  outcome.rows = [];
                  outcome.partial = false;
                  outcome.continuation = null;
                  outcome.error =
                    "A paginação expirou no servidor (HTTP 410). Atualize a consulta para reiniciar.";
                }
              }
              if (scenario === "server-page-delayed" && cursors && Object.keys(cursors).length) {
                // References are constructed below before this reply is released.
                delayUsed = true;
              }
            }
            for (const outcome of result)
              for (const row of outcome.rows) {
                row.reference =
                  row.uid === null
                    ? null
                    : {
                        connectionId: outcome.context,
                        group: [
                          "deployments",
                          "statefulsets",
                          "replicasets",
                          "daemonsets",
                        ].includes(args.kind as string)
                          ? "apps"
                          : ["jobs", "cronjobs"].includes(args.kind as string)
                            ? "batch"
                            : [
                                  "roles",
                                  "clusterroles",
                                  "rolebindings",
                                  "clusterrolebindings",
                                ].includes(args.kind as string)
                              ? "rbac.authorization.k8s.io"
                              : args.kind === "customresourcedefinitions"
                                ? "apiextensions.k8s.io"
                                : args.kind === "poddisruptionbudgets"
                                  ? "policy"
                                  : args.kind === "horizontalpodautoscalers"
                                    ? "autoscaling"
                                    : args.kind === "storageclasses"
                                      ? "storage.k8s.io"
                                      : args.kind === "endpointslices"
                                        ? "discovery.k8s.io"
                                        : ["ingresses", "networkpolicies"].includes(
                                              args.kind as string,
                                            )
                                          ? "networking.k8s.io"
                                          : "",
                        version: args.kind === "horizontalpodautoscalers" ? "v2" : "v1",
                        resource: args.kind as string,
                        namespace: row.namespace,
                        name: row.name!,
                        uid: row.uid!,
                      };
              }
            if (scenario === "transport-isolation") {
              for (const row of result)
                if (row.context === "connection-b") {
                  row.ok = false;
                  row.rows = [];
                  row.error =
                    "Falha de rede ao conectar ao cluster. Confira endereço, DNS, VPN e proxy.";
                }
            }
            if (
              scenario === "slow-peer" &&
              args.kind === "pods" &&
              !args.cursors &&
              (args.contexts as string[]).includes("connection-b")
            ) {
              // The peer cluster answers only when the test says so; the other context never waits for it.
              return new Promise((resolve) => {
                root.__releaseFixture = () => resolve(result);
              });
            }
            if (
              (scenario === "delayed" ||
                (scenario === "namespace-delayed" &&
                  args.kind !== "namespaces" &&
                  !args.namespace) ||
                scenario === "renew-delayed" ||
                scenario === "reload-delayed" ||
                ((scenario === "reimport-namespace" || scenario === "reload-namespace") &&
                  args.kind === "namespaces")) &&
              !delayUsed &&
              (args.contexts as string[]).includes("connection-a")
            ) {
              delayUsed = true;
              return new Promise((resolve) => {
                root.__releaseFixture = () => resolve(result);
              });
            }
            if (
              scenario === "server-page-delayed" &&
              args.cursors &&
              Object.keys(args.cursors as object).length
            ) {
              return new Promise((resolve) => {
                root.__releaseFixture = () => resolve(result);
              });
            }
            return result;
          }
          throw new Error(`Comando inesperado na fixture: ${command}`);
        },
      };
    },
    { scenario, install },
  );
  return backend;
}

/** Import, reload and renew are behind one line ("Ações dos contextos") of the sidebar. */
export async function openContextActions(page: Page) {
  const details = page.locator("details.context-actions");
  if (!(await details.evaluate((element) => (element as HTMLDetailsElement).open))) {
    // By keyboard: a click would make a later script focus() on a button look like a mouse focus.
    await details.locator("summary").focus();
    await page.keyboard.press("Enter");
  }
}

/** The server query and the filters of the loaded rows are behind the "Filtros" button of the toolbar. */
export async function openFilters(page: Page) {
  const button = page.locator('button[aria-controls="list-filters"]');
  if ((await button.getAttribute("aria-expanded")) !== "true") await button.click();
}

/** A person who chose "Seguir o sistema": the one theme that differs from the default (dark). */
export const FOLLOWS_SYSTEM = {
  preferences: structuredClone({ ...DEFAULT_PREFERENCES, theme: "system" as const }),
};

/** The sections of a resource detail are buttons of its own "nav": Overview, Logs, YAML, Events, Actions. */
export async function openSection(page: Page, name: string | RegExp) {
  const nav = page.locator("nav.rd-tabs");
  const button = nav.getByRole(
    "button",
    typeof name === "string" ? { name, exact: true } : { name },
  );
  await button.click();
}
