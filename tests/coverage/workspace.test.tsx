// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { PreferencesTab } from "../../src/components/PreferencesTab";
import { usePreferences } from "../../src/lib/use-preferences";
import { DEFAULT_PREFERENCES } from "../../src/lib/preferences-contract";
import { fakePreferences, type WorkspaceFile } from "./preferences-fake";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

let backend: ReturnType<typeof fakePreferences>;
let overrides: Record<string, (args: unknown) => unknown>;

const key = (source: string, name: string) => JSON.stringify([source, name]);

function install(initial?: Parameters<typeof fakePreferences>[0]) {
  // These tests are about what an import changes, so they start from "Seguir o sistema", the one
  // theme that differs from the new default (dark) and from every theme a file brings.
  backend = fakePreferences({
    preferences: structuredClone({ ...DEFAULT_PREFERENCES, theme: "system" }),
    ...initial,
  });
  overrides = {};
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args?: unknown) => {
    if (overrides[command]) return overrides[command](args);
    const answer = backend.handle(command, args);
    if (answer !== undefined) return answer;
    throw Error(`Unexpected command ${command}`);
  });
}

function Harness() {
  const prefs = usePreferences();
  return <PreferencesTab prefs={prefs} />;
}

const calls = (command: string) => invoke.mock.calls.filter((call) => call[0] === command);
const panel = (name: string) => screen.getByRole("region", { name });
const importButton = () => screen.getByRole("button", { name: "Importar workspace…" });
const exportButton = () => screen.getByRole("button", { name: "Exportar workspace…" });
// The panel runs one operation at a time and only takes the next click once the last one has ended
// (its buttons are disabled meanwhile). A test that saw the backend being called has not seen the
// operation end: a click right after was dropped now and then on a slow machine, and the next
// `waitFor` or `findBy` could never be satisfied. Wait for the buttons to be free again first.
const idle = () =>
  waitFor(() => expect((importButton() as HTMLButtonElement).disabled).toBe(false));
const preview = () => screen.getByRole("region", { name: "Pré-visualização da importação" });

async function pick(file: WorkspaceFile) {
  backend.workspace.file = file;
  fireEvent.click(importButton());
  await screen.findByRole("region", { name: "Pré-visualização da importação" });
  await idle();
}

beforeEach(() => {
  localStorage.clear();
  install();
});

// --- exporting -----------------------------------------------------------------------------------

it("offers the parts to take, with aliases and connection marks off until asked, and says what they carry", async () => {
  render(<Harness />);
  const options = within(panel("Exportar workspace"));
  expect((options.getByLabelText(/Aparência/) as HTMLInputElement).checked).toBe(true);
  expect((options.getByLabelText(/Colunas ocultas/) as HTMLInputElement).checked).toBe(true);
  expect((options.getByLabelText(/Atalhos personalizados/) as HTMLInputElement).checked).toBe(true);
  expect((options.getByLabelText(/Aliases de ambiente/) as HTMLInputElement).checked).toBe(false);
  expect((options.getByLabelText(/Cores e favoritos de conexão/) as HTMLInputElement).checked).toBe(
    false,
  );
  // The aliases and the connection marks both say they are stored with the kubeconfig path.
  expect(options.getAllByText(/caminho do kubeconfig/)).toHaveLength(2);
  expect(screen.getByText(/Nunca leva tokens, certificados, Secrets, kubeconfigs/)).toBeTruthy();
  expect(
    screen.getByText(/não abre conexão, não executa comando e não escreve em cluster/),
  ).toBeTruthy();
});

it("exports the chosen parts under a cleaned name and shows only the file name", async () => {
  render(<Harness />);
  fireEvent.change(screen.getByLabelText(/Nome do workspace/), {
    target: { value: "  Equipe\u202e A\u0007  " },
  });
  fireEvent.click(within(panel("Exportar workspace")).getByLabelText(/Aliases de ambiente/));
  fireEvent.click(within(panel("Exportar workspace")).getByLabelText(/Atalhos personalizados/));
  fireEvent.click(exportButton());
  expect(await screen.findByText("dimkube-workspace.json")).toBeTruthy();
  expect(calls("workspace_export")).toEqual([
    [
      "workspace_export",
      {
        name: "Equipe A",
        sections: {
          appearance: true,
          aliases: true,
          columns: true,
          shortcuts: false,
          connections: false,
        },
      },
    ],
  ]);
  expect(screen.getByRole("status").textContent).toBe(
    "Workspace gravado como dimkube-workspace.json.",
  );
});

it("sends no name when it is blank or only control characters, and at most sixty characters", async () => {
  render(<Harness />);
  const name = screen.getByLabelText(/Nome do workspace/);
  fireEvent.change(name, { target: { value: "   \u0007  " } });
  fireEvent.click(exportButton());
  await waitFor(() => expect(calls("workspace_export")).toHaveLength(1));
  await idle();
  expect((calls("workspace_export")[0][1] as { name: unknown }).name).toBeNull();

  fireEvent.change(name, { target: { value: "ç".repeat(70) } });
  fireEvent.click(exportButton());
  await waitFor(() => expect(calls("workspace_export")).toHaveLength(2));
  expect((calls("workspace_export")[1][1] as { name: string }).name).toBe("ç".repeat(60));
});

it("does not export with nothing chosen", () => {
  render(<Harness />);
  for (const option of [/Aparência/, /Colunas ocultas/, /Atalhos personalizados/]) {
    fireEvent.click(within(panel("Exportar workspace")).getByLabelText(option));
  }
  expect((exportButton() as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(exportButton());
  expect(calls("workspace_export")).toHaveLength(0);
});

it("says nothing when the save dialog is cancelled and shows a refusal when there is one", async () => {
  render(<Harness />);
  overrides.workspace_export = () => null;
  fireEvent.click(exportButton());
  await waitFor(() => expect(calls("workspace_export")).toHaveLength(1));
  await idle();
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();

  overrides.workspace_export = () => {
    throw "O workspace passaria do limite de 256 KiB. Desmarque alguma parte.";
  };
  fireEvent.click(exportButton());
  expect((await screen.findByRole("alert")).textContent).toContain("limite de 256 KiB");

  // A new attempt clears the old message first; an error that is not a text becomes a fixed one.
  overrides.workspace_export = () => {
    throw new Error("C:\\Users\\private\\secret.txt");
  };
  fireEvent.click(exportButton());
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe(
      "Não foi possível concluir a operação com o workspace.",
    ),
  );
  expect(document.body.textContent).not.toContain("private");
});

it("refuses an answer that does not name a plain file", async () => {
  for (const bad of ["C:\\Users\\ana\\w.json", "/home/ana/w.json", "", 5, "x".repeat(101)]) {
    const { unmount } = render(<Harness />);
    overrides.workspace_export = () => bad;
    fireEvent.click(exportButton());
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "Não foi possível concluir a operação com o workspace.",
      ),
    );
    expect(screen.queryByRole("status")).toBeNull();
    unmount();
  }
}, 30_000);

// --- importing: refusals and cancelling -------------------------------------------------------------

it("shows why a file was refused and applies nothing", async () => {
  render(<Harness />);
  backend.workspace.refusal =
    "O arquivo tem um campo proibido (token): workspaces não carregam tokens. Nada foi importado.";
  fireEvent.click(importButton());
  expect((await screen.findByRole("alert")).textContent).toContain("campo proibido (token)");
  expect(screen.queryByRole("region", { name: "Pré-visualização da importação" })).toBeNull();
  expect(calls("workspace_import_apply")).toHaveLength(0);
  expect(backend.state.preferences.theme).toBe("system");
});

it("a cancelled file dialog changes nothing, not even a preview already on screen", async () => {
  render(<Harness />);
  await pick({ theme: "dark" });
  overrides.workspace_import_preview = () => null;
  fireEvent.click(importButton());
  await waitFor(() => expect(calls("workspace_import_preview")).toHaveLength(2));
  expect(preview()).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("a refused file replaces the preview that was on screen", async () => {
  render(<Harness />);
  await pick({ theme: "dark" });
  overrides.workspace_import_preview = () => {
    throw "O arquivo não é um JSON legível. Nada foi importado.";
  };
  fireEvent.click(importButton());
  expect((await screen.findByRole("alert")).textContent).toContain("não é um JSON legível");
  expect(screen.queryByRole("region", { name: "Pré-visualização da importação" })).toBeNull();
});

it("cancelling the preview tells the backend and leaves the preferences as they were", async () => {
  render(<Harness />);
  await pick({ theme: "dark", aliases: { [key("s", "a")]: "A" } });
  fireEvent.click(within(preview()).getByRole("button", { name: "Cancelar" }));
  await waitFor(() => expect(calls("workspace_import_cancel")).toHaveLength(1));
  expect(screen.queryByRole("region", { name: "Pré-visualização da importação" })).toBeNull();
  expect(calls("workspace_import_apply")).toHaveLength(0);
  expect(backend.state.preferences.theme).toBe("system");
  expect(backend.state.preferences.aliases).toEqual({});
  expect(backend.workspace.pending).toBeNull();
});

it("cancelling still closes the preview when the backend cannot be told", async () => {
  render(<Harness />);
  await pick({ theme: "dark" });
  overrides.workspace_import_cancel = () => {
    throw "falhou";
  };
  fireEvent.click(within(preview()).getByRole("button", { name: "Cancelar" }));
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Pré-visualização da importação" })).toBeNull(),
  );
  expect(screen.queryByRole("alert")).toBeNull();
});

// --- importing: the preview and applying ----------------------------------------------------------------

const FILE: WorkspaceFile = {
  name: "Equipe A",
  language: "en",
  theme: "dark",
  aliases: {
    [key("synthetic/config", "prod")]: "Produção",
    [key("synthetic/config", "dev")]: "Dev",
  },
  columns: { pods: ["restarts", "age"], custom: ["namespace"] },
  shortcuts: { "open-logs": "Ctrl+L" },
};

it("previews exactly what would change, in the person's words, before anything is applied", async () => {
  render(<Harness />);
  await pick(FILE);
  const view = within(preview());
  expect(view.getByText("equipe.json")).toBeTruthy();
  expect(view.getByText("Equipe A")).toBeTruthy();
  expect(view.getByText(/formato versão 2/)).toBeTruthy();
  expect(view.getByText(/Nada foi aplicado ainda/)).toBeTruthy();

  const appearance = within(screen.getByRole("region", { name: "Prévia de Aparência" }));
  expect(appearance.getByText("Idioma").parentElement?.textContent).toBe(
    "Idioma: Português (Brasil) → English",
  );
  expect(appearance.getByText("Tema").parentElement?.textContent).toBe(
    "Tema: Seguir o sistema → Escuro",
  );
  expect(appearance.getByText("2 alterados")).toBeTruthy();

  const aliases = within(screen.getByRole("region", { name: "Prévia de Aliases de ambiente" }));
  expect(aliases.getByText("2 novos")).toBeTruthy();
  expect(aliases.getByText("prod · synthetic/config").parentElement?.textContent).toBe(
    "prod · synthetic/config: Produção",
  );

  const columns = within(screen.getByRole("region", { name: "Prévia de Colunas personalizadas" }));
  expect(columns.getByText("Pods").parentElement?.textContent).toBe("Pods: Restarts, Criado");
  expect(columns.getByText("Instâncias de recursos customizados").parentElement?.textContent).toBe(
    "Instâncias de recursos customizados: Namespace",
  );

  const shortcuts = within(screen.getByRole("region", { name: "Prévia de Atalhos" }));
  expect(shortcuts.getByText("open-logs").parentElement?.textContent).toBe("open-logs: Ctrl+L");

  expect(view.getByText("7 alterações serão aplicadas.")).toBeTruthy();
  // Nothing was applied: the backend was asked for a preview and nothing else.
  expect(calls("workspace_import_apply")).toHaveLength(0);
  expect(backend.state.preferences.language).toBe("pt-BR");
  expect(backend.state.preferences.aliases).toEqual({});
});

it("applies the previewed workspace once and shows the result in the tab", async () => {
  render(<Harness />);
  await waitFor(() => expect(calls("preferences_get")).toHaveLength(1));
  await pick(FILE);
  fireEvent.click(within(preview()).getByRole("button", { name: "Aplicar importação" }));
  await screen.findByText("Workspace importado: 7 alterações aplicadas.");
  expect(calls("workspace_import_apply")).toEqual([["workspace_import_apply", { id: 1 }]]);
  expect(screen.queryByRole("region", { name: "Pré-visualização da importação" })).toBeNull();
  expect(backend.state.preferences.language).toBe("en");
  expect(backend.state.preferences.theme).toBe("dark");
  expect(backend.state.preferences.columns.pods).toEqual(["restarts", "age"]);
  // The tab now lists what came in.
  expect(screen.getByText("Produção")).toBeTruthy();
  expect(document.body.textContent).toContain("Pods oculta Restarts, Criado");
  expect(screen.getByRole("heading", { name: "Aliases de ambiente (2)" })).toBeTruthy();
  expect(
    screen.getByRole("heading", { name: "Atalhos de teclado (1 personalizado)" }),
  ).toBeTruthy();
  expect((screen.getByRole("radio", { name: "English" }) as HTMLInputElement).checked).toBe(true);
  expect((screen.getByRole("radio", { name: "Escuro" }) as HTMLInputElement).checked).toBe(true);
});

it("says 'alteração aplicada' for a single change and keeps what the person already had", async () => {
  install({
    preferences: {
      protection: {},
      forwards: [],
      density: "compact",
      startScreen: "list",
      language: "pt-BR",
      connections: {},
      theme: "system",
      aliases: { [key("s", "mine")]: "Meu" },
      columns: {},
      shortcuts: {},
    },
  });
  render(<Harness />);
  await waitFor(() => expect(screen.getByText("Meu")).toBeTruthy());
  await pick({ theme: "light" });
  expect(within(preview()).getByText("1 alteração será aplicada.")).toBeTruthy();
  fireEvent.click(within(preview()).getByRole("button", { name: "Aplicar importação" }));
  await screen.findByText("Workspace importado: 1 alteração aplicada.");
  expect(screen.getByText("Meu")).toBeTruthy();
  expect(backend.state.preferences.theme).toBe("light");
});

it("shows the column and appearance lines for values this version does not know by name", async () => {
  render(<Harness />);
  await pick({
    columns: { "future-table": ["age", "nonsense"] },
    theme: "dark",
  });
  const columns = within(screen.getByRole("region", { name: "Prévia de Colunas personalizadas" }));
  expect(columns.getByText("future-table").parentElement?.textContent).toBe(
    "future-table: Criado, nonsense",
  );
});

it("a workspace with nothing new cannot be applied", async () => {
  install({
    preferences: {
      protection: {},
      forwards: [],
      density: "compact",
      startScreen: "list",
      language: "pt-BR",
      connections: {},
      theme: "dark",
      aliases: {},
      columns: {},
      shortcuts: {},
    },
  });
  render(<Harness />);
  await waitFor(() => expect(calls("preferences_get")).toHaveLength(1));
  await pick({ theme: "dark" });
  const view = within(preview());
  expect(view.getByText(/Nada a alterar: as suas preferências já têm tudo/)).toBeTruthy();
  expect(view.getByText("1 já igual")).toBeTruthy();
  const apply = view.getByRole("button", { name: "Aplicar importação" }) as HTMLButtonElement;
  expect(apply.disabled).toBe(true);
  fireEvent.click(apply);
  expect(calls("workspace_import_apply")).toHaveLength(0);
});

it("says which entries will be left out and why, in the singular and the plural", async () => {
  render(<Harness />);
  await pick({ theme: "dark", ignored: ["1 × alias com texto fora das regras"] });
  expect(
    within(preview()).getByText("1 entrada será ignorada por não seguir as regras:"),
  ).toBeTruthy();
  expect(within(preview()).getByText("1 × alias com texto fora das regras")).toBeTruthy();

  await pick({
    theme: "light",
    ignored: ["2 × alias com texto fora das regras", "1 × atalho fora das regras"],
  });
  expect(
    within(preview()).getByText("2 entradas serão ignoradas por não seguir as regras:"),
  ).toBeTruthy();
  expect(within(preview()).getByText("2 × alias com texto fora das regras")).toBeTruthy();
  expect(within(preview()).getByText("1 × atalho fora das regras")).toBeTruthy();
});

it("tells when a file was migrated, when entries do not fit and when the list is cut", async () => {
  render(<Harness />);
  backend.workspace.file = { theme: "dark" };
  overrides.workspace_import_preview = () => ({
    id: 5,
    fileName: "antigo.json",
    name: null,
    fileVersion: 3,
    migratedFrom: 3,
    sections: [
      {
        section: "aliases",
        added: 101,
        changed: 0,
        unchanged: 2,
        skipped: 1,
        lines: Array.from({ length: 100 }, (_, index) => ({
          label: `ctx${index} · s`,
          before: null,
          after: "a",
        })),
        moreLines: 1,
      },
    ],
    ignored: 0,
    ignoredReasons: [],
    changes: 101,
  });
  fireEvent.click(importButton());
  await screen.findByRole("region", { name: "Pré-visualização da importação" });
  const view = within(preview());
  expect(view.getByText(/O arquivo era da versão 3 e foi atualizado em memória/)).toBeTruthy();
  expect(view.getByText("101 novos · 2 já iguais · 1 fora do limite (não entra)")).toBeTruthy();
  expect(
    view.getByText("e mais 1 alteração que não cabe na lista.", { exact: false }),
  ).toBeTruthy();
  expect(view.queryByText(/workspace /)).toBeNull();

  overrides.workspace_import_preview = () => ({
    id: 6,
    fileName: "w.json",
    name: null,
    fileVersion: 1,
    migratedFrom: null,
    sections: [
      {
        section: "shortcuts",
        added: 3,
        changed: 0,
        unchanged: 0,
        skipped: 0,
        lines: [{ label: "a", before: null, after: "Ctrl+A" }],
        moreLines: 2,
      },
    ],
    ignored: 0,
    ignoredReasons: [],
    changes: 3,
  });
  fireEvent.click(importButton());
  await screen.findByText("e mais 2 alterações que não cabem na lista.");
});

it("shows a failure to apply, drops the preview and changes nothing", async () => {
  render(<Harness />);
  await pick({ theme: "dark", aliases: { [key("s", "a")]: "Do arquivo" } });
  // The person changes the same alias in the meantime.
  backend.state.preferences.aliases[key("s", "a")] = "Digitado";
  fireEvent.click(within(preview()).getByRole("button", { name: "Aplicar importação" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "mudaram desde a pré-visualização",
  );
  expect(screen.queryByRole("region", { name: "Pré-visualização da importação" })).toBeNull();
  expect(backend.state.preferences.theme).toBe("system");
  expect(backend.state.preferences.aliases[key("s", "a")]).toBe("Digitado");
  // Opening the file again shows the new situation and applies.
  fireEvent.click(importButton());
  await screen.findByRole("region", { name: "Pré-visualização da importação" });
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(within(preview()).getByRole("button", { name: "Aplicar importação" }));
  await screen.findByText(/Workspace importado/);
  expect(backend.state.preferences.aliases[key("s", "a")]).toBe("Do arquivo");
});

it("a preview that no longer exists in the backend cannot be applied", async () => {
  render(<Harness />);
  await pick({ theme: "dark" });
  backend.workspace.pending = null;
  fireEvent.click(within(preview()).getByRole("button", { name: "Aplicar importação" }));
  expect((await screen.findByRole("alert")).textContent).toContain("não está mais valendo");
  expect(backend.state.preferences.theme).toBe("system");
});

it("one operation at a time: a second click while one runs is ignored", async () => {
  render(<Harness />);
  let release: (value: null) => void = () => {};
  overrides.workspace_import_preview = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  fireEvent.click(importButton());
  await waitFor(() => expect((importButton() as HTMLButtonElement).disabled).toBe(true));
  expect((exportButton() as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(importButton());
  fireEvent.click(exportButton());
  expect(calls("workspace_import_preview")).toHaveLength(1);
  expect(calls("workspace_export")).toHaveLength(0);
  release(null);
  await waitFor(() => expect((importButton() as HTMLButtonElement).disabled).toBe(false));
});

it("distrusts a preview that does not add up", async () => {
  render(<Harness />);
  const good = {
    id: 1,
    fileName: "w.json",
    name: null,
    fileVersion: 1,
    migratedFrom: null,
    sections: [
      {
        section: "aliases",
        added: 1,
        changed: 0,
        unchanged: 0,
        skipped: 0,
        lines: [{ label: "a", before: null, after: "b" }],
        moreLines: 0,
      },
    ],
    ignored: 0,
    ignoredReasons: [],
    changes: 1,
  };
  const bad = [
    { ...good, extra: 1 },
    { ...good, changes: 2 },
    { ...good, id: 0 },
    { ...good, sections: [] },
    { ...good, migratedFrom: 0 },
    { ...good, sections: [{ ...good.sections[0], moreLines: 1 }] },
    { ...good, sections: [{ ...good.sections[0], section: "tokens" }] },
  ];
  for (const answer of bad) {
    overrides.workspace_import_preview = () => answer;
    fireEvent.click(importButton());
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "Não foi possível concluir a operação com o workspace.",
      ),
    );
    expect(screen.queryByRole("region", { name: "Pré-visualização da importação" })).toBeNull();
    overrides.workspace_import_preview = () => null;
    fireEvent.click(importButton());
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  }
  overrides.workspace_import_preview = () => good;
  fireEvent.click(importButton());
  await screen.findByRole("region", { name: "Pré-visualização da importação" });
});

it("never shows a path or a token it was not given: the panel only renders what the backend sent", async () => {
  render(<Harness />);
  await pick({ theme: "dark" });
  expect(document.body.textContent).not.toMatch(/C:\\|Users|token=|BEGIN/);
  expect(localStorage.length + sessionStorage.length).toBe(0);
});

// --- Colours and favourites of connections --------------------------------------------------

it("takes the connection marks only when asked, and sends the part with the others", async () => {
  render(<Harness />);
  const options = within(panel("Exportar workspace"));
  const marks = options.getByLabelText(/Cores e favoritos de conexão/) as HTMLInputElement;
  expect(marks.checked).toBe(false);
  fireEvent.click(exportButton());
  await waitFor(() => expect(calls("workspace_export")).toHaveLength(1));
  await idle();
  expect((calls("workspace_export")[0][1] as { sections: unknown }).sections).toEqual({
    appearance: true,
    aliases: false,
    columns: true,
    shortcuts: true,
    connections: false,
  });
  fireEvent.click(marks);
  fireEvent.click(exportButton());
  await waitFor(() => expect(calls("workspace_export")).toHaveLength(2));
  expect((calls("workspace_export")[1][1] as { sections: unknown }).sections).toEqual({
    appearance: true,
    aliases: false,
    columns: true,
    shortcuts: true,
    connections: true,
  });
});

it("can export only the marks, and cannot export with nothing chosen when the marks are the last part", () => {
  render(<Harness />);
  const options = within(panel("Exportar workspace"));
  for (const option of [/Aparência/, /Colunas ocultas/, /Atalhos personalizados/]) {
    fireEvent.click(options.getByLabelText(option));
  }
  expect((exportButton() as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(options.getByLabelText(/Cores e favoritos de conexão/));
  expect((exportButton() as HTMLButtonElement).disabled).toBe(false);
});

it("previews the marks of a file by colour name and star, and applies them", async () => {
  render(<Harness />);
  const prod = key("synthetic/config", "prod");
  await pick({
    connections: {
      [prod]: { color: "red", favorite: true },
      [key("synthetic/config", "dev")]: { color: null, favorite: true },
      [key("synthetic/config", "stage")]: { color: "teal", favorite: false },
    },
  });
  const section = within(
    screen.getByRole("region", { name: "Prévia de Cores e favoritos de conexão" }),
  );
  expect(section.getByText("3 novos")).toBeTruthy();
  expect(section.getByText("prod · synthetic/config").parentElement?.textContent).toBe(
    "prod · synthetic/config: Vermelho, Favorita",
  );
  expect(section.getByText("dev · synthetic/config").parentElement?.textContent).toBe(
    "dev · synthetic/config: Favorita",
  );
  expect(section.getByText("stage · synthetic/config").parentElement?.textContent).toBe(
    "stage · synthetic/config: Verde-azulado",
  );
  fireEvent.click(within(preview()).getByRole("button", { name: "Aplicar importação" }));
  await screen.findByText(/Workspace importado/);
  expect(backend.state.preferences.connections[prod]).toEqual({ color: "red", favorite: true });
  expect(Object.keys(backend.state.preferences.connections)).toHaveLength(3);
});

it("previews a replaced mark with both sides and counts what is already the same", async () => {
  const prod = key("synthetic/config", "prod");
  install({
    preferences: {
      protection: {},
      forwards: [],
      density: "compact",
      startScreen: "list",
      language: "pt-BR",
      theme: "system",
      aliases: {},
      columns: {},
      shortcuts: {},
      connections: {
        [prod]: { color: "red", favorite: false },
        [key("synthetic/config", "same")]: { color: "blue", favorite: true },
      },
    },
  });
  render(<Harness />);
  await pick({
    connections: {
      [prod]: { color: "green", favorite: true },
      [key("synthetic/config", "same")]: { color: "blue", favorite: true },
    },
  });
  const section = within(
    screen.getByRole("region", { name: "Prévia de Cores e favoritos de conexão" }),
  );
  expect(section.getByText("1 alterado · 1 já igual")).toBeTruthy();
  expect(section.getByText("prod · synthetic/config").parentElement?.textContent).toBe(
    "prod · synthetic/config: Vermelho → Verde, Favorita",
  );
});

// The new themes come in a workspace like the old ones, named in words in the preview.
it("previews a new theme by its name and applies it", async () => {
  render(<Harness />);
  await pick({ theme: "contrast" });
  const view = within(preview());
  expect(view.getByText(/Alto contraste/)).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Aplicar importação" }));
  await screen.findByText(/Workspace importado/);
  expect(backend.state.preferences.theme).toBe("contrast");
  await pick({ theme: "brown" });
  expect(within(preview()).getByText(/Castanho/)).toBeTruthy();
});
