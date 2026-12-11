// ATENÇÃO: este script ABRE a janela do app. Só rode quando o usuário pedir explicitamente.
//
// Time from starting the native executable to a window that can be used, and proof that
// closing it leaves no process behind. Windows only (WebView2 exposes DevTools on a local port).
//
//   node scripts/perf/native-startup.mjs <path to dimkube.exe> [runs] [output.jsonl]
//
// The app is started with a synthetic kubeconfig in KUBECONFIG (the personal one is never read:
// kube-rs reads ~/.kube/config only when KUBECONFIG is unset) and a throwaway WebView2 profile.
// "Ready" is the moment the connections screen shows an enabled "Confiar e conectar" button,
// that is, the first screen a person can act on; no cluster is contacted to get there.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const [exe, runsArgument = "5", output] = process.argv.slice(2);
if (!exe || !fs.existsSync(exe)) {
  console.error("usage: node scripts/perf/native-startup.mjs <dimkube.exe> [runs] [output.jsonl]");
  process.exit(2);
}
const runs = Number(runsArgument);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const KUBECONFIG = `apiVersion: v1
kind: Config
clusters:
- name: synthetic-a
  cluster:
    server: https://127.0.0.1:1
- name: synthetic-b
  cluster:
    server: https://127.0.0.1:1
users:
- name: synthetic
  user:
    token: synthetic-not-a-secret
contexts:
- name: synthetic-a
  context: { cluster: synthetic-a, user: synthetic }
- name: synthetic-b
  context: { cluster: synthetic-b, user: synthetic }
current-context: synthetic-a
`;

function descendantsOf(rootPid) {
  const script = `
$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name
$ids = New-Object System.Collections.Generic.HashSet[int]
$null = $ids.Add(${rootPid})
do { $before = $ids.Count
  foreach ($row in $all) { if ($ids.Contains([int]$row.ParentProcessId)) { $null = $ids.Add([int]$row.ProcessId) } }
} while ($ids.Count -ne $before)
$all | Where-Object { $ids.Contains([int]$_.ProcessId) } | ForEach-Object { "$($_.ProcessId) $($_.Name)" }`;
  return execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
  })
    .split(/\r?\n/)
    .filter(Boolean);
}

function alive(profile) {
  // Any process whose command line mentions the throwaway profile is one of ours.
  const script = `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*${profile.replace(/\\/g, "\\\\")}*' } | ForEach-Object { "$($_.ProcessId) $($_.Name)" }`;
  return execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
  })
    .split(/\r?\n/)
    .filter(Boolean);
}

async function targets(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json`);
    return await response.json();
  } catch {
    return [];
  }
}

async function evaluate(webSocketUrl, expression) {
  const socket = new WebSocket(webSocketUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  const answer = await new Promise((resolve) => {
    socket.onmessage = (event) => resolve(JSON.parse(event.data));
    socket.send(
      JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: { expression, returnByValue: true },
      }),
    );
  });
  socket.close();
  return answer.result?.result?.value;
}

const results = [];
for (let run = 1; run <= runs; run++) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "dimkube-startup-"));
  const kubeconfig = path.join(scratch, "kubeconfig.yaml");
  fs.writeFileSync(kubeconfig, KUBECONFIG);
  const profile = path.join(scratch, "webview2");
  const port = 9300 + run;
  const roaming = path.join(process.env.APPDATA ?? "", "io.github.j0wssilva.dimkube");
  const roamingBefore = fs.existsSync(roaming);
  const started = performance.now();
  const child = spawn(exe, [], {
    env: {
      ...process.env,
      KUBECONFIG: kubeconfig,
      WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
    },
    stdio: "ignore",
    windowsHide: false,
  });
  let ready = null;
  let firstTarget = null;
  while (performance.now() - started < 30_000) {
    const pages = (await targets(port)).filter((target) => target.type === "page");
    if (pages.length > 0) {
      firstTarget ??= performance.now() - started;
      const state = await evaluate(
        pages[0].webSocketDebuggerUrl,
        `(() => { const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('Confiar e conectar')); return b ? (b.disabled ? 'disabled' : 'ready') : 'none'; })()`,
      ).catch(() => "none");
      if (state === "ready") {
        ready = performance.now() - started;
        break;
      }
    }
    await sleep(25);
  }
  const tree = ready === null ? [] : descendantsOf(child.pid);
  // Close the way a person does not have to think about: end the process tree and look for rest.
  try {
    execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  } catch {
    /* already gone */
  }
  await sleep(2500);
  const left = alive(scratch);
  const entry = {
    measure: "native-startup",
    run,
    readyMs: ready === null ? null : Math.round(ready),
    firstWindowTargetMs: firstTarget === null ? null : Math.round(firstTarget),
    processesWhileRunning: tree.length,
    processesLeftAfterClose: left.length,
    leftover: left,
    preferencesDirCreated: !roamingBefore && fs.existsSync(roaming),
    at: new Date().toISOString(),
  };
  results.push(entry);
  console.log(JSON.stringify(entry));
  if (output) fs.appendFileSync(output, JSON.stringify(entry) + "\n");
  fs.rmSync(scratch, { recursive: true, force: true });
}
const times = results.map((entry) => entry.readyMs).filter((value) => value !== null);
console.log(
  JSON.stringify({
    summary: "native-startup",
    runs,
    readyMs: {
      min: Math.min(...times),
      median: times.sort((a, b) => a - b)[Math.floor(times.length / 2)],
      max: Math.max(...times),
    },
    anyLeftover: results.some((entry) => entry.processesLeftAfterClose > 0),
  }),
);
process.exit(
  results.every((entry) => entry.readyMs !== null && entry.processesLeftAfterClose === 0) ? 0 : 1,
);
