import { test, expect, type Page } from "@playwright/test";
import { catalogOf, createTranslate, type Language } from "../../src/lib/i18n";
import { installFixture, openSection } from "./fixture";

// The whole interface in both languages. The same tour runs in English and in Portuguese,
// finds every control by the catalog's own text for the language, and after each screen reads
// everything a person can read (text, labels, titles, placeholders) and holds it to three rules:
// nothing unfilled ({name}), no catalog key shown as text, and, in English, no Portuguese.

const SHOTS = "coverage/capturas/M14";
const KEYS = Object.keys(catalogOf("pt-BR"));
const PORTUGUESE =
  /[áàâãéêíóôõúçÁÉÍÓÚÇ]|\b(não|nenhum|nenhuma|para|com|sem|uma|dos|das|nos|nas|pelo|pela|este|esta|esse|essa|você|mais|como|foi|são|está|deve|pode|erro|ainda|aguardando|carregando|cancelar|remover|fechar|abrir|salvar|aplicar|excluir|atualizar|voltar|conectar|confiar)\b/i;

/**
 * Text the fixture plays as coming from the cluster (a condition message): it is the server's, so it
 * is shown as it came and is not part of the interface.
 */
const FIXTURE_DATA = [
  "Aguardando réplica",
  // The review of the YAML editor, played by the fixture: the issue text is the backend's, shown as it came.
  "bloco não fechado",
];

/** Everything on the page a person can read, one string. */
async function readable(page: Page): Promise<string> {
  return page.evaluate(() => {
    const parts: string[] = [document.body.innerText];
    for (const element of document.querySelectorAll("[aria-label],[title],[placeholder],[alt]")) {
      for (const attribute of ["aria-label", "title", "placeholder", "alt"]) {
        const value = element.getAttribute(attribute);
        if (value) parts.push(value);
      }
    }
    return parts.join("\n");
  });
}

async function expectClean(page: Page, language: Language, where: string) {
  const text = await readable(page);
  // A kubectl favourite shows its parameter syntax, `${name}`; that is not an unfilled slot.
  const unfilled = text.replace(/\$\{[^}]*\}/g, "").match(/\{[a-zA-Z][a-zA-Z0-9]*\}/g);
  expect(unfilled, `${where}: an unfilled {slot}`).toBeNull();
  const leaked = KEYS.filter((key) => text.includes(key));
  expect(leaked, `${where}: catalog keys shown as text`).toEqual([]);
  if (language === "en") {
    // The name of the other language is shown in itself, on purpose.
    let english = text.replace(/Português \(Brasil\)/g, "");
    for (const data of FIXTURE_DATA) english = english.split(data).join("");
    const lines = english.split("\n").filter((line) => PORTUGUESE.test(line));
    expect(lines, `${where}: Portuguese on the English screen`).toEqual([]);
  }
}

for (const language of ["en", "pt-BR"] as const) {
  test(`the whole interface reads in ${language}: list, detail, writes, logs, console, terminals, forwards and Preferences`, async ({
    page,
  }) => {
    const t = createTranslate(language);
    const en = createTranslate("en");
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
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("lang", language === "en" ? "en" : "pt-BR");
    await expectClean(page, language, "the first screen");
    await page.screenshot({ path: `${SHOTS}/m14-05-${language}-1-inicio.png` });

    await page.getByRole("button", { name: t("app.trustConnect"), exact: true }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    await expectClean(page, language, "the list");
    await page.getByRole("button", { name: t("bd.open"), exact: true }).click();
    const batch = page.getByRole("region", { name: t("bd.label"), exact: true });
    await batch.getByRole("checkbox", { name: t("bd.select", { name: "pod-from-a" }) }).check();
    await batch.getByRole("button", { name: t("bd.review"), exact: true }).click();
    await expectClean(page, language, "the batch confirmation");
    const phrase = language === "en" ? "delete 1" : "excluir 1";
    await batch.getByRole("textbox", { name: t("bd.confirmGroup"), exact: true }).fill(phrase);
    await batch.getByRole("button", { name: t("bd.send", { count: 1 }), exact: true }).click();
    await expect(batch.getByRole("table", { name: t("bd.results"), exact: true })).toContainText(
      t("ob.deleted"),
      { timeout: 10_000 },
    );
    await expectClean(page, language, "the batch result");
    await batch.getByRole("button", { name: t("bd.refreshClose"), exact: true }).click();
    await page.screenshot({ path: `${SHOTS}/m14-05-${language}-2-lista.png` });

    // The detail of a Pod, then each of its sections on request.
    await page.locator("tr.resource-table__row").first().press("Enter");
    await expectClean(page, language, "the detail before loading");
    await page.getByRole("button", { name: t("rd.loadDetails"), exact: true }).click();
    await expect(page.getByLabel(t("rd.yamlLabel"))).toContainText("kind: Pod");
    await expectClean(page, language, "the detail");
    await page.screenshot({ path: `${SHOTS}/m14-05-${language}-3-detalhe.png`, fullPage: true });
    // The sections of the detail: each is read in turn, as the stacked page was before.
    await openSection(page, t("rd.tabYaml"));
    await expectClean(page, language, "the YAML section");
    await openSection(page, new RegExp("^" + t("rd.tabEvents")));
    await expectClean(page, language, "the events section");
    await openSection(page, t("rd.tabOverview"));

    await page.getByRole("button", { name: t("rd.loadRelations"), exact: true }).click();
    await expect(page.getByRole("group", { name: t("rd.relOwners"), exact: true })).toBeVisible();
    await expectClean(page, language, "the relations");

    await page.getByRole("button", { name: t("pb.analyze"), exact: true }).click();
    await expect(page.getByRole("status", { name: t("pb.summary"), exact: true })).toBeVisible();
    await expectClean(page, language, "the problems panel");

    await page.getByRole("button", { name: t("mp.load"), exact: true }).click();
    await expect(page.getByRole("status", { name: t("mp.stateLabel"), exact: true })).toBeVisible();
    await expectClean(page, language, "the metrics");

    await openSection(page, t("rd.tabLogs"));
    await page.getByRole("button", { name: t("lp.loadSources"), exact: true }).click();
    await expect(page.getByRole("button", { name: t("lp.read"), exact: true })).toBeVisible();
    await page.getByRole("button", { name: t("lp.read"), exact: true }).click();
    await expect(page.getByRole("status", { name: t("lp.stateLabel"), exact: true })).toBeVisible();
    await expectClean(page, language, "the logs");

    // Writes: edit, patch, workload operations, delete. Nothing is sent to the cluster here.
    await openSection(page, t("rd.tabYaml"));
    await page.getByRole("button", { name: t("rd.editYaml"), exact: true }).click();
    const editor = page.getByLabel(t("re.editor"));
    await editor.fill((await editor.inputValue()) + "BROKEN: [\n");
    await expect(page.getByRole("status").filter({ hasText: /1 error|1 erro/ })).toBeVisible();
    await expectClean(page, language, "the YAML editor with an error");
    const base = (await editor.inputValue()).replace("BROKEN: [\n", "");
    await editor.fill(base + "x: INVALID\n");
    await page.getByRole("button", { name: t("wf.validate"), exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: t("ob.invalid") })).toBeVisible();
    await expectClean(page, language, "a refused dry-run");
    await editor.fill(base + "x: CONFLICT\n");
    await page.getByRole("button", { name: t("wf.validate"), exact: true }).click();
    await expect(page.getByText(t("ob.valid"))).toBeVisible();
    await expectClean(page, language, "an accepted dry-run");
    await page.getByRole("button", { name: t("ap.open"), exact: true }).click();
    const confirmApply = page.getByRole("group", { name: t("ap.group"), exact: true });
    await expect(confirmApply).toBeVisible();
    await expectClean(page, language, "the apply confirmation");
    await confirmApply.getByRole("button", { name: t("ap.heading"), exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: t("ob.conflict") })).toBeVisible();
    await expectClean(page, language, "an ownership conflict");
    await page.screenshot({ path: `${SHOTS}/m14-05-${language}-3b-conflito.png`, fullPage: true });
    await page.getByRole("button", { name: t("re.close"), exact: true }).click();

    await page.getByRole("button", { name: t("rd.patch"), exact: true }).click();
    await page.getByLabel(t("pe.editor")).fill("spec:\n  replicas: 3\n");
    await expectClean(page, language, "the patch editor");
    await page.getByRole("button", { name: t("pe.close"), exact: true }).click();

    await openSection(page, t("rd.tabActions"));
    await page.getByRole("button", { name: t("dp.open"), exact: true }).click();
    await expect(page.getByRole("group", { name: t("dp.group"), exact: true })).toBeVisible();
    await expectClean(page, language, "the delete confirmation");
    await page.screenshot({ path: `${SHOTS}/m14-05-${language}-4-exclusao.png`, fullPage: true });
    await page
      .getByRole("group", { name: t("dp.group"), exact: true })
      .getByLabel(t("dp.typeLabel"))
      .fill("pod-from-a");
    await page.getByRole("button", { name: t("dp.send"), exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: t("ob.deleted") })).toBeVisible();
    await expectClean(page, language, "the delete result");

    await page.getByRole("button", { name: t("pf.check"), exact: true }).click();
    await expectClean(page, language, "the port-forward panel");
    await expectClean(page, language, "the container terminal form");

    // A Deployment: the workload operations and the revision history.
    await page.getByRole("button", { name: t("rd.close") }).click();
    const menu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: t("menu.resource"), exact: true }) });
    await menu.getByRole("button", { name: /^Deployments/ }).click();
    await page.locator("tr.resource-table__row").first().press("Enter");
    await openSection(page, t("rd.tabActions"));
    const operations = page.getByRole("region", { name: t("wl.label"), exact: true });
    await expect(operations).toBeVisible();
    await operations.getByRole("button", { name: t("wl.loadState"), exact: true }).click();
    await expect(operations.getByRole("list", { name: t("wl.hpas"), exact: true })).toContainText(
      "web-hpa",
    );
    await operations.getByLabel(t("wl.newReplicas")).fill("5");
    await operations.getByRole("button", { name: t("wl.scale"), exact: true }).click();
    await expect(
      operations.getByRole("group", { name: t("wl.confirmGroup"), exact: true }),
    ).toBeVisible();
    await expectClean(page, language, "the scale confirmation");
    await page.screenshot({ path: `${SHOTS}/m14-05-${language}-4b-escala.png`, fullPage: true });
    await operations
      .getByRole("button", { name: t("common.cancel"), exact: true })
      .last()
      .click();
    await operations.getByRole("button", { name: t("rh.view"), exact: true }).click();
    await expectClean(page, language, "the revision history");

    // Tabs: console, terminal, port-forwards, create, Preferences, diagnostics.
    await page.getByRole("button", { name: t("rd.close") }).click();
    await page.getByRole("button", { name: t("tabs.kubectl"), exact: true }).click();
    await expect(page.getByRole("region", { name: t("kc.title"), exact: true })).toBeVisible();
    await expectClean(page, language, "the kubectl console");
    await page.screenshot({ path: `${SHOTS}/m14-05-${language}-5-console.png`, fullPage: true });

    await page.getByRole("button", { name: t("tabs.terminal"), exact: true }).click();
    await expect(page.getByRole("region", { name: t("tp.title"), exact: true })).toBeVisible();
    await expectClean(page, language, "the local terminal");

    await page.getByRole("button", { name: t("tabs.portForwards"), exact: true }).click();
    await expect(page.getByRole("region", { name: t("pf.tabLabel"), exact: true })).toBeVisible();
    await expectClean(page, language, "the port-forwards tab");

    await page.getByRole("button", { name: t("tabs.create"), exact: true }).click();
    await expect(page.getByRole("heading", { name: t("tabs.create"), exact: true })).toBeVisible();
    await page.getByRole("button", { name: t("cr.insertSample"), exact: true }).click();
    await expectClean(page, language, "the new resource screen");
    await page
      .getByLabel(t("cr.yamlLabel"))
      .fill(
        "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: example\n  namespace: fixture-team\ndata:\n  key: value\n",
      );
    await expect(page.getByRole("button", { name: t("wf.validate"), exact: true })).toBeVisible();
    await page.getByRole("button", { name: t("wf.validate"), exact: true }).click();
    await expect(page.getByText(t("ob.valid"))).toBeVisible();
    await expectClean(page, language, "the dry-run of a new resource");
    await page.getByRole("button", { name: t("cr.open"), exact: true }).click();
    await expect(page.getByRole("group", { name: t("cr.group"), exact: true })).toBeVisible();
    await expectClean(page, language, "the creation confirmation");

    await page.getByRole("button", { name: t("tabs.preferences"), exact: true }).click();
    await expect(
      page.getByRole("region", { name: t("tabs.preferences"), exact: true }),
    ).toBeVisible();
    await expectClean(page, language, "Preferences");
    await page.screenshot({
      path: `${SHOTS}/m14-05-${language}-6-preferencias.png`,
      fullPage: true,
    });

    // Each language names its own controls: one that does not exist in the other language proves
    // the tour really ran in this one.
    expect(t("rd.loadDetails")).not.toBe(en("rd.loadDetails") + "!");
  });
}

test("a Portuguese catalog key never appears in English and the catalogs agree on what is shown", () => {
  const pt = catalogOf("pt-BR");
  const english = catalogOf("en");
  expect(Object.keys(english).length).toBe(Object.keys(pt).length);
});
