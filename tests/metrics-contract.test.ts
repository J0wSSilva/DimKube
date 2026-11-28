import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_METRIC_CONTAINERS,
  formatBytes,
  formatCpu,
  formatShare,
  parseMetrics,
} from "../src/lib/metrics-contract.ts";
import type { ResourceRef } from "../src/types.ts";

const pod: ResourceRef = {
  connectionId: "connection-a",
  group: "",
  version: "v1",
  resource: "pods",
  namespace: "team-a",
  name: "web-1",
  uid: "pod-uid",
};
const node: ResourceRef = {
  ...pod,
  resource: "nodes",
  namespace: null,
  name: "node-1",
  uid: "node-uid",
};
const none = { cpuNano: null, memoryBytes: null };
const quantities = (cpuNano: number | null, memoryBytes: number | null) => ({
  cpuNano,
  memoryBytes,
});
const container = (name: string, changes: Record<string, unknown> = {}) => ({
  name,
  kind: "container",
  reported: true,
  usage: quantities(20_000_000, 104_857_600),
  requests: quantities(100_000_000, 134_217_728),
  limits: quantities(500_000_000, 268_435_456),
  ...changes,
});
const podAnswer = (changes: Record<string, unknown> = {}) => ({
  reference: pod,
  state: "available",
  message: null,
  collectedAt: "2026-10-26T12:00:00Z",
  windowSeconds: 15,
  containers: [container("app"), container("sidecar")],
  usage: quantities(40_000_000, 209_715_200),
  usagePartial: false,
  requests: quantities(200_000_000, 268_435_456),
  limits: none,
  allocatable: none,
  capacity: none,
  ...changes,
});
const nodeAnswer = (changes: Record<string, unknown> = {}) => ({
  ...podAnswer({
    reference: node,
    containers: [],
    usage: quantities(850_000_000, 6_291_456_000),
    requests: none,
    allocatable: quantities(3_920_000_000, 16_252_928_000),
    capacity: quantities(4_000_000_000, 17_179_869_184),
    ...changes,
  }),
});
const unavailable = (state: string, changes: Record<string, unknown> = {}) => ({
  ...podAnswer({
    state,
    message: "A API de métricas não existe neste cluster.",
    collectedAt: null,
    windowSeconds: null,
    containers: [],
    usage: none,
    requests: none,
    limits: none,
  }),
  ...changes,
});
const invalid = { message: "Resposta de métricas incompatível com o destino." };

test("well-formed answers are accepted for a Pod, a Node and every state without figures", () => {
  assert.equal(parseMetrics(podAnswer(), pod).containers.length, 2);
  assert.equal(parseMetrics(nodeAnswer(), node).allocatable.cpuNano, 3_920_000_000);
  for (const state of ["api-missing", "denied", "not-collected", "unavailable"]) {
    const parsed = parseMetrics(unavailable(state), pod);
    assert.equal(parsed.state, state);
    assert.equal(parsed.usage.cpuNano, null);
  }
  // A Pod whose figures are all unknown is a valid answer; so is a genuine zero.
  assert.equal(
    parseMetrics(
      podAnswer({ usage: quantities(0, 0), requests: none, containers: [container("app")] }),
      pod,
    ).usage.cpuNano,
    0,
  );
  const unreported = container("late", { reported: false, usage: none });
  assert.equal(
    parseMetrics(podAnswer({ containers: [container("app"), unreported], usagePartial: true }), pod)
      .usagePartial,
    true,
  );
  assert.equal(
    parseMetrics(
      podAnswer({
        containers: Array.from({ length: MAX_METRIC_CONTAINERS }, (_, n) => container(`c${n}`)),
      }),
      pod,
    ).containers.length,
    MAX_METRIC_CONTAINERS,
  );
});

test("answers that contradict the contract are refused with a fixed diagnostic", () => {
  const bad = (target: ResourceRef, value: unknown) =>
    assert.throws(() => parseMetrics(value, target), invalid, JSON.stringify(value));
  for (const value of [
    null,
    undefined,
    [],
    "x",
    {},
    podAnswer({ reference: { ...pod, uid: "other" } }),
    podAnswer({ reference: { ...pod, name: "web-2" } }),
    podAnswer({ reference: null }),
    podAnswer({ state: "ok" }),
    podAnswer({ state: 3 }),
    podAnswer({ message: 3 }),
    podAnswer({ collectedAt: 3 }),
    podAnswer({ windowSeconds: 0 }),
    podAnswer({ windowSeconds: -5 }),
    podAnswer({ windowSeconds: 1.5 }),
    podAnswer({ windowSeconds: "15" }),
    podAnswer({ containers: "x" }),
    podAnswer({ containers: ["x"] }),
    podAnswer({ containers: [container("App")] }),
    podAnswer({ containers: [container("app", { kind: "other" })] }),
    podAnswer({ containers: [container("app", { reported: "yes" })] }),
    podAnswer({ containers: [container("app", { usage: quantities(-1, 0) })] }),
    podAnswer({ containers: [container("app", { usage: quantities(1.5, 0) })] }),
    podAnswer({ containers: [container("app", { usage: quantities(2 ** 53, 0) })] }),
    podAnswer({ containers: [container("app", { usage: { cpuNano: 1 } })] }),
    podAnswer({
      containers: [container("app", { requests: { cpuNano: "100m", memoryBytes: null } })],
    }),
    // A usage figure for a container the API did not report.
    podAnswer({ containers: [container("app", { reported: false })] }),
    podAnswer({ containers: [container("app"), container("app")] }),
    podAnswer({
      containers: Array.from({ length: MAX_METRIC_CONTAINERS + 1 }, (_, n) => container(`c${n}`)),
    }),
    podAnswer({ usage: quantities(-1, 0) }),
    podAnswer({ usage: null }),
    podAnswer({ usagePartial: "no" }),
    podAnswer({ requests: undefined }),
    // An available answer carries no explanation, and a Pod no node capacity.
    podAnswer({ message: "tudo certo" }),
    podAnswer({ capacity: quantities(1, 1) }),
    podAnswer({ allocatable: quantities(1, null) }),
  ]) {
    bad(pod, value);
  }
  // A Node has no containers and is never "partial".
  bad(node, nodeAnswer({ containers: [container("app")] }));
  bad(node, nodeAnswer({ usagePartial: true }));
  bad(node, podAnswer());
});

test("a state without figures cannot carry any, so a missing API never reaches the screen as zero", () => {
  for (const state of ["api-missing", "denied", "not-collected", "unavailable"]) {
    for (const changes of [
      { usage: quantities(0, 0) },
      { usage: quantities(0, null) },
      { requests: quantities(null, 0) },
      { limits: quantities(1, 1) },
      { allocatable: quantities(1, 1) },
      { capacity: quantities(null, 1) },
      { containers: [container("app")] },
      { usagePartial: true },
      { collectedAt: "2026-10-26T12:00:00Z" },
      { windowSeconds: 15 },
      // The reason must be said.
      { message: null },
      { message: "" },
    ]) {
      assert.throws(
        () => parseMetrics(unavailable(state, changes), pod),
        invalid,
        `${state} ${JSON.stringify(changes)}`,
      );
    }
  }
});

test("CPU is shown in millicores below a core and in cores above, and an unknown figure is a dash", () => {
  for (const [nano, text] of [
    [null, "—"],
    [0, "0 m"],
    [1, "< 1 m"],
    [999_999, "< 1 m"],
    [1_000_000, "1 m"],
    [100_000_000, "100 m"],
    [999_400_000, "999 m"],
    [999_600_000, "1 core"],
    [1_000_000_000, "1 core"],
    [1_500_000_000, "1,5 core"],
    [2_000_000_000, "2 cores"],
    [12_340_000_000, "12,34 cores"],
  ] as const) {
    assert.equal(formatCpu(nano), text, String(nano));
  }
});

test("memory is shown in binary units and an unknown figure is a dash", () => {
  for (const [bytes, text] of [
    [null, "—"],
    [0, "0 B"],
    [512, "512 B"],
    [1024, "1 Ki"],
    [1536, "1,5 Ki"],
    [134_217_728, "128 Mi"],
    [104_857_600, "100 Mi"],
    [16 * 1024 ** 3, "16 Gi"],
    [1.234 * 1024 ** 3, "1,23 Gi"],
    [1024 ** 4, "1 Ti"],
    [2048 * 1024 ** 4, "2.048 Ti"],
  ] as const) {
    assert.equal(formatBytes(bytes), text, String(bytes));
  }
});

test("a share needs both figures and a positive base; otherwise it is a dash", () => {
  assert.equal(formatShare(1, 2), "50 %");
  assert.equal(formatShare(1, 3), "33 %");
  assert.equal(formatShare(1, 30), "3,3 %");
  assert.equal(formatShare(0, 10), "0 %");
  assert.equal(formatShare(200, 100), "200 %");
  assert.equal(formatShare(5, 0), "—");
  assert.equal(formatShare(null, 1), "—");
  assert.equal(formatShare(1, null), "—");
  assert.equal(formatShare(null, null), "—");
});
