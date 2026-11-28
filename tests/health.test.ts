// Run with: node --test "tests/*.test.ts"
// The rules of the Health screen. What is observed is a field of a row the cluster
// answered, with the field it came from; a hypothesis comes only through an observed reason, from a
// closed catalog, worded as unconfirmed. Nothing here reads a cluster: rows are synthetic.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { catalogOf, placeholders } from "../src/lib/i18n.ts";
import {
  HEALTH_KINDS,
  HEALTH_RULES,
  HYPOTHESES,
  MAX_LISTED_ITEMS,
  MAX_LISTED_NAMESPACES,
  baseReason,
  buildContextHealth,
  countItems,
  findingsOf,
  itemsIn,
  namespacesOf,
  outcomeOf,
  parseFraction,
  type HealthAnswers,
  type HealthKind,
} from "../src/lib/health.ts";
import { DEFAULT_START_SCREEN, START_SCREENS, isStartScreen } from "../src/lib/start-screen.ts";
import { DEFAULT_PREFERENCES, parsePreferences } from "../src/lib/preferences-contract.ts";
import type { ContextResult, ResourceRow } from "../src/types";

const row = (extra: Partial<ResourceRow> = {}): ResourceRow => ({
  reference: null,
  uid: null,
  name: "x",
  namespace: "team",
  status: null,
  detail: null,
  ready: null,
  restarts: null,
  ageSeconds: 1,
  ...extra,
});

const answer = (rows: ResourceRow[], extra: Partial<ContextResult> = {}): ContextResult => ({
  context: "a",
  ok: true,
  rows,
  error: null,
  partial: false,
  denied: false,
  continuation: null,
  ...extra,
});

const rules = (kind: HealthKind, extra: Partial<ResourceRow>) =>
  findingsOf(kind, row(extra)).map((found) => `${found.rule}:${found.severity}`);

// --- the rules ---------------------------------------------------------------------------------

test("a Pod that is running and ready has nothing to report", () => {
  assert.deepEqual(rules("pods", { status: "Running", ready: "2/2", restarts: 0 }), []);
  assert.deepEqual(rules("pods", { status: "Succeeded", detail: "Completed", ready: "0/1" }), []);
});

test("the phase of a Pod is observed as it is: Failed is an error, Unknown a warning, Pending only information", () => {
  assert.deepEqual(rules("pods", { status: "Failed" }), ["pod-failed:error"]);
  assert.deepEqual(rules("pods", { status: "Unknown" }), ["pod-unknown:warning"]);
  assert.deepEqual(rules("pods", { status: "Pending" }), ["pod-pending:info"]);
  // Pending while a container is being created is a normal moment, not a second finding.
  assert.deepEqual(rules("pods", { status: "Pending", detail: "ContainerCreating" }), [
    "pod-pending:info",
  ]);
  assert.deepEqual(rules("pods", { status: "Pending", detail: "PodInitializing" }), [
    "pod-pending:info",
  ]);
});

test("the reasons of the catalog are errors and the others only a warning, with Init: and the previous state read through", () => {
  for (const reason of [
    "CrashLoopBackOff",
    "ImagePullBackOff",
    "ErrImagePull",
    "InvalidImageName",
    "CreateContainerConfigError",
    "CreateContainerError",
    "RunContainerError",
    "ErrImageNeverPull",
  ]) {
    assert.deepEqual(rules("pods", { status: "Running", detail: reason, ready: "1/1" }), [
      "pod-waiting-error:error",
    ]);
    assert.deepEqual(rules("pods", { status: "Running", detail: `Init:${reason}`, ready: "1/1" }), [
      "pod-waiting-error:error",
    ]);
    assert.deepEqual(
      rules("pods", { status: "Running", detail: `${reason} (OOMKilled)`, ready: "1/1" }),
      ["pod-waiting-error:error"],
    );
  }
  assert.deepEqual(rules("pods", { status: "Running", detail: "OOMKilled", ready: "1/1" }), [
    "pod-container-reason:warning",
  ]);
  assert.deepEqual(rules("pods", { status: "Running", detail: "Init:Error", ready: "0/1" }), [
    "pod-container-reason:warning",
    "pod-not-ready:warning",
  ]);
  assert.equal(baseReason("Init:CrashLoopBackOff (Error)"), "CrashLoopBackOff");
  assert.equal(baseReason("OOMKilled"), "OOMKilled");
});

test("a Pod that is running with fewer ready containers than it has is a warning, and only while running", () => {
  assert.deepEqual(rules("pods", { status: "Running", ready: "1/2" }), ["pod-not-ready:warning"]);
  assert.deepEqual(rules("pods", { status: "Running", ready: "2/2" }), []);
  // Failed and Succeeded Pods are not "not ready": their phase already says what happened.
  assert.deepEqual(rules("pods", { status: "Succeeded", ready: "0/2" }), []);
  assert.deepEqual(rules("pods", { status: "Failed", ready: "0/2" }), ["pod-failed:error"]);
  // A figure that is missing or malformed is never read as zero.
  for (const ready of [null, "", "x", "1/", "/2", "-1/2", "1/2/3", "1 / 2"]) {
    assert.deepEqual(rules("pods", { status: "Running", ready }), [], String(ready));
  }
});

test("restarts are information, only above zero, and a missing count is not a restart", () => {
  assert.deepEqual(rules("pods", { status: "Running", ready: "1/1", restarts: 3 }), [
    "pod-restarted:info",
  ]);
  assert.deepEqual(rules("pods", { status: "Running", ready: "1/1", restarts: 0 }), []);
  assert.deepEqual(rules("pods", { status: "Running", ready: "1/1", restarts: null }), []);
});

test("Deployments follow the three states the row reports, StatefulSets and DaemonSets the ready count", () => {
  assert.deepEqual(rules("deployments", { status: "Disponível", detail: "3/3 réplicas" }), []);
  assert.deepEqual(rules("deployments", { status: "Degradado", detail: "1/3 réplicas" }), [
    "deployment-degraded:error",
  ]);
  assert.deepEqual(rules("deployments", { status: "Progredindo", detail: "2/3 réplicas" }), [
    "deployment-progressing:warning",
  ]);
  assert.deepEqual(rules("deployments", { status: null }), []);
  for (const kind of ["statefulsets", "daemonsets"] as const) {
    assert.deepEqual(rules(kind, { ready: "1/3" }), ["replicas-short:warning"], kind);
    assert.deepEqual(rules(kind, { ready: "3/3" }), [], kind);
    assert.deepEqual(rules(kind, { ready: "0/0" }), [], kind);
    assert.deepEqual(rules(kind, { ready: null }), [], kind);
  }
});

test("Jobs are errors only when a condition says Failed, and Nodes by their Ready condition and the cordon", () => {
  assert.deepEqual(rules("jobs", { status: "Failed" }), ["job-failed:error"]);
  assert.deepEqual(rules("jobs", { status: "FailureTarget" }), ["job-failed:error"]);
  assert.deepEqual(rules("jobs", { status: "Complete" }), []);
  assert.deepEqual(rules("jobs", { status: null }), []);
  assert.deepEqual(rules("nodes", { status: "Ready" }), []);
  assert.deepEqual(rules("nodes", { status: "NotReady" }), ["node-not-ready:error"]);
  assert.deepEqual(rules("nodes", { status: "Unknown" }), ["node-unknown:warning"]);
  assert.deepEqual(
    rules("nodes", {
      status: "Ready",
      detail: "Agendamento: bloqueado (cordon); Capacidade cpu: 4",
    }),
    ["node-cordoned:info"],
  );
  assert.deepEqual(rules("nodes", { status: "Ready", detail: "Agendamento: habilitado" }), []);
});

test("findings of one row come worst first", () => {
  const found = findingsOf(
    "pods",
    row({ status: "Running", detail: "CrashLoopBackOff", ready: "0/1", restarts: 9 }),
  );
  assert.deepEqual(
    found.map((entry) => entry.severity),
    ["error", "warning", "info"],
  );
});

test("every finding carries evidence: the field and the value the row had, and no field is invented", () => {
  const samples: [HealthKind, Partial<ResourceRow>][] = [
    ["pods", { status: "Failed" }],
    ["pods", { status: "Unknown" }],
    ["pods", { status: "Pending", detail: "ImagePullBackOff" }],
    ["pods", { status: "Running", detail: "CrashLoopBackOff", ready: "0/2", restarts: 4 }],
    ["pods", { status: "Running", detail: "OOMKilled", ready: "1/2" }],
    ["deployments", { status: "Degradado", detail: "0/2 réplicas" }],
    ["deployments", { status: "Progredindo", detail: "1/2 réplicas" }],
    ["statefulsets", { ready: "1/2" }],
    ["daemonsets", { ready: "1/2" }],
    ["jobs", { status: "Failed" }],
    ["nodes", { status: "NotReady", detail: "Agendamento: bloqueado (cordon)" }],
    ["nodes", { status: "Unknown" }],
  ];
  const seen = new Set<string>();
  for (const [kind, extra] of samples) {
    const source = row(extra);
    const found = findingsOf(kind, source);
    assert.ok(found.length > 0, `${kind} ${JSON.stringify(extra)}`);
    for (const entry of found) {
      seen.add(entry.rule);
      assert.ok(entry.evidence.length >= 1, `${entry.rule} has no evidence`);
      for (const item of entry.evidence) {
        // A field path (or the row's derived columns), never prose; and a non-empty reported value.
        assert.match(item.source, /^[a-zA-Z][\w.[\]=,← /]*[\w\]]$/, item.source);
        assert.ok(item.value.length > 0 && item.value.trim() === item.value);
      }
      // What is observed is the row's own value: it is one of the values the row held.
      const held = [source.status, source.detail, source.ready, String(source.restarts), "true"];
      assert.ok(
        entry.evidence.some((item) => held.some((value) => value && item.value.includes(value))),
        `${entry.rule}: no evidence value comes from the row`,
      );
    }
  }
  // Every rule of the list is reached by some sample, so none is dead.
  assert.deepEqual([...seen].sort(), [...HEALTH_RULES].sort());
});

test("a hypothesis exists only beside an observed reason, and the catalog is closed", () => {
  const withHypothesis = new Map<string, string>();
  const reasons: [string, string][] = [
    ["CrashLoopBackOff", "crash-loop"],
    ["ImagePullBackOff", "image-pull"],
    ["ErrImagePull", "image-pull"],
    ["InvalidImageName", "image-name"],
    ["CreateContainerConfigError", "config-error"],
    ["CreateContainerError", "create-error"],
    ["RunContainerError", "create-error"],
    ["OOMKilled", "oom"],
  ];
  for (const [reason, expected] of reasons) {
    const found = findingsOf("pods", row({ status: "Running", detail: reason, ready: "1/1" }));
    assert.equal(found.length, 1, reason);
    assert.equal(found[0].hypothesis, expected, reason);
    withHypothesis.set(reason, expected);
  }
  // A reason with no entry in the catalog gets no explanation made up for it.
  assert.equal(
    findingsOf("pods", row({ status: "Running", detail: "ErrImageNeverPull", ready: "1/1" }))[0]
      .hypothesis,
    null,
  );
  assert.equal(
    findingsOf("pods", row({ status: "Running", detail: "Error", ready: "1/1" }))[0].hypothesis,
    null,
  );
  // Without the observed reason there is no hypothesis at all: a clean row has no finding to hang one on.
  assert.deepEqual(findingsOf("pods", row({ status: "Running", ready: "1/1" })), []);
  assert.equal(findingsOf("pods", row({ status: "Failed" }))[0].hypothesis, null);
  assert.equal(findingsOf("jobs", row({ status: "Failed" }))[0].hypothesis, null);
  assert.equal(findingsOf("pods", row({ status: "Pending" }))[0].hypothesis, null);
  assert.equal(findingsOf("nodes", row({ status: "NotReady" }))[0].hypothesis, "node-not-ready");
  assert.equal(findingsOf("nodes", row({ status: "Unknown" }))[0].hypothesis, null);
  assert.equal(
    findingsOf("deployments", row({ status: "Degradado" }))[0].hypothesis,
    "replicas-short",
  );
  assert.equal(findingsOf("statefulsets", row({ ready: "0/2" }))[0].hypothesis, "replicas-short");
  // Every id of the catalog is reached by some observed reason.
  const reached = new Set([...withHypothesis.values(), "node-not-ready", "replicas-short"]);
  assert.deepEqual([...reached].sort(), [...HYPOTHESES].sort());
});

test("every rule and every hypothesis has a sentence in both languages, and a hypothesis is worded as unconfirmed", () => {
  for (const language of ["pt-BR", "en"] as const) {
    const catalog = catalogOf(language);
    for (const rule of HEALTH_RULES) {
      const message = catalog[`health.rule.${rule}` as keyof typeof catalog];
      assert.ok(message, `${language} ${rule}`);
      assert.deepEqual(placeholders(message), ["value"], `${language} ${rule}`);
    }
    for (const id of HYPOTHESES) {
      const text = catalog[`health.hyp.${id}.text` as keyof typeof catalog] as string;
      const check = catalog[`health.hyp.${id}.check` as keyof typeof catalog] as string;
      assert.ok(text && check, `${language} ${id}`);
      assert.deepEqual(placeholders(text), [], id);
      // Never a statement of fact: "pode" / "may", and a thing to check.
      assert.match(
        text,
        language === "en" ? /\bmay\b/ : /\bpode(m)?\b/,
        `${language} ${id}: ${text}`,
      );
      assert.doesNotMatch(
        text,
        language === "en"
          ? /\b(is caused|because of|the cause)\b/i
          : /\b(causado|por causa|a causa)\b/i,
      );
    }
    for (const key of ["health.observed", "health.hypothesis", "health.toCheck"] as const) {
      assert.ok(catalog[key], `${language} ${key}`);
    }
  }
  assert.match(catalogOf("pt-BR")["health.hypothesis"] as string, /não confirmada/);
  assert.match(catalogOf("en")["health.hypothesis"] as string, /unconfirmed/);
});

// --- the state of a context ---------------------------------------------------------------------

const everyKind = (rows: Partial<Record<HealthKind, ResourceRow[]>> = {}): HealthAnswers =>
  Object.fromEntries(HEALTH_KINDS.map((kind) => [kind, answer(rows[kind] ?? [])])) as HealthAnswers;

test("the outcome of a kind is the answer's own: denied, failed, read in part or read", () => {
  assert.deepEqual(outcomeOf(undefined), { state: "waiting" });
  assert.deepEqual(outcomeOf(answer([row(), row()])), {
    state: "read",
    objects: 2,
    partial: false,
  });
  assert.deepEqual(outcomeOf(answer([row()], { partial: true })), {
    state: "read",
    objects: 1,
    partial: true,
  });
  assert.deepEqual(outcomeOf(answer([], { ok: false, denied: true, error: "HTTP 403" })), {
    state: "denied",
  });
  assert.deepEqual(outcomeOf(answer([], { ok: false, error: "refused" })), {
    state: "failed",
    error: "refused",
  });
});

test("a context is reading until every kind answered, then read, partial, denied or failed", () => {
  assert.equal(buildContextHealth("a", {}).state, "reading");
  const first: HealthAnswers = { nodes: answer([]) };
  assert.equal(buildContextHealth("a", first).state, "reading");
  assert.equal(buildContextHealth("a", everyKind()).state, "read");
  // Asked again while the old answers are kept: still reading, and the old items stay.
  const old = everyKind({ pods: [row({ name: "p", status: "Failed" })] });
  const again = buildContextHealth("a", old, new Set<HealthKind>(["pods"]));
  assert.equal(again.state, "reading");
  assert.equal(again.items.length, 1);
  // One kind refused: partial, and the others still count.
  const denied = { ...everyKind({ pods: [row({ name: "p", status: "Failed" })] }) };
  denied.jobs = answer([], { ok: false, denied: true, error: "HTTP 403" });
  const partial = buildContextHealth("a", denied);
  assert.equal(partial.state, "partial");
  assert.deepEqual(partial.denied, ["jobs"]);
  assert.equal(partial.items.length, 1);
  // One kind cut at the page limit: partial as well, with the kind named.
  const cut = { ...everyKind(), pods: answer([row()], { partial: true }) };
  const limited = buildContextHealth("a", cut);
  assert.equal(limited.state, "partial");
  assert.deepEqual(limited.limited, ["pods"]);
  assert.ok(!limited.read.includes("pods"));
  // Every kind refused: denied. Every kind failed (or a mix with no success): failed.
  const none = Object.fromEntries(
    HEALTH_KINDS.map((kind) => [kind, answer([], { ok: false, denied: true })]),
  ) as HealthAnswers;
  assert.equal(buildContextHealth("a", none).state, "denied");
  const failed = Object.fromEntries(
    HEALTH_KINDS.map((kind) => [kind, answer([], { ok: false, error: "x" })]),
  ) as HealthAnswers;
  assert.equal(buildContextHealth("a", failed).state, "failed");
  const mixed = { ...failed, nodes: answer([], { ok: false, denied: true }) };
  assert.equal(buildContextHealth("a", mixed).state, "failed");
});

test("a clean answer is never a verdict: the kinds read are listed and the objects counted", () => {
  const health = buildContextHealth(
    "a",
    everyKind({ pods: [row({ name: "p", status: "Running", ready: "1/1" })] }),
  );
  assert.equal(health.state, "read");
  assert.deepEqual(health.items, []);
  assert.equal(health.objectsRead, 1);
  assert.deepEqual(health.read, [...HEALTH_KINDS]);
});

test("items are worst first, then by namespace (the objects with none last), kind and name, and carry the row of their context", () => {
  const health = buildContextHealth(
    "ctx",
    everyKind({
      pods: [
        row({ name: "b", namespace: "zeta", status: "Failed", uid: "u1" }),
        row({ name: "a", namespace: "alpha", status: "Failed", uid: "u2" }),
        row({ name: "c", namespace: "alpha", status: "Running", ready: "1/2", uid: "u3" }),
        row({
          name: "d",
          namespace: "alpha",
          status: "Running",
          ready: "1/1",
          restarts: 2,
          uid: "u4",
        }),
      ],
      nodes: [row({ name: "n1", namespace: null, status: "NotReady", uid: "u5" })],
    }),
  );
  assert.deepEqual(
    health.items.map((item) => `${item.severity}:${item.namespace}:${item.name}`),
    ["error:alpha:a", "error:zeta:b", "error:null:n1", "warning:alpha:c", "info:alpha:d"],
  );
  assert.ok(health.items.every((item) => item.row.context === "ctx"));
  assert.equal(new Set(health.items.map((item) => item.id)).size, health.items.length);
  assert.deepEqual(countItems(health.items), { error: 3, warning: 1, info: 1 });
});

test("namespaces list only those with findings, worst first, with the cluster-wide objects last", () => {
  const health = buildContextHealth(
    "a",
    everyKind({
      pods: [
        row({ name: "1", namespace: "quiet", status: "Running", ready: "1/1", restarts: 1 }),
        row({ name: "2", namespace: "loud", status: "Failed" }),
        row({ name: "3", namespace: "loud", status: "Failed" }),
        row({ name: "4", namespace: "mid", status: "Running", ready: "0/1" }),
        row({ name: "5", namespace: "healthy", status: "Running", ready: "1/1" }),
      ],
      nodes: [row({ name: "n", namespace: null, status: "NotReady" })],
    }),
  );
  const namespaces = namespacesOf(health.items);
  assert.deepEqual(
    namespaces.map((entry) => entry.namespace),
    ["loud", "mid", "quiet", null],
  );
  assert.deepEqual(namespaces[0], { namespace: "loud", error: 2, warning: 0, info: 0, objects: 2 });
  assert.deepEqual(
    itemsIn(health.items, { namespace: null }).map((item) => item.name),
    ["n"],
  );
  assert.equal(itemsIn(health.items, null).length, health.items.length);
  assert.equal(itemsIn(health.items, { namespace: "healthy" }).length, 0);
});

test("one object with several findings counts once, by its worst severity", () => {
  const health = buildContextHealth(
    "a",
    everyKind({
      pods: [
        row({
          name: "x",
          status: "Running",
          detail: "CrashLoopBackOff",
          ready: "0/1",
          restarts: 8,
        }),
      ],
    }),
  );
  assert.equal(health.items.length, 1);
  assert.equal(health.items[0].findings.length, 3);
  assert.deepEqual(countItems(health.items), { error: 1, warning: 0, info: 0 });
});

test("rows with no name or no UID still give a stable, distinct id and never crash", () => {
  const health = buildContextHealth(
    "a",
    everyKind({
      pods: [
        row({ name: null, namespace: "n", status: "Failed", uid: null }),
        row({ name: "", namespace: "n", status: "Failed", uid: null }),
        row({ name: "same", namespace: "n", status: "Failed", uid: "u" }),
        row({ name: "same", namespace: "m", status: "Failed", uid: null }),
      ],
    }),
  );
  assert.equal(health.items.length, 4);
  assert.equal(health.items.filter((item) => item.name === "—").length, 2);
  assert.equal(
    new Set(health.items.map((item) => item.id)).size,
    3,
    "the two nameless rows share one id",
  );
});

test("ten thousand rows of every kind are read in a fraction of a second, and the limits are the screen's", () => {
  const many = (kind: HealthKind, status: string) =>
    Array.from({ length: 10_000 }, (_, index) =>
      row({
        name: `${kind}-${index}`,
        namespace: `ns-${index % 3000}`,
        status,
        uid: `${kind}-${index}`,
      }),
    );
  const answers: HealthAnswers = {
    nodes: answer(many("nodes", "NotReady")),
    pods: answer(many("pods", "Failed")),
    deployments: answer(many("deployments", "Degradado")),
    statefulsets: answer(many("statefulsets", "Running")),
    daemonsets: answer(many("daemonsets", "Running")),
    jobs: answer(many("jobs", "Failed")),
  };
  const started = performance.now();
  const health = buildContextHealth("a", answers);
  const spaces = namespacesOf(health.items);
  const took = performance.now() - started;
  assert.equal(health.objectsRead, 60_000);
  assert.equal(health.items.length, 40_000);
  assert.equal(spaces.length, 3000);
  // The budget is for the whole reading of a context, repeated on every answer that arrives.
  // The figure is kept in a folder that is not in Git.
  mkdirSync("coverage/mel-27", { recursive: true });
  appendFileSync(
    "coverage/mel-27/node.jsonl",
    JSON.stringify({
      measure: "build-60000-rows",
      ms: Math.round(took),
      items: health.items.length,
    }) + "\n",
  );
  assert.ok(took < 500, `${took.toFixed(0)} ms for 60 000 rows`);
  assert.equal(MAX_LISTED_NAMESPACES, 200);
});

test("the list limit is a number the screen states, and parseFraction reads only whole a/b", () => {
  assert.equal(MAX_LISTED_ITEMS, 200);
  assert.deepEqual(parseFraction("3/10"), { have: 3, want: 10 });
  assert.equal(parseFraction(null), null);
  assert.equal(parseFraction("1.5/2"), null);
  assert.equal(parseFraction("1234567890/2"), null);
});

test("a hostile text from the cluster stays a value: it is evidence, never markup or a rule", () => {
  const hostile = "<img src=x onerror=alert(1)>";
  const found = findingsOf("pods", row({ status: "Running", detail: hostile, ready: "1/1" }));
  assert.deepEqual(
    found.map((entry) => entry.rule),
    ["pod-container-reason"],
  );
  assert.equal(found[0].evidence[0].value, hostile);
  assert.equal(found[0].hypothesis, null);
});

// --- the start screen and the sources -------------------------------------------------------------

test("the start screens are the backend's, the default is the list, and a forged one is refused", () => {
  const rust = readFileSync("src-tauri/src/preferences.rs", "utf8");
  const listed = /const START_SCREENS: \[&str; (\d+)\] = \[([^\]]*)\];/.exec(rust);
  assert.ok(listed, "START_SCREENS not found in preferences.rs");
  const ids = [...listed[2].matchAll(/"([a-z]+)"/g)].map((match) => match[1]);
  assert.deepEqual(ids, [...START_SCREENS]);
  assert.equal(Number(listed[1]), ids.length);
  assert.equal(DEFAULT_START_SCREEN, "list");
  assert.match(rust, /const DEFAULT_START_SCREEN: &str = "list";/);
  assert.match(rust, /SCHEMA_VERSION: u32 = 7;/);
  assert.match(rust, /fn v6_to_v7\(/);
  assert.match(rust, /body\.remove\("startScreen"\);/);
  for (const value of ["list", "health"]) assert.equal(isStartScreen(value), true);
  for (const value of ["List", "", "home", "health ", null, 1, undefined, ["health"], {}]) {
    assert.equal(isStartScreen(value), false, String(value));
  }
  // The workspace file does not carry it: it stays on the machine, like the density.
  assert.doesNotMatch(readFileSync("src-tauri/src/workspace.rs", "utf8"), /start_?[sS]creen/);
  for (const language of ["pt-BR", "en"] as const) {
    const catalog = catalogOf(language);
    for (const id of START_SCREENS) assert.ok(catalog[`startScreen.${id}` as keyof typeof catalog]);
  }
});

test("the preferences contract reads the start screen: exact keys, and a forged value is refused", () => {
  const view = (startScreen: unknown, drop = false) => {
    const preferences: Record<string, unknown> = { ...DEFAULT_PREFERENCES, startScreen };
    if (drop) delete preferences.startScreen;
    return {
      preferences,
      schemaVersion: 7,
      migratedFrom: null,
      dropped: 0,
      problem: null,
      backup: null,
    };
  };
  assert.equal(DEFAULT_PREFERENCES.startScreen, "list");
  assert.equal(parsePreferences(view("health")).preferences.startScreen, "health");
  assert.equal(parsePreferences(view("list")).preferences.startScreen, "list");
  for (const forged of ["Health", "", "home", 1, null, ["health"]]) {
    assert.throws(() => parsePreferences(view(forged)), /inválida/, String(forged));
  }
  assert.throws(() => parsePreferences(view(undefined, true)), /inválida/);
});

test("the health screen only reads: no write command is named in its sources, and it has its own lane", () => {
  const sources = ["src/lib/use-health.ts", "src/lib/health.ts", "src/components/HealthTab.tsx"]
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");
  for (const command of [
    "apply_edit",
    "apply_patch",
    "create_resource",
    "delete_resource",
    "delete_batch",
    "scale_workload",
    "restart_workload",
    "rollback_deployment",
    "terminal_open",
    "port_forward_open",
    "kubectl_run",
    "protection_unlock",
  ]) {
    assert.ok(!sources.includes(command), `${command} is named in the health sources`);
  }
  const hook = readFileSync("src/lib/use-health.ts", "utf8");
  assert.match(hook, /new QueryLane\("health"\)/);
  assert.match(hook, /invokeCommand\("list_resources"/);
  // Every request is for one context alone, in every namespace.
  assert.match(hook, /contexts: \[context\], namespace: null/);
  // And the backend knows the lane.
  assert.match(readFileSync("src-tauri/src/query_control.rs", "utf8"), /\bHealth,/);
});

test("the health styles use only tokens: sizes from the scale and no colour of their own", () => {
  const css = readFileSync("src/components/HealthTab.css", "utf8");
  for (const match of css.matchAll(/font-size:\s*([^;]+);/g)) {
    assert.match(match[1], /^var\(--fs-(xs|sm|code|md|base|lg|xl)\)$/, match[0]);
  }
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/);
  // A scrolling host keeps its sr-only text inside it (a layout finding).
  assert.match(css, /\.health\s*\{[^}]*position:\s*relative/);
});
