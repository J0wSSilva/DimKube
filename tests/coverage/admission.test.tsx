// @vitest-environment jsdom
// The admissionregistration.k8s.io/v1 kinds of cluster scope (ValidatingWebhookConfigurations,
// MutatingWebhookConfigurations, ValidatingAdmissionPolicies and ValidatingAdmissionPolicyBindings),
// read-only: the list, the columns, the detail header and its help text in both languages, and the
// identity the contract pins. Webhook addresses, CA bundles, selectors and expressions never come
// into any of it.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResourceDetail, type DetailTab } from "../../src/components/ResourceDetail";
import { ResourceTable } from "../../src/components/ResourceTable";
import { I18nProvider } from "../../src/lib/i18n-context";
import type { Language } from "../../src/lib/i18n";
import { translateBackend } from "../../src/lib/backend-messages";
import { tableColumns } from "../../src/lib/columns";
import { parseResourceDetail } from "../../src/lib/resource-detail-contract";
import { RESOURCES, filterRows, isClusterScoped, type TableRow } from "../../src/lib/resources";
import type { ResourceKind, ResourceRef } from "../../src/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
afterEach(() => cleanup());

type Case = {
  kind: ResourceKind;
  kindName: string;
  label: string;
  status: string;
  detail: string;
  statusLabel: [string, string];
  detailLabel: [string, string];
  detailEn: string;
  /** Words the help text of each language must carry. */
  help: [RegExp, RegExp];
  /** What the screen promises not to do. */
  promise: [RegExp, RegExp];
};

const CASES: Case[] = [
  {
    kind: "validatingwebhookconfigurations",
    kindName: "ValidatingWebhookConfiguration",
    label: "ValidatingWebhooks",
    status: "2",
    detail:
      "failurePolicy: Fail, Ignore; sideEffects: None; timeout: 5 s, 10 s; matchPolicy: Equivalent; regras: 3; operações: CREATE, UPDATE, +1",
    statusLabel: ["Quantidade de webhooks", "Webhook count"],
    detailLabel: [
      "failurePolicy, sideEffects, timeout, matchPolicy, regras e operações",
      "failurePolicy, sideEffects, timeout, matchPolicy, rules and operations",
    ],
    detailEn:
      "failurePolicy: Fail, Ignore; sideEffects: None; timeout: 5 s, 10 s; matchPolicy: Equivalent; rules: 3; operations: CREATE, UPDATE, +1",
    help: [/podem rejeitar pedidos/, /can reject requests/],
    promise: [/não chama nenhum webhook/, /calls no webhook/],
  },
  {
    kind: "mutatingwebhookconfigurations",
    kindName: "MutatingWebhookConfiguration",
    label: "MutatingWebhooks",
    status: "1",
    detail:
      "failurePolicy: Fail; sideEffects: NoneOnDryRun; timeout: 10 s; matchPolicy: Equivalent; reinvocationPolicy: IfNeeded; regras: 1; operações: CREATE",
    statusLabel: ["Quantidade de webhooks", "Webhook count"],
    detailLabel: [
      "failurePolicy, sideEffects, timeout, matchPolicy, reinvocationPolicy, regras e operações",
      "failurePolicy, sideEffects, timeout, matchPolicy, reinvocationPolicy, rules and operations",
    ],
    detailEn:
      "failurePolicy: Fail; sideEffects: NoneOnDryRun; timeout: 10 s; matchPolicy: Equivalent; reinvocationPolicy: IfNeeded; rules: 1; operations: CREATE",
    help: [/podem alterar pedidos/, /can change requests/],
    promise: [/não chama nenhum webhook/, /calls no webhook/],
  },
  {
    kind: "validatingadmissionpolicies",
    kindName: "ValidatingAdmissionPolicy",
    label: "AdmissionPolicies",
    status: "Fail",
    detail: "Validações: 2; variáveis: 1; paramKind: ReplicaLimit; regras: 1",
    statusLabel: ["Política de falha", "Failure policy"],
    detailLabel: [
      "Validações, variáveis, paramKind e regras",
      "Validations, variables, paramKind and rules",
    ],
    detailEn: "Validations: 2; variables: 1; paramKind: ReplicaLimit; rules: 1",
    help: [/estável desde o Kubernetes 1\.30/, /stable since Kubernetes 1\.30/],
    promise: [/não avalia nenhuma expressão/, /evaluates no expression/],
  },
  {
    kind: "validatingadmissionpolicybindings",
    kindName: "ValidatingAdmissionPolicyBinding",
    label: "AdmissionPolicyBindings",
    status: "Deny, Audit",
    detail: "Política: replica-limit.example.com; paramRef: declarado",
    statusLabel: ["Ações de validação", "Validation actions"],
    detailLabel: ["Política e paramRef", "Policy and paramRef"],
    detailEn: "Policy: replica-limit.example.com; paramRef: declared",
    help: [/põe uma política em vigor/, /puts a policy into effect/],
    promise: [/não consulta a política/, /queries neither the policy/],
  },
];

const referenceOf = (c: Case, namespace: string | null = null): ResourceRef => ({
  connectionId: "local",
  group: "admissionregistration.k8s.io",
  version: "v1",
  resource: c.kind,
  namespace,
  name: "item",
  uid: "uid-1",
});

const rowOf = (c: Case, status: string | null = c.status, detail = c.detail): TableRow => ({
  context: "local",
  reference: referenceOf(c),
  uid: "uid-1",
  name: "item",
  namespace: null,
  status,
  detail,
  ready: null,
  restarts: null,
  ageSeconds: 60,
});

const tabOf = (c: Case): DetailTab => ({
  id: "detail-1",
  key: "target",
  capturedAt: 0,
  row: rowOf(c),
});

const inLanguage = (language: Language, element: React.ReactElement) => (
  <I18nProvider language={language}>{element}</I18nProvider>
);

const table = (c: Case, language: Language, rows: TableRow[]) =>
  render(
    inLanguage(
      language,
      <ResourceTable kind={c.kind} rows={rows} loading={false} fetchedAt={0} now={60_000} />,
    ),
  );

describe("the catalog entries", () => {
  it("lists each kind once, in the Extensions group, as a cluster-scoped kind that ignores the namespace", () => {
    for (const c of CASES) {
      expect(
        RESOURCES.filter((resource) => resource.id === c.kind),
        c.kind,
      ).toEqual([{ id: c.kind, label: c.label, group: "Extensões" }]);
      expect(isClusterScoped(c.kind), c.kind).toBe(true);
      const rows = [rowOf(c)];
      expect(filterRows(rows, c.kind, "team-a", ""), c.kind).toHaveLength(1);
      expect(filterRows(rows, c.kind, null, "item"), c.kind).toHaveLength(1);
      expect(filterRows(rows, c.kind, null, "other"), c.kind).toHaveLength(0);
    }
  });

  it("has no namespace column and the two summary columns, whatever the actions", () => {
    for (const c of CASES) {
      for (const instances of [false, true]) {
        const columns = tableColumns(c.kind, false, instances);
        expect(columns.map((column) => column.id)).toEqual(
          instances
            ? ["name", "context", "status", "detail", "age", "actions"]
            : ["name", "context", "status", "detail", "age"],
        );
        expect(columns.find((column) => column.id === "status")?.label).toBe(c.statusLabel[0]);
        expect(columns.find((column) => column.id === "detail")?.label).toBe(c.detailLabel[0]);
      }
    }
  });
});

describe.each(["pt-BR", "en"] as const)("the tables in %s", (language) => {
  const en = language === "en";
  it("show their summary columns, their row and no namespace", () => {
    for (const c of CASES) {
      const { unmount } = table(c, language, [rowOf(c)]);
      expect(screen.queryByRole("columnheader", { name: "Namespace" }), c.kind).toBeNull();
      expect(
        screen.getByRole("columnheader", { name: c.statusLabel[en ? 1 : 0] }),
        c.kind,
      ).toBeTruthy();
      expect(
        screen.getByRole("columnheader", { name: c.detailLabel[en ? 1 : 0] }),
        c.kind,
      ).toBeTruthy();
      expect(screen.getAllByRole("row")[1].children[2].textContent, c.kind).toBe(c.status);
      expect(screen.getByRole("cell", { name: en ? c.detailEn : c.detail }), c.kind).toBeTruthy();
      unmount();
    }
  });

  it("read a list with every field absent, empty or malformed in the language of the screen", () => {
    const [validating, , policy, binding] = CASES;
    const read = (c: Case, detail: string, english: string) => {
      const { unmount } = table(c, language, [rowOf(c, null, detail)]);
      expect(screen.getByRole("cell", { name: en ? english : detail }), c.kind).toBeTruthy();
      expect(screen.getAllByRole("row")[1].children[2].textContent, c.kind).toBe("—");
      unmount();
    };
    read(
      validating,
      "failurePolicy: não informado; sideEffects: não informado; timeout: não informado; matchPolicy: não informado; regras: 0; operações: nenhum",
      "failurePolicy: not given; sideEffects: not given; timeout: not given; matchPolicy: not given; rules: 0; operations: none",
    );
    read(
      validating,
      "failurePolicy: nenhum; sideEffects: nenhum; timeout: nenhum; matchPolicy: nenhum; regras: 0; operações: nenhum",
      "failurePolicy: none; sideEffects: none; timeout: none; matchPolicy: none; rules: 0; operations: none",
    );
    read(
      validating,
      "failurePolicy: —; sideEffects: —; timeout: —; matchPolicy: —; regras: —; operações: —",
      "failurePolicy: —; sideEffects: —; timeout: —; matchPolicy: —; rules: —; operations: —",
    );
    read(
      policy,
      "Validações: 0; variáveis: 0; paramKind: não declarado; regras: 0",
      "Validations: 0; variables: 0; paramKind: not declared; rules: 0",
    );
    read(
      policy,
      "Validações: —; variáveis: —; paramKind: —; regras: —",
      "Validations: —; variables: —; paramKind: —; rules: —",
    );
    read(
      binding,
      "Política: não informada; paramRef: não declarado",
      "Policy: not given; paramRef: not declared",
    );
    read(binding, "Política: —; paramRef: —", "Policy: —; paramRef: —");
  });

  it("open a row only when it has a complete identity", () => {
    for (const c of CASES) {
      const open = vi.fn();
      const { unmount } = render(
        inLanguage(
          language,
          <ResourceTable
            kind={c.kind}
            rows={[rowOf(c), { ...rowOf(c), reference: null, name: "incomplete" }]}
            loading={false}
            fetchedAt={0}
            now={0}
            onOpen={open}
          />,
        ),
      );
      const rows = screen.getAllByRole("row");
      fireEvent.doubleClick(rows[1]);
      expect(open, c.kind).toHaveBeenCalledTimes(1);
      expect(open.mock.calls[0][0].reference, c.kind).toEqual(referenceOf(c));
      fireEvent.doubleClick(rows[2]);
      fireEvent.keyDown(rows[2], { key: "Enter" });
      expect(open, c.kind).toHaveBeenCalledTimes(1);
      expect(rows[2].getAttribute("aria-disabled"), c.kind).toBe("true");
      unmount();
    }
  });
});

describe.each(["pt-BR", "en"] as const)("the details in %s", (language) => {
  const en = language === "en";
  it("name their scope, their header lines and their help, and load nothing by themselves", () => {
    for (const c of CASES) {
      invoke.mockReset();
      const { unmount } = render(
        inLanguage(
          language,
          <ResourceDetail tab={tabOf(c)} contextLabel="fixture" onClose={() => {}} />,
        ),
      );
      expect(invoke, c.kind).not.toHaveBeenCalled();
      expect(screen.getByText(en ? "Cluster scope" : "Escopo do cluster"), c.kind).toBeTruthy();
      expect(
        screen.getByText(c.statusLabel[en ? 1 : 0]).nextElementSibling?.textContent,
        c.kind,
      ).toBe(c.status);
      expect(
        screen.getByText(c.detailLabel[en ? 1 : 0]).nextElementSibling?.textContent,
        c.kind,
      ).toBe(en ? c.detailEn : c.detail);
      const help =
        screen.getByText(/(grupo|group) admissionregistration\.k8s\.io \(v1/).textContent ?? "";
      expect(help, c.kind).toMatch(
        en ? /^Cluster-scoped resource/ : /^Recurso de escopo do cluster/,
      );
      expect(help, c.kind).toMatch(en ? /Read-only\.$/ : /Somente leitura\.$/);
      expect(help, c.kind).toMatch(c.help[en ? 1 : 0]);
      expect(help, c.kind).toMatch(c.promise[en ? 1 : 0]);
      // What never leaves in the list is said, and that only the YAML carries it.
      expect(help, c.kind).toMatch(en ? /never leave in the list/ : /nunca saem na listagem/);
      unmount();
    }
  });

  it("offer no action beyond the generic ones: nothing to call, evaluate, enable or disable", () => {
    for (const c of CASES) {
      const { unmount } = render(
        inLanguage(
          language,
          <ResourceDetail tab={tabOf(c)} contextLabel="fixture" onClose={() => {}} />,
        ),
      );
      expect(
        screen.queryByRole("button", {
          name: /chamar|call|testar|test|avaliar|evaluate|ativar|enable|desativar|disable/i,
        }),
        c.kind,
      ).toBeNull();
      unmount();
    }
  });
});

describe("the backend sentences", () => {
  it("read in English with every value shown as received", () => {
    for (const c of CASES) {
      expect(translateBackend(c.detail, "en"), c.kind).toBe(c.detailEn);
      expect(translateBackend(c.detail, "pt-BR"), c.kind).toBe(c.detail);
    }
    // A hostile policy name is a value, never a template: it stays as received.
    const odd = "Política: {p1}; paramRef: declarado";
    expect(translateBackend(odd, "en")).toBe("Policy: {p1}; paramRef: declared");
    expect(translateBackend("Política: a; b; paramRef: declarado", "en")).toBe(
      "Policy: a; b; paramRef: declared",
    );
  });
});

describe("the detail contract", () => {
  const snapshot = (c: Case, target = referenceOf(c)) => ({
    reference: target,
    kind: c.kindName,
    yaml: `apiVersion: admissionregistration.k8s.io/v1\nkind: ${c.kindName}\nmetadata:\n  name: item\n`,
    metadata: { name: "item", uid: "uid-1" },
    conditions: [],
    events: [
      {
        type: "Warning",
        reason: "Failed",
        message: "x",
        involvedObject: {
          uid: "uid-1",
          name: "item",
          apiVersion: "admissionregistration.k8s.io/v1",
          kind: c.kindName,
        },
      },
    ],
    eventsError: null,
    eventsPartial: false,
  });

  it("accepts each own object and refuses any other identity", () => {
    for (const c of CASES) {
      const reference = referenceOf(c);
      const good = snapshot(c);
      expect(parseResourceDetail(good, reference), c.kind).toBe(good);
      for (const foreign of [
        { kind: "Node" },
        {
          kind:
            c.kindName === "ValidatingWebhookConfiguration"
              ? "MutatingWebhookConfiguration"
              : "ValidatingWebhookConfiguration",
        },
        { apiVersion: "v1" },
        { apiVersion: "admissionregistration.k8s.io/v1beta1" },
        { apiVersion: "admissionregistration.k8s.io/v1alpha1" },
        { namespace: "team" },
        { uid: "other" },
        { name: "other" },
      ]) {
        const changed = structuredClone(good);
        Object.assign(changed.events[0].involvedObject, foreign);
        expect(
          () => parseResourceDetail(changed, reference),
          `${c.kind} ${JSON.stringify(foreign)}`,
        ).toThrow(/incompatível/);
      }
      expect(() => parseResourceDetail({ ...snapshot(c), kind: "Pod" }, reference), c.kind).toThrow(
        /incompatível/,
      );
      const namespaced = referenceOf(c, "team");
      expect(() => parseResourceDetail(snapshot(c, namespaced), namespaced), c.kind).toThrow(
        /incompatível/,
      );
      for (const wrong of [
        { ...reference, group: "cert-manager.io" },
        { ...reference, version: "v1beta1" },
      ]) {
        expect(() => parseResourceDetail(snapshot(c, wrong), wrong), c.kind).toThrow(
          /incompatível/,
        );
      }
    }
  });
});
