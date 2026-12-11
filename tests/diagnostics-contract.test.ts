// Run with: node --test "tests/*.test.ts"
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ALL_CODES,
  ENVIRONMENT_IDS,
  firstProblem,
  fixKey,
  hintsFor,
  parseConnectivityReport,
  parseEnvironmentReport,
  PROBLEM_CODES,
  STEP_IDS,
} from "../src/lib/diagnostics-contract.ts";
import { catalogOf, createTranslate, LANGUAGES, type Language } from "../src/lib/i18n.ts";
import type { ConnectivityReport, DiagnosticCheck, EnvironmentReport } from "../src/types";

const check = (
  id: string,
  status: DiagnosticCheck["status"],
  code: string,
  value: string | null = null,
  scope: DiagnosticCheck["scope"] = null,
): DiagnosticCheck => ({ id, status, code, value, scope });

function healthy(): ConnectivityReport {
  return {
    connectionId: "connection-1",
    via: "direct",
    verdict: "ok",
    steps: [
      check("source", "ok", "source-ready"),
      check("authentication", "ok", "auth-direct"),
      check("plugin", "skipped", "not-applicable"),
      check("address", "ok", "server-ok", "cluster.example:6443"),
      check("proxy", "ok", "proxy-none"),
      check("dns", "ok", "dns-ok", "2"),
      check("tcp", "ok", "tcp-ok", "cluster.example:6443", "private"),
      check("api", "ok", "api-ok", "v1.35.2"),
    ],
  };
}

function environment(): EnvironmentReport {
  return {
    platform: "windows",
    verdict: "warn",
    checks: [
      check("connections", "ok", "connections-loaded", "3"),
      check("kubectl", "warn", "kubectl-missing"),
      check("shells", "ok", "shells-found", "2"),
      check("proxy", "ok", "proxy-none"),
      check("plugin", "ok", "plugin-found", "aws"),
    ],
  };
}

const clone = <T>(value: T): T => structuredClone(value);
const rejects = (value: unknown, id = "connection-1") =>
  assert.throws(() => parseConnectivityReport(value, id), /diagnóstico inválida/);

test("a healthy report is accepted as it is", () => {
  const report = healthy();
  assert.deepEqual(parseConnectivityReport(clone(report), "connection-1"), report);
});

test("a report for another connection, or not an object, is refused", () => {
  rejects(healthy(), "connection-2");
  for (const bad of [null, undefined, "text", 3, [], [healthy()]]) rejects(bad);
});

test("the shape is exact: no missing and no extra field, anywhere", () => {
  for (const key of ["connectionId", "via", "verdict", "steps"] as const) {
    const report: Record<string, unknown> = clone(healthy());
    delete report[key];
    rejects(report);
  }
  rejects({ ...healthy(), extra: 1 });
  for (const key of ["id", "status", "code", "value", "scope"]) {
    const report = clone(healthy());
    delete (report.steps[0] as unknown as Record<string, unknown>)[key];
    rejects(report);
  }
  const extra = clone(healthy());
  (extra.steps[0] as unknown as Record<string, unknown>).detail = "https://secret.invalid";
  rejects(extra);
});

test("the steps are the eight known ones, in order", () => {
  assert.deepEqual(STEP_IDS, [
    "source",
    "authentication",
    "plugin",
    "address",
    "proxy",
    "dns",
    "tcp",
    "api",
  ]);
  const short = clone(healthy());
  short.steps.pop();
  rejects(short);
  const swapped = clone(healthy());
  [swapped.steps[3], swapped.steps[4]] = [swapped.steps[4], swapped.steps[3]];
  rejects(swapped);
  const long = clone(healthy());
  long.steps.push(check("api", "ok", "api-ok"));
  rejects(long);
});

test("a code must belong to its step, and carry the status it stands for", () => {
  const foreign = clone(healthy());
  foreign.steps[5] = check("dns", "ok", "tcp-ok");
  rejects(foreign);
  const unknown = clone(healthy());
  unknown.steps[1].code = "auth-made-up";
  rejects(unknown);
  const prototype = clone(healthy());
  prototype.steps[1].code = "constructor";
  rejects(prototype);
  const wrongStatus = clone(healthy());
  wrongStatus.steps[7].status = "fail";
  rejects(wrongStatus);
  const badStatus = clone(healthy());
  (badStatus.steps[7] as { status: string }).status = "maybe";
  rejects(badStatus);
  const badId = clone(healthy());
  badId.steps[0].id = "__proto__";
  rejects(badId);
});

test("a value is short printable text; a scope belongs to the connection step only", () => {
  for (const value of ["", "line\nbreak", "bell\u0007", "x".repeat(301), 5, {}, ["a"]]) {
    const report = clone(healthy());
    (report.steps[3] as { value: unknown }).value = value;
    rejects(report);
  }
  const longest = clone(healthy());
  longest.steps[3].value = "x".repeat(300);
  assert.ok(parseConnectivityReport(longest, "connection-1"));
  for (const scope of ["moon", "", 1, true]) {
    const report = clone(healthy());
    (report.steps[6] as { scope: unknown }).scope = scope;
    rejects(report);
  }
  const elsewhere = clone(healthy());
  elsewhere.steps[5].scope = "private";
  rejects(elsewhere);
  for (const scope of ["loopback", "private", "public", null] as const) {
    const report = clone(healthy());
    report.steps[6].scope = scope;
    assert.ok(parseConnectivityReport(report, "connection-1"));
  }
});

test("the verdict is the worst result, with skipped steps not counting", () => {
  const warned = clone(healthy());
  warned.steps[3] = check("address", "warn", "server-http", "cluster.example:80");
  warned.verdict = "warn";
  assert.ok(parseConnectivityReport(warned, "connection-1"));
  warned.verdict = "ok";
  rejects(warned);
  const failed = clone(healthy());
  failed.steps[6] = check("tcp", "fail", "tcp-refused", "cluster.example:6443", "loopback");
  failed.steps[7] = check("api", "skipped", "skipped-previous");
  failed.verdict = "fail";
  assert.ok(parseConnectivityReport(failed, "connection-1"));
  failed.verdict = "warn";
  rejects(failed);
  for (const verdict of ["unknown", "", null, 1]) {
    rejects({ ...healthy(), verdict });
  }
});

test("the way agrees with the proxy step", () => {
  const proxied = clone(healthy());
  proxied.steps[4] = check("proxy", "ok", "proxy-env", "proxy.example:3128");
  proxied.via = "proxy";
  assert.ok(parseConnectivityReport(proxied, "connection-1"));
  proxied.via = "direct";
  rejects(proxied);
  const direct = clone(healthy());
  direct.via = "proxy";
  rejects(direct);
  const file = clone(healthy());
  file.steps[4] = check("proxy", "ok", "proxy-kubeconfig", "proxy.example:3128");
  file.via = "proxy";
  assert.ok(parseConnectivityReport(file, "connection-1"));
  const unknown = clone(healthy());
  unknown.via = "unknown";
  assert.ok(parseConnectivityReport(unknown, "connection-1"));
  rejects({ ...healthy(), via: "tunnel" });
});

test("nothing is asked of the API after a failure, and nothing runs after a bad source", () => {
  const asked = clone(healthy());
  asked.steps[5] = check("dns", "fail", "dns-failed", "cluster.example:6443");
  asked.verdict = "fail";
  rejects(asked);
  asked.steps[6] = check("tcp", "skipped", "skipped-previous");
  rejects(asked);
  asked.steps[7] = check("api", "skipped", "skipped-previous");
  assert.ok(parseConnectivityReport(asked, "connection-1"));

  const source: ConnectivityReport = {
    connectionId: "connection-1",
    via: "unknown",
    verdict: "fail",
    steps: [
      check("source", "fail", "source-untrusted"),
      ...STEP_IDS.slice(1).map((id) =>
        check(
          id,
          "skipped",
          id === "plugin" || id === "dns" ? "skipped-previous" : "skipped-previous",
        ),
      ),
    ],
  };
  assert.ok(parseConnectivityReport(source, "connection-1"));
  source.steps[1] = check("authentication", "ok", "auth-direct");
  rejects(source);
});

test("the API step may carry the codes that only it can", () => {
  for (const code of [
    "api-401",
    "api-tls",
    "api-gateway",
    "api-http",
    "api-client",
    "proxy-scheme",
    "source-unavailable",
  ]) {
    const report = clone(healthy());
    report.steps[7] = check("api", "fail", code, code === "api-gateway" ? "503" : null);
    report.verdict = "fail";
    assert.ok(parseConnectivityReport(report, "connection-1"), code);
  }
  const forbidden = clone(healthy());
  forbidden.steps[2] = check("plugin", "fail", "api-401");
  rejects(forbidden);
});

test("the environment report is accepted, and is exact", () => {
  assert.deepEqual(parseEnvironmentReport(clone(environment())), environment());
  const bad = (value: unknown) =>
    assert.throws(() => parseEnvironmentReport(value), /dependências inválida/);
  for (const value of [null, "x", [], 1]) bad(value);
  bad({ ...environment(), extra: 1 });
  bad({ ...environment(), platform: "plan9" });
  bad({ ...environment(), checks: [] });
  bad({ ...environment(), checks: "none" });
  bad({ ...environment(), verdict: "ok" });
  bad({ ...environment(), verdict: "fail" });
  for (const id of ["connections", "kubectl", "shells", "proxy"]) {
    const report = clone(environment());
    report.checks = report.checks.filter((entry) => entry.id !== id);
    report.verdict = report.checks.some((entry) => entry.status === "warn") ? "warn" : "ok";
    bad(report);
  }
  const scoped = clone(environment());
  scoped.checks[0].scope = "private";
  bad(scoped);
  const foreign = clone(environment());
  foreign.checks[1] = check("kubectl", "ok", "tcp-ok");
  bad(foreign);
  const unknown = clone(environment());
  unknown.checks.push(check("tcp", "ok", "tcp-ok"));
  bad(unknown);
  const many = clone(environment());
  many.checks.push(...Array.from({ length: 56 }, () => check("plugin", "ok", "plugin-found", "x")));
  bad(many);
  const worstFail = clone(environment());
  worstFail.checks.push(check("plugin", "fail", "plugin-missing", "ghost"));
  worstFail.verdict = "fail";
  assert.ok(parseEnvironmentReport(worstFail));
  assert.deepEqual(ENVIRONMENT_IDS, ["connections", "kubectl", "shells", "proxy", "plugin"]);
});

test("the first failed step is where to start", () => {
  assert.equal(firstProblem(healthy()), null);
  const report = clone(healthy());
  report.steps[1] = check("authentication", "fail", "auth-legacy");
  report.steps[5] = check("dns", "fail", "dns-failed", "x:1");
  assert.equal(firstProblem(report)?.id, "authentication");
  const warnOnly = clone(healthy());
  warnOnly.steps[2] = check("plugin", "warn", "plugin-relative", "aws");
  assert.equal(firstProblem(warnOnly), null);
});

test("advice depends on where the address lies and on the proxy", () => {
  const tcp = (code: string, scope: DiagnosticCheck["scope"]) =>
    check("tcp", "fail", code, "h:1", scope);
  assert.deepEqual(hintsFor(tcp("tcp-timeout", "private"), "direct"), ["diag.hint.vpn"]);
  assert.deepEqual(hintsFor(tcp("tcp-unreachable", "private"), "direct"), ["diag.hint.vpn"]);
  assert.deepEqual(hintsFor(tcp("tcp-timeout", "public"), "direct"), ["diag.hint.firewall"]);
  assert.deepEqual(hintsFor(tcp("tcp-unreachable", "public"), "direct"), ["diag.hint.firewall"]);
  assert.deepEqual(hintsFor(tcp("tcp-refused", "loopback"), "direct"), ["diag.hint.tunnel"]);
  assert.deepEqual(hintsFor(tcp("tcp-refused", "private"), "direct"), []);
  assert.deepEqual(hintsFor(tcp("tcp-timeout", "loopback"), "direct"), []);
  assert.deepEqual(hintsFor(tcp("tcp-failed", "private"), "direct"), []);
  assert.deepEqual(hintsFor(tcp("tcp-timeout", "private"), "proxy"), [
    "diag.hint.vpn",
    "diag.hint.proxy",
  ]);
  assert.deepEqual(hintsFor(tcp("tcp-refused", "loopback"), "proxy"), [
    "diag.hint.tunnel",
    "diag.hint.proxy",
  ]);
  for (const code of ["dns-failed", "dns-timeout"]) {
    assert.deepEqual(hintsFor(check("dns", "fail", code, "h:1"), "direct"), ["diag.hint.dnsVpn"]);
  }
  assert.deepEqual(hintsFor(check("dns", "ok", "dns-ok", "2"), "direct"), []);
  for (const code of ["api-proxy-auth", "api-gateway", "api-network", "api-tls"]) {
    assert.deepEqual(hintsFor(check("api", "fail", code), "proxy"), ["diag.hint.proxy"], code);
    assert.deepEqual(hintsFor(check("api", "fail", code), "direct"), [], code);
  }
  assert.deepEqual(hintsFor(check("api", "fail", "api-401"), "proxy"), []);
  assert.deepEqual(hintsFor(check("tcp", "ok", "tcp-ok", "h:1", "private"), "proxy"), []);
});

test("every code has a sentence, and every problem has advice, in both languages", () => {
  const advised = new Set(PROBLEM_CODES);
  for (const language of LANGUAGES) {
    const catalog = catalogOf(language);
    const keys = Object.keys(catalog);
    const codeKeys = keys.filter((key) => key.startsWith("diag.code.")).sort();
    const fixKeys = keys.filter((key) => key.startsWith("diag.fix.")).sort();
    assert.deepEqual(
      codeKeys,
      ALL_CODES.map((code) => `diag.code.${code}`).sort(),
      `${language}: a sentence for every code and no other`,
    );
    assert.deepEqual(
      fixKeys,
      [...advised].map((code) => `diag.fix.${code}`).sort(),
      `${language}: advice for every problem and no other`,
    );
  }
  for (const code of ALL_CODES) {
    assert.equal(fixKey(code) !== null, advised.has(code), code);
  }
  assert.equal(fixKey("api-ok"), null);
  assert.equal(fixKey("nonsense"), null);
  assert.equal(fixKey("constructor"), null);
  assert.equal(fixKey("__proto__"), null);
});

test("every sentence fills its placeholders and says nothing it should not", () => {
  const unsafe = /password|senha|secret|bearer|kubeconfig-data/i;
  for (const language of LANGUAGES as readonly Language[]) {
    const t = createTranslate(language);
    for (const code of ALL_CODES) {
      for (const key of [`diag.code.${code}`, `diag.fix.${code}`] as const) {
        if (!(key in catalogOf(language))) continue;
        const text = t(key as never, { value: "VALUE", count: 2 });
        assert.doesNotMatch(text, /[{}]/, `${language} ${key} has a loose placeholder: ${text}`);
        assert.doesNotMatch(text, /\bdiag\./, `${language} ${key} shows a key`);
        assert.ok(text.length > 10 && text.length < 500, `${language} ${key} length`);
        // Sentences may name a kind of credential ("token"), but never carry a value of one.
        if (key.startsWith("diag.code.")) assert.doesNotMatch(text, unsafe, `${language} ${key}`);
      }
    }
  }
});

test("the limits of VPN, proxy and bastion are explained in both languages", () => {
  for (const [language, words] of [
    [
      "pt-BR",
      {
        vpn: /VPN/,
        proxy: /HTTPS_PROXY/,
        bastion: /bastion/i,
        tunnel: /túnel/,
        wsl: /WSL/,
        socks: /SOCKS/,
      },
    ],
    [
      "en",
      {
        vpn: /VPN/,
        proxy: /HTTPS_PROXY/,
        bastion: /bastion/i,
        tunnel: /tunnel/,
        wsl: /WSL/,
        socks: /SOCKS/,
      },
    ],
  ] as const) {
    const t = createTranslate(language);
    assert.match(t("diag.limits.vpn"), words.vpn);
    assert.match(t("diag.limits.proxy"), words.proxy);
    assert.match(t("diag.limits.proxy"), words.socks);
    assert.match(t("diag.limits.proxy"), /NO_PROXY/);
    assert.match(t("diag.limits.bastion"), words.bastion);
    assert.match(t("diag.limits.bastion"), words.tunnel);
    assert.match(t("diag.limits.bastion"), /tls-server-name/);
    assert.match(t("diag.limits.wsl"), words.wsl);
    assert.match(t("diag.limits.intro"), /bastion/);
  }
});

test("the files the backend tests compare against are accepted by the parsers", async () => {
  const { readFileSync } = await import("node:fs");
  const read = (name: string) =>
    JSON.parse(readFileSync(`tests/fixtures/contracts/${name}`, "utf8")) as unknown;
  for (const name of ["diagnostics-source-untrusted.json", "diagnostics-dns-failed.json"]) {
    const report = read(name) as ConnectivityReport;
    assert.deepEqual(parseConnectivityReport(report, report.connectionId), report);
  }
  const environmentFile = read("diagnostics-environment.json") as EnvironmentReport;
  assert.deepEqual(parseEnvironmentReport(environmentFile), environmentFile);
});
