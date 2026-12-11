import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_REPLICAS,
  parseHistory,
  parsePlan,
  parseReplicas,
  parseRollout,
  workloadAbilities,
} from "../src/lib/workload-contract.ts";

const plan = (changes: Record<string, unknown> = {}) => ({
  kind: "Deployment",
  replicas: 2,
  paused: false,
  scalable: true,
  restartable: true,
  hpas: [{ name: "web", min: 2, max: 8, current: 2, desired: 3 }],
  hpasError: null,
  hpasPartial: false,
  ...changes,
});
const rollout = (changes: Record<string, unknown> = {}) => ({
  subject: "rollout",
  state: "progressing",
  summary: "1 de 3 réplicas atualizadas.",
  desired: 3,
  updated: 1,
  ready: 1,
  available: 1,
  conditions: [
    { type: "Progressing", status: "True", reason: "NewReplicaSetAvailable", message: null },
  ],
  ...changes,
});

test("only Deployments, StatefulSets, ReplicaSets and DaemonSets offer operations, each its own", () => {
  assert.deepEqual(workloadAbilities("apps", "deployments"), {
    scale: true,
    restart: true,
    job: false,
  });
  assert.deepEqual(workloadAbilities("apps", "statefulsets"), {
    scale: true,
    restart: true,
    job: false,
  });
  assert.deepEqual(workloadAbilities("apps", "replicasets"), {
    scale: true,
    restart: false,
    job: false,
  });
  assert.deepEqual(workloadAbilities("apps", "daemonsets"), {
    scale: false,
    restart: true,
    job: false,
  });
  assert.deepEqual(workloadAbilities("batch", "cronjobs"), {
    scale: false,
    restart: false,
    job: true,
  });
  for (const [group, resource] of [
    ["", "pods"],
    ["batch", "jobs"],
    ["", "cronjobs"],
    ["apps", "cronjobs"],
    ["", "deployments"],
    ["example.com", "deployments"],
    ["apps", "widgets"],
    ["apps", ""],
  ]) {
    assert.equal(workloadAbilities(group, resource), null, `${group}/${resource}`);
  }
});

test("a number of replicas is a whole number from 0 to the limit", () => {
  assert.equal(MAX_REPLICAS, 10000);
  assert.equal(parseReplicas("0"), 0);
  assert.equal(parseReplicas(" 7 "), 7);
  assert.equal(parseReplicas("10000"), 10000);
  assert.equal(parseReplicas("00012"), 12);
  for (const bad of [
    "",
    " ",
    "-1",
    "1.5",
    "1e3",
    "10001",
    "99999",
    "100000",
    "abc",
    "1 2",
    "+3",
    "0x10",
    "١٢",
  ]) {
    assert.equal(parseReplicas(bad), null, JSON.stringify(bad));
  }
});

test("a plan has replicas exactly when it can be scaled", () => {
  assert.deepEqual(parsePlan(plan()), plan());
  const daemon = plan({ kind: "DaemonSet", replicas: null, scalable: false, hpas: [] });
  assert.equal(parsePlan(daemon).replicas, null);
  assert.throws(() => parsePlan(plan({ replicas: null })), /inválida/);
  assert.throws(() => parsePlan(plan({ kind: "DaemonSet", scalable: true })), /inválida/);
  assert.doesNotThrow(() => parsePlan(plan({ hpasError: "Sem permissão.", hpas: [] })));
});

test("a malformed plan is refused", () => {
  for (const bad of [
    null,
    "x",
    [],
    plan({ kind: 1 }),
    plan({ replicas: -1 }),
    plan({ replicas: 1.5 }),
    plan({ replicas: "2" }),
    plan({ paused: "no" }),
    plan({ scalable: 1 }),
    plan({ restartable: undefined }),
    plan({ hpas: {} }),
    plan({ hpas: [null] }),
    plan({ hpas: [{ name: 1, min: 1, max: 2, current: 1, desired: 1 }] }),
    plan({ hpas: [{ name: "a", min: -1, max: 2, current: 1, desired: 1 }] }),
    plan({ hpas: [{ name: "a", min: "1", max: 2, current: 1, desired: 1 }] }),
    plan({ hpasError: 3 }),
    plan({ hpasPartial: null }),
  ]) {
    assert.throws(() => parsePlan(bad), /inválida/, JSON.stringify(bad)?.slice(0, 80));
  }
});

test("a rollout status is one of the fixed states with a summary and counts", () => {
  for (const state of ["complete", "progressing", "failed", "paused", "unknown"]) {
    assert.equal(parseRollout(rollout({ state })).state, state);
  }
  assert.doesNotThrow(() =>
    parseRollout(
      rollout({ desired: null, updated: null, ready: null, available: null, conditions: [] }),
    ),
  );
  for (const bad of [
    null,
    [],
    rollout({ subject: "deploy" }),
    rollout({ subject: undefined }),
    rollout({ state: "done" }),
    rollout({ state: 1 }),
    rollout({ summary: "" }),
    rollout({ summary: null }),
    rollout({ desired: -1 }),
    rollout({ updated: "1" }),
    rollout({ ready: 1.5 }),
    rollout({ conditions: null }),
    rollout({ conditions: [null] }),
    rollout({ conditions: [{ type: 1, status: "True", reason: null, message: null }] }),
    rollout({ conditions: [{ type: "X", status: "True", reason: 3, message: null }] }),
    rollout({ conditions: [{ type: "X", status: "True", reason: null, message: 3 }] }),
  ]) {
    assert.throws(() => parseRollout(bad), /inválida/, JSON.stringify(bad)?.slice(0, 80));
  }
});

const revision = (changes: Record<string, unknown> = {}) => ({
  revision: 3,
  replicaSet: "web-3",
  images: ["web:3"],
  changeCause: null,
  created: "2026-10-03T10:00:00Z",
  current: true,
  ...changes,
});
const history = (changes: Record<string, unknown> = {}) => ({
  paused: false,
  currentRevision: 3,
  revisions: [revision(), revision({ revision: 2, replicaSet: "web-2", current: false })],
  partial: false,
  historyLimit: 10,
  ...changes,
});

test("a history lists unique revisions newest first with the current one marked", () => {
  assert.equal(parseHistory(history()).revisions.length, 2);
  assert.doesNotThrow(() =>
    parseHistory(history({ revisions: [], currentRevision: null, historyLimit: null })),
  );
  // Without a current revision in the list (it may have been cut) none is marked.
  assert.doesNotThrow(() =>
    parseHistory(
      history({ currentRevision: 9, revisions: [revision({ revision: 2, current: false })] }),
    ),
  );
});

test("a history that contradicts itself or is malformed is refused", () => {
  for (const bad of [
    null,
    [],
    history({ paused: 1 }),
    history({ currentRevision: -1 }),
    history({ currentRevision: 1.5 }),
    history({ currentRevision: "3" }),
    history({ revisions: {} }),
    history({ revisions: [null] }),
    history({ partial: undefined }),
    history({ historyLimit: -1 }),
    // Order, duplicates and the current mark.
    history({ revisions: [revision({ revision: 2, current: false }), revision()] }),
    history({ revisions: [revision(), revision()] }),
    history({ revisions: [revision({ current: false })] }),
    history({ revisions: [revision({ revision: 2, current: true })] }),
    // Fields of a revision.
    history({ revisions: [revision({ replicaSet: "" })] }),
    history({ revisions: [revision({ replicaSet: 3 })] }),
    history({ revisions: [revision({ images: "web" })] }),
    history({ revisions: [revision({ images: [1] })] }),
    history({ revisions: [revision({ changeCause: 3 })] }),
    history({ revisions: [revision({ created: 3 })] }),
    history({ revisions: [revision({ revision: 1.5 })] }),
    history({ revisions: [revision({ revision: -3 })] }),
    history({ revisions: [revision({ current: "yes" })] }),
  ]) {
    assert.throws(() => parseHistory(bad), /inválida/, JSON.stringify(bad)?.slice(0, 80));
  }
});

test("a Job is followed with the same shape", () => {
  assert.equal(parseRollout(rollout({ subject: "job" })).subject, "job");
});
