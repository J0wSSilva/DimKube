// Takes the pictures of docs/TUTORIAL.md (Portuguese) and docs/TUTORIAL.en.md (English) from the
// real app, against two disposable clusters. Nothing here may point at a cluster you care about.
//
//   1. bash scripts/tutorial/demo-clusters.sh          (needs Docker)
//   2. Build a copy of the app that keeps its data in a folder of its own, so your preferences are
//      never touched, and open it with only the demo kubeconfigs:
//        npm run tauri build -- --no-bundle --config '{"identifier":"io.github.dimkube.tutorial"}'
//        $env:KUBECONFIG = "C:\dimkube-demo\loja-dev.yaml;C:\dimkube-demo\loja-prod.yaml"
//        $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9333"
//        .\src-tauri\target\release\dimkube.exe
//   3. npm run tutorial:images
//
// To start over, delete %APPDATA%\io.github.dimkube.tutorial and recreate the demo clusters.
//
// Every screen is photographed in Portuguese, then the language is switched in Preferences, the same
// screen is photographed in English and the language goes back. Look at the pictures before
// publishing them: a terminal or a path can show names of your machine.
import { chromium } from "@playwright/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";

const OUT = "docs/images/tutorial";
const SIZE = { width: 1280, height: 800 };
for (const lang of ["pt", "en"]) fs.mkdirSync(`${OUT}/${lang}/recursos`, { recursive: true });

const browser = await chromium.connectOverCDP("http://127.0.0.1:9333");
const page = browser.contexts()[0].pages()[0];
page.setDefaultTimeout(15000);
const wait = (ms) => page.waitForTimeout(ms);
const sidebar = page.locator("#sidebar");
const button = (name) => page.locator("button:visible", { hasText: name }).first();
const tool = (name) => page.getByRole("button", { name, exact: true }).click();

async function language(label) {
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Control+,");
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  await dialog.getByRole("button", { name: /^(Aparência|Appearance)$/ }).click();
  await dialog.getByRole("radio", { name: label }).check();
  await wait(300);
  await dialog
    .getByRole("button", { name: /^(Fechar|Close)( |$)/ })
    .first()
    .click();
  await wait(700);
}

// The many screens of the resource kinds are JPEG, which keeps the repository small.
const picture = (lang, name) =>
  page.screenshot(
    name.startsWith("recursos/")
      ? { path: `${OUT}/${lang}/${name}.jpg`, type: "jpeg", quality: 82 }
      : { path: `${OUT}/${lang}/${name}.png` },
  );

/** The screen as it is, in both languages. */
async function shot(name) {
  await picture("pt", name);
  await language("English");
  await picture("en", name);
  await language("Português (Brasil)");
}

/** For menus and dialogs, which the language switch would close: open, photograph, close, twice. */
async function overlay(name, open, close) {
  await open();
  await wait(700);
  await picture("pt", name);
  await close();
  await language("English");
  await open("en");
  await wait(700);
  await picture("en", name);
  await close("en");
  await language("Português (Brasil)");
}

const tall = async (height = 1360) => {
  await page.setViewportSize({ width: SIZE.width, height });
  await wait(500);
};

async function clean() {
  await page.setViewportSize(SIZE);
  await page.evaluate(() => {
    for (const element of document.querySelectorAll("*"))
      if (element.scrollTop > 0) element.scrollTop = 0;
  });
  for (let i = 0; i < 25; i++) {
    const close = page.getByRole("button", { name: /^Fechar (?!editor|Preferências)/ }).first();
    if (!(await close.isVisible().catch(() => false))) break;
    await close.click().catch(() => {});
    await wait(120);
  }
}

async function list(kind) {
  await sidebar.getByRole("button", { name: kind, exact: true }).click();
  await page
    .getByRole("tab", { name: new RegExp(`^${kind}`) })
    .first()
    .click()
    .catch(() => {});
  await wait(2500);
}

const row = (text, context = "loja-dev") =>
  page
    .locator("tr.resource-table__row:visible")
    .filter({ hasText: text })
    .filter({ hasText: context })
    .first();

async function open(text, context = "loja-dev", load = true) {
  await row(text, context).focus();
  await row(text, context).press("Enter");
  await wait(600);
  if (!load) return;
  await button("Carregar detalhes e eventos").click();
  await wait(2200);
}

const section = async (name) => {
  await page.locator("nav.rd-tabs:visible").getByRole("button", { name }).click();
  await wait(800);
};

const failed = [];
// ONLY=workload,logs runs just those steps (the screens they need must already be reachable).
const only = process.env.ONLY?.split(",");
async function step(name, run) {
  if (only && !only.includes(name)) return;
  try {
    await clean();
    await run();
    console.log("ok", name);
  } catch (error) {
    failed.push(name);
    console.log("FAILED", name, String(error.message).split("\n").slice(0, 3).join(" / "));
  }
}

await step("connect", async () => {
  await shot("01-confiar");
  const rail = page.getByRole("listbox", { name: "Trilho de contextos" });
  const prod = rail.getByRole("option", { name: /^loja-prod/ });
  if ((await prod.getAttribute("aria-selected")) !== "true") await prod.click();
  await tool("Confiar e conectar");
  await row("db-0").waitFor();
  await wait(2500);
  await shot("02-lista");
});

await step("namespaces", async () => {
  await overlay(
    "03-namespaces",
    () =>
      sidebar
        .getByRole("button", { name: /^(Todos|All)$/ })
        .first()
        .click(),
    () => page.keyboard.press("Escape"),
  );
  await sidebar
    .getByRole("button", { name: /^Todos$/ })
    .first()
    .click();
  await page.getByRole("button", { name: "team-a", exact: true }).click();
  await wait(2000);
});

await step("filters", async () => {
  await list("Pods");
  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  await wait(600);
  await shot("04-filtros");
  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  const columns = () => page.locator("summary:visible", { hasText: /Colunas|Columns/ }).click();
  await overlay("05-colunas", columns, columns);
});

await step("detail", async () => {
  await list("Pods");
  await open("web-");
  await shot("06-detalhe");
  await button("Carregar relações").click();
  await wait(2500);
  await page.getByRole("group", { name: /Proprietários/ }).scrollIntoViewIfNeeded();
  await shot("07-relacoes");
  await section("YAML");
  await shot("08-yaml");
  await section(/^Eventos/);
  await shot("09-eventos");
  await section("Logs");
  await button("Carregar origens").click();
  await wait(1500);
  await page.getByRole("checkbox", { name: "Timestamps" }).check();
  await button("Ler logs").click();
  await wait(5000);
  await button("Parar")
    .click()
    .catch(() => {});
  await page.getByRole("log").scrollIntoViewIfNeeded();
  await shot("10-logs");
});

await step("shell", async () => {
  await list("Pods");
  await open("web-");
  await section("Ações");
  await shot("11-acoes");
  const region = page.getByRole("region", { name: "Terminal no container" });
  await region.getByRole("button", { name: "Abrir terminal no container" }).click();
  await region.getByRole("status").filter({ hasText: "Terminal em execução" }).waitFor();
  await wait(1500);
  await region.locator(".xterm").click();
  await page.keyboard.type("hostname; ls /www; cat /www/index.html\n", { delay: 15 });
  await wait(2000);
  await region.locator(".xterm").scrollIntoViewIfNeeded();
  await shot("12-terminal-container");
  await region.getByRole("button", { name: "Encerrar terminal" }).click();
});

await step("port-forward", async () => {
  await list("Pods");
  await open("web-");
  await section("Ações");
  await button("Verificar portas e destino").click();
  await wait(2500);
  await button("Usar 8080").click();
  await page.getByLabel("Porta local").fill("18080");
  await page.getByLabel("Nome para salvar (opcional)").fill("Site de teste");
  await button("Salvar este port-forward").click();
  await wait(800);
  await tall(1300);
  await page.getByRole("heading", { name: "Port-forward", exact: true }).scrollIntoViewIfNeeded();
  await shot("13-port-forward-abrir");
  await button("Abrir port-forward").click();
  await wait(1500);
  await page.setViewportSize(SIZE);
  await tool("Port-forwards");
  await wait(1500);
  await shot("14-port-forwards");
  await button(/^Encerrar/).click();
});

await step("workload", async () => {
  await list("Deployments");
  await shot("15-deployments");
  await open("web");
  await section("Ações");
  await button("Carregar estado para operar").click();
  await wait(2200);
  await shot("16-operacoes");
  await page.getByLabel("Novo número de réplicas").fill("3");
  await button("Escalar…").click();
  await wait(1200);
  await button("Cancelar").scrollIntoViewIfNeeded();
  await shot("17-escalar-confirmar");
  // Scale for real, then restart: the guide shows what each confirmation looks like and what happens.
  await page.getByRole("checkbox", { name: /HPA/ }).check();
  await button("Escalar no cluster").click();
  await wait(3500);
  await shot("43-escalar-feito");
  await button("Atualizar estado").click();
  await wait(2000);
  await button("Reiniciar…").click();
  await wait(1200);
  await button("Reiniciar no cluster").scrollIntoViewIfNeeded();
  await shot("44-reiniciar-confirmar");
  await button("Reiniciar no cluster").click();
  await wait(5000);
  await button("Ver histórico de revisões").click();
  await wait(2200);
  await tall(1500);
  await page.getByRole("heading", { name: "Histórico de revisões" }).scrollIntoViewIfNeeded();
  await shot("18-historico");
});

await step("create", async () => {
  await tool("Novo recurso");
  await wait(800);
  await page.getByLabel("Contexto do novo recurso").selectOption({ label: "loja-dev" });
  await page
    .getByLabel("YAML do novo recurso")
    .fill(
      "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: vitrine-mensagens\n  namespace: team-a\ndata:\n  boas-vindas: Bem-vindo à loja\n  idioma: pt-BR\n",
    );
  await wait(1500);
  const area = page.locator(".editor__apply:visible").filter({ hasText: "Criar no cluster" });
  await area.getByRole("button", { name: /dry-run/ }).click();
  await wait(2500);
  await tall();
  await area.getByRole("button", { name: "Criar…" }).click();
  await wait(1000);
  await shot("19-criar-recurso");
  await area.getByRole("button", { name: "Criar no cluster" }).click();
  await wait(2500);
});

/** Another tool changes a field of the object, under its own manager name (the demo cluster). */
const changeAsAnotherTool = (name, key, value) =>
  execFileSync(
    "docker",
    [
      "exec",
      "dimkube-demo-loja-dev",
      "kubectl",
      "patch",
      "configmap",
      name,
      "-n",
      "team-a",
      "--field-manager=outra-ferramenta",
      "--type=merge",
      "-p",
      JSON.stringify({ data: { [key]: value } }),
    ],
    { stdio: "ignore" },
  );

async function editYaml(from, to) {
  await list("ConfigMaps");
  // The list was loaded before the object was created: read it again.
  await page.keyboard.press("F5");
  await wait(2500);
  await open("vitrine-mensagens");
  await section("YAML");
  await button("Editar YAML").click();
  await wait(1500);
  const editor = page.locator("textarea:visible").last();
  await editor.fill((await editor.inputValue()).replace(from, to));
  await wait(1200);
  const area = page.locator(".editor__apply:visible");
  await area.getByRole("button", { name: /dry-run/ }).click();
  await wait(2500);
  return area;
}

await step("edit", async () => {
  // The first edit of an object the app created: no ownership question, the change is applied.
  const area = await editYaml("Bem-vindo à loja", "Ofertas da semana");
  await tall();
  await area.getByRole("button", { name: "Aplicar…" }).click();
  await wait(1000);
  await area.scrollIntoViewIfNeeded();
  await shot("55-editar-validado");
  await area.getByRole("button", { name: /^Aplicar no cluster$/ }).click();
  await wait(2500);
  await page
    .getByText(/Alterações aplicadas|Changes applied/)
    .first()
    .waitFor();

  // A field another tool changed: the server refuses, and taking it over is a choice.
  changeAsAnotherTool("vitrine-mensagens", "idioma", "en");
  await clean();
  const again = await editYaml("idioma: en", "idioma: pt-BR");
  await again.getByRole("checkbox").waitFor();
  await tall();
  await again.scrollIntoViewIfNeeded();
  await shot("20-editar-conflito");
  await again.getByRole("checkbox").check();
  await again.getByRole("button", { name: "Aplicar assumindo a propriedade" }).click();
  await wait(2500);
});

await step("delete", async () => {
  await list("ConfigMaps");
  await open("vitrine-mensagens");
  await section("Ações");
  await button("Excluir…").click();
  await wait(800);
  await button("Cancelar").scrollIntoViewIfNeeded();
  await shot("21-excluir");
  await button("Cancelar").click();
});

await step("cronjob", async () => {
  await list("CronJobs");
  await open("tick");
  await section("Ações");
  await shot("22-cronjob");
});

await step("batch", async () => {
  await list("Pods");
  for (const name of ["bad-image", "crashy"]) await row(name).click({ modifiers: ["Control"] });
  await wait(500);
  await shot("23-selecao");
  await button("Excluir em lote…").click();
  await wait(800);
  await shot("24-excluir-lote");
  await button("Cancelar").click();
});

await step("secret", async () => {
  await list("Secrets");
  await open("app-secret", "loja-dev", false);
  await button("Abrir conteúdo do Secret").click();
  await wait(2000);
  await shot("25-secret");
});

await step("crd and helm", async () => {
  await list("CRDs");
  await open("widgets.dimkube.test");
  await shot("26-crd");
  await list("HelmReleases");
  await shot("27-helm");
});

await step("health", async () => {
  await sidebar.getByRole("button", { name: "Saúde" }).click();
  await wait(5000);
  await shot("28-saude");
  await button("Ver todos os problemas").click();
  await wait(1000);
  await button("Ver todos os problemas")
    .scrollIntoViewIfNeeded()
    .catch(() => {});
  await shot("29-saude-problemas");
});

await step("console", async () => {
  await tool("Console kubectl");
  const region = page.getByRole("region", { name: "Console kubectl" });
  await region.getByRole("button", { name: "Localizar kubectl" }).click();
  await wait(2000);
  await region.getByLabel("Namespace").fill("team-a");
  await region.getByLabel(/Comando \(sem/).fill("get pods");
  await region.getByRole("button", { name: "Mostrar comando" }).click();
  await wait(800);
  await region.getByRole("button", { name: "Executar" }).click();
  await wait(3000);
  await tall(1300);
  await shot("30-console");
});

await step("local terminal", async () => {
  await tool("Terminal");
  const region = page.getByRole("region", { name: "Terminal", exact: true });
  await region
    .getByRole("button", { name: /^(Abrir terminal|Reabrir com o mesmo shell)$/ })
    .first()
    .click();
  await wait(3500);
  await region.locator(".xterm").click();
  // A neutral prompt and an empty screen before anything is photographed (bash).
  await page.keyboard.type("PS1='$ '; clear\n", { delay: 15 });
  await wait(1200);
  await page.keyboard.type("kubectl version --client\n", { delay: 15 });
  await wait(2500);
  await region.locator(".xterm").scrollIntoViewIfNeeded();
  await shot("31-terminal-local");
  await region.getByRole("button", { name: "Encerrar terminal" }).click();
});

await step("diagnostics", async () => {
  await tool("Diagnóstico");
  await wait(2000);
  await button(/^Diagnosticar$/).click();
  await wait(5000);
  await tall(1500);
  await shot("32-diagnostico");
});

await step("palette", async () => {
  await list("Pods");
  const close = () => page.keyboard.press("Escape");
  await overlay("33-paleta", () => page.keyboard.press("Control+Shift+P"), close);
  await overlay("34-atalhos", () => page.keyboard.press("F1"), close);
});

await step("split", async () => {
  await list("Pods");
  await open("logger");
  await tool("Dividir");
  await wait(1000);
  await shot("35-dividir");
  await page.getByRole("button", { name: /Desfazer divisão/ }).click();
});

await step("contexts", async () => {
  await list("Pods");
  const summaries = ["Ações dos contextos", "Cores e favoritos"];
  for (const name of summaries) await sidebar.locator("summary", { hasText: name }).click();
  await page.getByRole("button", { name: "Favorita: loja-dev" }).click();
  await page.getByRole("combobox", { name: "Cor de loja-prod" }).selectOption({ index: 1 });
  await wait(700);
  await shot("36-contextos");
  for (const name of summaries) await sidebar.locator("summary", { hasText: name }).click();
});

await step("protection", async () => {
  await sidebar.locator("summary", { hasText: "Proteção de contextos" }).click();
  const choice = page.getByRole("combobox", { name: "Proteção de loja-prod" });
  await choice.selectOption("protected");
  await choice.scrollIntoViewIfNeeded();
  await wait(700);
  await shot("37-protecao");
  await sidebar.locator("summary", { hasText: "Proteção de contextos" }).click();
  await list("Deployments");
  await open("web", "loja-prod");
  await section("Ações");
  await shot("38-protegido-bloqueia");
});

await step("preferences", async () => {
  await list("Pods");
  const dialog = page.getByRole("dialog");
  const show = (pt, en) => async (lang) => {
    await page.keyboard.press("Control+,");
    await dialog.waitFor();
    await dialog.getByRole("button", { name: lang === "en" ? en : pt, exact: true }).click();
  };
  const close = () =>
    dialog
      .getByRole("button", { name: /^(Fechar|Close)( |$)/ })
      .first()
      .click();
  await overlay("39-preferencias", show("Aparência", "Appearance"), close);
  await overlay("40-atalhos-config", show("Atalhos", "Shortcuts"), close);
  await overlay("41-workspace", show("Espaço de trabalho", "Workspace"), close);
  await show("Aparência", "Appearance")();
  await dialog.getByRole("radio", { name: /^Claro/ }).check();
  await close();
  await wait(700);
  await shot("42-tema-claro");
  await show("Aparência", "Appearance")();
  await dialog.getByRole("radio", { name: /^Escuro/ }).check();
  await close();
});

/** Every kind of the catalog, with the demo object whose detail is opened. */
const KINDS = [
  ["Pods", "web-"],
  ["Deployments", "web"],
  ["StatefulSets", "db"],
  ["ReplicaSets", "web-"],
  ["DaemonSets", "agent"],
  ["Jobs", "once"],
  ["CronJobs", "tick"],
  ["PodTemplates", "modelo-relatorio"],
  ["Nodes", "loja-dev-node"],
  ["Namespaces", "team-a"],
  ["Events", ""],
  ["PriorityClasses", "loja-importante"],
  ["RuntimeClasses", "isolado"],
  ["Leases", "lider-da-fila"],
  ["CSRs", "pedido-de-exemplo"],
  ["EndpointSlices", "web"],
  ["Ingresses", "web"],
  ["NetworkPolicies", "web-allow"],
  ["Services", "web"],
  ["IngressClasses", "loja-ingress"],
  ["ConfigMaps", "app-config"],
  ["ServiceAccounts", "web"],
  ["Secrets", "app-secret"],
  ["LimitRanges", "limites-padrao"],
  ["ResourceQuotas", "cota-do-time"],
  ["PVCs", "data-db-0"],
  ["PVs", ""],
  ["StorageClasses", "local-path"],
  ["CSIDrivers", "csi.dimkube.test"],
  ["CSINodes", "loja-dev-node"],
  ["VolumeAttachments", "anexo-de-exemplo"],
  ["VolumeAttributesClasses", "disco-rapido"],
  ["HPAs", "web"],
  ["PDBs", "web"],
  ["Roles", "pod-reader"],
  ["ClusterRoles", "dimkube-node-reader"],
  ["RoleBindings", "web-reads-pods"],
  ["ClusterRoleBindings", "dimkube-node-reader"],
  ["CRDs", "widgets.dimkube.test"],
  ["ValidatingWebhooks", "validar-loja"],
  ["MutatingWebhooks", "ajustar-loja"],
  ["AdmissionPolicies", "exigir-rotulo"],
  ["AdmissionPolicyBindings", "exigir-rotulo-binding"],
  ["HelmReleases", "vitrine"],
];

await step("resources", async () => {
  // What each detail offers, as the screen says it: handy to keep the guides honest.
  const offered = {};
  await page.keyboard.press("Escape");
  await wait(400);
  const everyNamespace = sidebar.getByRole("button", { name: /^Todos$/ }).first();
  if (await everyNamespace.isVisible()) {
    await everyNamespace.click();
    await page.getByRole("button", { name: "team-a", exact: true }).click();
    await wait(1500);
  }
  for (const [kind, name] of KINDS) {
    const slug = kind.toLowerCase();
    try {
      await clean();
      await list(kind);
      await row(name).waitFor();
      await shot(`recursos/${slug}-lista`);
      // Secrets open with metadata only; Helm releases have no events to load.
      await open(name, "loja-dev", kind !== "Secrets");
      await shot(`recursos/${slug}-detalhe`);
      const names = await page.locator("nav.rd-tabs:visible button").allInnerTexts();
      const tabs = names.map((text) => text.split("\n")[0].replace(/\s+\d+$/, ""));
      offered[kind] = { tabs, actions: [] };
      if (tabs.includes("Ações")) {
        await section("Ações");
        offered[kind].actions = await page.locator("h2:visible").allInnerTexts();
      }
    } catch (error) {
      failed.push(kind);
      console.log("FAILED kind", kind, String(error.message).split("\n").slice(0, 3).join(" / "));
    }
  }
  fs.mkdirSync("coverage", { recursive: true });
  fs.writeFileSync("coverage/tutorial-kinds.json", JSON.stringify(offered, null, 2));
});

const confirm = (text) => page.locator("button:visible", { hasText: text }).last();

await step("rollback", async () => {
  await list("Deployments");
  await open("web");
  await section("Ações");
  await button("Carregar estado para operar").click();
  await wait(2000);
  await button("Ver histórico de revisões").click();
  await wait(2500);
  await button("Reverter…").click();
  await wait(1500);
  await tall(1500);
  await confirm("Reverter no cluster").scrollIntoViewIfNeeded();
  await shot("45-reverter-confirmar");
  await confirm("Reverter no cluster").click();
  await wait(5000);
  await shot("46-revertido");
});

await step("job", async () => {
  await list("CronJobs");
  await open("tick");
  await section("Ações");
  await button("Criar Job agora…").click();
  await wait(1200);
  await shot("47-job-confirmar");
  await confirm("Criar Job no cluster").click();
  await wait(5000);
  await shot("48-job-criado");
});

await step("patch", async () => {
  await list("ConfigMaps");
  await open("app-config");
  await section("YAML");
  await button("Patch parcial").click();
  await wait(1000);
  await page.getByLabel("Editor de patch").fill('{"metadata":{"labels":{"ambiente":"teste"}}}');
  await wait(1200);
  const area = page.locator(".editor__apply:visible").last();
  await area.getByRole("button", { name: /dry-run/ }).click();
  await wait(2500);
  await tall(1500);
  await area.getByRole("button", { name: /…$/ }).last().click();
  await wait(1000);
  await area.scrollIntoViewIfNeeded();
  await shot("49-patch-confirmar");
  await area.getByRole("button", { name: /no cluster$/ }).click();
  await wait(3000);
  await shot("50-patch-aplicado");
});

await step("delete one", async () => {
  await list("Pods");
  await open("too-big");
  await section("Ações");
  await button("Excluir…").click();
  await wait(1000);
  await page.getByLabel("Confirmar nome do recurso").fill("too-big");
  const understood = page.locator(".editor__confirm:visible input[type=checkbox]");
  if (await understood.count()) await understood.check();
  await confirm("Excluir no cluster").scrollIntoViewIfNeeded();
  await shot("51-excluir-nome");
  await confirm("Excluir no cluster").click();
  await wait(3500);
  await shot("52-excluido");
});

await step("delete batch", async () => {
  await list("Pods");
  await button("Excluir em lote…").click();
  await wait(800);
  for (const name of ["bad-image", "crashy"])
    await page.getByRole("checkbox", { name: `Selecionar ${name}`, exact: true }).check();
  await button("Revisar exclusão…").click();
  await wait(1000);
  const group = page.getByRole("group", { name: "Confirmar exclusão em lote" });
  const phrase = /Digite\s+(.+?)\s+para/.exec(await group.innerText())?.[1];
  if (!phrase) throw new Error("confirmation phrase not found");
  await group.getByRole("textbox").fill(phrase.replace(/[“”"]/g, ""));
  await tall(1300);
  await shot("53-lote-confirmar");
  await group.getByRole("button", { name: /^Excluir 2/ }).click();
  await wait(6000);
  await shot("54-lote-resultado");
});

await page.setViewportSize(SIZE);
await browser.close();
if (failed.length) {
  console.log("failed steps:", failed.join(", "));
  process.exitCode = 1;
}
