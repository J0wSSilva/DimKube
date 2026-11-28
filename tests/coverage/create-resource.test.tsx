// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CreateResource } from "../../src/components/CreateResource";
import type { ApplyOutcome, ConnectionInfo, CreateReview, CreateTarget } from "../../src/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const connection = (id: string, extra: Partial<ConnectionInfo> = {}): ConnectionInfo => ({
  id,
  name: id,
  source: "kubeconfig",
  trusted: true,
  current: false,
  error: null,
  ...extra,
});
const connections = [connection("a"), connection("b")];
const labels = { a: "prod-eks", b: "staging-eks" };
const YAML = "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: web\n";

const target = (extra: Partial<CreateTarget> = {}): CreateTarget => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  name: "web",
  namespace: "team-a",
  scope: "namespaced",
  ...extra,
});
const review = (extra: Partial<CreateReview> = {}): CreateReview => ({
  valid: true,
  changed: true,
  issues: [],
  changes: [
    {
      path: "metadata.name",
      op: "added",
      before: null,
      after: '"web"',
      masked: false,
      ignored: false,
    },
    {
      path: "metadata.namespace",
      op: "added",
      before: null,
      after: '"team-a"',
      masked: false,
      ignored: false,
    },
  ],
  changesTruncated: false,
  sensitive: false,
  target: target(),
  ...extra,
});
const outcome = (
  state: ApplyOutcome["state"],
  extra: Partial<ApplyOutcome> = {},
): ApplyOutcome => ({
  state,
  message: "mensagem do servidor",
  details: [],
  resourceVersion: state === "applied" ? "501" : null,
  created: state === "applied" ? { name: "web", uid: "uid-new" } : null,
  target: state === "valid" || state === "applied" ? target() : null,
  ...extra,
});

let reviews: Array<{ namespace: string | null; yaml: string }>;
let writes: Array<{
  connectionId: string;
  namespace: string | null;
  yaml: string;
  dryRun: boolean;
}>;
let reviewAnswer: (yaml: string) => unknown;
let answers: Array<ApplyOutcome | string | (() => Promise<unknown>)>;

beforeEach(() => {
  vi.useFakeTimers();
  invoke.mockReset();
  reviews = [];
  writes = [];
  reviewAnswer = () => review();
  answers = [];
  invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
    if (command === "review_create") {
      reviews.push({ namespace: args.namespace as string | null, yaml: args.yaml as string });
      const value = await reviewAnswer(args.yaml as string);
      if (typeof value === "string") throw value;
      return value;
    }
    if (command === "create_resource") {
      writes.push({
        connectionId: args.connectionId as string,
        namespace: args.namespace as string | null,
        yaml: args.yaml as string,
        dryRun: args.dryRun as boolean,
      });
      const next = answers.shift();
      const value = typeof next === "function" ? await next() : next;
      if (typeof value === "string") throw value;
      return value;
    }
    throw new Error("unexpected " + command);
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const open = (props: Partial<Parameters<typeof CreateResource>[0]> = {}) =>
  render(
    <CreateResource
      connections={connections}
      labels={labels}
      preferred="a"
      namespace="team-a"
      {...props}
    />,
  );
const field = () => screen.getByLabelText("YAML do novo recurso") as HTMLTextAreaElement;
const flush = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
const type = async (value: string) => {
  fireEvent.change(field(), { target: { value } });
  await flush();
};
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const click = async (name: string | RegExp) => {
  await act(async () => {
    fireEvent.click(button(name));
  });
};

it("says there is nowhere to create when no connection is usable", () => {
  open({
    connections: [connection("a", { trusted: false }), connection("b", { error: "falhou" })],
  });
  expect(screen.getByText(/Não há conexão confiável e sem erro/)).toBeTruthy();
  expect(screen.queryByLabelText("YAML do novo recurso")).toBeNull();
});

it("asks for nothing until there is text, and reviews it with the namespace that is open", async () => {
  open();
  expect(screen.getByText("Escreva ou cole o YAML do recurso.")).toBeTruthy();
  expect(screen.getByText("team-a")).toBeTruthy();
  expect(reviews).toEqual([]);
  await type(YAML);
  expect(reviews).toEqual([{ namespace: "team-a", yaml: YAML }]);
  expect(screen.getByText(/Válido: cria Deployment web com 2 campo\(s\)/)).toBeTruthy();
  expect(screen.getByLabelText("Campos do novo recurso")).toBeTruthy();
  expect(button("Criar…").disabled).toBe(true);
  expect(
    screen.getByText(/Criar fica disponível depois que o servidor aceitar este texto/),
  ).toBeTruthy();
  expect(writes).toEqual([]);
});

it("all namespaces is said as such", () => {
  open({ namespace: null });
  expect(screen.getByText(/todos os namespaces \(informe metadata.namespace\)/)).toBeTruthy();
});

it("a text with errors never reaches the server and says where the problem is", async () => {
  reviewAnswer = () =>
    review({
      valid: false,
      changed: false,
      target: null,
      changes: [],
      issues: [
        {
          severity: "error",
          code: "syntax",
          message: "YAML inválido.",
          line: 2,
          column: 3,
          path: null,
        },
        {
          severity: "error",
          code: "namespace-required",
          message: "Escolha um namespace.",
          line: null,
          column: null,
          path: "metadata.namespace",
        },
      ],
    });
  open();
  await type("a: [\nb\n");
  expect(screen.getByText("2 erro(s): corrija antes de seguir.")).toBeTruthy();
  expect(screen.queryByLabelText("Criação no cluster")).toBeNull();
  expect(field().getAttribute("aria-invalid")).toBe("true");
  fireEvent.click(button("Linha 2, coluna 3"));
  expect(field().selectionStart).toBe(7);
  expect(screen.getByText("metadata.namespace")).toBeTruthy();
  expect(writes).toEqual([]);
});

it("creating needs a dry-run of this very text, then a confirmation naming context, type, name and namespace", async () => {
  answers = [outcome("valid"), outcome("applied")];
  open();
  await type(YAML);
  await click("Validar no servidor (dry-run)");
  expect(writes).toEqual([{ connectionId: "a", namespace: "team-a", yaml: YAML, dryRun: true }]);
  expect(screen.getByText(/Aceito pelo servidor/)).toBeTruthy();
  // Asking to create writes nothing: the confirmation comes first.
  await click("Criar…");
  expect(writes).toHaveLength(1);
  const confirm = screen.getByRole("group", { name: "Confirmar criação" });
  const rows = Object.fromEntries(
    Array.from(confirm.querySelectorAll("dt")).map((term) => [
      term.textContent,
      term.nextElementSibling?.textContent,
    ]),
  );
  expect(rows).toEqual({
    Contexto: "prod-eks",
    Tipo: "apps/v1",
    Nome: "web",
    Namespace: "team-a",
  });
  expect(confirm.textContent).toContain("Deployment web");
  // Cancelling sends nothing.
  await click("Cancelar");
  expect(screen.queryByRole("group", { name: "Confirmar criação" })).toBeNull();
  expect(writes).toHaveLength(1);
  await click("Criar…");
  await click("Criar no cluster");
  expect(writes[1]).toEqual({ connectionId: "a", namespace: "team-a", yaml: YAML, dryRun: false });
  const done = screen.getByText(/Criado:/);
  expect(done.textContent).toContain("Deployment web");
  expect(done.textContent).toContain("team-a");
  expect(done.textContent).toContain("uid-new");
  expect(done.textContent).toContain("versão 501");
  // The text is cleared so that the same object is not created twice by mistake.
  expect(field().value).toBe("");
  expect(screen.queryByLabelText("Criação no cluster")).toBeNull();
});

it("an object that exists is shown as such and nothing is reported as created", async () => {
  answers = [
    outcome("exists", {
      message: "Já existe um recurso com este tipo, nome e namespace. Nada foi sobrescrito.",
    }),
  ];
  open();
  await type(YAML);
  await click("Validar no servidor (dry-run)");
  const alert = screen.getByRole("alert");
  expect(alert.textContent).toContain("Já existe");
  expect(alert.textContent).toContain("Nada foi sobrescrito");
  expect(screen.queryByText(/Criado:/)).toBeNull();
  expect(button("Criar…").disabled).toBe(true);
  expect(field().value).toBe(YAML);
});

it("an unknown result is not shown as created and keeps the text", async () => {
  answers = [outcome("valid"), outcome("unknown", { message: "O resultado é desconhecido." })];
  open();
  await type(YAML);
  await click("Validar no servidor (dry-run)");
  await click("Criar…");
  await click("Criar no cluster");
  expect(screen.getByRole("alert").textContent).toContain("Resultado desconhecido");
  // There is no object on screen to load again: the check is the list of the type.
  expect(screen.queryByRole("button", { name: "Recarregar o recurso" })).toBeNull();
  expect(screen.queryByText(/Criado:/)).toBeNull();
  expect(field().value).toBe(YAML);
});

it("a custom resource's confirmation uses the target the server resolved", async () => {
  reviewAnswer = () =>
    review({
      target: target({
        apiVersion: "example.com/v1",
        kind: "Widget",
        name: "w1",
        scope: "unknown",
      }),
    });
  answers = [
    outcome("valid", {
      target: target({
        apiVersion: "example.com/v1",
        kind: "Widget",
        name: "w1",
        namespace: null,
        scope: "cluster",
      }),
    }),
  ];
  open();
  await type("apiVersion: example.com/v1\nkind: Widget\nmetadata:\n  name: w1\n");
  await click("Validar no servidor (dry-run)");
  await click("Criar…");
  const confirm = screen.getByRole("group", { name: "Confirmar criação" });
  expect(within(confirm).getByText("Namespace").nextElementSibling?.textContent).toBe("cluster");
  expect(confirm.textContent).toContain("Widget w1");
});

it("another text, namespace or context forgets what the server said about the old request", async () => {
  answers = [outcome("valid"), outcome("valid"), outcome("valid"), outcome("valid")];
  const { rerender } = open();
  await type(YAML);
  await click("Validar no servidor (dry-run)");
  expect(button("Criar…").disabled).toBe(false);
  await type(YAML + "# more\n");
  expect(button("Criar…").disabled).toBe(true);
  await click("Validar no servidor (dry-run)");
  expect(button("Criar…").disabled).toBe(false);
  rerender(
    <CreateResource connections={connections} labels={labels} preferred="a" namespace="team-b" />,
  );
  await flush();
  expect(button("Criar…").disabled).toBe(true);
  expect(reviews[reviews.length - 1]?.namespace).toBe("team-b");
  await click("Validar no servidor (dry-run)");
  expect(button("Criar…").disabled).toBe(false);
  fireEvent.change(screen.getByLabelText("Contexto do novo recurso"), { target: { value: "b" } });
  await flush();
  expect(button("Criar…").disabled).toBe(true);
  await click("Validar no servidor (dry-run)");
  expect(writes.map((write) => [write.connectionId, write.namespace])).toEqual([
    ["a", "team-a"],
    ["a", "team-a"],
    ["a", "team-b"],
    ["b", "team-b"],
  ]);
  await click("Criar…");
  expect(screen.getByRole("group", { name: "Confirmar criação" }).textContent).toContain(
    "staging-eks",
  );
});

it("starts from the preferred connection, then from the first usable one", () => {
  open({ preferred: "b" });
  expect((screen.getByLabelText("Contexto do novo recurso") as HTMLSelectElement).value).toBe("b");
  cleanup();
  open({ preferred: "nope" });
  expect((screen.getByLabelText("Contexto do novo recurso") as HTMLSelectElement).value).toBe("a");
  cleanup();
  open({ connections: [connection("a", { trusted: false }), connection("b")], preferred: "a" });
  const select = screen.getByLabelText("Contexto do novo recurso") as HTMLSelectElement;
  expect(select.value).toBe("b");
  expect(Array.from(select.options).map((option) => option.value)).toEqual(["b"]);
});

it("a double click sends one request and the text is read-only while it is in flight", async () => {
  let release: (value: unknown) => void = () => {};
  answers = [outcome("valid"), () => new Promise((resolve) => (release = resolve))];
  open();
  await type(YAML);
  await click("Validar no servidor (dry-run)");
  await click("Criar…");
  await act(async () => {
    fireEvent.click(button("Criar no cluster"));
    fireEvent.click(button("Criar no cluster"));
  });
  expect(writes.filter((write) => !write.dryRun)).toHaveLength(1);
  expect(field().readOnly).toBe(true);
  expect(button("Limpar").disabled).toBe(true);
  expect((screen.getByLabelText("Contexto do novo recurso") as HTMLSelectElement).disabled).toBe(
    true,
  );
  await act(async () => {
    release(outcome("applied"));
  });
  expect(screen.getByText(/Criado:/)).toBeTruthy();
  expect(field().readOnly).toBe(false);
});

it("a failure from the backend is shown and nothing is reported as accepted", async () => {
  answers = ["Já há uma escrita em andamento neste recurso. Aguarde o resultado."];
  open();
  await type(YAML);
  await click("Validar no servidor (dry-run)");
  expect(screen.getByRole("alert").textContent).toContain("Já há uma escrita em andamento");
  expect(button("Criar…").disabled).toBe(true);
  // A review that fails says so in the status line.
  reviewAnswer = () => "Não foi possível revisar o YAML.";
  await type(YAML + "# x\n");
  expect(
    screen.getByText("Não foi possível revisar o YAML.", { selector: "[role=status]" }),
  ).toBeTruthy();
  reviewAnswer = () => {
    throw new Error("boom");
  };
  await type(YAML + "# y\n");
  expect(
    screen.getByText("Não foi possível revisar o YAML.", { selector: "[role=status]" }),
  ).toBeTruthy();
});

it("a review that is not the contract's shape is refused instead of trusted", async () => {
  reviewAnswer = () => review({ target: null });
  open();
  await type(YAML);
  // The answer is not trusted: the screen says the review failed, never "valid".
  expect(
    screen.getByText("Não foi possível revisar o YAML.", { selector: "[role=status]" }),
  ).toBeTruthy();
  expect(screen.queryByLabelText("Criação no cluster")).toBeNull();
});

it("a text over 1 MiB is not even sent to the review", async () => {
  open();
  await type("a".repeat(1024 * 1024 + 1));
  expect(screen.getByText("O YAML excede 1 MiB e não pode ser revisado.")).toBeTruthy();
  expect(reviews).toEqual([]);
});

it("a Secret's values stay hidden in the review", async () => {
  reviewAnswer = () =>
    review({
      sensitive: true,
      target: target({ kind: "Secret", apiVersion: "v1", name: "creds" }),
      changes: [
        {
          path: "data.password",
          op: "added",
          before: null,
          after: null,
          masked: true,
          ignored: false,
        },
        {
          path: "metadata.name",
          op: "added",
          before: null,
          after: '"creds"',
          masked: false,
          ignored: false,
        },
      ],
    });
  open();
  await type("apiVersion: v1\nkind: Secret\nmetadata:\n  name: creds\ndata:\n  password: VE9Q\n");
  expect(screen.getAllByText("valor oculto")).toHaveLength(2);
  expect(document.body.textContent).not.toContain('VE9Q"');
  expect(localStorage.length).toBe(0);
});

it("an example can be inserted into an empty editor and the text cleared", async () => {
  open();
  expect(button("Limpar").disabled).toBe(true);
  fireEvent.click(button("Inserir exemplo"));
  await flush();
  expect(field().value).toContain("kind: ConfigMap");
  expect(button("Inserir exemplo").disabled).toBe(true);
  fireEvent.click(button("Limpar"));
  expect(field().value).toBe("");
});

it("an answer that arrives after the panel closed is dropped", async () => {
  let release: (value: unknown) => void = () => {};
  reviewAnswer = () => new Promise((resolve) => (release = resolve));
  const { unmount } = open();
  await type(YAML);
  unmount();
  await act(async () => {
    release(review());
  });
  expect(localStorage.length).toBe(0);
});

it("works in StrictMode, where the effects mount, unmount and mount again", async () => {
  answers = [outcome("valid"), outcome("applied")];
  render(
    <StrictMode>
      <CreateResource connections={connections} labels={labels} preferred="a" namespace="team-a" />
    </StrictMode>,
  );
  await type(YAML);
  await click("Validar no servidor (dry-run)");
  await click("Criar…");
  await click("Criar no cluster");
  expect(screen.getByText(/Criado:/)).toBeTruthy();
  expect(screen.queryByText("Enviando…")).toBeNull();
});
