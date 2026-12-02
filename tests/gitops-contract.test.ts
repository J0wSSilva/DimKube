import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { countManaged, optionalMarks, ownerText } from "../src/lib/gitops-contract.ts";
import { parseResourceResults } from "../src/lib/resource-contract.ts";
import { parseResourceDetail } from "../src/lib/resource-detail-contract.ts";
import type { GitOpsMark, ListResourcesRequest, ResourceRef } from "../src/types.ts";

const fixture: GitOpsMark[] = JSON.parse(
  readFileSync(new URL("./fixtures/contracts/gitops.json", import.meta.url), "utf8"),
);
const [argo, kustomization, helmRelease] = fixture;

const reference: ResourceRef = {
  connectionId: "a",
  group: "apps",
  version: "v1",
  resource: "deployments",
  namespace: "team-a",
  name: "web",
  uid: "uid-1",
};
const detail = (gitops?: unknown) => ({
  reference,
  kind: "Deployment",
  containers: [],
  yaml: "kind: Deployment\n",
  metadata: { name: "web", namespace: "team-a", uid: "uid-1" },
  conditions: [],
  events: [],
  eventsError: null,
  eventsPartial: false,
  ...(gitops === undefined ? {} : { gitops }),
});
const request: ListResourcesRequest = {
  kind: "deployments",
  contexts: ["a"],
  namespace: "team-a",
};
const listing = (managedBy?: unknown) => [
  {
    context: "a",
    ok: true,
    partial: false,
    denied: false,
    error: null,
    continuation: null,
    rows: [
      {
        reference,
        uid: "uid-1",
        name: "web",
        namespace: "team-a",
        status: null,
        detail: null,
        ready: null,
        restarts: null,
        ageSeconds: 1,
        ...(managedBy === undefined ? {} : { managedBy }),
      },
    ],
  },
];

const other = (changes: Record<string, unknown>, base: GitOpsMark = argo) => [
  { ...base, ...changes },
];
const named = (name: unknown, namespace: unknown, base: GitOpsMark = argo) =>
  other({ owner: { name, namespace } }, base);

const INVALID: [string, unknown][] = [
  ["null", null],
  ["an object", { ...argo }],
  ["a null entry", [null]],
  ["a text entry", ["argocd"]],
  ["an unknown tool", other({ tool: "fleet" })],
  ["no owner", other({ owner: undefined })],
  ["a text owner", other({ owner: "loja" })],
  ["an empty name", named("", null)],
  ["an upper-case name", named("Loja", null)],
  ["a name with markup", named("<b>", null)],
  ["a long name", named("a".repeat(254), null)],
  ["a numeric name", named(1, null)],
  ["an absent namespace", named("loja", undefined)],
  ["a dotted namespace", named("loja", "a.b")],
  ["a long namespace", named("loja", "a".repeat(64))],
  ["a Flux owner without namespace", named("apps", null, kustomization)],
  ["a Flux owner without namespace", named("base", null, helmRelease)],
  ["an Argo CD label", other({ evidence: "label" })],
  ["a Flux annotation", other({ evidence: "annotation" }, kustomization)],
  ["a text flag", other({ reconcileDisabled: "no" })],
  ["no flag", other({ reconcileDisabled: undefined })],
  ["Argo CD not reconciled", other({ reconcileDisabled: true })],
  ["a release not reconciled", other({ reconcileDisabled: true }, helmRelease)],
  ["the same tool twice", [argo, argo]],
  ["more marks than tools", [...fixture, argo]],
];

test("the marks the backend sends are accepted in a detail and in a row", () => {
  assert.equal(fixture.length, 3);
  for (const marks of [undefined, [], [argo], fixture]) {
    assert.equal(optionalMarks(marks), true);
    assert.doesNotThrow(() => parseResourceDetail(detail(marks), reference));
    assert.doesNotThrow(() => parseResourceResults(listing(marks), request));
  }
  // An Application outside the namespace of Argo CD, and a dotted name.
  assert.equal(optionalMarks(named("loja.interna", "equipe-a")), true);
});

test("a mark of any other shape rejects the whole detail and the whole listing", () => {
  for (const [what, marks] of INVALID) {
    assert.equal(optionalMarks(marks), false, what);
    assert.throws(() => parseResourceDetail(detail(marks), reference), /incompatível/, what);
    assert.throws(() => parseResourceResults(listing(marks), request), /incompatível/, what);
  }
});

test("an owner is written with its namespace only when it has one", () => {
  assert.equal(ownerText(argo), "loja");
  assert.equal(ownerText(kustomization), "flux-system/apps");
});

test("a batch counts marked items once, and apart those that are not reconciled", () => {
  assert.deepEqual(countManaged([]), { managed: 0, disabled: 0 });
  assert.deepEqual(countManaged([undefined, []]), { managed: 0, disabled: 0 });
  // The fixture's Kustomization is not reconciled; beside another mark it is not "only that".
  assert.deepEqual(countManaged([fixture, [kustomization], [argo], undefined]), {
    managed: 3,
    disabled: 1,
  });
});
