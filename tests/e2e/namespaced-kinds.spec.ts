import { test, expect, type Page } from "@playwright/test";
import { catalogOf, createTranslate, type Language } from "../../src/lib/i18n";
import { installFixture, type FixtureWindow } from "./fixture";

// Four namespaced kinds of the catalog, read-only: Leases, LimitRanges, ResourceQuotas and
// PodTemplates. The fixture plays the IPC with synthetic data; nothing here touches a real cluster.

const SHOTS = "coverage/capturas/MEL-05";

type Kind = {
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
  /** Something only the YAML has: it must not be on the screen before the detail is loaded. */
  hidden: string;
};

const KINDS: Kind[] = [
  {
    kind: "leases",
    label: "Leases",
    title:
      "Leases are namespaced, follow the selected namespace, list declared fields and open their detail",
    group: "coordination.k8s.io",
    name: "kube-scheduler",
    status: "Titular",
    detail: "Duração, transições e renovação",
    cell: "Duração: 15 s; transições: 3; renovada: 2026-11-14T10:00:00Z",
    yaml: "kind: Lease",
    hidden: "synthetic-private-acquire",
  },
  {
    kind: "limitranges",
    label: "LimitRanges",
    title:
      "LimitRanges are namespaced, follow the selected namespace, list declared fields and open their detail",
    group: "",
    name: "defaults",
    status: "Limites declarados",
    detail: "Tipos e campos declarados",
    cell: "Tipos: Container, PersistentVolumeClaim; campos declarados: default, defaultRequest, max, min",
    yaml: "kind: LimitRange",
    hidden: "synthetic-private-cpu",
  },
  {
    kind: "resourcequotas",
    label: "ResourceQuotas",
    title:
      "ResourceQuotas are namespaced, follow the selected namespace, list declared fields and open their detail",
    group: "",
    name: "compute",
    status: "Recursos limitados",
    detail: "Uso por recurso e escopos",
    cell: "Uso: pods 3/10, requests.cpu 1500m/4; escopos: nenhum",
    yaml: "kind: ResourceQuota",
    hidden: "synthetic-private-priority",
  },
  {
    kind: "podtemplates",
    label: "PodTemplates",
    title:
      "PodTemplates are namespaced, follow the selected namespace, list declared fields and open their detail",
    group: "",
    name: "web-template",
    status: "Quantidade de containers",
    detail: "Containers de init, volumes e política de reinício",
    cell: "Containers de init: 1; volumes: 2; política de reinício: Always",
    yaml: "kind: PodTemplate",
    hidden: "synthetic-private-env-value",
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

async function useNamespace(page: Page, name = "team-a") {
  const namespaces = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  await namespaces.getByRole("button").first().click();
  await page.getByRole("searchbox", { name: "Buscar namespace" }).fill(name);
  await page.getByRole("button", { name: `Usar namespace ${name}`, exact: true }).click();
}

test("the namespaced kinds sit in the menu groups the scope names, without internal scrolling", async ({
  page,
}) => {
  await installFixture(page);
  await connect(page);
  const nav = page.getByRole("navigation", { name: "Recursos Kubernetes" });
  await expect(nav.getByRole("button")).toHaveCount(44);
  for (const [group, labels] of [
    [
      "Workloads",
      ["Pods", "Deployments", "StatefulSets", "ReplicaSets", "DaemonSets", "Jobs", "CronJobs"],
    ],
    [
      "Cluster",
      ["Nodes", "Namespaces", "Events", "PriorityClasses", "RuntimeClasses", "Leases", "CSRs"],
    ],
    ["Configuração", ["ConfigMaps", "ServiceAccounts", "Secrets", "LimitRanges", "ResourceQuotas"]],
  ] as const) {
    const menu = nav.getByRole("group", { name: group, exact: true });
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
  await expect(
    nav
      .getByRole("group", { name: "Workloads", exact: true })
      .getByRole("button", { name: "PodTemplates", exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/menu-grupos.png`, fullPage: true });
});

for (const c of KINDS) {
  test(c.title, async ({ page }) => {
    await installFixture(page);
    await connect(page);
    await useNamespace(page);
    const menu = resourceMenu(page);
    await menu.getByRole("button", { name: c.label, exact: true }).click();
    await expect(page.getByRole("heading", { name: `${c.label} · team-a` })).toBeVisible();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    await expect(page.getByRole("columnheader", { name: "Namespace", exact: true })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: c.status, exact: true })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: c.detail, exact: true })).toBeVisible();
    await expect(page.getByRole("cell", { name: c.name, exact: true })).toBeVisible();
    await expect(page.getByRole("cell", { name: c.cell, exact: true })).toBeVisible();
    await expect(page.locator("body")).not.toContainText(c.hidden);
    await page.mouse.move(700, 700);
    await page.screenshot({ path: `${SHOTS}/${c.kind}-lista.png` });

    await page.locator("tr.resource-table__row").press("Enter");
    // Its identity names the namespace; it is not a cluster-scoped object.
    await expect(page.getByText("Escopo do cluster", { exact: true })).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText(c.hidden);
    await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
    await expect(page.getByLabel("YAML do recurso")).toContainText(c.yaml);
    // Only the explicit detail brings the full object, as for any other workload or policy.
    if (c.kind === "podtemplates")
      await expect(page.getByLabel("YAML do recurso")).toContainText(c.hidden);
    await page.screenshot({ path: `${SHOTS}/${c.kind}-detalhe.png`, fullPage: true });

    const requests = await page.evaluate(
      () => (window as unknown as FixtureWindow).__fixtureRequests,
    );
    const lists = requests.filter((r) => r.command === "list_resources" && r.args.kind === c.kind);
    expect(lists.length).toBeGreaterThan(0);
    expect(lists.every((r) => r.args.namespace === "team-a")).toBe(true);
    // Reading one kind never lists another kind of object, least of all Secrets or Pods of the
    // namespace that the template or the quota speaks about.
    const others = requests
      .filter((r) => r.command === "list_resources")
      .map((r) => r.args.kind as string)
      .filter((kind) => kind !== c.kind && kind !== "pods" && kind !== "namespaces");
    expect(others).toEqual([]);
    expect(JSON.stringify(requests.map((r) => r.args))).not.toMatch(/"secrets"/);
    const details = requests.filter((r) => r.command === "get_resource_detail");
    expect(details).toHaveLength(1);
    expect(details[0].args.reference).toMatchObject({
      group: c.group,
      version: "v1",
      resource: c.kind,
      namespace: "team-a",
      name: c.name,
      uid: "connection-a-uid",
    });
    await page.getByRole("button", { name: /Fechar detalhes/ }).click();
    await menu.getByRole("button", { name: c.label, exact: true }).click();
    await menu.getByRole("button", { name: /^Pods/ }).click();
    await expect(page.getByRole("heading", { name: "Pods · team-a" })).toBeVisible();
  });
}

test("the namespaced kinds across all namespaces keep the namespace of each row", async ({
  page,
}) => {
  await installFixture(page);
  await connect(page);
  const menu = resourceMenu(page);
  for (const c of KINDS) {
    await menu.getByRole("button", { name: c.label, exact: true }).click();
    await expect(page.getByRole("heading", { name: `${c.label} · Todos` })).toBeVisible();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    await expect(page.getByRole("cell", { name: "team-a", exact: true })).toBeVisible();
    const requests = await page.evaluate(
      () => (window as unknown as FixtureWindow).__fixtureRequests,
    );
    const lists = requests.filter((r) => r.command === "list_resources" && r.args.kind === c.kind);
    expect(lists.length).toBeGreaterThan(0);
    expect(lists.every((r) => r.args.namespace === null)).toBe(true);
  }
});

test("an empty answer, no access and an API the cluster does not serve are three different states for the namespaced kinds, and Pods stay available", async ({
  page,
}) => {
  for (const scenario of ["class-empty", "class-denied", "class-absent"] as const) {
    await installFixture(page, scenario);
    await connect(page);
    await useNamespace(page);
    const menu = resourceMenu(page);
    for (const c of KINDS) {
      await menu.getByRole("button", { name: /^Pods/ }).click();
      await menu.getByRole("button", { name: new RegExp(`^${c.label}`) }).click();
      await expect(page.getByRole("heading", { name: `${c.label} · team-a` })).toBeVisible();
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
      if (c.kind === "podtemplates") {
        await page.screenshot({ path: `${SHOTS}/estado-${scenario}.png` });
      }
      await menu.getByRole("button", { name: c.label, exact: true }).click();
      await menu.getByRole("button", { name: /^Pods/ }).click();
      await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    }
  }
});

for (const language of ["en", "pt-BR"] as const satisfies readonly Language[]) {
  test(`the namespaced kinds read in ${language}: menu, columns, row, detail header and help, with nothing left in the other language`, async ({
    page,
  }) => {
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
    const labels: Record<string, { status: string; detail: string; cell: string; help: RegExp }> = {
      leases: english
        ? {
            status: "Holder",
            detail: "Duration, transitions and renewal",
            cell: "Duration: 15 s; transitions: 3; renewed: 2026-11-14T10:00:00Z",
            help: /^Namespaced resource, group coordination\.k8s\.io/,
          }
        : {
            status: "Titular",
            detail: "Duração, transições e renovação",
            cell: KINDS[0].cell,
            help: /^Recurso de escopo de namespace, grupo coordination\.k8s\.io/,
          },
      limitranges: english
        ? {
            status: "Declared limits",
            detail: "Types and declared fields",
            cell: "Types: Container, PersistentVolumeClaim; declared fields: default, defaultRequest, max, min",
            help: /^Namespaced resource\. It shows how many limits/,
          }
        : {
            status: "Limites declarados",
            detail: "Tipos e campos declarados",
            cell: KINDS[1].cell,
            help: /^Recurso de escopo de namespace\. Mostra quantos limites/,
          },
      resourcequotas: english
        ? {
            status: "Limited resources",
            detail: "Usage by resource and scopes",
            cell: "Usage: pods 3/10, requests.cpu 1500m/4; scopes: none",
            help: /^Namespaced resource\. Limited resources is the number/,
          }
        : {
            status: "Recursos limitados",
            detail: "Uso por recurso e escopos",
            cell: KINDS[2].cell,
            help: /^Recurso de escopo de namespace\. Recursos limitados é o número/,
          },
      podtemplates: english
        ? {
            status: "Container count",
            detail: "Init containers, volumes and restart policy",
            cell: "Init containers: 1; volumes: 2; restart policy: Always",
            help: /^Namespaced resource, core group \(v1\)/,
          }
        : {
            status: "Quantidade de containers",
            detail: "Containers de init, volumes e política de reinício",
            cell: KINDS[3].cell,
            help: /^Recurso de escopo de namespace, grupo principal \(v1\)/,
          },
    };
    const menu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: t("menu.resource"), exact: true }) });
    for (const c of KINDS) {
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
      await expect(page.getByText(label.help)).toBeVisible();
      const text = await page.evaluate(() => document.body.innerText);
      for (const key of keys)
        expect(text.includes(key), `${c.kind}: key ${key} shown as text`).toBe(false);
      expect(text.replace(/\{[a-zA-Z0-9]+\}/g, "@@")).not.toContain("@@");
      if (english) {
        const lines = text
          .split("\n")
          .filter((line) =>
            /[áàâãéêíóôõúç]|\b(não|nenhum|nenhuma|para|sem|uma|dos|das|este|esta|erro|declarad[oa]s?|padrão|política|reinício)\b/i.test(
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
