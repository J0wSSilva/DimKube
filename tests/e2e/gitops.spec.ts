import { expect, test, type Locator, type Page } from "@playwright/test";
import { installFixture, openSection, type FixtureWindow } from "./fixture";

// IPC is the synthetic fixture with marks added to its answers. No cluster is used.

const SHOTS = "coverage/capturas/G1";

type Mark = {
  tool: string;
  owner: { name: string; namespace: string | null };
  evidence: string;
  reconcileDisabled: boolean;
};
const ARGO: Mark = {
  tool: "argocd",
  owner: { name: "loja", namespace: null },
  evidence: "annotation",
  reconcileDisabled: false,
};
const KUSTOMIZATION: Mark = {
  tool: "fluxKustomization",
  owner: { name: "apps", namespace: "flux-system" },
  evidence: "label",
  reconcileDisabled: false,
};

/** Adds the marks to the listed rows (and a second, unmarked row) and to the details. */
async function connect(
  page: Page,
  listed: Mark[] | null,
  detailed: Mark[] | null,
  language = "pt-BR",
) {
  await installFixture(
    page,
    "normal",
    language === "en"
      ? {
          preferences: {
            language: "en",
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
        }
      : undefined,
  );
  await page.addInitScript(
    ({ listed, detailed }) => {
      const tauri = (window as unknown as FixtureWindow).__TAURI_INTERNALS__;
      const invoke = tauri.invoke;
      tauri.invoke = async (command, args) => {
        const answer = (await invoke(command, args)) as any;
        if (command === "get_resource_detail" && detailed) return { ...answer, gitops: detailed };
        if (command === "list_resources" && listed)
          return answer.map((result: any) => ({
            ...result,
            rows: result.rows.flatMap((row: any) => {
              const name = row.name + "-solto";
              const uid = row.uid + "-solto";
              return [
                { ...row, managedBy: listed },
                { ...row, name, uid, reference: { ...row.reference, name, uid } },
              ];
            }),
          }));
        return answer;
      };
    },
    { listed, detailed },
  );
  await page.goto("/");
  await page
    .getByRole("button", { name: language === "en" ? "Trust and connect" : "Confiar e conectar" })
    .click();
  await expect(page.locator("tr.resource-table__row").first()).toBeVisible();
}

const sent = (page: Page, command: string) =>
  page.evaluate(
    (name) =>
      (window as unknown as FixtureWindow).__fixtureRequests.filter(
        (request) => request.command === name,
      ).length,
    command,
  );

const openDeployment = async (page: Page) => {
  await page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) })
    .getByRole("button", { name: /^Deployments/ })
    .click();
  await page.locator("tr.resource-table__row").first().press("Enter");
};
const notes = (scope: Page | Locator) =>
  scope.getByRole("note", { name: "Gerenciado por GitOps" }).filter({ visible: true });
const ARGO_TEXT =
  "Observado: marcado como gerenciado pela Application loja (Argo CD). " +
  "Hipótese: uma mudança manual pode ser revertida ou divergir do Git.";

test("the warning is on the detail and before scale, restart, rollback and delete, and blocks none", async ({
  page,
}) => {
  await connect(page, [ARGO], null);
  await openDeployment(page);
  await expect(notes(page)).toHaveText([ARGO_TEXT]);
  await page.screenshot({ path: `${SHOTS}/g1-detalhe.png` });
  // Nothing was asked of the cluster to say it.
  expect(await sent(page, "get_resource_detail")).toBe(0);

  await openSection(page, "Ações");
  const workload = page.getByRole("region", { name: "Operações do workload" });
  await workload.getByRole("button", { name: "Carregar estado para operar" }).click();
  await workload.getByLabel("Novo número de réplicas").fill("4");
  await workload.getByRole("button", { name: "Escalar…" }).click();
  const operation = workload.getByRole("group", { name: "Confirmar operação" });
  await expect(notes(operation)).toHaveText([ARGO_TEXT]);
  await operation.getByRole("checkbox").check();
  await operation.screenshot({ path: `${SHOTS}/g1-escalar.png` });
  await operation.getByRole("button", { name: "Escalar no cluster" }).click();
  await expect.poll(() => sent(page, "scale_workload")).toBe(1);

  await workload.getByRole("button", { name: "Reiniciar…" }).click();
  await expect(notes(operation)).toHaveText([ARGO_TEXT]);
  await operation.getByRole("button", { name: "Reiniciar no cluster" }).click();
  await expect.poll(() => sent(page, "restart_workload")).toBe(1);

  await workload.getByRole("button", { name: "Ver histórico de revisões" }).click();
  await workload
    .getByRole("button", { name: /^Reverter para a revisão/ })
    .first()
    .click();
  const rollback = workload.getByRole("group", { name: "Confirmar reversão" });
  await expect(notes(rollback)).toHaveText([ARGO_TEXT]);
  await rollback.getByRole("button", { name: "Reverter no cluster" }).click();
  await expect.poll(() => sent(page, "rollback_deployment")).toBe(1);

  const remove = page.getByRole("region", { name: "Excluir recurso" });
  await remove.getByRole("button", { name: "Excluir…" }).click();
  const confirm = remove.getByRole("group", { name: "Confirmar exclusão" });
  await expect(notes(confirm)).toHaveText([ARGO_TEXT]);
  const name = await confirm.locator("p strong").first().innerText();
  await confirm.getByLabel("Confirmar nome do recurso").fill(name);
  await confirm.screenshot({ path: `${SHOTS}/g1-excluir.png` });
  await confirm.getByRole("button", { name: "Excluir no cluster" }).click();
  await expect.poll(() => sent(page, "delete_resource")).toBe(1);
});

test("what the detail reads replaces the row, and edit and patch warn before the confirmation", async ({
  page,
}) => {
  await connect(page, [ARGO], [KUSTOMIZATION]);
  await openDeployment(page);
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(notes(page)).toContainText("Kustomization flux-system/apps (Flux)");
  await expect(notes(page)).not.toContainText("Application");
  await openSection(page, "YAML");
  await page.getByRole("button", { name: "Editar YAML" }).click();
  const editor = page.getByLabel("Editor de YAML");
  await editor.fill((await editor.inputValue()) + "extra: 1\n");
  await page.getByRole("button", { name: "Validar no servidor (dry-run)" }).click();
  await page.getByRole("button", { name: "Aplicar…" }).click();
  const apply = page.getByRole("group", { name: "Confirmar aplicação" });
  await expect(notes(apply)).toContainText("Kustomization flux-system/apps");
  await apply.screenshot({ path: `${SHOTS}/g1-aplicar.png` });
  await apply.getByRole("button", { name: "Aplicar no cluster" }).click();
  // The dry-run and the write.
  await expect.poll(() => sent(page, "apply_edit")).toBe(2);

  await page.getByRole("button", { name: "Patch parcial" }).click();
  await page.getByLabel("Editor de patch").fill("spec.replicas: 3\n");
  await page.getByRole("button", { name: "Validar no servidor (dry-run)" }).click();
  await page.getByRole("button", { name: "Aplicar patch…" }).click();
  const patch = page.getByRole("group", { name: "Confirmar patch" });
  await expect(notes(patch)).toContainText("Kustomization flux-system/apps");
  await patch.getByRole("button", { name: "Aplicar patch no cluster" }).click();
  await expect.poll(() => sent(page, "apply_patch")).toBe(2);
});

test("the batch delete says how many of the chosen items are marked", async ({ page }) => {
  await connect(page, [ARGO], null);
  await page.getByRole("button", { name: "Excluir em lote…" }).click();
  const batch = page.getByRole("region", { name: "Exclusão em lote" });
  for (const box of await batch.getByRole("checkbox").all()) await box.check();
  await batch.getByRole("button", { name: "Revisar exclusão…" }).click();
  const confirm = batch.getByRole("group", { name: "Confirmar exclusão em lote" });
  await expect(notes(confirm)).toHaveText(
    "Observado: marcados como gerenciados pelo Argo CD ou pelo Flux: 1 de 2. " +
      "Hipótese: um item excluído pode ser recriado ou divergir do Git.",
  );
  await confirm.getByRole("textbox").fill("excluir 2");
  await batch.screenshot({ path: `${SHOTS}/g1-lote.png` });
  await confirm.getByRole("button", { name: /^Excluir 2/ }).click();
  await expect.poll(() => sent(page, "delete_batch_start")).toBe(1);
});

test("a related object was never read: before a write the screen says so", async ({ page }) => {
  await connect(page, [ARGO], null);
  await openDeployment(page);
  await page.getByRole("button", { name: "Carregar relações", exact: true }).click();
  await page
    .getByRole("button", { name: /^Abrir ReplicaSet/ })
    .first()
    .click();
  // The mark of the object it was opened from does not follow.
  await expect(notes(page)).toHaveCount(0);
  await openSection(page, "Ações");
  await page.getByRole("button", { name: "Excluir…" }).filter({ visible: true }).click();
  const confirm = page.getByRole("group", { name: "Confirmar exclusão" });
  await expect(notes(confirm)).toContainText("ainda não leu os metadados deste objeto");
});

test("without marks there is no warning, and the warning reads in English", async ({ page }) => {
  await connect(page, null, null);
  await openDeployment(page);
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByRole("note", { name: "Gerenciado por GitOps" })).toHaveCount(0);

  await connect(page, [ARGO, KUSTOMIZATION], null, "en");
  await page.locator("tr.resource-table__row").first().press("Enter");
  const note = page.getByRole("note", { name: "Managed by GitOps" });
  await expect(note).toContainText(
    "Observed: marked as managed by the Application loja (Argo CD).",
  );
  await expect(note).toContainText("Kustomization flux-system/apps (Flux).");
  await page.screenshot({ path: `${SHOTS}/g1-detail-en.png` });
});
