# Assinatura, verificação e atualização

Procedimento de assinatura. **Estado: nenhuma release
foi assinada.** Não existem certificado de assinatura de código, conta Apple, chave do updater nem endpoint de publicação;
este repositório não guarda nenhum deles e as ferramentas abaixo falham fechado sem eles. Isso é um **bloqueio de
distribuição**, não um defeito do código.

## O que existe hoje

| Peça                                     | Para quê                                                                                            | Estado                                                  |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `npm run release:package`                | Gera os pacotes com os avisos de terceiros dentro                                                   | Executado no Windows x64                                |
| `npm run release:prepare`                | Monta o diretório de release (pacotes, `SHA256SUMS`, manifesto, inventário, avisos)                 | Executado no Windows x64                                |
| `node scripts/release/sign.mjs sign`     | Assina cada pacote e o `SHA256SUMS` com a chave do cofre de CI                                      | Testado com chaves em memória; **nunca com chave real** |
| `npm run release:verify -- <dir>`        | Integridade sempre; autenticidade com a chave pública (`--pubkey-file` ou `DIMKUBE_UPDATER_PUBKEY`) | Executado                                               |
| `node scripts/release/update.mjs build`  | Gera `latest.json` (estável) ou `prerelease.json` a partir de uma release assinada                  | Testado                                                 |
| `node scripts/release/update.mjs verify` | Aplica a um pacote baixado as regras que um cliente aplicaria                                       | Testado                                                 |
| `node scripts/release/install-cycle.mjs` | Instala, atualiza e desinstala o NSIS numa pasta descartável                                        | Executado uma vez no Windows x64                        |
| `.github/release/sign.workflow.yml`      | Rascunho **inativo** do passo de assinatura no CI                                                   | Não executado                                           |

## Como uma pessoa confere um pacote (hoje)

1. Baixar o pacote e o `SHA256SUMS`. `sha256sum -c SHA256SUMS` (Git Bash/Linux) ou `Get-FileHash -Algorithm SHA256` (PowerShell)
   e comparar com a linha do arquivo. Isso prova que o arquivo é o listado, **não** quem o listou.
2. Quando existir release assinada: obter a chave pública por um canal independente do download (página do projeto, README) e
   rodar `node scripts/release/prepare.mjs verify <pasta> --pubkey-file <chave.pub>`. Passa só se a assinatura do `SHA256SUMS`,
   a de cada pacote, as somas e o manifesto concordam e a chave é a esperada.
3. Sem chave pública, o comando diz "somente integridade" e, se a release se declara assinada, **falha**.

## O que o mantenedor precisa fornecer (nada disso existe)

**Chave do updater (minisign).** Gerar uma vez, fora do repositório e fora de qualquer pasta sincronizada:
`npx tauri signer generate -w <caminho fora do repo>/dimkube.key`. A chave **privada** vai para o cofre de CI; a **pública** é
publicada (README, página do projeto) e entra como variável. Perder a privada impede assinar novas versões; trocar de chave
exige uma versão intermediária assinada pela antiga.

| Onde no GitHub                       | Nome                                 | Conteúdo                                    |
| ------------------------------------ | ------------------------------------ | ------------------------------------------- |
| Ambiente protegido `release-signing` | `TAURI_SIGNING_PRIVATE_KEY`          | chave privada (texto do arquivo `.key`)     |
| Ambiente protegido `release-signing` | `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | senha da chave                              |
| Variável do repositório (público)    | `DIMKUBE_UPDATER_PUBKEY`             | conteúdo do `.key.pub`                      |
| Variável do repositório (público)    | `DIMKUBE_UPDATE_BASE_URL`            | `https://…` onde ficam `v<versão>/<pacote>` |

O ambiente `release-signing` deve exigir aprovação manual. Para ativar o rascunho, mover `sign.workflow.yml` para
`.github/workflows/` é decisão do mantenedor; conferir antes os SHA das ações. O `release.yml`, que só gera os
pacotes e é acionado à mão, está ativo.

**Windows (Authenticode).** Certificado de assinatura de código (OV/EV) ou serviço de assinatura em nuvem do mantenedor. A
integração é por `bundle.windows.signCommand` (ou `certificateThumbprint`) **injetada no CI por `--config`**, nunca no
repositório; `tests/ci/release.test.mjs` recusa `signCommand`/`certificateThumbprint` em `src-tauri/`. Sem isso o SmartScreen
mostra "editor desconhecido". A assinatura do updater (acima) **não** substitui o Authenticode.

**macOS.** Conta Apple Developer, certificado "Developer ID Application" e credenciais de notarização (`APPLE_CERTIFICATE`,
`APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`/`APPLE_PASSWORD`/`APPLE_TEAM_ID` ou chave de API), todos no cofre.
Sem notarização o macOS recusa abrir o `.dmg` baixado. Nunca executado aqui (sem Mac).

**Linux.** O `.deb` não é assinado; a autenticidade vem do `SHA256SUMS` assinado. Repositório apt com chave própria está fora da 1.0.

**Endpoint.** Qualquer hospedagem https estática serve (páginas do próprio GitHub, objeto em bucket): `latest.json`,
`prerelease.json` e `v<versão>/<pacote>`. Nada é publicado por este repositório.

## Atualização na 1.0

- **Não há verificação automática no app.** Quem quer atualizar baixa o pacote novo, o confere (acima) e roda o
  instalador **por cima** da instalação: o NSIS por usuário atualiza a pasta e mantém dados e preferências. Isso foi
  medido (versão no registro, arquivo de preferências substituto intacto, desinstalação silenciosa sem apagar dados).
- O instalador não apaga os dados da aplicação por padrão; a caixa "apagar dados" do desinstalador interativo é opcional.
- **Canais.** Versão com sufixo (`1.0.0-rc.1`) é pré-release e só aparece em `prerelease.json`; `latest.json` nunca a oferece.
  Um cliente nunca recebe versão igual ou menor que a instalada.

## Limites conhecidos

- Pacotes **não reproduzíveis byte a byte**: o checksum identifica o arquivo publicado, não prova que ele se reconstrói igual.
- Só Windows x64 foi executado; Linux e macOS são configuração.
- O verificador minisign é nosso (Node, `crypto` nativo); foi conferido com o signer oficial do Tauri CLI usando uma chave
  descartável fora do repositório, e os testes cobrem adulteração de bytes, chave, comentário confiável e metadados.
- Nenhuma assinatura real, nenhum certificado e nenhum endpoint existem. Não há release pública assinada sem eles.
