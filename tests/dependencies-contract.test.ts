import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  WANTED_DEPENDENCIES,
  contextsUsing,
  dependencySummary,
  diagnoseDependency,
  programId,
} from "../src/lib/dependencies.ts";
import { parseDependencies } from "../src/lib/terminal-contract.ts";
import type { ConnectionInfo, DependencyInfo } from "../src/types.ts";

// The programs outside the app. The backend looks at the file system and answers with a
// fixed list; the screen checks that answer and says what each program means for the loaded
// contexts, in fixed sentences.

const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/contracts/dependencies.json", import.meta.url), "utf8"),
) as { wanted: Array<{ id: string; label: string; role: string }> };

const answer = (changes: Record<string, Partial<DependencyInfo>> = {}): DependencyInfo[] =>
  WANTED_DEPENDENCIES.map((item) => ({
    ...item,
    status: "missing" as const,
    path: null,
    ...changes[item.id],
  }));

const connection = (
  name: string,
  program: string | null,
  method: "exec" | "legacy" | "credentials" = "exec",
): Pick<ConnectionInfo, "name" | "authentication"> => ({
  name,
  authentication: { method, program, issue: null },
});

test("the screen wants the same programs, in the same order, as the backend", () => {
  assert.deepEqual(
    WANTED_DEPENDENCIES.map(({ id, label, role }) => ({ id, label, role })),
    fixture.wanted,
  );
});

test("the answer is the fixed list, each missing program without a path and each found one with an absolute path", () => {
  const valid = answer({
    kubectl: { status: "found", path: "C:\\Program Files\\tools\\kubectl.exe" },
    helm: { status: "found", path: "/usr/local/bin/helm" },
    az: { status: "script", path: "C:\\Azure CLI\\wbin\\az.cmd" },
    aws: { status: "found", path: "\\\\?\\C:\\aws\\aws.exe" },
  });
  assert.deepEqual(parseDependencies(valid), valid);
  assert.deepEqual(parseDependencies(answer()), answer());

  const bad = (mutate: (list: DependencyInfo[]) => unknown, why: string) => {
    const list = answer({ helm: { status: "found", path: "/usr/bin/helm" } });
    assert.throws(() => parseDependencies(mutate(list)), /Resposta de dependências inválida/, why);
  };
  bad(() => null, "not a list");
  bad(() => ({}), "an object");
  bad((list) => list.slice(1), "a program is missing from the list");
  bad((list) => [...list, list[0]], "an extra program");
  bad((list) => [list[1], list[0], ...list.slice(2)], "the order is fixed");
  bad((list) => list.map((item) => (item.id === "aws" ? { ...item, id: "aws2" } : item)), "id");
  bad((list) => list.map((item) => (item.id === "aws" ? { ...item, label: "x" } : item)), "label");
  bad((list) => list.map((item) => (item.id === "aws" ? { ...item, role: "helm" } : item)), "role");
  bad(
    (list) => list.map((item) => (item.id === "aws" ? { ...item, status: "ok" } : item)),
    "status",
  );
  bad((list) => list.map((item) => (item.id === "aws" ? null : item)), "null item");
  bad(
    (list) => list.map((item) => (item.id === "aws" ? { ...item, path: "/usr/bin/aws" } : item)),
    "a missing program with a path",
  );
  bad(
    (list) => list.map((item) => (item.id === "helm" ? { ...item, path: null } : item)),
    "a found program without a path",
  );
  for (const path of [
    "",
    "helm",
    "./helm",
    "..\\helm.exe",
    "/usr/bin/helm\n",
    "/usr/bin/helm\u001b[0m",
    3,
  ]) {
    bad(
      (list) => list.map((item) => (item.id === "helm" ? { ...item, path } : item)),
      `path ${JSON.stringify(path)}`,
    );
  }
  bad(
    (list) =>
      list.map((item) => (item.id === "helm" ? { ...item, path: "/" + "a".repeat(4096) } : item)),
    "a path too long",
  );
});

test("a program name is the same with or without its Windows extension, in any case", () => {
  assert.equal(programId("aws"), "aws");
  assert.equal(programId("AWS.EXE"), "aws");
  assert.equal(programId("kubelogin.cmd"), "kubelogin");
  assert.equal(programId("gke-gcloud-auth-plugin.exe"), "gke-gcloud-auth-plugin");
  assert.equal(programId("aws.exe.bak"), "aws.exe.bak");
  assert.equal(programId(""), null);
  assert.equal(programId(null), null);
  assert.equal(programId(undefined), null);
  assert.equal(programId(".exe"), null);
});

test("only contexts that name the program as an exec plugin are said to need it, once each", () => {
  const connections = [
    connection("prod-eks", "aws"),
    connection("stage-eks", "AWS.exe"),
    connection("prod-eks", "aws"),
    connection("dev-gke", "gke-gcloud-auth-plugin"),
    connection("legacy-aks", "aws", "legacy"),
    connection("static", null, "credentials"),
    connection("odd", null),
    { name: "no-info" } as Pick<ConnectionInfo, "name" | "authentication">,
  ];
  assert.deepEqual(contextsUsing("aws", connections), ["prod-eks", "stage-eks"]);
  assert.deepEqual(contextsUsing("gke-gcloud-auth-plugin", connections), ["dev-gke"]);
  assert.deepEqual(contextsUsing("kubelogin", connections), []);
  assert.deepEqual(contextsUsing("aws", []), []);
});

const item = (id: string, changes: Partial<DependencyInfo>) =>
  answer({ [id]: changes }).find((entry) => entry.id === id)!;

test("a found program is fine, and a plugin in use says how many contexts rely on it", () => {
  const eks = [connection("a", "aws-iam-authenticator"), connection("b", "aws-iam-authenticator")];
  const plain = diagnoseDependency(item("helm", { status: "found", path: "/usr/bin/helm" }), []);
  assert.deepEqual(plain, { level: "ok", text: "Encontrado no PATH.", contexts: [] });
  const one = diagnoseDependency(
    item("aws-iam-authenticator", { status: "found", path: "/usr/bin/x" }),
    eks.slice(0, 1),
  );
  assert.equal(one.level, "ok");
  assert.match(one.text, /plugin de credencial de 1 contexto carregado/);
  const two = diagnoseDependency(
    item("aws-iam-authenticator", { status: "found", path: "/usr/bin/x" }),
    eks,
  );
  assert.match(two.text, /2 contextos carregados/);
  assert.deepEqual(two.contexts, ["a", "b"]);
});

test("a missing program is an error only when a loaded context needs it, and then it names them", () => {
  const eks = [connection("prod-eks", "aws"), connection("stage-eks", "aws")];
  const needed = diagnoseDependency(item("aws", {}), eks);
  assert.equal(needed.level, "error");
  assert.match(needed.text, /2 contextos carregados: eles não conseguem autenticar/);
  assert.match(needed.text, /O DimKube não instala nada/);
  assert.deepEqual(needed.contexts, ["prod-eks", "stage-eks"]);
  const one = diagnoseDependency(item("aws", {}), eks.slice(0, 1));
  assert.match(one.text, /1 contexto carregado: eles/);
  // Not needed by anything loaded: information, never an alarm.
  for (const id of ["helm", "aws", "gcloud", "az"]) {
    const unused = diagnoseDependency(item(id, {}), []);
    assert.equal(unused.level, "info", id);
    assert.match(unused.text, /Só faz falta se você usar o .+ no terminal local/, id);
    assert.match(unused.text, /reabra-o/, id);
  }
  for (const id of ["aws-iam-authenticator", "gke-gcloud-auth-plugin", "kubelogin"]) {
    const unused = diagnoseDependency(item(id, {}), [connection("x", "aws")]);
    assert.equal(unused.level, "info", id);
    assert.match(unused.text, /nenhum contexto carregado usa/, id);
  }
  // kubectl has its own consequence.
  const kubectl = diagnoseDependency(item("kubectl", {}), []);
  assert.equal(kubectl.level, "warn");
  assert.match(kubectl.text, /console kubectl e o terminal em container ficam indisponíveis/);
  assert.match(kubectl.text, /informar o caminho do kubectl/);
});

test("a Windows launcher script works in the terminal but not as a plugin or as kubectl", () => {
  const launcher = (id: string) => item(id, { status: "script", path: "C:\\x\\" + id + ".cmd" });
  const cli = diagnoseDependency(launcher("az"), []);
  assert.equal(cli.level, "info");
  assert.match(cli.text, /funciona no terminal local/);
  const plugin = diagnoseDependency(launcher("kubelogin"), [connection("aks", "kubelogin")]);
  assert.equal(plugin.level, "error");
  assert.match(plugin.text, /não executa scripts como plugin de credencial: os contextos abaixo/);
  assert.deepEqual(plugin.contexts, ["aks"]);
  const idle = diagnoseDependency(launcher("kubelogin"), []);
  assert.equal(idle.level, "warn");
  assert.doesNotMatch(idle.text, /os contextos abaixo/);
  const kubectl = diagnoseDependency(launcher("kubectl"), []);
  assert.equal(kubectl.level, "error");
  assert.match(kubectl.text, /apenas o kubectl como programa \(\.exe\)/);
});

test("the sentences are fixed: nothing of the machine, the path or a context name leaks into them", () => {
  const strange = [connection("<img src=x onerror=1>", "aws")];
  const texts = WANTED_DEPENDENCIES.flatMap(({ id }) =>
    (["found", "script", "missing"] as const).map(
      (status) =>
        diagnoseDependency(
          item(id, status === "missing" ? {} : { status, path: "C:\\Users\\Ana Maria\\bin\\x" }),
          strange,
        ).text,
    ),
  );
  for (const text of texts) {
    assert.doesNotMatch(text, /Ana Maria|C:\\|onerror/);
  }
});

test("the summary counts what needs attention, errors first", () => {
  const diag = (level: "ok" | "info" | "warn" | "error") => ({ level, text: "", contexts: [] });
  assert.deepEqual(dependencySummary([]), {
    level: "ok",
    text: "Nenhum programa necessário está faltando.",
  });
  assert.equal(dependencySummary([diag("ok"), diag("info")]).level, "ok");
  assert.deepEqual(dependencySummary([diag("warn")]), {
    level: "warn",
    text: "1 programa pede atenção.",
  });
  assert.equal(dependencySummary([diag("warn"), diag("warn")]).text, "2 programas pedem atenção.");
  assert.deepEqual(dependencySummary([diag("warn"), diag("error")]), {
    level: "error",
    text: "1 programa que contextos carregados precisam está faltando.",
  });
  assert.equal(
    dependencySummary([diag("error"), diag("error")]).text,
    "2 programas que contextos carregados precisam estão faltando.",
  );
});
