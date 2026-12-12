# DimKube

<p align="center"><img src="src/assets/mascot.png" alt="The DimKube mascot: a shih tzu wearing a headset in front of the word KUBE" width="160" /></p>

DimKube is an open source desktop app for working with Kubernetes. It runs on your computer, reads your own kubeconfig and acts with your own permissions. There is no DimKube server, no account to create and no automatic telemetry.

**Status:** pre-release. Version 0.1.1 has unsigned installers on the [Releases page](https://github.com/J0wSSilva/DimKube/releases); there is no update channel. Most of it was tested against simulated servers, not against real clusters. Try it on a disposable cluster first.

## What it does

Everything below is in the code and covered by automated tests. [Compatibility](#compatibility) explains what those tests do and do not prove.

- **Connections.** Open several kubeconfig files and contexts at once. If one cluster does not answer, the others still load. A kubeconfig can only run its credential plugin after you say you trust it. A diagnostics screen checks DNS, TCP, TLS and the API, one step at a time.
- **Resources.** Browse workloads, nodes, namespaces, events, networking, config, storage, autoscaling, access control and custom resources. Each object shows its YAML, conditions, events and related objects. Secret values never show up in lists; you only see one when you open it on purpose.
- **Live updates.** Lists follow the cluster and reconnect on their own. When the data on screen may be old, the app says so.
- **Logs, metrics and problems.** Read logs from several containers together, filter, pause and export them. Compare CPU and memory use with requests and limits. The problems panel keeps what was observed apart from what is only a guess.
- **Terminals.** A `kubectl` console locked to one context and namespace, a shell inside a container and local terminals.
- **Changes.** Edit YAML with a diff and a server-side dry run, apply or patch, scale, restart, roll back, start a Job from a CronJob and delete. These change real clusters if your account allows it. The cluster version never blocks them.
- **Port-forward** for Pods and Services, reachable only from your own machine.
- **Preferences.** Themes, keyboard shortcuts and workspaces you can share without credentials. The interface, error messages included, is available in English and in Brazilian Portuguese (the default). Text written by the cluster, such as event messages, is shown as it comes.

![DimKube listing Pods from synthetic data, interface in Brazilian Portuguese](docs/images/dimkube-pods-pt-br.png)

![The same list with the interface in English](docs/images/dimkube-pods-en.png)

New here? Go to [Tutorials](#tutorials).

Both screenshots are the ones used in the tutorials. They show the app connected to two disposable clusters on one computer, with made-up workloads.

## Tutorials

Step-by-step guides with screenshots of the app. Start at the index in [English](docs/tutorial/en/README.md) or [Português](docs/tutorial/pt/README.md).

### By feature

| What you want to do                       | English                                                      | Português                                                      |
| ----------------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------- |
| Getting started and connecting            | [English](docs/tutorial/en/01-getting-started.md)            | [Português](docs/tutorial/pt/01-primeiros-passos.md)           |
| Browse, search and filter                 | [English](docs/tutorial/en/02-browse-and-filter.md)          | [Português](docs/tutorial/pt/02-navegar-e-filtrar.md)          |
| Details, relations, YAML, events and logs | [English](docs/tutorial/en/03-inspect.md)                    | [Português](docs/tutorial/pt/03-investigar.md)                 |
| Terminals and port-forward                | [English](docs/tutorial/en/04-terminals-and-port-forward.md) | [Português](docs/tutorial/pt/04-terminais-e-port-forward.md)   |
| Scale, restart and roll back              | [English](docs/tutorial/en/05-scale-restart-rollback.md)     | [Português](docs/tutorial/pt/05-escalar-reiniciar-reverter.md) |
| Create, edit YAML and patch               | [English](docs/tutorial/en/06-create-and-edit.md)            | [Português](docs/tutorial/pt/06-criar-e-editar.md)             |
| Delete and run a CronJob                  | [English](docs/tutorial/en/07-delete-and-jobs.md)            | [Português](docs/tutorial/pt/07-excluir-e-jobs.md)             |
| Secrets, CRDs and Helm                    | [English](docs/tutorial/en/08-secrets-crds-helm.md)          | [Português](docs/tutorial/pt/08-secrets-crds-helm.md)          |
| Health, kubectl console and diagnostics   | [English](docs/tutorial/en/09-health-console-diagnostics.md) | [Português](docs/tutorial/pt/09-saude-console-diagnostico.md)  |
| Protect important contexts                | [English](docs/tutorial/en/10-context-protection.md)         | [Português](docs/tutorial/pt/10-protecao-de-contextos.md)      |
| Shortcuts, split view and preferences     | [English](docs/tutorial/en/11-shortcuts-and-preferences.md)  | [Português](docs/tutorial/pt/11-atalhos-e-preferencias.md)     |

### By resource kind (all 44)

| Group                    | Kinds                                                                                       | Guide                                                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Workloads                | Pods, Deployments, StatefulSets, ReplicaSets, DaemonSets, Jobs, CronJobs, PodTemplates      | [English](docs/tutorial/en/recursos/01-workloads.md) · [Português](docs/tutorial/pt/recursos/01-workloads.md)          |
| Cluster                  | Nodes, Namespaces, Events, PriorityClasses, RuntimeClasses, Leases, CSRs                    | [English](docs/tutorial/en/recursos/02-cluster.md) · [Português](docs/tutorial/pt/recursos/02-cluster.md)              |
| Networking               | Services, EndpointSlices, Ingresses, NetworkPolicies, IngressClasses                        | [English](docs/tutorial/en/recursos/03-networking.md) · [Português](docs/tutorial/pt/recursos/03-rede.md)              |
| Configuration            | ConfigMaps, Secrets, ServiceAccounts, LimitRanges, ResourceQuotas                           | [English](docs/tutorial/en/recursos/04-configuration.md) · [Português](docs/tutorial/pt/recursos/04-configuracao.md)   |
| Storage                  | PVCs, PVs, StorageClasses, CSIDrivers, CSINodes, VolumeAttachments, VolumeAttributesClasses | [English](docs/tutorial/en/recursos/05-storage.md) · [Português](docs/tutorial/pt/recursos/05-armazenamento.md)        |
| Availability             | HPAs, PDBs                                                                                  | [English](docs/tutorial/en/recursos/06-availability.md) · [Português](docs/tutorial/pt/recursos/06-disponibilidade.md) |
| Access control (RBAC)    | Roles, ClusterRoles, RoleBindings, ClusterRoleBindings                                      | [English](docs/tutorial/en/recursos/07-rbac.md) · [Português](docs/tutorial/pt/recursos/07-rbac.md)                    |
| Extensions and admission | CRDs, ValidatingWebhooks, MutatingWebhooks, AdmissionPolicies, AdmissionPolicyBindings      | [English](docs/tutorial/en/recursos/08-extensions.md) · [Português](docs/tutorial/pt/recursos/08-extensoes.md)         |
| Helm                     | HelmReleases                                                                                | [English](docs/tutorial/en/recursos/09-helm.md) · [Português](docs/tutorial/pt/recursos/09-helm.md)                    |

## Compatibility

Windows 11 x64 is the only platform where the app was used by hand. The automated tests also pass on Ubuntu 24.04 and macOS in CI, but the app and the packages for Linux and macOS are not verified on a real machine. The app declares support for Kubernetes 1.34–1.37, backed by tests against simulated servers. On 5 November 2026 those versions were exercised only on disposable kind clusters (the backend on all four, the app on 1.34 and 1.37), and features added after that date were tested only against synthetic servers. Managed Kubernetes providers, real credential plugins, proxy, VPN and bastion setups are not verified.

The full matrix is in [docs/COMPATIBILIDADE.md](docs/COMPATIBILIDADE.md). Outside the declared range DimKube shows a warning and keeps working.

## Install

Download from the [Releases page](https://github.com/J0wSSilva/DimKube/releases). The files carry no signature, so check the file against the `SHA256SUMS` file of the release, and expect a warning from the system.

| System            | File                       | Notes                                                                                                                          |
| ----------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Windows 11 x64    | `_x64-setup.exe` or `.msi` | SmartScreen warns about an unknown publisher: **More info**, then **Run anyway**.                                              |
| Ubuntu 24.04 x64  | `_amd64.deb`               | Not verified on a real machine; install with `sudo apt install ./DimKube_0.1.1_amd64.deb`                                      |
| macOS 14+ (arm64) | `_aarch64.dmg`             | Not verified on a real machine; macOS blocks it, so after copying it to Applications run `xattr -cr /Applications/DimKube.app` |

Known on macOS (seen in the automated tests, not verified by hand): in the built-in terminal paste with Command+V, because Ctrl+V does nothing although the in-app help mentions it.

## Build from a clean checkout

You need (on Windows 11 x64, the only platform where this was run):

- Node.js 24.20 or newer within 24.x, and npm 11 (`engines` in `package.json`).
- [rustup](https://rustup.rs/). The Rust toolchain is pinned in `rust-toolchain.toml` (1.99.1, with `rustfmt` and `clippy`) and rustup installs it on first use.
- The Microsoft C++ Build Tools (the "Desktop development with C++" workload) and the Windows SDK, as listed in the [Tauri prerequisites](https://tauri.app/start/prerequisites/). The WebView2 runtime ships with Windows 11.
- Optional: Microsoft Edge (or `npx playwright install chromium`) for the end-to-end tests, and a `kubectl` on the `PATH` for the console.

```powershell
git clone https://github.com/J0wSSilva/DimKube.git
cd DimKube
npm ci
npm run check
npm run test:rust
npm run tauri build -- --no-bundle
```

- `npm ci` installs exactly what `package-lock.json` pins.
- `npm run check` runs the type checks, the Node tests and the web build.
- `npm run test:rust` compiles the Rust dependencies on the first run, which takes several minutes.
- `npm run tauri build -- --no-bundle` produces the release executable at `src-tauri/target/release/dimkube.exe`. No installer or package is built by that command; see [Local packages](#local-packages-unsigned) for the unsigned installers.

### Local packages (unsigned)

`npm run release:package` builds two Windows x64 installers: an NSIS setup (`.exe`, installs for your user only, no administrator rights) and an MSI. You find them in `src-tauri/target/release/bundle/`.

`npm run release:prepare -- --target windows-x64` copies them to `release/windows-x64/` with `SHA256SUMS`, a dependency inventory, `THIRD-PARTY-NOTICES.txt`, a manifest and the `LICENSE`. `npm run release:verify -- release/windows-x64` checks that folder again.

The packages are **not signed**. The `Release packages` workflow, run by hand, builds them for the three systems and publishes nothing. The app does not update itself: to update, run a newer installer over the old one, and your preferences stay. How to sign and verify packages is in [docs/ASSINATURA-E-ATUALIZACAO.md](docs/ASSINATURA-E-ATUALIZACAO.md). Linux and macOS packages are built by that workflow and are not verified on a real machine.

To run it while you work on the code, use `npm run tauri dev`. The app reads whatever kubeconfig you point it at, so use a disposable cluster for anything that changes data.

### Tests

```powershell
npm run typecheck
npm test
npm run test:coverage
npm run test:e2e
npm run test:rust
npm run lint:rust
npm run format:rust:check
npm run format:check
npm run test:ci-policy
```

Set `PLAYWRIGHT_CHANNEL=msedge` to run `test:e2e` in the installed Edge. The workflows in `.github/workflows` (`Checks` and `Security`) run on pushes to `main`, not on pull requests, so run these commands locally. Details are in [CONTRIBUTING.md](CONTRIBUTING.md).

## Documentation

The project documents below are written in Brazilian Portuguese.

- [Tutorials](#tutorials)
- [Compatibility matrix and limitations](docs/COMPATIBILIDADE.md)
- [Signing, verification and update procedure](docs/ASSINATURA-E-ATUALIZACAO.md)

## Make it yours

You are free to use, change and share DimKube under Apache-2.0. To publish your own version, change the app name and identifier in `src-tauri/tauri.conf.json`, replace the images in `src-tauri/icons/` and `src/assets/`, and update the repository links in the documents. The tests that check those links and images will tell you what is still pointing here.

## Contributing, security and conduct

- [CONTRIBUTING.md](CONTRIBUTING.md): how to propose and review changes.
- [SECURITY.md](SECURITY.md): how to report a vulnerability privately.
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md): what we expect from everyone.

## License

Apache-2.0. See [LICENSE](LICENSE).

## Mascot and trademarks

The DimKube mascot (a shih tzu with a headset and a bandana) is the application icon and appears in the interface; the original artwork is kept in [docs/images/dimkube-mascote.png](docs/images/dimkube-mascote.png). The image was generated with ChatGPT and is distributed with the project under Apache-2.0, to the extent there are rights in it to license. The artwork carries the word "KUBE" in its own lettering and contains no Kubernetes logo. The Kubernetes name and logo are trademarks of their owner; DimKube is an independent project, not affiliated with or endorsed by the Kubernetes project.

## Resumo em português

DimKube é um aplicativo desktop de código aberto para trabalhar com Kubernetes. Ele roda no seu computador, usa o seu kubeconfig e as suas permissões, sem servidor, conta ou telemetria automática. A versão 0.1.1 tem instaladores **sem assinatura** na [página de Releases](https://github.com/J0wSSilva/DimKube/releases); ainda **não há canal de atualização**.

A interface inteira, inclusive as mensagens de erro, existe em português do Brasil (padrão) e em inglês; a escolha fica nas Preferências.

Windows 11 x64 é a única plataforma em que o app foi usado à mão; no Ubuntu 24.04 e no macOS os testes automáticos passam no CI, mas o app e os pacotes para Linux e macOS estão não verificados em máquina real. O app declara suporte ao Kubernetes 1.34–1.37, testado com servidores simulados; em 05/11/2026 essas versões foram exercitadas apenas em clusters kind descartáveis. Provedores gerenciados, plugins de credencial reais, proxy, VPN e bastion estão não verificados. Veja a [matriz de compatibilidade](docs/COMPATIBILIDADE.md).

Para compilar, siga [Build from a clean checkout](#build-from-a-clean-checkout). Para contribuir ou adaptar o projeto, veja [CONTRIBUTING.md](CONTRIBUTING.md). Falhas de segurança devem ser avisadas em particular, como explica o [SECURITY.md](SECURITY.md).
