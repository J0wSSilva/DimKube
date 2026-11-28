import { test, expect, type Page } from "@playwright/test";
import { catalogOf, createTranslate, type Language } from "../../src/lib/i18n";
import { installFixture, type FixtureWindow } from "./fixture";

// The cluster-scoped classes of the catalog, read-only: IngressClasses, PriorityClasses,
// RuntimeClasses, CSIDrivers, CSINodes, VolumeAttachments, VolumeAttributesClasses and
// CertificateSigningRequests, which share the journeys below. The fixture
// plays the IPC with synthetic data; nothing here touches a real cluster.

const SHOTS = "coverage/capturas/MEL-03";

type Class = {
  kind: string;
  label: string;
  /** The title of its journey, written out so the traceability matrix can find it. */
  title: string;
  group: string;
  name: string;
  /** Column headers, in Portuguese. */
  status: string;
  detail: string;
  /** What the row's cells read in Portuguese. */
  cell: string;
  /** The YAML the detail loads, which carries what the list never shows. */
  yaml: string;
  kindName: string;
  /** Something only the YAML has: it must not be on the screen before the detail is loaded. */
  hidden: string;
};

const CLASSES: Class[] = [
  {
    kind: "ingressclasses",
    label: "IngressClasses",
    title:
      "IngressClasses are cluster-scoped, ignore the namespace, list declared fields and open their detail",
    group: "networking.k8s.io",
    name: "nginx",
    status: "Classe padrão",
    detail: "Controlador e parâmetros",
    cell: "Controlador: k8s.io/ingress-nginx; parâmetros: IngressParameters/external-lb",
    yaml: "kind: IngressClass",
    kindName: "IngressClass",
    hidden: "synthetic-private-ns",
  },
  {
    kind: "priorityclasses",
    label: "PriorityClasses",
    title:
      "PriorityClasses are cluster-scoped, ignore the namespace, list declared fields and open their detail",
    group: "scheduling.k8s.io",
    name: "critical",
    status: "Valor",
    detail: "Padrão global e preempção",
    cell: "Padrão global: Não; preempção: Never",
    yaml: "kind: PriorityClass",
    kindName: "PriorityClass",
    hidden: "synthetic-private-description",
  },
  {
    kind: "runtimeclasses",
    label: "RuntimeClasses",
    title:
      "RuntimeClasses are cluster-scoped, ignore the namespace, list declared fields and open their detail",
    group: "node.k8s.io",
    name: "gvisor",
    status: "Handler do runtime",
    detail: "Overhead, seletor de nós e tolerations",
    cell: "Overhead: declarado; nodeSelector: 1; tolerations: 2",
    yaml: "kind: RuntimeClass",
    kindName: "RuntimeClass",
    hidden: "synthetic-private-label",
  },
  {
    kind: "csidrivers",
    label: "CSIDrivers",
    title:
      "CSIDrivers are cluster-scoped, ignore the namespace, list declared fields and open their detail",
    group: "storage.k8s.io",
    name: "ebs.csi.aws.com",
    status: "Anexo exigido",
    detail: "Informações do Pod, capacidade, fsGroup e modos",
    cell: "Informações do Pod: Não; capacidade: Sim; fsGroupPolicy: File; modos: Persistent, Ephemeral",
    yaml: "kind: CSIDriver",
    kindName: "CSIDriver",
    hidden: "synthetic-private-audience",
  },
  {
    kind: "csinodes",
    label: "CSINodes",
    title:
      "CSINodes are cluster-scoped, ignore the namespace, list declared fields and open their detail",
    group: "storage.k8s.io",
    name: "worker-1",
    status: "Quantidade de drivers",
    detail: "Drivers declarados",
    cell: "Drivers: ebs.csi.aws.com, efs.csi.aws.com",
    yaml: "kind: CSINode",
    kindName: "CSINode",
    hidden: "synthetic-private-node-id",
  },
  {
    kind: "volumeattachments",
    label: "VolumeAttachments",
    title:
      "VolumeAttachments are cluster-scoped, ignore the namespace, list declared fields and open their detail",
    group: "storage.k8s.io",
    name: "csi-0a1b2c",
    status: "Anexado",
    detail: "Attacher, nó, volume e erro",
    cell: "Attacher: ebs.csi.aws.com; nó: worker-1; volume: pv-1; erro: Não",
    yaml: "kind: VolumeAttachment",
    kindName: "VolumeAttachment",
    hidden: "synthetic-never-listed",
  },
  {
    kind: "volumeattributesclasses",
    label: "VolumeAttributesClasses",
    title:
      "VolumeAttributesClasses are cluster-scoped, ignore the namespace, list declared fields and open their detail",
    group: "storage.k8s.io",
    name: "gold",
    status: "Driver do CSI",
    detail: "Parâmetros declarados",
    cell: "Parâmetros declarados: 2",
    yaml: "kind: VolumeAttributesClass",
    kindName: "VolumeAttributesClass",
    hidden: "synthetic-private-throughput",
  },
  {
    kind: "certificatesigningrequests",
    label: "CSRs",
    title:
      "CertificateSigningRequests are cluster-scoped, ignore the namespace, list declared fields and open their detail",
    group: "certificates.k8s.io",
    name: "jane",
    status: "Estado do pedido",
    detail: "Signatário, usuário, grupos, usos e validade pedida",
    cell: "Signatário: kubernetes.io/kube-apiserver-client; usuário: jane; grupos: 2; usos: client auth, digital signature; validade pedida: 3600 s",
    yaml: "kind: CertificateSigningRequest",
    kindName: "CertificateSigningRequest",
    hidden: "synthetic-private-csr-request",
  },
  {
    kind: "validatingwebhookconfigurations",
    label: "ValidatingWebhooks",
    title:
      "ValidatingWebhookConfigurations are cluster-scoped, ignore the namespace, list declared fields and open their detail",
    group: "admissionregistration.k8s.io",
    name: "pod-policy.example.com",
    status: "Quantidade de webhooks",
    detail: "failurePolicy, sideEffects, timeout, matchPolicy, regras e operações",
    cell: "failurePolicy: Fail, Ignore; sideEffects: None; timeout: 5 s, 10 s; matchPolicy: Equivalent; regras: 3; operações: CREATE, UPDATE",
    yaml: "kind: ValidatingWebhookConfiguration",
    kindName: "ValidatingWebhookConfiguration",
    hidden: "synthetic-private-webhook-url",
  },
  {
    kind: "mutatingwebhookconfigurations",
    label: "MutatingWebhooks",
    title:
      "MutatingWebhookConfigurations are cluster-scoped, ignore the namespace, list declared fields and open their detail",
    group: "admissionregistration.k8s.io",
    name: "defaults.example.com",
    status: "Quantidade de webhooks",
    detail:
      "failurePolicy, sideEffects, timeout, matchPolicy, reinvocationPolicy, regras e operações",
    cell: "failurePolicy: Fail; sideEffects: NoneOnDryRun; timeout: 10 s; matchPolicy: Equivalent; reinvocationPolicy: IfNeeded; regras: 1; operações: CREATE",
    yaml: "kind: MutatingWebhookConfiguration",
    kindName: "MutatingWebhookConfiguration",
    hidden: "synthetic-private-service-path",
  },
  {
    kind: "validatingadmissionpolicies",
    label: "AdmissionPolicies",
    title:
      "ValidatingAdmissionPolicies are cluster-scoped, ignore the namespace, list declared fields and open their detail",
    group: "admissionregistration.k8s.io",
    name: "replica-limit.example.com",
    status: "Política de falha",
    detail: "Validações, variáveis, paramKind e regras",
    cell: "Validações: 2; variáveis: 1; paramKind: ReplicaLimit; regras: 1",
    yaml: "kind: ValidatingAdmissionPolicy",
    kindName: "ValidatingAdmissionPolicy",
    hidden: "synthetic-private-cel-expression",
  },
  {
    kind: "validatingadmissionpolicybindings",
    label: "AdmissionPolicyBindings",
    title:
      "ValidatingAdmissionPolicyBindings are cluster-scoped, ignore the namespace, list declared fields and open their detail",
    group: "admissionregistration.k8s.io",
    name: "replica-limit-binding.example.com",
    status: "Ações de validação",
    detail: "Política e paramRef",
    cell: "Política: replica-limit.example.com; paramRef: declarado",
    yaml: "kind: ValidatingAdmissionPolicyBinding",
    kindName: "ValidatingAdmissionPolicyBinding",
    hidden: "synthetic-private-param-name",
  },
];

const resourceMenu = (page: Page) =>
  page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });

async function connect(page: Page, trust = "Confiar e conectar") {
  await page.goto("/");
  await page.getByRole("button", { name: trust }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
}

test("the new classes sit in the menu groups the scope names, without internal scrolling", async ({
  page,
}) => {
  await installFixture(page);
  await connect(page);
  const nav = page.getByRole("navigation", { name: "Recursos Kubernetes" });
  await expect(nav.getByRole("button")).toHaveCount(44);
  for (const [group, labels] of [
    [
      "Cluster",
      ["Nodes", "Namespaces", "Events", "PriorityClasses", "RuntimeClasses", "Leases", "CSRs"],
    ],
    ["Rede", ["EndpointSlices", "Ingresses", "NetworkPolicies", "Services", "IngressClasses"]],
    [
      "Extensões",
      [
        "CRDs",
        "ValidatingWebhooks",
        "MutatingWebhooks",
        "AdmissionPolicies",
        "AdmissionPolicyBindings",
      ],
    ],
    [
      "Armazenamento",
      [
        "PVCs",
        "PVs",
        "StorageClasses",
        "CSIDrivers",
        "CSINodes",
        "VolumeAttachments",
        "VolumeAttributesClasses",
      ],
    ],
  ] as const) {
    const menu = nav.getByRole("group", { name: group, exact: true });
    await expect(menu.getByRole("button")).toHaveCount(labels.length);
    for (const label of labels)
      await expect(menu.getByRole("button", { name: label, exact: true })).toBeVisible();
    const size = await menu.evaluate((element) => ({
      overflow: getComputedStyle(element).overflowY,
      height: element.clientHeight,
      scroll: element.scrollHeight,
    }));
    expect(size.overflow, group).not.toMatch(/auto|scroll/);
    expect(size.scroll, group).toBeLessThanOrEqual(size.height + 1);
  }
  await page.screenshot({ path: `${SHOTS}/menu-grupos.png`, fullPage: true });
});

for (const c of CLASSES) {
  test(c.title, async ({ page }) => {
    await installFixture(page);
    await connect(page);
    const namespaces = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
    await namespaces.getByRole("button").first().click();
    await page.getByRole("searchbox", { name: "Buscar namespace" }).fill("team-a");
    await page.getByRole("button", { name: "Usar namespace team-a", exact: true }).click();
    const menu = resourceMenu(page);
    await menu.getByRole("button", { name: "Pods", exact: true }).click();
    await menu.getByRole("button", { name: c.label, exact: true }).click();
    await expect(page.getByRole("heading", { name: `${c.label} · Cluster` })).toBeVisible();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    await expect(page.getByRole("columnheader", { name: "Namespace", exact: true })).toHaveCount(0);
    await expect(page.getByRole("columnheader", { name: c.status, exact: true })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: c.detail, exact: true })).toBeVisible();
    await expect(page.getByRole("cell", { name: c.name, exact: true })).toBeVisible();
    await expect(page.getByRole("cell", { name: c.cell, exact: true })).toBeVisible();
    await expect(page.locator("body")).not.toContainText(c.hidden);
    await page.mouse.move(700, 700);
    await page.screenshot({ path: `${SHOTS}/${c.kind}-lista.png` });

    await page.locator("tr.resource-table__row").press("Enter");
    await expect(page.getByText("Escopo do cluster", { exact: true })).toBeVisible();
    await expect(page.locator("body")).not.toContainText(c.hidden);
    await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
    await expect(page.getByLabel("YAML do recurso")).toContainText(c.yaml);
    await page.screenshot({ path: `${SHOTS}/${c.kind}-detalhe.png`, fullPage: true });

    const requests = await page.evaluate(
      () => (window as unknown as FixtureWindow).__fixtureRequests,
    );
    const lists = requests.filter((r) => r.command === "list_resources" && r.args.kind === c.kind);
    expect(lists.length).toBeGreaterThan(0);
    expect(lists.every((r) => r.args.namespace === null)).toBe(true);
    // Reading one class never lists another kind of object, least of all Secrets.
    const others = requests
      .filter((r) => r.command === "list_resources")
      .map((r) => r.args.kind as string)
      .filter((kind) => kind !== c.kind && kind !== "pods" && kind !== "namespaces");
    expect(others).toEqual([]);
    expect(JSON.stringify(requests.map((r) => r.args))).not.toMatch(
      /"(secrets|persistentvolumes)"/,
    );
    const details = requests.filter((r) => r.command === "get_resource_detail");
    expect(details).toHaveLength(1);
    expect(details[0].args.reference).toMatchObject({
      group: c.group,
      version: "v1",
      resource: c.kind,
      namespace: null,
      name: c.name,
      uid: "connection-a-uid",
    });
    await page.getByRole("button", { name: /Fechar detalhes/ }).click();
    await menu.getByRole("button", { name: c.label, exact: true }).click();
    await menu.getByRole("button", { name: /^Pods/ }).click();
    await expect(page.getByRole("heading", { name: "Pods · team-a" })).toBeVisible();
  });
}

test("an empty answer, no access and an API the cluster does not serve are three different states, and Pods stay available", async ({
  page,
}) => {
  for (const scenario of ["class-empty", "class-denied", "class-absent"] as const) {
    await installFixture(page, scenario);
    await connect(page);
    const menu = resourceMenu(page);
    for (const c of CLASSES) {
      await menu.getByRole("button", { name: /^Pods/ }).click();
      await menu.getByRole("button", { name: new RegExp(`^${c.label}`) }).click();
      await expect(page.getByRole("heading", { name: `${c.label} · Cluster` })).toBeVisible();
      await expect(page.locator("tr.resource-table__row")).toHaveCount(0);
      const alert = page.getByRole("alert");
      if (scenario === "class-empty") {
        // It answered, it is allowed, and there is nothing: no alert, only the plain statement.
        await expect(
          page.getByText("Nenhum item nos contextos e no namespace selecionados."),
        ).toBeVisible();
        await expect(alert).toHaveCount(0);
      } else if (scenario === "class-denied") {
        await expect(alert.first()).toContainText(`Sem permissão para listar ${c.kind}.`);
        await expect(page.locator(".context-error--denied")).toHaveCount(1);
        await expect(page.locator(".context-error--failure")).toHaveCount(0);
        await expect(
          page.getByText("Nenhum item nos contextos e no namespace selecionados."),
        ).toHaveCount(0);
      } else {
        await expect(alert.first()).toContainText("HTTP 404");
        await expect(page.locator(".context-error--failure")).toHaveCount(1);
        await expect(page.locator(".context-error--denied")).toHaveCount(0);
        await expect(
          page.getByText("Nenhum item nos contextos e no namespace selecionados."),
        ).toHaveCount(0);
      }
      if (c.kind === "volumeattributesclasses") {
        await page.screenshot({ path: `${SHOTS}/estado-${scenario}.png` });
      }
      await menu.getByRole("button", { name: c.label, exact: true }).click();
      await menu.getByRole("button", { name: /^Pods/ }).click();
      await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    }
  }
});

for (const language of ["en", "pt-BR"] as const satisfies readonly Language[]) {
  test(`the classes read in ${language}: menu, columns, row, detail header and help, with nothing left in the other language`, async ({
    page,
  }) => {
    // Twelve classes in one journey: about 35 s on the macOS runner, past the usual limit.
    test.slow();
    const t = createTranslate(language);
    const keys = Object.keys(catalogOf("pt-BR"));
    await installFixture(page, "normal", {
      preferences: {
        language,
        theme: "system",
        aliases: {},
        columns: {},
        shortcuts: {},
        connections: {},
        protection: {},
        forwards: [],
        density: "compact",
        startScreen: "list",
      },
    } as never);
    await connect(page, t("app.trustConnect"));
    const english = language === "en";
    const labels: Record<string, { status: string; detail: string; cell: string }> = {
      ingressclasses: english
        ? {
            status: "Default class",
            detail: "Controller and parameters",
            cell: "Controller: k8s.io/ingress-nginx; parameters: IngressParameters/external-lb",
          }
        : { status: "Classe padrão", detail: "Controlador e parâmetros", cell: CLASSES[0].cell },
      priorityclasses: english
        ? {
            status: "Value",
            detail: "Global default and preemption",
            cell: "Global default: No; preemption: Never",
          }
        : { status: "Valor", detail: "Padrão global e preempção", cell: CLASSES[1].cell },
      runtimeclasses: english
        ? {
            status: "Runtime handler",
            detail: "Overhead, node selector and tolerations",
            cell: "Overhead: declared; nodeSelector: 1; tolerations: 2",
          }
        : {
            status: "Handler do runtime",
            detail: "Overhead, seletor de nós e tolerations",
            cell: CLASSES[2].cell,
          },
      csidrivers: english
        ? {
            status: "Attach required",
            detail: "Pod info, capacity, fsGroup and modes",
            cell: "Pod information: No; capacity: Yes; fsGroupPolicy: File; modes: Persistent, Ephemeral",
          }
        : {
            status: "Anexo exigido",
            detail: "Informações do Pod, capacidade, fsGroup e modos",
            cell: CLASSES[3].cell,
          },
      csinodes: english
        ? {
            status: "Driver count",
            detail: "Declared drivers",
            cell: "Drivers: ebs.csi.aws.com, efs.csi.aws.com",
          }
        : { status: "Quantidade de drivers", detail: "Drivers declarados", cell: CLASSES[4].cell },
      volumeattachments: english
        ? {
            status: "Attached",
            detail: "Attacher, node, volume and error",
            cell: "Attacher: ebs.csi.aws.com; node: worker-1; volume: pv-1; error: No",
          }
        : { status: "Anexado", detail: "Attacher, nó, volume e erro", cell: CLASSES[5].cell },
      volumeattributesclasses: english
        ? { status: "CSI driver", detail: "Declared parameters", cell: "Declared parameters: 2" }
        : { status: "Driver do CSI", detail: "Parâmetros declarados", cell: CLASSES[6].cell },
      certificatesigningrequests: english
        ? {
            status: "Request state",
            detail: "Signer, user, groups, usages and requested validity",
            cell: "Signer: kubernetes.io/kube-apiserver-client; user: jane; groups: 2; usages: client auth, digital signature; requested validity: 3600 s",
          }
        : {
            status: "Estado do pedido",
            detail: "Signatário, usuário, grupos, usos e validade pedida",
            cell: CLASSES[7].cell,
          },
      validatingwebhookconfigurations: english
        ? {
            status: "Webhook count",
            detail: "failurePolicy, sideEffects, timeout, matchPolicy, rules and operations",
            cell: "failurePolicy: Fail, Ignore; sideEffects: None; timeout: 5 s, 10 s; matchPolicy: Equivalent; rules: 3; operations: CREATE, UPDATE",
          }
        : {
            status: "Quantidade de webhooks",
            detail: "failurePolicy, sideEffects, timeout, matchPolicy, regras e operações",
            cell: CLASSES[8].cell,
          },
      mutatingwebhookconfigurations: english
        ? {
            status: "Webhook count",
            detail:
              "failurePolicy, sideEffects, timeout, matchPolicy, reinvocationPolicy, rules and operations",
            cell: "failurePolicy: Fail; sideEffects: NoneOnDryRun; timeout: 10 s; matchPolicy: Equivalent; reinvocationPolicy: IfNeeded; rules: 1; operations: CREATE",
          }
        : {
            status: "Quantidade de webhooks",
            detail:
              "failurePolicy, sideEffects, timeout, matchPolicy, reinvocationPolicy, regras e operações",
            cell: CLASSES[9].cell,
          },
      validatingadmissionpolicies: english
        ? {
            status: "Failure policy",
            detail: "Validations, variables, paramKind and rules",
            cell: "Validations: 2; variables: 1; paramKind: ReplicaLimit; rules: 1",
          }
        : {
            status: "Política de falha",
            detail: "Validações, variáveis, paramKind e regras",
            cell: CLASSES[10].cell,
          },
      validatingadmissionpolicybindings: english
        ? {
            status: "Validation actions",
            detail: "Policy and paramRef",
            cell: "Policy: replica-limit.example.com; paramRef: declared",
          }
        : {
            status: "Ações de validação",
            detail: "Política e paramRef",
            cell: CLASSES[11].cell,
          },
    };
    const menu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: t("menu.resource"), exact: true }) });
    for (const c of CLASSES) {
      const label = labels[c.kind];
      await menu.getByRole("button", { name: c.label, exact: true }).click();
      await expect(
        page.getByRole("columnheader", { name: label.status, exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("columnheader", { name: label.detail, exact: true }),
      ).toBeVisible();
      await expect(page.getByRole("cell", { name: label.cell, exact: true })).toBeVisible();
      await page.locator("tr.resource-table__row").press("Enter");
      await expect(page.getByText(t("rd.clusterScope"), { exact: true })).toBeVisible();
      const text = await page.evaluate(() => document.body.innerText);
      for (const key of keys)
        expect(text.includes(key), `${c.kind}: key ${key} shown as text`).toBe(false);
      expect(text.replace(/\{[a-zA-Z0-9]+\}/g, "@@")).not.toContain("@@");
      if (english) {
        const lines = text
          .split("\n")
          .filter((line) =>
            /[áàâãéêíóôõúç]|\b(não|nenhum|nenhuma|para|sem|uma|dos|das|este|esta|erro|declarad[oa]s?|padrão)\b/i.test(
              line,
            ),
          );
        // "Português (Brasil)" names the other language in itself, on purpose.
        expect(
          lines.filter((line) => !line.includes("Português")),
          `${c.kind}: Portuguese on the English screen`,
        ).toEqual([]);
      }
      await page.getByRole("button", { name: /Close details|Fechar detalhes/ }).click();
    }
    await page.screenshot({ path: `${SHOTS}/idioma-${language}.png`, fullPage: true });
  });
}
