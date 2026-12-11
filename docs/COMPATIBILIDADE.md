# DimKube — matriz de compatibilidade

Estado em 25/11/2026; execuções em clusters kind e na janela nativa do Windows em 05/11/2026, com o código daquela data.
`tests/compatibility.test.ts` lê este arquivo e falha se ele divergir do código, do `Cargo.toml` ou do `package.json`.
Nada aqui é resultado de CI: ainda não há run verde a citar.

## Em uma frase

**Windows 11 x64 é a única plataforma em que o código atual foi executado, e as quatro versões declaradas (1.34 a 1.37) foram
exercitadas só em clusters kind descartáveis.** A faixa publicada é a **faixa declarada** no código; ela é sustentada por testes
automatizados com servidores sintéticos e, desde 05/11/2026, por clusters kind: o backend nas quatro versões e o app nativo
(exec, port-forward, escrita de leitura) em 1.34 e 1.37. Linux, macOS, provedores gerenciados (EKS, GKE, AKS), plugins de
credencial reais, proxy corporativo, VPN e bastion estão **não verificados**.

Vocabulário: **Declarada** = a constante do código e os testes dela existem; "sem cluster real" ou "exercitada em kind (data)" diz o que mais foi visto.
**Executado (automação)** = rodou na máquina de validação por testes automatizados. **Verificado em kind (data)** = visto contra um cluster kind descartável na máquina de validação (não vale para provedores gerenciados). **Não executado** e **Não verificado**
= nenhuma execução registrada. **Não anunciado** = nem declarado nem testado; o app não promete nada.

## 1. Versões do Kubernetes

A faixa vive em `SUPPORTED_MINOR_MIN` e `SUPPORTED_MINOR_MAX` (`src-tauri/src/lib.rs`), chega à interface por
`get_app_config` (`supportedMin`, `supportedMax`) e também decide a marca "fora da faixa" do `kubectl`
(`src-tauri/src/kubectl.rs`). Fora da faixa o app **avisa e continua**: banner por contexto, diagnóstico `api-version`
(aviso, não falha) e aviso no console; nada é bloqueado, nem escrita.

| ID   | Versão | Faixa     | Testes que a sustentam                                                                                                                                                                                                                | Estado                                                    |
| ---- | ------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| K-33 | 1.33   | Fora      | `lib.rs::minor_range_is_inclusive_on_both_ends`, `diagnostics_transport.rs::plain_http_and_an_untested_version_are_warnings_not_failures`                                                                                             | Fora da faixa: aviso, sem bloqueio                        |
| K-34 | 1.34   | Declarada | `lib.rs::minor_range_is_inclusive_on_both_ends`, `transport_tests.rs::trusted_ca_and_tls_server_name_succeed_unknown_ca_and_wrong_name_fail_closed`, `real_cluster_transport.rs::real_cluster_versions_are_inside_the_declared_range` | Declarada, exercitada em kind (backend e app, 05/11/2026) |
| K-35 | 1.35   | Declarada | `lib.rs::cluster_version_carries_only_the_reported_strings_and_support_flag`, `real_cluster_transport.rs::real_cluster_versions_are_inside_the_declared_range`                                                                        | Declarada, exercitada em kind (backend, 05/11/2026)       |
| K-36 | 1.36   | Declarada | `lib.rs::minor_with_provider_suffix_is_parsed`, `lib.rs::version_json_with_provider_suffix_is_supported`, `real_cluster_transport.rs::real_cluster_versions_are_inside_the_declared_range`                                            | Declarada, exercitada em kind (backend, 05/11/2026)       |
| K-37 | 1.37   | Declarada | `lib.rs::minor_range_is_inclusive_on_both_ends`, `kubectl.rs::the_version_is_read_from_kubectls_own_shape_and_flagged_when_untested`, `real_cluster_transport.rs::real_cluster_versions_are_inside_the_declared_range`                | Declarada, exercitada em kind (backend e app, 05/11/2026) |
| K-38 | 1.38   | Fora      | `lib.rs::minor_range_is_inclusive_on_both_ends`                                                                                                                                                                                       | Fora da faixa: aviso, sem bloqueio                        |

O que "Declarada" prova por si só: a leitura de `/version` (inclusive minors com sufixo de provedor, como `36+`), os limites
inclusivos da faixa, a marca de suporte enviada à interface, o formato do `kubectl version` e que o transporte fala com
um servidor que responde como essas versões. A validação de 05/11/2026 acrescentou clusters kind das quatro
versões (1.34.11, 1.35.8, 1.36.4, 1.37.0): cinco testes Rust contra cluster real (`real_cluster_transport.rs`, `#[ignore]`, só rodam com
`DIMKUBE_REAL_KUBECONFIGS`) leram `/version`, listaram os 27 tipos do catálogo, abriram detalhe, relações e problemas, mediram a
ausência de metrics-server sem inventar zero e listaram CRDs dos dois escopos nas quatro versões; o app nativo foi usado em 1.34 e
1.37 (listas, detalhe, logs, exec com TTY, port-forward de Pod e de Service). Os minors 1.35 e 1.36 só passaram pelos testes do
backend. As sete classes de escopo do cluster (IngressClasses, PriorityClasses, RuntimeClasses, CSIDrivers, CSINodes, VolumeAttachments e VolumeAttributesClasses) entraram depois e só passaram por testes sintéticos e em loopback; num cluster que não serve alguma delas a listagem aparece como indisponível, não como vazia. O mesmo vale para os quatro tipos de escopo de namespace (Leases em `coordination.k8s.io/v1`, LimitRanges, ResourceQuotas e PodTemplates em `v1`), para os CSRs (`certificates.k8s.io/v1`) e para os quatro tipos de `admissionregistration.k8s.io/v1` (ValidatingWebhookConfigurations, MutatingWebhookConfigurations, ValidatingAdmissionPolicies e ValidatingAdmissionPolicyBindings; as políticas e os bindings são `v1` estáveis desde o Kubernetes 1.30, então o piso 1.34 os serve, e nenhuma versão beta é pedida). As releases do Helm (HelmReleases, só leitura) não são uma API do Kubernetes: são lidas dos Secrets `helm.sh/release.v1` do Helm 3 por metadados (`PartialObjectMetadata`), sem o conteúdo da release, e só passaram por testes sintéticos e em loopback; releases em ConfigMaps ou SQL e do Helm 2 não aparecem. O que continua **não** provado: provedores gerenciados, escrita contra cluster real fora de kind, clusters grandes.

## 2. Componentes que fixam a faixa

| ID    | Componente                      | Valor publicado    | Fonte no repositório                           |
| ----- | ------------------------------- | ------------------ | ---------------------------------------------- |
| CP-01 | `SUPPORTED_MINOR_MIN`           | 34                 | `src-tauri/src/lib.rs`                         |
| CP-02 | `SUPPORTED_MINOR_MAX`           | 37                 | `src-tauri/src/lib.rs`                         |
| CP-03 | Crate `k8s-openapi`             | 0.29.0             | `src-tauri/Cargo.toml`                         |
| CP-04 | Feature de API de `k8s-openapi` | v1_34              | `src-tauri/Cargo.toml`                         |
| CP-05 | Crate `kube`                    | 5.2.0              | `src-tauri/Cargo.toml`                         |
| CP-06 | Toolchain Rust                  | 1.99.1             | `rust-toolchain.toml`                          |
| CP-07 | Node (desenvolvimento)          | >=24.20.0 <25      | `package.json` (`engines.node`)                |
| CP-08 | Faixa do `kubectl` do console   | igual à do cluster | `src-tauri/src/kubectl.rs` (mesmas constantes) |

`v1_34` é o menor minor da faixa: os tipos do `k8s-openapi` que o app usa (`Pod` em logs e port-forward, carimbos de
tempo) existem em todas as versões declaradas. A listagem, o detalhe e as escritas usam objetos dinâmicos (`DynamicObject`,
descoberta de API), então não dependem de tipos gerados para 1.35 até 1.37. Isso é leitura do código, não prova contra
cluster (LM-02).

## 3. Sistema operacional e arquitetura

Plataformas alvo: Windows 11 x64; Ubuntu 24.04 x64; macOS 14+ arm64.

| ID    | Sistema e arquitetura                                                             | Estado                | O que foi executado                                                                                                                                                                                                                                                                           |
| ----- | --------------------------------------------------------------------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SO-01 | Windows 11 x64                                                                    | Executado (automação) | Windows 11 Pro 10.0.26300, Node 24.22.1, Rust 1.99.1: tipos, Node, Vitest, Rust, Clippy, rustfmt, E2E em Edge headless, build nativo, 6 partidas medidas do executável; em 05/11/2026 o executável release foi usado contra clusters kind                                                     |
| SO-02 | Ubuntu 24.04 x64                                                                  | Não executado         | Em 13/11/2026 o `.deb` do código atual foi gerado e instalado num Ubuntu 24.04.5 em **contêiner** (kernel do WSL2, Xvfb): a janela abre; não é máquina real nem runner, por isso segue "Não executado". O CI remoto compilou e testou versões antigas nos três sistemas; não foi reverificado |
| SO-03 | macOS 14+ arm64                                                                   | Não executado         | Idem SO-02. Os runners do CI eram `macos-15`; a arquitetura do runner nunca foi registrada                                                                                                                                                                                                    |
| SO-04 | Outros: Windows 10, Windows arm64, macOS Intel, Linux arm64, outras distribuições | Não anunciado         | Nada                                                                                                                                                                                                                                                                                          |

Notas. (1) "Executado" em SO-01 é automação mais o uso do executável release em 05/11/2026, só no Windows. (2) A versão do WebView2 usada no Windows não foi registrada; os E2E
rodam em Edge headless, não no WebView2 embutido. (3) Existe código específico por sistema (processos, terminal,
caminhos); em 26/11/2026 a Checks do GitHub passou em Windows, Ubuntu 24.04 e macOS 15 no commit `73f44d8` (testes automatizados e compilação, sem uso do app em máquina real). (4) Os instaladores do Windows x64 (NSIS e MSI) foram gerados na validação, sem assinatura;
o NSIS foi instalado, atualizado e desinstalado numa pasta descartável, e em 05/11/2026 o aplicativo instalado foi aberto antes e depois da atualização de 0.1.0 para 0.1.1 e as preferências se mantiveram; o MSI não foi instalado, nada é assinado e Linux e macOS não geraram pacote algum.

## 4. Provedores, autenticação e rede

Tudo abaixo está **Não verificado** em ambiente real. A coluna "Coberto de forma sintética" diz o que os testes
automatizados provam sem o ambiente real.

| ID    | Ambiente                                                                           | Estado                          | Coberto de forma sintética                                                                                                                                                                                                                                     |
| ----- | ---------------------------------------------------------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PV-01 | Cluster real ou descartável (kind, k3d, minikube, Rancher Desktop, Docker Desktop) | Verificado em kind (05/11/2026) | Servidores HTTP/TLS em loopback que imitam `/version`, descoberta, listagem, watch, logs, exec e port-forward; kind 1.34 a 1.37: `/version`, 27 tipos, detalhe, relações, problemas, CRDs e, no app, logs, exec e port-forward. kind não é provedor gerenciado |
| PV-02 | Amazon EKS                                                                         | Não verificado                  | Minor com sufixo de provedor (`36+`, `v1.36.2-eks-abc`)                                                                                                                                                                                                        |
| PV-03 | Google GKE                                                                         | Não verificado                  | Minor com sufixo de provedor; plugin de credencial só como script sintético                                                                                                                                                                                    |
| PV-04 | Azure AKS                                                                          | Não verificado                  | Minor com sufixo de provedor; plugin de credencial só como script sintético                                                                                                                                                                                    |
| PV-05 | OpenShift, OKD, Rancher/RKE e outras distribuições                                 | Não verificado                  | Nada específico                                                                                                                                                                                                                                                |
| PV-06 | Plugin de credencial real (`aws`, `gke-gcloud-auth-plugin`, `kubelogin`, OIDC)     | Não verificado                  | Plugin `exec` sintético: confiança, renovação explícita, expiração, 401 com uma renovação, token só no loopback                                                                                                                                                |
| PV-07 | Proxy HTTP/HTTPS corporativo, com ou sem autenticação                              | Não verificado                  | Túnel por proxy HTTP sintético, esquema de proxy não suportado, certificados e nome de servidor errados; em 05/11/2026 um proxy CONNECT local (não corporativo, sem autenticação) levou as consultas a um cluster kind (parcial)                               |
| PV-08 | VPN                                                                                | Não verificado                  | Diagnóstico por etapa (DNS, TCP, TLS, API) com falhas sintéticas; limite da VPN dito na tela                                                                                                                                                                   |
| PV-09 | Bastion e túnel SSH                                                                | Não verificado                  | Diagnóstico por etapa com falhas sintéticas; limite do túnel dito na tela                                                                                                                                                                                      |
| PV-10 | Certificado de cliente (mTLS) emitido por uma CA real                              | Verificado em kind (05/11/2026) | CA, certificado e chave sintéticos em `tests/fixtures/tls/`; o kind autentica por certificado de cliente emitido pela CA do kubeadm: as consultas, o exec e o port-forward da validação passaram por mTLS real, só em kind                                     |
| PV-11 | CRDs e operadores de terceiros reais                                               | Não verificado                  | CRDs sintéticos (listagem, instâncias, detalhe)                                                                                                                                                                                                                |
| PV-12 | Clusters grandes (milhares de objetos por tipo) e redes lentas reais               | Não verificado                  | 10 000 Pods sintéticos e um contexto lento simulado                                                                                                                                                                                                            |

## 5. Limitações

| ID    | Limitação                                                                                                                                                                                                                                                     |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LM-01 | A faixa 1.34 a 1.37 é declarada; foi exercitada só em clusters kind (backend nas quatro versões, app em 1.34 e 1.37), nunca em provedor gerenciado ou distribuição de terceiros.                                                                              |
| LM-02 | `k8s-openapi` está em `v1_34`; 1.35 até 1.37 não têm tipos gerados no build. Possíveis campos novos ou APIs removidas nesses minors não foram conferidos contra cluster.                                                                                      |
| LM-03 | O console aceita qualquer `kubectl` de 1.34 a 1.37 e não compara com a versão do cluster; a política de distorção do upstream (cliente a no máximo um minor do servidor, conforme a documentação do Kubernetes; não reverificada nesta sessão) não é avisada. |
| LM-04 | Fora da faixa, nada é bloqueado: nem leitura, nem escrita.                                                                                                                                                                                                    |
| LM-05 | Linux e macOS: código atual nunca executado em máquina real ou runner; o `.deb` foi gerado e instalado só em contêiner Ubuntu 24.04 (13/11/2026, sem assinatura); nenhum `.dmg` foi gerado (exige macOS).                                                     |
| LM-06 | Port-forward exige WebSocket (`v4.channel.k8s.io`), GA no Kubernetes 1.31; o app não tem alternativa por SPDY nem por `kubectl`.                                                                                                                              |
| LM-07 | Leitor de tela real e alto contraste do Windows não foram usados; janela de 960 × 600 com escala 150% só foi vista por emulação de métricas do WebView2.                                                                                                      |

## 6. Como esta matriz se mantém

- Mudar `SUPPORTED_MINOR_MIN`/`SUPPORTED_MINOR_MAX` obriga a mudar as linhas K-nn e CP-01/CP-02 no mesmo commit: o teste
  compara cada minor da faixa, confere que há exatamente uma linha "Fora" abaixo e uma acima, e que os testes citados
  existem e exercitam os quatro limites (min-1, min, max, max+1).
- Uma linha só passa a "Executado" ou "Verificado" com evidência que nomeie a máquina, a versão e o resultado; o teste
  recusa esses estados enquanto o vocabulário acima não for ampliado de propósito.
- Linux e macOS só saem de "Não executado" depois de uma execução real; o teste recusa "Executado" fora do Windows.
- O README não pode anunciar suporte além destas linhas.
