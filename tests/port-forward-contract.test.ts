import assert from "node:assert/strict";
import { test } from "node:test";
import {
  forwardableReference,
  parseForward,
  parseForwards,
  parseOpened,
  parsePlan,
  parsePortText,
  parseProbe,
  parseReconnectPlan,
  parseReconnected,
  parseSavedPlan,
  parseSavedStarted,
  validSavedForward,
} from "../src/lib/port-forward-contract.ts";
import type { ResourceRef } from "../src/types.ts";

const pod: ResourceRef = {
  connectionId: "c1",
  group: "",
  version: "v1",
  resource: "pods",
  namespace: "team-a",
  name: "web",
  uid: "uid-1",
};
const service: ResourceRef = { ...pod, resource: "services", name: "svc", uid: "uid-2" };

const forward = (changes: Record<string, unknown> = {}) => ({
  id: "pf-1",
  reference: pod,
  kind: "pod",
  pod: "web",
  podUid: "uid-pod",
  remotePort: 8080,
  servicePort: null,
  address: "127.0.0.1",
  localPort: 51313,
  state: "listening",
  message: null,
  issue: null,
  active: 0,
  total: 0,
  failed: 0,
  bytesIn: 0,
  bytesOut: 0,
  follow: false,
  switches: 0,
  history: [],
  ...changes,
});
const viaService = (changes: Record<string, unknown> = {}) =>
  forward({
    reference: service,
    kind: "service",
    pod: "web-abc",
    servicePort: 80,
    remotePort: 8080,
    ...changes,
  });
const choice = (changes: Record<string, unknown> = {}) => ({
  name: "http",
  port: 8080,
  protocol: "TCP",
  target: "app",
  endpoints: null,
  ...changes,
});

test("only digits from 1 to 65535 are a port", () => {
  assert.equal(parsePortText("1"), 1);
  assert.equal(parsePortText("8080"), 8080);
  assert.equal(parsePortText("65535"), 65535);
  for (const bad of [
    "",
    "0",
    "00",
    "65536",
    "99999",
    "123456",
    "-1",
    "+80",
    "8 0",
    " 80",
    "80 ",
    "8e3",
    "0x50",
    "80.0",
    "٨٠",
    "80\n",
  ]) {
    assert.equal(parsePortText(bad), null, JSON.stringify(bad));
  }
});

test("only Pods and Services of a namespace can be forwarded", () => {
  assert.equal(forwardableReference(pod), "pod");
  assert.equal(forwardableReference(service), "service");
  for (const bad of [
    { ...pod, namespace: null },
    { ...pod, resource: "secrets" },
    { ...pod, resource: "deployments", group: "apps", version: "v1" },
    { ...pod, group: "example.com" },
    { ...pod, version: "v2" },
    { ...pod, resource: "nodes", namespace: null },
  ]) {
    assert.equal(forwardableReference(bad), null, JSON.stringify(bad));
  }
});

test("a plan names its ports and the Pod, or says what is wrong", () => {
  const ok = { kind: "pod", ports: [choice()], pod: "web", problem: null };
  assert.deepEqual(parsePlan(ok), ok);
  const broken = { kind: "pod", ports: [], pod: "web", problem: "O Pod não está em execução." };
  assert.deepEqual(parsePlan(broken), broken);
  const svc = {
    kind: "service",
    ports: [choice({ port: 80, target: "8080", endpoints: 2 })],
    pod: "web-abc",
    problem: null,
  };
  assert.deepEqual(parsePlan(svc), svc);
  // A Service with no ready Pod has a problem and no Pod.
  assert.doesNotThrow(() =>
    parsePlan({ kind: "service", ports: [], pod: null, problem: "Sem endpoints." }),
  );
  for (const bad of [
    null,
    [],
    "x",
    { ...ok, kind: "node" },
    { ...ok, ports: "x" },
    { ...ok, ports: Array.from({ length: 65 }, () => choice()) },
    { ...ok, ports: [choice({ port: 0 })] },
    { ...ok, ports: [choice({ port: 70000 })] },
    { ...ok, ports: [choice({ port: 1.5 })] },
    { ...ok, ports: [choice({ protocol: "" })] },
    { ...ok, ports: [choice({ name: 3 })] },
    { ...ok, ports: [choice({ endpoints: 2 })] },
    { ...svc, ports: [choice({ endpoints: null })] },
    { ...svc, ports: [choice({ endpoints: -1 })] },
    { ...ok, pod: null },
    { ...ok, pod: 3 },
    { ...ok, problem: 3 },
    { kind: "pod", ports: [], pod: "web" },
  ]) {
    assert.throws(() => parsePlan(bad), /inválid/, JSON.stringify(bad));
  }
});

test("a session is one of the three honest states with counters that add up", () => {
  assert.deepEqual(parseForward(forward()), forward());
  assert.doesNotThrow(() => parseForward(viaService()));
  assert.doesNotThrow(() => parseForward(forward({ address: "::1" })));
  assert.doesNotThrow(() =>
    parseForward(forward({ active: 32, total: 40, failed: 3, bytesIn: 2 ** 40, bytesOut: 5 })),
  );
  assert.doesNotThrow(() =>
    parseForward(
      forward({
        state: "target-lost",
        message: "O Pod foi recriado.",
        failed: 1,
      }),
    ),
  );
  assert.doesNotThrow(() => parseForward(forward({ state: "stopped", message: "Encerrado." })));
  assert.doesNotThrow(() => parseForward(forward({ state: "listening", message: "Último erro." })));
});

test("a session that cannot be true is rejected", () => {
  for (const bad of [
    null,
    [],
    forward({ id: "x" }),
    forward({ id: "pf-" }),
    forward({ id: "pf-1; drop" }),
    forward({ kind: "node" }),
    forward({ pod: "" }),
    forward({ pod: "other" }),
    forward({ remotePort: 0 }),
    forward({ remotePort: 65536 }),
    forward({ localPort: 0 }),
    forward({ localPort: 1.5 }),
    forward({ address: "0.0.0.0" }),
    forward({ address: "localhost" }),
    forward({ address: "::" }),
    forward({ address: "192.168.0.2" }),
    forward({ address: "[::1]" }),
    forward({ address: 127 }),
    forward({ state: "running" }),
    forward({ state: "target-lost", message: null }),
    forward({ state: "stopped", message: "" }),
    forward({ message: 3 }),
    forward({ active: 33, total: 40 }),
    forward({ active: 2, total: 1 }),
    forward({ active: -1 }),
    forward({ failed: -1 }),
    forward({ total: 1.5 }),
    forward({ bytesIn: -1 }),
    forward({ bytesOut: Number.MAX_SAFE_INTEGER + 2 }),
    forward({ bytesOut: "5" }),
    // A Pod session has no Service port; a Service one must.
    forward({ servicePort: 80 }),
    viaService({ servicePort: null }),
    viaService({ servicePort: 0 }),
    // The target must be forwardable and of the kind the session says.
    forward({ reference: service }),
    viaService({ reference: pod }),
    forward({ reference: { ...pod, namespace: null } }),
    forward({ reference: { ...pod, resource: "secrets" } }),
    forward({ reference: "x" }),
  ]) {
    assert.throws(() => parseForward(bad), /inválid/, JSON.stringify(bad));
  }
});

test("the list has unique ids and a bounded size", () => {
  assert.deepEqual(parseForwards([]), []);
  const rows = [forward(), forward({ id: "pf-2", localPort: 51314 })];
  assert.deepEqual(parseForwards(rows), rows);
  assert.throws(() => parseForwards([forward(), forward()]), /inválid/);
  assert.throws(() => parseForwards({}), /inválid/);
  assert.throws(() => parseForwards(null), /inválid/);
  assert.throws(() => parseForwards([forward(), 3]), /inválid/);
  const many = Array.from({ length: 65 }, (_, index) => forward({ id: `pf-${index + 1}` }));
  assert.throws(() => parseForwards(many), /inválid/);
});

test("what was opened is what was asked", () => {
  const asked = {
    reference: pod,
    remotePort: 8080,
    localPort: 51313,
    address: "127.0.0.1",
    follow: false,
  };
  assert.deepEqual(parseOpened(forward(), asked), forward());
  // Any local port is accepted when the system was asked to choose.
  assert.doesNotThrow(() => parseOpened(forward({ localPort: 40000 }), { ...asked, localPort: 0 }));
  const viaSvc = { ...asked, reference: service, remotePort: 80 };
  assert.doesNotThrow(() => parseOpened(viaService(), viaSvc));
  for (const [answer, request] of [
    [forward({ localPort: 51314 }), asked],
    [forward({ remotePort: 9090 }), asked],
    [forward({ address: "::1" }), asked],
    [forward({ reference: { ...pod, uid: "uid-9" } }), asked],
    [forward({ reference: { ...pod, name: "web2" }, pod: "web2" }), asked],
    [forward({ state: "stopped", message: "Encerrado." }), asked],
    [forward({ state: "target-lost", message: "Perdido." }), asked],
    // The Service port, not the Pod's port, is what was asked for.
    [viaService(), { ...viaSvc, remotePort: 8080 }],
    [viaService({ servicePort: 81 }), viaSvc],
    [viaService(), asked],
  ] as const) {
    assert.throws(() => parseOpened(answer, request), /inválid|incompat/, JSON.stringify(answer));
  }
});

test("a live session may carry the kind of its last problem, an ended one may not", () => {
  for (const issue of [
    "denied",
    "unauthorized",
    "websocket",
    "refused",
    "limit",
    "timeout",
    "other",
  ]) {
    assert.doesNotThrow(() => parseForward(forward({ issue, message: "Falhou." })), issue);
  }
  for (const bad of [
    // A kind that does not exist, or in the wrong type.
    forward({ issue: "fatal", message: "x" }),
    forward({ issue: 3, message: "x" }),
    forward({ issue: undefined }),
    // A problem without its words.
    forward({ issue: "denied", message: null }),
    forward({ issue: "denied", message: "" }),
    // An ended session has no live problem: it has the reason it ended.
    forward({ state: "target-lost", message: "Perdido.", issue: "refused" }),
    forward({ state: "stopped", message: "Encerrado.", issue: "other" }),
    // The identity the session is bound to is always there.
    forward({ podUid: "" }),
    forward({ podUid: 3 }),
    forward({ podUid: undefined }),
  ]) {
    assert.throws(() => parseForward(bad), /inválid/, JSON.stringify(bad));
  }
});

const reconnectPlan = (changes: Record<string, unknown> = {}) => ({
  id: "pf-1",
  kind: "pod",
  pod: "web",
  podUid: "uid-new",
  previousPod: "web",
  previousPodUid: "uid-pod",
  samePod: false,
  remotePort: 8080,
  servicePort: null,
  address: "127.0.0.1",
  previousLocalPort: 51313,
  previousPortFree: true,
  ...changes,
});

test("a reconnection plan answers the session asked about and agrees with itself", () => {
  assert.deepEqual(parseReconnectPlan(reconnectPlan(), "pf-1"), reconnectPlan());
  assert.doesNotThrow(() =>
    parseReconnectPlan(reconnectPlan({ podUid: "uid-pod", samePod: true }), "pf-1"),
  );
  assert.doesNotThrow(() =>
    parseReconnectPlan(
      reconnectPlan({ kind: "service", servicePort: 80, pod: "web-b", previousPod: "web-a" }),
      "pf-1",
    ),
  );
  assert.doesNotThrow(() =>
    parseReconnectPlan(reconnectPlan({ address: "::1", previousPortFree: false }), "pf-1"),
  );
  for (const bad of [
    null,
    [],
    "x",
    // Another session's plan.
    reconnectPlan({ id: "pf-2" }),
    reconnectPlan({ kind: "node" }),
    reconnectPlan({ pod: "" }),
    reconnectPlan({ podUid: "" }),
    reconnectPlan({ previousPod: "" }),
    reconnectPlan({ previousPodUid: "" }),
    // "Same Pod" must agree with the UIDs: it cannot hide a different Pod.
    reconnectPlan({ samePod: true }),
    reconnectPlan({ podUid: "uid-pod", samePod: false }),
    reconnectPlan({ samePod: "yes" }),
    reconnectPlan({ remotePort: 0 }),
    reconnectPlan({ servicePort: 80 }),
    reconnectPlan({ kind: "service", servicePort: null }),
    reconnectPlan({ address: "0.0.0.0" }),
    reconnectPlan({ address: "localhost" }),
    reconnectPlan({ previousLocalPort: 0 }),
    reconnectPlan({ previousLocalPort: 70000 }),
    reconnectPlan({ previousPortFree: "yes" }),
    reconnectPlan({ previousPortFree: undefined }),
  ]) {
    assert.throws(() => parseReconnectPlan(bad, "pf-1"), /inválid/, JSON.stringify(bad));
  }
});

test("a reconnection is a new session: nothing inherited and the confirmed Pod", () => {
  const asked = { id: "pf-1", podUid: "uid-new", localPort: 51313 };
  const fresh = forward({ id: "pf-2", podUid: "uid-new" });
  assert.deepEqual(parseReconnected(fresh, asked), fresh);
  assert.doesNotThrow(() =>
    parseReconnected(forward({ id: "pf-2", podUid: "uid-new", localPort: 40000 }), {
      ...asked,
      localPort: 0,
    }),
  );
  for (const bad of [
    // The same id would mean the old session was revived.
    forward({ id: "pf-1", podUid: "uid-new" }),
    // Another Pod than the confirmed one.
    forward({ id: "pf-2", podUid: "uid-other" }),
    // The port that was asked for.
    forward({ id: "pf-2", podUid: "uid-new", localPort: 51314 }),
    // Not live, or carrying numbers or a message from before.
    forward({ id: "pf-2", podUid: "uid-new", state: "stopped", message: "Encerrado." }),
    forward({ id: "pf-2", podUid: "uid-new", total: 1 }),
    forward({ id: "pf-2", podUid: "uid-new", failed: 1 }),
    forward({ id: "pf-2", podUid: "uid-new", bytesIn: 1 }),
    forward({ id: "pf-2", podUid: "uid-new", bytesOut: 1 }),
    forward({ id: "pf-2", podUid: "uid-new", message: "Último erro.", issue: "refused" }),
    null,
  ]) {
    assert.throws(() => parseReconnected(bad, asked), /inválid|incompat/, JSON.stringify(bad));
  }
});

test("a probe answers its session and never reports a problem as success", () => {
  const good = { ok: true, message: "O túnel abriu.", forward: forward() };
  assert.deepEqual(parseProbe(good, "pf-1"), good);
  const bad = {
    ok: false,
    message: "Acesso negado.",
    forward: forward({ issue: "denied", message: "Acesso negado." }),
  };
  assert.deepEqual(parseProbe(bad, "pf-1"), bad);
  // The Pod was lost while probing: not ok, and the session says it ended.
  assert.doesNotThrow(() =>
    parseProbe(
      {
        ok: false,
        message: "Recriado.",
        forward: forward({ state: "target-lost", message: "Recriado." }),
      },
      "pf-1",
    ),
  );
  for (const wrong of [
    null,
    [],
    { ...good, forward: forward({ id: "pf-2" }) },
    { ...good, ok: "yes" },
    { ...good, message: "" },
    { ...good, message: 3 },
    // "ok" with a problem still on the session is a contradiction.
    { ...good, forward: forward({ issue: "denied", message: "Acesso negado." }) },
    { ...good, forward: "x" },
    { ...good, forward: forward({ active: 40, total: 50 }) },
  ]) {
    assert.throws(() => parseProbe(wrong, "pf-1"), /inválid/, JSON.stringify(wrong));
  }
});

// --- following a Service and saved forwards ---------------------------------------

const move = (changes: Record<string, unknown> = {}) => ({
  at: 1_800_000_000,
  fromPod: "web-a",
  fromUid: "uid-a",
  toPod: "web-b",
  toUid: "uid-b",
  reason: "O Pod deixou de existir.",
  ...changes,
});
const followed = (changes: Record<string, unknown> = {}) =>
  viaService({
    follow: true,
    switches: 1,
    history: [move()],
    pod: "web-b",
    podUid: "uid-b",
    ...changes,
  });

test("a followed Service says every move and the Pod it works through is the last one it moved to", () => {
  assert.doesNotThrow(() => parseForward(followed()));
  assert.doesNotThrow(() => parseForward(viaService({ follow: true })));
  // More moves than are kept: the count is the total, the list is the latest ones.
  const kept = Array.from({ length: 10 }, (_, index) =>
    move({ at: 1_800_000_000 + index, fromUid: `u${index}`, toUid: `u${index + 1}` }),
  );
  assert.doesNotThrow(() =>
    parseForward(viaService({ follow: true, switches: 25, history: kept, podUid: "u10" })),
  );
  for (const bad of [
    // A Pod is never followed.
    forward({ follow: true }),
    // A pinned session never moves.
    viaService({ follow: false, switches: 1, history: [move()], podUid: "uid-b" }),
    viaService({ follow: false, switches: 1, history: [] }),
    // The history cannot be longer than the count, nor than what the backend keeps.
    followed({ switches: 0 }),
    followed({ switches: 30, history: [...kept, move()], podUid: "uid-b" }),
    // The Pod in use is not where the last move went.
    followed({ podUid: "uid-other" }),
    // A move has all its fields, and goes to another Pod.
    followed({ history: [move({ reason: "" })] }),
    followed({ history: [move({ toUid: "uid-a" })] }),
    followed({ history: [move({ at: -1 })] }),
    followed({ history: [move({ at: 1.5 })] }),
    followed({ history: [move({ fromPod: 3 })] }),
    followed({ history: ["move"] }),
    followed({ history: null }),
    followed({ follow: "yes" }),
    followed({ switches: "1" }),
  ]) {
    assert.throws(() => parseForward(bad), /inválid/, JSON.stringify(bad));
  }
});

test("a session that looks for another Pod is live, says so, and never claims a problem kind", () => {
  const searching = followed({
    state: "searching",
    switches: 0,
    history: [],
    podUid: "uid-pod",
    message: "O Pod deixou de existir. Procurando outro Pod pronto deste Service.",
  });
  assert.doesNotThrow(() => parseForward(searching));
  // It must say why it is searching, and a problem kind belongs to a session that is serving.
  assert.throws(() => parseForward({ ...searching, message: null }), /inválid/);
  assert.throws(() => parseForward({ ...searching, issue: "other" }), /inválid/);
  assert.throws(() => parseForward({ ...searching, state: "waiting" }), /inválid/);
});

test("what was opened is what was asked, including whether the Service is followed", () => {
  const asked = {
    reference: service,
    remotePort: 80,
    localPort: 51313,
    address: "127.0.0.1",
    follow: true,
  };
  assert.doesNotThrow(() => parseOpened(viaService({ follow: true }), asked));
  assert.throws(() => parseOpened(viaService({ follow: false }), asked), /incompat/);
  assert.throws(
    () => parseOpened(viaService({ follow: true }), { ...asked, follow: false }),
    /incompat/,
  );
});

test("a reconnection of a followed Service starts with no moves", () => {
  const asked = { id: "pf-1", podUid: "uid-new", localPort: 0 };
  assert.doesNotThrow(() =>
    parseReconnected(viaService({ id: "pf-2", podUid: "uid-new", follow: true }), asked),
  );
  assert.throws(
    () =>
      parseReconnected(followed({ id: "pf-2", podUid: "uid-b", history: [move()], switches: 1 }), {
        ...asked,
        podUid: "uid-b",
      }),
    /incompat/,
  );
});

const saved = (changes: Record<string, unknown> = {}) => ({
  id: "sf-1",
  label: "Web",
  context: JSON.stringify(["~/.kube/config", "prod"]),
  namespace: "team-a",
  kind: "service",
  name: "web",
  remotePort: 80,
  localPort: 8080,
  address: "127.0.0.1",
  follow: true,
  ...changes,
});

test("a saved forward is a reference, loopback only, and nothing else", () => {
  assert.equal(validSavedForward(saved()), true);
  assert.equal(validSavedForward(saved({ localPort: 0, address: "::1" })), true);
  assert.equal(
    validSavedForward(saved({ kind: "pod", name: "web-0.v1", follow: false, remotePort: 8080 })),
    true,
  );
  for (const bad of [
    saved({ address: "0.0.0.0" }),
    saved({ address: "::" }),
    saved({ address: "192.168.0.2" }),
    saved({ address: "localhost" }),
    saved({ id: "x-1" }),
    saved({ id: "sf-" }),
    saved({ id: "sf-1234567890" }),
    saved({ label: "" }),
    saved({ label: "  " }),
    saved({ label: "x".repeat(81) }),
    saved({ label: "a‮b" }),
    saved({ label: "a\nb" }),
    saved({ namespace: "Team" }),
    saved({ namespace: "a/b" }),
    saved({ namespace: "" }),
    saved({ name: "a.b" }),
    saved({ name: "a".repeat(64) }),
    saved({ kind: "pod", name: "a".repeat(254), follow: false }),
    saved({ kind: "deployment" }),
    saved({ kind: "pod", follow: true }),
    saved({ remotePort: 0 }),
    saved({ remotePort: 65536 }),
    saved({ remotePort: 1.5 }),
    saved({ localPort: -1 }),
    saved({ localPort: 65536 }),
    saved({ localPort: "80" }),
    saved({ follow: "yes" }),
    // Anything more is not a reference: a token, a UID, a Secret.
    saved({ token: "secret" }),
    saved({ podUid: "uid-1" }),
    null,
    [],
    "saved",
  ]) {
    assert.equal(validSavedForward(bad), false, JSON.stringify(bad));
  }
  const without = saved() as Record<string, unknown>;
  delete without.address;
  assert.equal(validSavedForward(without), false);
});

const savedPlan = (changes: Record<string, unknown> = {}) => ({
  id: "sf-1",
  connectionId: "c1",
  kind: "service",
  pod: "web-a",
  podUid: "uid-a",
  remotePort: 8080,
  servicePort: 80,
  address: "127.0.0.1",
  localPort: 8080,
  localPortFree: true,
  follow: true,
  ...changes,
});

test("the plan of a saved forward answers the one asked about and names the Pod to confirm", () => {
  assert.deepEqual(parseSavedPlan(savedPlan(), "sf-1"), savedPlan());
  assert.doesNotThrow(() =>
    parseSavedPlan(
      savedPlan({ kind: "pod", servicePort: null, follow: false, localPort: 0 }),
      "sf-1",
    ),
  );
  for (const bad of [
    savedPlan({ id: "sf-2" }),
    savedPlan({ connectionId: "" }),
    savedPlan({ pod: "" }),
    savedPlan({ podUid: "" }),
    savedPlan({ kind: "deployment" }),
    savedPlan({ servicePort: null }),
    savedPlan({ kind: "pod", servicePort: 80, follow: false }),
    savedPlan({ kind: "pod", servicePort: null }),
    savedPlan({ address: "0.0.0.0" }),
    savedPlan({ localPort: 70000 }),
    savedPlan({ localPortFree: "yes" }),
    savedPlan({ follow: 1 }),
    null,
  ]) {
    assert.throws(() => parseSavedPlan(bad, "sf-1"), /inválid/, JSON.stringify(bad));
  }
});

test("a forward started from a saved one is a new live session on the Pod that was confirmed", () => {
  const asked = { podUid: "uid-pod", localPort: 51313 };
  assert.doesNotThrow(() => parseSavedStarted(forward({ id: "pf-3" }), asked));
  assert.doesNotThrow(() =>
    parseSavedStarted(forward({ localPort: 40000 }), { ...asked, localPort: 0 }),
  );
  for (const bad of [
    forward({ podUid: "uid-other" }),
    forward({ localPort: 51314 }),
    forward({ state: "stopped", message: "Encerrado." }),
    forward({ total: 1 }),
    forward({ message: "Último erro.", issue: "other" }),
    viaService({ follow: true, switches: 1, history: [move()], podUid: "uid-b" }),
    null,
  ]) {
    assert.throws(() => parseSavedStarted(bad, asked), /inválid|incompat/, JSON.stringify(bad));
  }
});
