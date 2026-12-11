/**
 * The sentences the Rust backend sends as plain text, in Portuguese, the language they are written in. A sentence is matched whole, with its
 * `{name}` slots standing for the parts the backend fills in (see `backend-messages.ts`).
 * Generated from the production code once; `tests/backend-messages.test.ts` keeps it in step with the Rust source.
 */
export const backendPtBR = {
  "be.authentication.ambientePluginRecusado":
    "O ambiente do plugin tem uma variável que carrega código (LD_*, DYLD_* ou equivalente) ou um caminho de rede no PATH ou equivalente. Remova-a do kubeconfig e recarregue a fonte.",
  "be.authentication.argumentosAmbientePluginInvalidos":
    "Argumentos ou ambiente do plugin inválidos. Corrija o kubeconfig e recarregue a fonte.",
  "be.authentication.authProviderLegadoNao":
    "auth-provider legado não é suportado neste fluxo. Atualize o kubeconfig para um plugin exec do provedor e recarregue a fonte.",
  "be.authentication.execcredentialV1ExigeInteractivemode":
    "ExecCredential v1 exige interactiveMode no kubeconfig. Corrija o arquivo e recarregue a fonte.",
  "be.authentication.facaLoginFerramentaProvedor":
    "Faça login na ferramenta do provedor fora do DimKube e use Renovar autenticação para tentar novamente.",
  "be.authentication.informacoesClusterAusentesPlugin":
    "Informações do cluster ausentes para o plugin.",
  "be.authentication.naoFoiPossivelAguardar": "Não foi possível aguardar o plugin.",
  "be.authentication.naoFoiPossivelIniciar":
    "Não foi possível iniciar o plugin de autenticação. Confira o executável e suas dependências.",
  "be.authentication.naoFoiPossivelIsolar":
    "Não foi possível isolar o plugin de autenticação para encerrá-lo com segurança.",
  "be.authentication.naoFoiPossivelLer": "Não foi possível ler a resposta do plugin.",
  "be.authentication.naoFoiPossivelPreparar": "Não foi possível preparar o plugin.",
  "be.authentication.pluginAutenticacaoFalhou": "O plugin de autenticação falhou. {login}",
  "be.authentication.pluginAutenticacaoNaoEncontrado":
    "Plugin de autenticação não encontrado. Instale a ferramenta do provedor e confira o PATH do processo DimKube; se mudou o PATH, reabra o aplicativo.",
  "be.authentication.pluginDevolveuCredenciaisExpiradas":
    "O plugin devolveu credenciais expiradas. {login}",
  "be.authentication.pluginExigeTerminalInterativo":
    "O plugin exige um terminal interativo. Faça login fora do DimKube e configure um modo sem terminal antes de recarregar a fonte.",
  "be.authentication.pluginNaoDefineExecutavel":
    "O plugin não define um executável válido. Corrija o kubeconfig e recarregue a fonte.",
  "be.authentication.programaDefinidoKubeconfig": "programa definido no kubeconfig",
  "be.authentication.respostaPluginExcedeLimite": "A resposta do plugin excede o limite de 1 MiB.",
  "be.authentication.respostaPluginInvalidaVerifique":
    "Resposta do plugin inválida. Verifique a versão e a configuração da ferramenta do provedor.",
  "be.authentication.semPermissaoExecutarPlugin":
    "Sem permissão para executar o plugin de autenticação. Confira as permissões do executável.",
  "be.authentication.tempoLimitePluginExcedido": "Tempo limite do plugin excedido. {login}",
  "be.authentication.useExecutavelPluginNao":
    "Use um executável de plugin, não um arquivo .bat ou .cmd. Corrija o kubeconfig e recarregue a fonte.",
  "be.authentication.usuarioKubeconfigMisturaExec":
    "O usuário do kubeconfig mistura exec com outras credenciais. Configure um único método e recarregue a fonte.",
  "be.authentication.versaoPluginNaoSuportada":
    "Versão do plugin não suportada. Use ExecCredential v1 ou v1beta1.",
  "be.connections.arquivoContemNomesContexto": "O arquivo contém nomes de contexto duplicados.",
  "be.connections.conexaoNaoEncontradaRecarregue":
    "Conexão não encontrada. Recarregue as conexões.",
  "be.connections.confieOrigemKubeconfigAntes":
    "Confie na origem do kubeconfig antes de conectar; ela pode executar plugins locais.",
  "be.connections.configuracaoMudouConsulteNovamente":
    "A configuração mudou. Consulte novamente após confiar na origem.",
  "be.connections.fonteIndisponivelRecarregueKubeconfig":
    "Fonte indisponível. Recarregue o kubeconfig antes de confiar.",
  "be.connections.kubeconfigExcedeLimite10": "O kubeconfig excede o limite de 10 MiB.",
  "be.connections.kubeconfigPadraoKubeconfigKube":
    "Kubeconfig padrão (KUBECONFIG ou ~/.kube/config)",
  "be.connections.naoFoiPossivelAbrir": "Não foi possível abrir o arquivo selecionado.",
  "be.connections.naoFoiPossivelLer": "Não foi possível ler o arquivo selecionado.",
  "be.connections.selecioneConexaoValidaRecarregada": "Selecione uma conexão válida e recarregada.",
  "be.connections.selecioneConexoesValidasConfiadas":
    "Selecione conexões válidas e confiadas antes de renovar a autenticação.",
  "be.containerExec.aguardando": "aguardando: {reason}",
  "be.containerExec.aguardando2": "aguardando",
  "be.containerExec.aindaNaoTemEstado": "{kind} ainda não tem estado: aguarde o Pod iniciar.",
  "be.containerExec.comandoPassaBytes": "O comando passa de {maxCommand} bytes.",
  "be.containerExec.comandoSoValeOpcao": "Um comando só vale com a opção de comando direto.",
  "be.containerExec.comandoTemCaracteresControle":
    "O comando tem caracteres de controle ou de direção de texto.",
  "be.containerExec.comandoTemPalavrasDemais":
    "O comando tem palavras demais (no máximo {maxWords}, programa incluído).",
  "be.containerExec.containerInicializacao": "O container de inicialização",
  "be.containerExec.containerInicializacaoSoAceita":
    "Um container de inicialização só aceita terminal enquanto roda.",
  "be.containerExec.informeProgramaExecutarContainer":
    "Informe o programa a executar no container.",
  "be.containerExec.naoEstaExecucao": "{kind} não está em execução ({p1}).{p2}",
  "be.containerExec.oContainer": "O container",
  "be.containerExec.palavraComandoPassaBytes": "Uma palavra do comando passa de {maxWord} bytes.",
  "be.containerExec.podsWindowsNaoSao":
    "Pods Windows não são suportados pelo terminal em container.",
  "be.containerExec.programaDeveSerNome":
    "O programa deve ser um nome (como ls) ou um caminho absoluto no container (como /usr/bin/ls), sem espaços; os argumentos vão no outro campo.",
  "be.containerExec.semEstado": "sem estado",
  "be.containerExec.shellDesconhecidoEscolhaAutomatico":
    "Shell desconhecido: escolha automático, sh, bash, ash ou comando direto.",
  "be.containerExec.terminado": "terminado",
  "be.containerExec.terminado2": "terminado: {reason}",
  "be.containerExec.terminalContainerSoEsta":
    "O terminal em container só está disponível para Pods.",
  "be.cronjobJob.cronjobNaoTemJobtemplate": "O CronJob não tem um jobTemplate com spec.",
  "be.cronjobJob.estaOperacaoSoEsta": "Esta operação só está disponível para CronJobs.",
  "be.cronjobJob.jaExisteJobNome": "Já existe um Job com o nome gerado; tente novamente.",
  "be.cronjobJob.jobCriadoPartirCronjob":
    "Job {name} criado a partir do CronJob. Acompanhe o resultado.",
  "be.cronjobJob.naoFoiPossivelMontar": "Não foi possível montar o Job.",
  "be.cronjobJob.respostaServidorNaoCorresponde":
    "A resposta do servidor não corresponde ao Job pedido. Confira a lista de Jobs do namespace.",
  "be.customResources.apiDescobertaNaoOferece":
    "A API descoberta não oferece listagem e leitura para este recurso.",
  "be.customResources.crdAindaNaoFoi": "O CRD ainda não foi estabelecido pelo cluster.",
  "be.customResources.crdEstaSendoRemovido":
    "O CRD está sendo removido; as instâncias não podem ser listadas.",
  "be.customResources.crdNaoCorrespondeDestino":
    "O CRD não corresponde ao destino (grupo ou plural divergentes).",
  "be.customResources.crdNaoExisteNeste":
    "O CRD {name} não existe neste cluster: foi removido ou não está instalado.",
  "be.customResources.crdNaoServeNenhuma": "O CRD não serve nenhuma versão.",
  "be.customResources.descobertaApi": "a descoberta da API",
  "be.customResources.descobertaClusterDivergeCrd":
    "A descoberta do cluster diverge do CRD (plural ou escopo). Atualize a consulta.",
  "be.customResources.desconhecido": "Desconhecido",
  "be.customResources.destinoRecursoCustomizadoInvalido":
    "Destino de recurso customizado inválido.",
  "be.customResources.emRemocao": "; em remoção",
  "be.customResources.escopoCrdAusenteInvalido": "Escopo do CRD ausente ou inválido.",
  "be.customResources.kindCrdAusenteInvalido": "Kind do CRD ausente ou inválido.",
  "be.customResources.kindVersaoGeracaoLabels":
    "Kind: {p1}; versão: {p2}; geração: {generation}; labels: {p3}; proprietários: {p4}; finalizers: {p5}{p6}",
  "be.customResources.naoPronto": "Não pronto",
  "be.customResources.oCrd": "o CRD {name}",
  "be.customResources.pronto": "Pronto",
  "be.customResources.respostaCrdInvalida": "Resposta de CRD inválida.",
  "be.customResources.semPermissaoLer": "Sem permissão para ler {what} em {context}",
  "be.customResources.versaoRecursoNaoMais": "A versão do recurso não é mais servida por este CRD.",
  "be.deleteBatch.confirmacaoNaoConfereRecursos":
    "A confirmação não confere com os recursos do lote.",
  "be.deleteBatch.haLotesDemaisAndamento": "Há lotes demais em andamento nesta janela.",
  "be.deleteBatch.loteDesconhecidoEncerrado": "Lote desconhecido ou encerrado.",
  "be.deleteBatch.loteRepeteMesmoRecurso": "O lote repete o mesmo recurso.",
  "be.deleteBatch.loteSoPodeTer": "Um lote só pode ter recursos de um único contexto.",
  "be.deleteBatch.loteTem1Recursos": "Um lote tem de 1 a {maxItems} recursos.",
  "be.deleteBatch.nadaFoiExcluido": "{message} Nada foi excluído.",
  "be.deleteBatch.namespacesCrdsLevamTudo":
    "Namespaces e CRDs levam tudo o que depende deles e só podem ser excluídos um por vez.",
  "be.deleteBatch.naoEnviadoLoteFoi":
    "Não enviado: o lote foi interrompido antes deste item. Nada foi excluído.",
  "be.deploymentRollback.deploymentEstaPausadoRetome":
    "O Deployment está pausado: retome-o antes de reverter.",
  "be.deploymentRollback.estaJaRevisaoExecucao": "Esta já é a revisão em execução.",
  "be.deploymentRollback.estaRevisaoTemMesmo":
    "Esta revisão tem o mesmo template do Deployment atual.",
  "be.deploymentRollback.naoFoiPossivelMontar": "Não foi possível montar o objeto de reversão.",
  "be.deploymentRollback.reversaoPedidaRevisaoTemplate":
    "Reversão pedida para a revisão {revision}: o template do Pod foi restaurado. Acompanhe o rollout; réplicas, ConfigMaps, Secrets e dados não foram desfeitos.",
  "be.deploymentRollback.revisaoNaoExisteMais":
    "A revisão não existe mais (o cluster guarda só as mais recentes).",
  "be.deploymentRollback.revisaoNaoTemTemplate": "A revisão não tem um template de Pod.",
  "be.deploymentRollback.rollbackSoEstaDisponivel":
    "O rollback só está disponível para Deployments.",
  "be.diagnostics.selecioneConexaoValida": "Selecione uma conexão válida.",
  "be.kubectl.argumentoExcedeLimiteCaracteres":
    "Um argumento excede o limite de {maxArgLen} caracteres.",
  "be.kubectl.argumentosNaoPodemTer": "Os argumentos não podem ter caracteres de controle.",
  "be.kubectl.argumentosNaoPodemTer2":
    "Os argumentos não podem ter caracteres que alteram a direção do texto.",
  "be.kubectl.argumentosVaziosNaoSao": "Argumentos vazios não são aceitos.",
  "be.kubectl.arquivoInformadoNaoExecutavel": "O arquivo informado não é executável.",
  "be.kubectl.caminhoInformadoNaoArquivo": "O caminho informado não é um arquivo.",
  "be.kubectl.caminhoKubectlInvalido": "O caminho do kubectl é inválido.",
  "be.kubectl.clusterInfoNaoAceita":
    "“cluster-info” não aceita subcomandos nem palavras soltas neste console; escreva os valores das flags com “=” (--request-timeout=5s).",
  "be.kubectl.comandoExcedeLimiteArgumentos": "O comando excede o limite de {maxArgs} argumentos.",
  "be.kubectl.executavelPrecisaChamarScripts":
    "O executável precisa se chamar {binaryName}; scripts e outros programas não são aceitos.",
  "be.kubectl.flagNaoPermitidaContexto":
    "A flag {p1} não é permitida: o contexto, o kubeconfig, o servidor, a identidade e o namespace são fixados pelo DimKube.",
  "be.kubectl.informeCaminhoAbsolutoKubectl": "Informe o caminho absoluto do kubectl, sem “..”.",
  "be.kubectl.informeComandoKubectlExemplo": "Informe o comando kubectl (por exemplo: get pods).",
  "be.kubectl.informeNamespaceValidoLetras":
    "Informe um namespace válido (letras minúsculas, números e hífens).",
  "be.kubectl.kubeconfigConexao": "<kubeconfig da conexão>",
  "be.kubectl.kubectlNaoFoiEncontrado": "O kubectl não foi encontrado no caminho informado.",
  "be.kubectl.kubectlNaoRespondeuS": "O kubectl não respondeu em {p1} s e foi encerrado.",
  "be.kubectl.kubectlPrecisaEstarDisco":
    "O kubectl precisa estar em um disco local, não em um compartilhamento de rede.",
  "be.kubectl.kubectlTerminouErroInformar": "O kubectl terminou com erro ao informar a versão.",
  "be.kubectl.naoFoiEncontradoPath":
    "{binaryName} não foi encontrado no PATH. Instale o kubectl fora do DimKube e reabra o aplicativo, ou informe o caminho do executável.",
  "be.kubectl.naoFoiPossivelAguardar": "Não foi possível aguardar o kubectl.",
  "be.kubectl.naoFoiPossivelIniciar":
    "Não foi possível iniciar o kubectl. Confira o executável e suas dependências.",
  "be.kubectl.naoFoiPossivelLer": "Não foi possível ler a versão do kubectl.",
  "be.kubectl.primeiroArgumentoDeveSer":
    "O primeiro argumento deve ser o verbo do kubectl, antes de qualquer flag.",
  "be.kubectl.respostaVersaoExcedeLimite": "A resposta de versão excede o limite de 64 KiB.",
  "be.kubectl.respostaVersaoNaoKubectl":
    "A resposta de versão não é a de um kubectl. Confira o executável informado.",
  "be.kubectl.semPermissaoExecutarKubectl":
    "Sem permissão para executar o kubectl. Confira as permissões do arquivo.",
  "be.kubectl.soAceitaNesteConsole": "“{verb}” só aceita {p1} neste console, logo após o verbo.",
  "be.kubectl.verboNaoEstaLista":
    "O verbo “{p1}” não está na lista de leitura do console ({p2}). Verbos que alteram o cluster, abrem sessões ou executam plugins ficam recusados.",
  "be.kubectlRun.conexaoFoiRecarregadaDeixou":
    "A conexão foi recarregada ou deixou de ser confiável; a execução foi encerrada.",
  "be.kubectlRun.execucaoCancelada": "Execução cancelada.",
  "be.kubectlRun.execucaoFoiEncerradaPorque":
    "A execução foi encerrada porque o console deixou de acompanhá-la.",
  "be.kubectlRun.execucaoKubectlDesconhecidaEncerrada":
    "Execução do kubectl desconhecida ou encerrada.",
  "be.kubectlRun.jaExisteExecucaoAndamento":
    "Já existe uma execução em andamento para este destino (conexão e namespace). Cancele-a ou aguarde o término.",
  "be.kubectlRun.limiteExecucoesKubectlSimultaneas":
    "Limite de {limit} execuções do kubectl simultâneas atingido. Cancele uma execução para abrir outra.",
  "be.kubectlRun.naoFoiPossivelAguardar": "Não foi possível aguardar o término do kubectl.",
  "be.kubectlRun.naoFoiPossivelCriar":
    "Não foi possível criar o kubeconfig temporário da execução.",
  "be.kubectlRun.naoFoiPossivelIsolar":
    "Não foi possível isolar o processo do kubectl para encerrá-lo com segurança.",
  "be.kubectlRun.naoFoiPossivelPreparar": "Não foi possível preparar o kubeconfig da conexão.",
  "be.kubectlStore.arquivoSalvoConsoleEstava":
    "O arquivo salvo do console estava ilegível e foi ignorado.",
  "be.kubectlStore.favoritoAceitaMaximo8": "Um favorito aceita no máximo 8 parâmetros.",
  "be.kubectlStore.jaExisteFavoritoEsse": "Já existe um favorito com esse nome.",
  "be.kubectlStore.limiteFavoritosFoiAtingido":
    "O limite de {maxFavorites} favoritos foi atingido.",
  "be.kubectlStore.naoFoiPossivelSalvar":
    "Não foi possível salvar o histórico e os favoritos neste computador.",
  "be.kubectlStore.nomeFavoritoDeveTer":
    "O nome do favorito deve ter de 1 a {maxName} caracteres, sem controle.",
  "be.kubectlStore.parametroInvalidoUseLetras":
    "Parâmetro inválido: use ${nome} com letras minúsculas, números e _ (até 32), começando por letra.",
  "be.lib.acessoNegadoPeloCluster": "Acesso negado pelo cluster (HTTP 403).",
  "be.lib.arquivoKubeconfigNaoEncontrado": "Arquivo kubeconfig não encontrado.",
  "be.lib.arquivosKubeconfigTemKind":
    "Os arquivos do KUBECONFIG têm kind ou apiVersion incompatíveis.",
  "be.lib.clusterRetornouErroHttp": "O cluster retornou um erro (HTTP {code}).",
  "be.lib.contextoNaoEncontradoKubeconfig": "Contexto não encontrado no kubeconfig.",
  "be.lib.currentContextKubeconfigNao":
    "O current-context do kubeconfig não existe na lista de contextos.",
  "be.lib.falhaAutenticarCredenciaisKubeconfig":
    "Falha ao autenticar com as credenciais do kubeconfig.",
  "be.lib.falhaCarregarCertificadosTls":
    "Falha ao carregar certificados TLS do kubeconfig. Confira a CA, o certificado e a chave configurados.",
  "be.lib.falhaCarregarKubeconfig": "Falha ao carregar o kubeconfig.",
  "be.lib.falhaConsultarCluster": "Falha ao consultar o cluster.",
  "be.lib.falhaConsultarContexto": "Falha ao consultar o contexto.",
  "be.lib.falhaRedeConectarCluster":
    "Falha de rede ao conectar ao cluster. Confira endereço, DNS, VPN e proxy.",
  "be.lib.falhaTlsClusterConfira":
    "Falha de TLS com o cluster. Confira a CA, a validade do certificado e o nome do servidor no kubeconfig.",
  "be.lib.kubeconfigContemYamlInvalido": "O kubeconfig contém YAML inválido.",
  "be.lib.kubeconfigNaoDefineCurrent": "O kubeconfig não define um current-context.",
  "be.lib.namespaceInvalidoUseAte":
    "Namespace inválido. Use até 63 letras minúsculas, números ou hífens, começando e terminando com letra ou número.",
  "be.lib.naoFoiPossivelCarregar": "Não foi possível carregar a configuração do kubeconfig.",
  "be.lib.naoFoiPossivelImportar": "Não foi possível importar o kubeconfig.",
  "be.lib.naoFoiPossivelInterpretar": "Não foi possível interpretar a versão do cluster.",
  "be.lib.naoFoiPossivelLer": "Não foi possível ler o arquivo kubeconfig.",
  "be.lib.naoFoiPossivelLocalizar": "Não foi possível localizar o kubeconfig.",
  "be.lib.naoFoiPossivelRecarregar": "Não foi possível recarregar as fontes. Tente novamente.",
  "be.lib.protocoloProxyNaoSuportado":
    "Protocolo de proxy não suportado. Use um proxy HTTP ou HTTPS no kubeconfig.",
  "be.lib.recursoSolicitadoNaoFoi":
    "O recurso solicitado não foi encontrado na API do cluster (HTTP 404).",
  "be.lib.recursoSolicitadoNaoFoi2": "O recurso solicitado não foi encontrado na API do cluster.",
  "be.lib.respostaVersaoClusterEsta": "A resposta de versão do cluster está incompleta.",
  "be.lib.tempoEsgotadoConsultar": "Tempo esgotado ao consultar {context}",
  "be.lib.urlProxyInvalidaKubeconfig": "URL de proxy inválida no kubeconfig ou no ambiente.",
  "be.logs.clusterContinuaEncerrandoLeitura":
    "O cluster continua encerrando a leitura; reconexões esgotadas. Linhas podem faltar ou repetir ao reler.",
  "be.logs.clusterEncerrouLeituraFim":
    "O cluster encerrou a leitura (fim dos logs, reinício ou saída do container). Linhas podem faltar ou repetir ao reler.",
  "be.logs.clusterRecusouLeituraContainer":
    "O cluster recusou a leitura: o container ainda não iniciou ou não há instância anterior.",
  "be.logs.conexaoFoiSubstituidaAbra": "A conexão foi substituída; abra os logs de novo.",
  "be.logs.conexaoLogsEncerradaPelo":
    "Conexão de logs encerrada pelo cluster; reconectando. Linhas podem faltar ou repetir.",
  "be.logs.conteudoExportarGrandeDemais": "O conteúdo a exportar é grande demais.",
  "be.logs.escolha1OrigensLogs": "Escolha de 1 a {maxSources} origens de logs.",
  "be.logs.esteTipoNaoTem": "Este tipo não tem logs para ler.",
  "be.logs.leituraEncerrada": "Leitura encerrada.",
  "be.logs.leituraLogsDesconhecidaEncerrada": "Leitura de logs desconhecida ou encerrada.",
  "be.logs.leiturasTerminaramNormalmenteVeja":
    "{ended} de {p1} leituras terminaram normalmente; veja o estado de cada origem.",
  "be.logs.limiteLeiturasLogsSimultaneas":
    "Limite de {limit} leituras de logs simultâneas atingido. Pare uma leitura para abrir outra.",
  "be.logs.logsSoEstaoDisponiveis": "Logs só estão disponíveis para Pods.",
  "be.logs.origemLogsRepetida": "Origem de logs repetida.",
  "be.logs.origensLeituraSaoSo": "As origens de uma leitura são de uma só conexão.",
  "be.logs.periodoDeveTer1": "O período deve ter de 1 segundo a 7 dias.",
  "be.logs.podContainerNaoEncontrado": "Pod ou container não encontrado.",
  "be.logs.podContainerNaoEncontrado2": "Pod ou container não encontrado",
  "be.logs.seletorWorkloadEstaAusente":
    "O seletor do workload está ausente, vazio ou é inválido: nenhum Pod foi procurado.",
  "be.logs.semPermissaoLerEste": "Sem permissão para ler este Pod.",
  "be.logs.semPermissaoLerLogs": "Sem permissão para ler os logs deste Pod.",
  "be.logs.use1Linhas": "Use de 1 a {maxTail} linhas.",
  "be.loopback.enderecoNaoEstaDisponivel": "O endereço {p1} não está disponível nesta máquina.",
  "be.loopback.naoFoiPossivelAbrir": "Não foi possível abrir a porta {place}.",
  "be.loopback.naoFoiPossivelPreparar": "Não foi possível preparar a porta local.",
  "be.loopback.portaEstaUsoReservada":
    "A porta {place} está em uso ou reservada pelo sistema (no Windows, o Hyper-V e o WinNAT reservam faixas de portas). Escolha outra porta.",
  "be.loopback.portaJaEstaUso":
    "A porta {place} já está em uso por outro programa. Escolha outra porta ou deixe o DimKube escolher uma livre.",
  "be.loopback.semPermissaoAbrirPorta":
    "Sem permissão para abrir a porta {place}: portas abaixo de 1024 costumam exigir privilégios. Escolha uma porta maior.",
  "be.metrics.apiMetricasMetricsK8s":
    "A API de métricas (metrics.k8s.io) não existe neste cluster: instale ou habilite o metrics-server. Nenhum valor é mostrado.",
  "be.metrics.apiMetricasNaoRespondeu":
    "A API de métricas não respondeu (indisponível ou limitando requisições). Nenhum valor é mostrado.",
  "be.metrics.apiMetricasNaoRespondeu2":
    "A API de métricas não respondeu no prazo. Nenhum valor é mostrado.",
  "be.metrics.apiMetricasRespondeuOutro":
    "A API de métricas respondeu para outro objeto. Nenhum valor é mostrado.",
  "be.metrics.clusterAindaNaoColetou": "O cluster ainda não coletou métricas deste objeto.",
  "be.metrics.metricasSoEstaoDisponiveis": "Métricas só estão disponíveis para Pods e Nodes.",
  "be.metrics.respostaMetricasInvalida": "Resposta de métricas inválida.",
  "be.metrics.semPermissaoLerMetricas": "Sem permissão para ler as métricas deste objeto.",
  "be.portForward.acessoNegadoPeloCluster":
    "Acesso negado pelo cluster (HTTP 403): a identidade precisa da permissão `create` em `pods/portforward`.",
  "be.portForward.clusterNaoAceitouTunel":
    "O cluster não aceitou o túnel de port-forward por WebSocket. Ele exige Kubernetes 1.30 ou mais novo e um proxy/VPN que permita WebSocket até o servidor da API.",
  "be.portForward.clusterRecusouInterrompeuEncaminhamento":
    "O cluster recusou ou interrompeu o encaminhamento da porta {port}: {p1}",
  "be.portForward.clusterRespondeuHttp404":
    "O cluster respondeu HTTP 404 ao túnel: o Pod não existe mais ou o servidor não oferece port-forward por WebSocket.",
  "be.portForward.clusterRespondeuSemUid": "O cluster respondeu sem o UID do recurso.",
  "be.portForward.confirmeUidPodRecebera":
    "Confirme o UID do Pod que receberá o tráfego antes de reconectar.",
  "be.portForward.estePortForwardAinda":
    "Este port-forward ainda está ativo. Encerre-o antes de reconectar.",
  "be.portForward.estePortForwardNao":
    "Este port-forward não está ativo: reconecte-o em vez de testar.",
  "be.portForward.limiteConexoesSimultaneasNeste":
    "Limite de {maxConnections} conexões simultâneas neste port-forward: uma conexão foi recusada.",
  "be.portForward.limitePortForwardsSimultaneos":
    "Limite de {limit} port-forwards simultâneos atingido. Feche um para abrir outro.",
  "be.portForward.listaEndpointslicesFoiCortada":
    "A lista de EndpointSlices foi cortada no limite de uma página.",
  "be.portForward.naoFoiPossivelLer": "Não foi possível ler a porta local aberta.",
  "be.portForward.podEndpointFoiRecriado":
    "O Pod do endpoint foi recriado depois de listado. Tente novamente.",
  "be.portForward.podEstaSendoExcluido": "O Pod está sendo excluído. O port-forward foi encerrado.",
  "be.portForward.podFoiRecriadoNome":
    "O Pod foi recriado: o nome existe, mas é outro Pod (UID diferente). O port-forward foi encerrado em vez de redirecionar o tráfego. Abra o recurso e crie outro port-forward.",
  "be.portForward.podNaoExisteMais": "O Pod não existe mais. O port-forward foi encerrado.",
  "be.portForward.podPortForward": "o Pod do port-forward",
  "be.portForward.podReceberiaTrafegoMudou":
    "O Pod que receberia o tráfego mudou desde que você revisou (confirmado {p1}, agora {p2}). Verifique o destino de novo antes de reconectar.",
  "be.portForward.podsWindowsNaoAceitam": "Pods Windows não aceitam port-forward.",
  "be.portForward.portaJaUsadaOutro":
    "A porta {p1}:{p2} já é usada por outro port-forward do DimKube (para {p3}). Feche-o ou escolha outra porta.",
  "be.portForward.portaRemotaDeveEstar": "A porta remota deve estar entre 1 e 65535.",
  "be.portForward.portaServiceUsaPort":
    "A porta {port} do Service usa {p1}: o port-forward só encaminha TCP.",
  "be.portForward.portForwardDesconhecidoJa": "Port-forward desconhecido ou já encerrado.",
  "be.portForward.portForwardFoiEncerrado":
    "O port-forward foi encerrado porque a conexão mudou (recarregada, importada ou renovada).",
  "be.portForward.portForwardFoiEncerrado2": "O port-forward foi encerrado.",
  "be.portForward.portForwardMudouEnquanto":
    "O port-forward mudou enquanto você revisava (foi removido ou voltou a estar ativo). Atualize a lista e tente de novo.",
  "be.portForward.portForwardSoEsta": "O port-forward só está disponível para Pods e Services.",
  "be.portForward.respostaPodInvalida": "Resposta de Pod inválida.",
  "be.portForward.serviceExternalnameApontaNome":
    "Service ExternalName aponta para um nome DNS, não para Pods: não há o que encaminhar.",
  "be.portForward.serviceNaoDeclaraPorta":
    "O Service não declara a porta {port}. Portas declaradas: {p1}.",
  "be.portForward.serviceNaoDeclaraPortas": "O Service não declara portas.",
  "be.portForward.serviceNaoTemEndpoints":
    "O Service não tem endpoints prontos: nenhum Pod pronto o atende. Confira o seletor, a prontidão (readiness) dos Pods e as portas.",
  "be.portForward.tempoLimite": "Tempo limite",
  "be.portForward.tempoLimiteSAbrir": "Tempo limite de {p1} s ao abrir o túnel.",
  "be.portForward.tunelAtePodAbriu":
    "O túnel até o Pod {p1} abriu e a porta {port} não foi recusada.",
  "be.portForward.tunelFoiFechadoPelo": "O túnel foi fechado pelo cluster antes de ser confirmado.",
  "be.portForward.tunelNaoOfereceuPorta": "O túnel não ofereceu a porta pedida.",
  "be.preferences.acaoAtalhoInvalida": "Ação de atalho inválida.",
  "be.preferences.aliasDeveTerAte": "O alias deve ter até {maxAliasChars} caracteres.",
  "be.preferences.aliasNaoPodeTer":
    "O alias não pode ter caracteres de controle nem de direção de texto.",
  "be.preferences.arquivoPreferenciasEstavaIlegivel":
    "O arquivo de preferências estava ilegível (corrompido, incompleto ou fora do formato) e foi ignorado: valem os padrões, e as marcas de proteção dos contextos também deixam de valer (marque-os de novo em “Proteção de contextos”). Ao salvar a próxima mudança, uma cópia dele é guardada ao lado.",
  "be.preferences.arquivoPreferenciasFoiGravado":
    "O arquivo de preferências foi gravado por uma versão mais nova do DimKube (esquema {version}; esta entende até o {schemaVersion}): valem os padrões, e as marcas de proteção dos contextos também deixam de valer (marque-os de novo em “Proteção de contextos”). Ao salvar a próxima mudança, uma cópia dele é guardada ao lado.",
  "be.preferences.arquivoPreferenciasPassavaLimite":
    "O arquivo de preferências passava do limite de {p1} KiB e foi ignorado: valem os padrões, e as marcas de proteção dos contextos também deixam de valer (marque-os de novo em “Proteção de contextos”). Ao salvar a próxima mudança, uma cópia dele é guardada ao lado.",
  "be.preferences.colunaDesconhecidaNaoPode": "Coluna desconhecida ou que não pode ser ocultada.",
  "be.preferences.combinacaoTeclasInvalida": "Combinação de teclas inválida.",
  "be.preferences.corForaPaleta": "Cor fora da paleta.",
  "be.preferences.haAtalhosDemaisPersonalizados": "Há atalhos demais personalizados.",
  "be.preferences.haTabelasDemaisColunas": "Há tabelas demais com colunas personalizadas.",
  "be.preferences.identificacaoAmbienteInvalidaAlias":
    "Identificação de ambiente inválida para o alias.",
  "be.preferences.identificacaoConexaoInvalidaCor": "Identificação de conexão inválida para a cor.",
  "be.preferences.identificacaoConexaoInvalidaFavorito":
    "Identificação de conexão inválida para o favorito.",
  "be.preferences.identificacaoConexaoInvalidaProtecao":
    "Identificação de conexão inválida para a proteção.",
  "be.preferences.limiteConexoesProtegidas":
    "O limite de {maxProtected} conexões protegidas foi atingido. Remova alguma antes de proteger outra.",
  "be.preferences.modoProtecaoDesconhecido": "Modo de proteção desconhecido.",
  "be.preferences.idiomaDesconhecido": "Idioma desconhecido.",
  "be.preferences.limiteAliasesFoiAtingido":
    "O limite de {maxAliases} aliases foi atingido. Remova algum antes de criar outro.",
  "be.preferences.limiteConexoesCorFavorito":
    "O limite de {maxMarks} conexões com cor ou favorito foi atingido. Remova alguma antes de marcar outra.",
  "be.preferences.naoFoiPossivelSalvar":
    "Não foi possível salvar as preferências neste computador. A mudança vale até fechar o aplicativo.",
  "be.preferences.tabelaDesconhecidaEscolhaColunas":
    "Tabela desconhecida para a escolha de colunas.",
  "be.preferences.temaDesconhecido": "Tema desconhecido.",
  "be.problems.abrirPodsRelacoesLer":
    "Abrir os Pods em Relações e ler o painel de problemas de cada um.",
  "be.problems.abrirPodsRelacoesLer2": "Abrir os Pods em Relações e ler os logs dos que falharam.",
  "be.problems.aCarga": "a carga",
  "be.problems.algunsPodsDesejadosPodem":
    "Alguns Pods desejados podem estar pendentes, em início ou falhando.",
  "be.problems.campoImageContainerPode": "O campo image do container pode estar mal formado.",
  "be.problems.clusterRegistrouEventosAviso":
    "O cluster registrou eventos de aviso {reason} ({total} ocorrência(s)).",
  "be.problems.compararLimitDeclaradoUso":
    "Comparar o limit declarado com o uso atual na seção Métricas e com o histórico de reinícios.",
  "be.problems.condicaoDEsta": "A condição {kind} d{subject} está {status}.",
  "be.problems.condicaoPodEsta": "A condição {kind} do Pod está {status}.",
  "be.problems.conferirActivedeadlinesecondsYamlPods":
    "Conferir activeDeadlineSeconds no YAML e os Pods em Relações.",
  "be.problems.conferirCampoImageContainer":
    "Conferir o campo image do container no YAML e a mensagem do evento de pull.",
  "be.problems.conferirCampoImageContainer2": "Conferir o campo image do container no YAML.",
  "be.problems.conferirCondicoesNodeEventos":
    "Conferir as condições do node e os eventos dos Pods nele.",
  "be.problems.conferirCondicoesNodeRelacoes":
    "Conferir as condições do node em Relações e os eventos do Pod.",
  "be.problems.conferirCondicoesNodeRelacoes2": "Conferir as condições do node em Relações.",
  "be.problems.conferirImagepullsecretsYamlSecrets":
    "Conferir imagePullSecrets no YAML (os Secrets não são lidos aqui) e a mensagem do evento.",
  "be.problems.conferirTolerationsNodeselectorAffinity":
    "Conferir tolerations, nodeSelector, affinity e PVCs no YAML.",
  "be.problems.conferirUsoSecaoMetricas":
    "Conferir o uso na seção Métricas e os Pods agendados no node.",
  "be.problems.containerEfemero": "container efêmero {name}",
  "be.problems.containerPodeEstarReiniciando":
    "O container pode estar reiniciando repetidamente com espera crescente.",
  "be.problems.cotaLimitrangeServiceaccountAusente":
    "Cota, LimitRange, ServiceAccount ausente ou um webhook de admissão podem estar recusando a criação de Pods.",
  "be.problems.estaAguardando": "O {label} está aguardando: {reason}.",
  "be.problems.estaExecucaoMasNao": "O {label} está em execução, mas não está pronto.",
  "be.problems.eventCountSoma": "event.count (soma)",
  "be.problems.eventLasttimestampMaisRecente": "event.lastTimestamp (mais recente)",
  "be.problems.eventMessageMaisRecente": "event.message (mais recente)",
  "be.problems.eventosTipoWarningLigados": "eventos do tipo Warning ligados ao objeto",
  "be.problems.fasePodDesconhecidaCluster": "A fase do Pod é desconhecida para o cluster.",
  "be.problems.foiReiniciadoVezEs": "O {label} foi reiniciado {restarts} vez(es).",
  "be.problems.haPodSPronto": "Há {ready} Pod(s) pronto(s) de {desired} desejado(s) nos nodes.",
  "be.problems.haPodsRodandoNodes": "Há Pods rodando em nodes onde não deveriam.",
  "be.problems.haReplicaSPronta": "Há {ready} réplica(s) pronta(s) de {desired} desejada(s).",
  "be.problems.jobPodeTerLevado": "O Job pode ter levado mais que activeDeadlineSeconds.",
  "be.problems.kubeletNodePodeEstar":
    "O kubelet do node pode estar sem comunicação com o plano de controle.",
  "be.problems.kubeletPodeEstarParado":
    "O kubelet pode estar parado ou inacessível a partir do plano de controle.",
  "be.problems.lerLogsInstanciaAnterior":
    "Ler os logs da instância anterior (seção Logs) e conferir o código de saída do último encerramento.",
  "be.problems.lerLogsInstanciaAnterior2":
    "Ler os logs da instância anterior e o estado dos containers acima.",
  "be.problems.lerMensagemAgendadorNesta":
    "Ler a mensagem do agendador nesta evidência e comparar os requests com a capacidade dos nodes.",
  "be.problems.lerMensagemCondicaoEventos": "Ler a mensagem da condição e os eventos FailedCreate.",
  "be.problems.lerMensagemDestaEvidencia":
    "Ler a mensagem desta evidência e conferir os objetos citados em env, envFrom e volumes.",
  "be.problems.lerMensagemDestaEvidencia2": "Ler a mensagem desta evidência e os eventos do Pod.",
  "be.problems.lerMensagemEventoConferir": "Ler a mensagem do evento e conferir as probes no YAML.",
  "be.problems.lerMensagemEventoConferir2":
    "Ler a mensagem do evento e conferir os volumes do YAML e o estado do PVC.",
  "be.problems.lerMensagemEventoEla":
    "Ler a mensagem do evento; ela costuma listar quantos nodes foram recusados e por quê.",
  "be.problems.lerMensagemEventoEla2":
    "Ler a mensagem do evento; ela costuma citar a regra que recusou.",
  "be.problems.lerRazaoMensagemCondicao":
    "Ler a razão e a mensagem da condição e os eventos do node.",
  "be.problems.limiteMemoriaContainerPode":
    "O limite de memória do container pode ser menor que a necessidade do processo.",
  "be.problems.nenhumNodePodeTer":
    "Nenhum node pode ter recursos suficientes para os requests do Pod.",
  "be.problems.nodeEstaBloqueadoNovos": "O node está bloqueado para novos agendamentos (cordon).",
  "be.problems.nodePodeEstarRecurso":
    "O node pode estar com o recurso quase esgotado, o que leva à remoção de Pods.",
  "be.problems.nodePodeTerFicado":
    "O node pode ter ficado sem um recurso (memória, disco ou PIDs) e removido o Pod.",
  "be.problems.nodePodeTerRemovido": "O node pode ter removido o Pod por pressão de recursos.",
  "be.problems.nodeTemTaintEfeito": "O node tem o taint {key} com efeito {effect}.",
  "be.problems.nomeTagImagemPode": "O nome ou a tag da imagem pode não existir.",
  "be.problems.oNode": "o node",
  "be.problems.painelProblemasEstaDisponivel":
    "O painel de problemas está disponível para Pods, Nodes, Deployments, ReplicaSets, StatefulSets, DaemonSets e Jobs.",
  "be.problems.podEstaFaseFailed": "O Pod está na fase Failed.",
  "be.problems.podEstaFasePending":
    "O Pod está na fase Pending (ainda não iniciou todos os containers).",
  "be.problems.podEstaSendoEncerrado": "O Pod está sendo encerrado (deletionTimestamp definido).",
  "be.problems.podsDesteJobFalharam": "Pods deste Job falharam.",
  "be.problems.podsJobPodemTer":
    "Os Pods do Job podem ter falhado mais vezes que o backoffLimit permite.",
  "be.problems.podsNovaVersaoPodem":
    "Os Pods da nova versão podem não estar ficando prontos no prazo (imagem, configuração, probes ou recursos).",
  "be.problems.probeLivenessReadinessStartup":
    "Uma probe (liveness, readiness ou startup) pode estar falhando.",
  "be.problems.processoContainerPodeEstar":
    "O processo do container pode estar falhando ao iniciar ou logo depois (comando, variáveis, arquivos montados ou dependências).",
  "be.problems.procurarEventosUnhealthyConferir":
    "Procurar eventos Unhealthy e conferir a readinessProbe no YAML.",
  "be.problems.readinessProbeDeclaradaPode": "A readiness probe declarada pode estar falhando.",
  "be.problems.redeNodePodeNao":
    "A rede do node pode não ter sido configurada pelo plugin de rede.",
  "be.problems.referenciaContainerConfigmapSecret":
    "Uma referência do container (ConfigMap, Secret ou chave) pode não existir ou estar inacessível.",
  "be.problems.registryPodeExigirCredenciais":
    "O registry pode exigir credenciais que o Pod não referencia ou que o node não tem.",
  "be.problems.restricoesAgendamentoFaltaRecursos":
    "Restrições de agendamento ou falta de recursos podem impedir o Pod de ser colocado.",
  "be.problems.runtimePodeTerRecusado":
    "O runtime pode ter recusado o comando, o diretório de trabalho ou uma montagem do container.",
  "be.problems.specReplicasStatusReadyreplicas": "spec.replicas e status.readyReplicas",
  "be.problems.statusContainerstatusesInitcontainerstatusesEphemeralcontainerstatuses":
    "status.containerStatuses, initContainerStatuses e ephemeralContainerStatuses (aguardando, encerrado, reinícios, pronto)",
  "be.problems.statusDesirednumberscheduledNumberreadyNumbermisscheduled":
    "status.desiredNumberScheduled, numberReady e numberMisscheduled",
  "be.problems.taintsNodeselectorAffinityVolumes":
    "Taints, nodeSelector, affinity ou volumes podem impedir os nodes disponíveis.",
  "be.problems.terminouCodigoSaida": "O {label} terminou com código de saída {code}.",
  "be.problems.volumePvcConfigmapSecret":
    "Um volume, PVC, ConfigMap ou Secret referenciado pode não existir ou não estar disponível.",
  "be.pty.argumentosTerminalForaLimites": "Argumentos do terminal fora dos limites.",
  "be.pty.cadaEnvioTerminalTem": "Cada envio ao terminal tem no máximo {maxWrite} bytes.",
  "be.pty.diretorioInicialTerminalPrecisa":
    "O diretório inicial do terminal precisa ser um diretório absoluto existente.",
  "be.pty.limiteTerminaisSimultaneosAtingido":
    "Limite de {limit} terminais simultâneos atingido. Feche um terminal para abrir outro.",
  "be.pty.naoFoiPossivelAguardar": "Não foi possível aguardar o término do programa.",
  "be.pty.naoFoiPossivelEnviar": "Não foi possível enviar ao terminal.",
  "be.pty.naoFoiPossivelIniciar":
    "Não foi possível iniciar o terminal. Confira o programa e suas dependências.",
  "be.pty.naoFoiPossivelIsolar":
    "Não foi possível isolar o processo do terminal para encerrá-lo com segurança.",
  "be.pty.naoFoiPossivelRedimensionar": "Não foi possível redimensionar o terminal.",
  "be.pty.programaTerminalPrecisaCaminho":
    "O programa do terminal precisa de um caminho absoluto válido.",
  "be.pty.tamanhoTerminalDeveTer":
    "O tamanho do terminal deve ter de 1 a {maxRows} linhas e de 1 a {maxCols} colunas.",
  "be.pty.terminalDesconhecidoEncerrado": "Terminal desconhecido ou encerrado.",
  "be.pty.terminalFoiEncerrado": "O terminal foi encerrado.",
  "be.pty.terminalFoiEncerradoPorque":
    "O terminal foi encerrado porque a tela deixou de acompanhá-lo (por exemplo, foi recarregada).",
  "be.pty.terminalFoiEncerradoPorque2":
    "O terminal foi encerrado porque a conexão mudou (recarregada, importada ou renovada).",
  "be.pty.terminalJaFoiEncerrado": "O terminal já foi encerrado.",
  "be.pty.variaveisAmbienteTerminalInvalidas": "Variáveis de ambiente do terminal inválidas.",
  "be.queryControl.consultaCancelada": "Consulta cancelada.",
  "be.queryControl.identificadorConsultaInvalido": "Identificador de consulta inválido.",
  "be.relations.apiNaoEncontradaCluster": "API não encontrada no cluster.",
  "be.relations.dependentesNaoSaoProcurados":
    "Dependentes não são procurados para este tipo: o servidor não filtra por proprietário e varrer outros tipos seria amplo demais.",
  "be.relations.ownerreferencesAusenteInvalido": "ownerReferences ausente ou inválido.",
  "be.relations.referenciasNomeInvalidoForamIgnoradas":
    "Referências com nome inválido foram ignoradas.",
  "be.relations.scaletargetrefAusenteIncompleto": "scaleTargetRef ausente ou incompleto.",
  "be.relations.secretsNaoSaoConsultados": "Secrets não são consultados nem seguidos.",
  "be.relations.seletorAusenteVazioInvalido":
    "Seletor ausente, vazio ou inválido: nenhum ReplicaSet foi procurado.",
  "be.relations.seletorAusenteVazioInvalido2":
    "Seletor ausente, vazio ou inválido: nenhum Pod foi procurado.",
  "be.relations.seletorDeclaradoInvalidoUsa":
    "O seletor declarado é inválido ou usa termos não suportados; nenhum Pod foi procurado.",
  "be.relations.seletorVazioSelecionaTodos": "Seletor vazio: seleciona todos os Pods do namespace.",
  "be.relations.semPermissaoDescobrirApi": "Sem permissão para descobrir a API.",
  "be.relations.semPermissaoListarNeste": "Sem permissão para listar {p1} neste escopo.",
  "be.relations.serviceNaoDeclaraSeletor":
    "O Service não declara seletor: nenhum Pod é selecionado.",
  "be.resourceApply.aplicadoServidorGravouAlteracoes": "Aplicado: o servidor gravou as alterações.",
  "be.resourceApply.clusterRetornouErroHttp": "O cluster retornou um erro (HTTP {code}).{nothing}",
  "be.resourceApply.jaHaEscritaAndamento":
    "Já há uma escrita em andamento neste recurso. Aguarde o resultado.",
  "be.resourceApply.naoFoiPossivelConcluir": "Não foi possível concluir a operação.",
  "be.resourceApply.oPatch": "o patch",
  "be.resourceApply.outroGerenciadorControlaCampos":
    "Outro gerenciador controla campos que você alterou. Nada foi gravado.",
  "be.resourceApply.oYaml": "o YAML",
  "be.resourceApply.recursoMudouClusterDepois":
    "O recurso mudou no cluster depois de aberto. Recarregue e refaça a edição. Nada foi gravado.",
  "be.resourceApply.recursoNaoExisteMais": "O recurso não existe mais no cluster.{nothing}",
  "be.resourceApply.resultadoDesconhecidoConexaoFalhou":
    "O resultado é desconhecido: a conexão falhou ou o tempo acabou durante o envio. Recarregue o recurso para conferir o que foi gravado.",
  "be.resourceApply.reviseYamlAntesHa":
    "Revise o YAML antes: há erros ou não há alterações que sejam enviadas ao cluster.",
  "be.resourceApply.semPermissaoAlterarEste":
    "Sem permissão para alterar este recurso (HTTP 403).{nothing}",
  "be.resourceApply.servidorAceitouDryRun": "O servidor aceitou {p1} (dry-run). Nada foi gravado.",
  "be.resourceApply.servidorRecusouConteudoEnviado":
    "O servidor recusou o conteúdo enviado. Nada foi gravado.",
  "be.resourceApply.tomadaPropriedadeSoVale":
    "A tomada de propriedade só vale para a aplicação, não para o dry-run.",
  "be.resourceCreate.apiversionInvalido": "apiVersion inválido.",
  "be.resourceCreate.apiversionInvalidoUseGrupo":
    "apiVersion inválido: use grupo/versão ou só a versão.",
  "be.resourceCreate.apiversionObrigatorioPrecisaSer":
    "apiVersion é obrigatório e precisa ser texto.",
  "be.resourceCreate.campoSClusterControla":
    "{ignored} campo(s) que o cluster controla (status, managedFields e similares) não são enviados.",
  "be.resourceCreate.clusterNaoOfereceEste": "O cluster não oferece este tipo (apiVersion e kind).",
  "be.resourceCreate.criadoServidorGravouRecurso": "Criado: o servidor gravou o recurso.",
  "be.resourceCreate.escolhaNamespaceMenuInforme":
    "Escolha um namespace no menu ou informe metadata.namespace: este tipo pertence a um namespace.",
  "be.resourceCreate.esteTipoNaoPertence":
    "Este tipo não pertence a um namespace: remova metadata.namespace.",
  "be.resourceCreate.esteTipoNaoSuportado":
    "Este tipo não é suportado para criação aqui (tipos do catálogo e recursos customizados).",
  "be.resourceCreate.esteTipoPertenceNamespace":
    "Este tipo pertence a um namespace: escolha um no menu ou informe metadata.namespace.",
  "be.resourceCreate.generatenameNaoAceitoAlvo":
    "generateName não é aceito: o alvo da confirmação precisa do nome completo (metadata.name).",
  "be.resourceCreate.jaExisteRecursoEste":
    "Já existe um recurso com este tipo, nome e namespace. Nada foi sobrescrito.",
  "be.resourceCreate.kindInvalidoUseSo": "kind inválido: use só letras e números.",
  "be.resourceCreate.kindObrigatorioPrecisaSer": "kind é obrigatório e precisa ser texto.",
  "be.resourceCreate.metadataNameInvalidoEste": "metadata.name inválido para este tipo.",
  "be.resourceCreate.metadataNameObrigatorio": "metadata.name é obrigatório.",
  "be.resourceCreate.metadataNamespaceInvalido": "metadata.namespace inválido.",
  "be.resourceCreate.namespaceTipoNaoFoi":
    "O namespace ou o tipo não foi encontrado no cluster (HTTP 404).{nothing}",
  "be.resourceCreate.naoAceitoCriarServidor": "{label} não é aceito ao criar: o servidor o define.",
  "be.resourceCreate.naoFoiPossivelMontar": "Não foi possível montar o recurso.",
  "be.resourceCreate.naoFoiPossivelMontar2": "Não foi possível montar a requisição.",
  "be.resourceCreate.recursoCustomizadoCrdCluster":
    "É um recurso customizado: o CRD do cluster confirma o tipo, o escopo e o namespace na validação do servidor.",
  "be.resourceCreate.respostaServidorNaoCorresponde":
    "A resposta do servidor não corresponde ao recurso pedido. Confira o namespace e a lista do tipo.",
  "be.resourceCreate.resultadoDesconhecidoConexaoFalhou":
    "O resultado é desconhecido: a conexão falhou ou o tempo acabou durante o envio. O recurso pode ter sido criado: confira a lista do tipo no namespace antes de tentar de novo.",
  "be.resourceCreate.reviseYamlAntesHa": "Revise o YAML antes: há erros que impedem a criação.",
  "be.resourceCreate.semPermissaoCriarEste":
    "Sem permissão para criar este recurso (HTTP 403).{nothing}",
  "be.resourceCreate.servidorAceitouYamlDry":
    "O servidor aceitou o YAML (dry-run). Nada foi gravado.",
  "be.resourceCreate.servidorRecusouCriacaoConflito":
    "O servidor recusou a criação por conflito (HTTP 409).{nothing}",
  "be.resourceCreate.tipoDeclaradoNaoCorresponde":
    "O tipo declarado não corresponde ao CRD do cluster.",
  "be.resourceCreate.yamlPedeNamespaceMas":
    "O YAML pede o namespace {yaml}, mas o namespace aberto é {context}. Ajuste o YAML ou troque o namespace.",
  "be.resourceDelete.confirmacaoNaoConfereNome": "A confirmação não confere com o nome do recurso.",
  "be.resourceDelete.excluidoServidorConfirmouRemocao": "Excluído: o servidor confirmou a remoção.",
  "be.resourceDelete.exclusaoAceitaMasObjeto":
    "Exclusão aceita, mas o objeto ainda existe: finalizers ou encerramento gracioso em andamento. A exclusão só termina quando eles concluírem.",
  "be.resourceDelete.recursoFoiRecriadoDepois":
    "O recurso foi recriado depois de aberto (a precondição de UID falhou). Nada foi excluído.",
  "be.resourceDelete.recursoFoiRecriadoResposta":
    "O recurso foi recriado ou a resposta não corresponde ao destino. Abra o recurso novamente pela listagem. Nada foi excluído.",
  "be.resourceDetail.naoFoiPossivelGerar": "Não foi possível gerar o YAML do recurso.",
  "be.resourceDetail.recursoFoiRecriadoResposta":
    "O recurso foi recriado ou a resposta não corresponde ao destino desta aba. Abra o recurso novamente pela listagem.",
  "be.resourceDetail.referenciaRecursoInvalida": "Referência de recurso inválida.",
  "be.resourceEdit.alteracaoOesCamposCluster":
    "{ignored} alteração(ões) em campos que o cluster controla (status, managedFields e similares) não têm efeito.",
  "be.resourceEdit.documentoPrecisaSerObjeto":
    "O documento precisa ser um objeto Kubernetes (um mapa de campos).",
  "be.resourceEdit.esteObjetoImutavelServidor":
    "Este objeto é imutável: o servidor recusará alterações em data e em immutable.",
  "be.resourceEdit.haMaisDocumentoYaml": "Há mais de um documento YAML; envie um objeto por vez.",
  "be.resourceEdit.metadataResourceversionIdentificaVersao":
    "metadata.resourceVersion identifica a versão carregada e não pode ser alterado.",
  "be.resourceEdit.objetoGrandeDemaisEditar":
    "O objeto é grande demais para editar aqui (limite de 1 MiB).",
  "be.resourceEdit.podUsoAceitaPoucas":
    "Um Pod em uso aceita poucas alterações (imagens, tolerâncias e prazo); o servidor recusará os demais campos de spec.",
  "be.resourceEdit.tipoSecretNaoPode":
    "O tipo de um Secret não pode ser alterado depois de criado.",
  "be.resourceEdit.valoresBinarydataPrecisamEstar":
    "Os valores de binaryData precisam estar em base64.",
  "be.resourceEdit.valoresDataPrecisamEstar": "Os valores de data precisam estar em base64.",
  "be.resourceEdit.yamlContemCaractereControle":
    "O YAML contém um caractere de controle não permitido.",
  "be.resourceEdit.yamlContemCaractereReordena":
    "O YAML contém um caractere que reordena ou esconde texto.",
  "be.resourceEdit.yamlEstaVazio": "O YAML está vazio.",
  "be.resourceEdit.yamlInvalido": "YAML inválido.",
  "be.resourceEdit.yamlInvalido2": "YAML inválido: {first}",
  "be.resourcePatch.diretivasStrategicMergeChaves":
    "Diretivas de strategic merge (chaves com $) não são aceitas aqui: use o editor de YAML.",
  "be.resourcePatch.mergePatchListaEnviada":
    "Em merge patch, uma lista enviada substitui a lista inteira do servidor.",
  "be.resourcePatch.metadataControladoPeloCluster":
    "metadata.{key} é controlado pelo cluster e não pode ser alterado.",
  "be.resourcePatch.metadataIdentificaRecursoAberto":
    "metadata.{key} identifica o recurso aberto e não pode ser alterado.",
  "be.resourcePatch.metadataResourceversionPrecondicaoApp":
    "metadata.resourceVersion é a precondição que o app define (a versão carregada): não informe.",
  "be.resourcePatch.naoFoiPossivelRevisar": "Não foi possível revisar o patch.",
  "be.resourcePatch.numaListaServidorDecide":
    "Numa lista, o servidor decide se combina por chave ou substitui; confira no dry-run.",
  "be.resourcePatch.objetoGrandeDemaisAlterar":
    "O objeto é grande demais para alterar aqui (limite de 1 MiB).",
  "be.resourcePatch.recursosCustomizadosCrdsNao":
    "Recursos customizados e CRDs não aceitam strategic merge patch: use merge patch.",
  "be.resourcePatch.revisePatchAntesHa":
    "Revise o patch antes: há erros ou não há alterações que sejam enviadas ao cluster.",
  "be.resourcePatch.statusControladoPeloCluster":
    "status é controlado pelo cluster e não pode ser alterado por patch.",
  "be.resourcePatch.valoresPrecisamEstarBase64": "Os valores de {label} precisam estar em base64.",
  "be.resourceQuery.continuacaoInvalidaExpiradaAtualize":
    "Continuação inválida ou expirada. Atualize a consulta.",
  "be.resourceQuery.nomeExatoInvalido": "Nome exato inválido.",
  "be.resourceQuery.seletorLabelsInvalido": "Seletor de labels inválido.",
  "be.resources.1Padrao": "1 (padrão)",
  "be.resources.agenda": "Agenda",
  "be.resources.agendamentoBloqueadoCordon": "Agendamento: bloqueado (cordon)",
  "be.resources.agendamentoHabilitado": "Agendamento: habilitado",
  "be.resources.alvoReplicasAtualDesejado":
    "Alvo: {target}; réplicas: {p1} atual, {p2} desejado; limites: {p3}–{p4}; métricas declaradas: {metrics}",
  "be.resources.armazenada": "armazenada",
  "be.resources.ativa": "Ativa",
  "be.resources.attacherNoVolumeErro": "Attacher: {p1}; nó: {p2}; volume: {p3}; erro: {p4}",
  "be.resources.backendPadraoRecurso": "Backend padrão: recurso {group}/{kind}/{name}",
  "be.resources.backendPadraoServicePorta": "Backend padrão: Service {name} (porta {port})",
  "be.resources.capacidade": "Capacidade",
  "be.resources.capacidadeClasseAcessoRecuperacao":
    "Capacidade: {p1}; classe: {p2}; acesso: {p3}; recuperação: {p4}; claim: {p5}",
  "be.resources.conclusoes": "{succeeded}/{desired} conclusões",
  "be.resources.conclusoesMetaNaoInformada": "{succeeded} conclusões; meta não informada",
  "be.resources.concorrencia": "Concorrência",
  "be.resources.controladorParametros": "Controlador: {p1}; parâmetros: {p2}",
  "be.resources.declarado": "declarado",
  "be.resources.degradado": "Degradado",
  "be.resources.desconhecida": "Desconhecida",
  "be.resources.disponivel": "Disponível",
  "be.resources.enderecosReportados": "Endereços reportados: {p1}",
  "be.resources.estabelecido": "Estabelecido",
  "be.resources.fuso": "Fuso",
  "be.resources.grupoKindEscopoVersoes": "Grupo: {p1}; kind: {p2}; escopo: {p3}; versões: {shown}",
  "be.resources.habilitados": "Habilitados",
  "be.resources.inativa": "Inativa",
  "be.resources.informacoesPodCapacidadeFsgroup":
    "Informações do Pod: {p1}; capacidade: {p2}; fsGroupPolicy: {p3}; modos: {p4}",
  "be.resources.ingressEgressPadrao": "Ingress, Egress (padrão)",
  "be.resources.ingressPadrao": "Ingress (padrão)",
  "be.resources.jobsAtivos": "Jobs ativos: {p1}",
  "be.resources.minimoDisponivelMaximoIndisponivel":
    "Mínimo disponível: {p1}; máximo indisponível: {p2}; saudáveis: {p3} atual, {p4} desejado; pods esperados: {p5}",
  "be.resources.motivoObjetoOcorrenciasUltima":
    "Motivo: {p1}; objeto: {object}; ocorrências: {count}; última: {p2}",
  "be.resources.nao": "Não",
  "be.resources.naoDeclarada": "não declarada",
  "be.resources.naoDeclarado": "não declarado",
  "be.resources.naoDeclarados": "não declarados",
  "be.resources.naoEstabelecido": "Não estabelecido",
  "be.resources.naoInformada": "não informada",
  "be.resources.naoInformado": "não informado",
  "be.resources.naoInformado2": "Não informado",
  "be.resources.naoInformados": "não informados",
  "be.resources.naoPadrao": "Não (padrão)",
  "be.resources.naoServida": "não servida",
  "be.resources.naoVinculado": "não vinculado",
  "be.resources.nenhum": "Nenhum",
  "be.resources.nenhumaExplicito": "nenhuma (explícito)",
  "be.resources.nenhumDriver": "nenhum driver",
  "be.resources.obsoleta": "obsoleta",
  "be.resources.padraoGlobalPreempcao": "Padrão global: {p1}; preempção: {p2}",
  "be.resources.parametrosDeclarados": "Parâmetros declarados: {p1}",
  "be.resources.podsTodosNamespace": "Pods: todos no namespace",
  "be.resources.progredindo": "Progredindo",
  "be.resources.provisionadorRecuperacaoVinculoExpansao":
    "Provisionador: {p1}; recuperação: {p2}; vínculo: {p3}; expansão: {p4}",
  "be.resources.recursoInvalidoUsePods":
    "Recurso inválido: use pods, deployments, statefulsets, replicasets, daemonsets, jobs, cronjobs, nodes, endpointslices, ingresses, networkpolicies, configmaps, serviceaccounts, secrets, persistentvolumeclaims, persistentvolumes, storageclasses, horizontalpodautoscalers, poddisruptionbudgets, roles, clusterroles, rolebindings, clusterrolebindings, services, namespaces, events, customresourcedefinitions, ingressclasses, priorityclasses, runtimeclasses, csidrivers, csinodes, volumeattachments, volumeattributesclasses, leases, limitranges, resourcequotas, podtemplates, certificatesigningrequests, validatingwebhookconfigurations, mutatingwebhookconfigurations, validatingadmissionpolicies, validatingadmissionpolicybindings ou helmreleases.",
  "be.resources.referenciaSubjectsUsuariosGrupos":
    "Referência: {p1}; subjects: {p2}; usuários: {p3}; grupos: {p4}; ServiceAccounts: {p5}; outros: {p6}",
  "be.resources.regras": "Regras {label}: {p1}",
  "be.resources.regrasVerbosDistintosRecursos":
    "Regras: {p1}; verbos distintos: {p2}; recursos distintos: {p3}",
  "be.resources.replicas": "{available}/{desired} réplicas",
  "be.resources.seletorPods": "Seletor de pods: {p1}",
  "be.resources.semClaim": "sem claim",
  "be.resources.servida": "servida",
  "be.resources.sim": "Sim",
  "be.resources.duracaoTransicoesRenovada": "Duração: {p1}; transições: {p2}; renovada: {p3}",
  "be.resources.semTitular": "sem titular",
  "be.resources.tiposCamposDeclarados": "Tipos: {p1}; campos declarados: {p2}",
  "be.resources.usoEscopos": "Uso: {p1}; escopos: {p2}",
  "be.resources.signatarioUsuarioGruposUsosValidade":
    "Signatário: {p1}; usuário: {p2}; grupos: {p3}; usos: {p4}; validade pedida: {p5}",
  "be.resources.failurepolicySideeffectsTimeoutMatchpolicyRegrasOperacoes":
    "failurePolicy: {p1}; sideEffects: {p2}; timeout: {p3}; matchPolicy: {p4}; regras: {p5}; operações: {p6}",
  "be.resources.failurepolicySideeffectsTimeoutMatchpolicyReinvocationpolicyRegrasOperacoes":
    "failurePolicy: {p1}; sideEffects: {p2}; timeout: {p3}; matchPolicy: {p4}; reinvocationPolicy: {p5}; regras: {p6}; operações: {p7}",
  "be.resources.validacoesVariaveisParamkindRegras":
    "Validações: {p1}; variáveis: {p2}; paramKind: {p3}; regras: {p4}",
  "be.resources.politicaParamref": "Política: {p1}; paramRef: {p2}",
  "be.resources.nenhumMinusculo": "nenhum",
  "be.resources.initContainersVolumesRestartpolicy":
    "Containers de init: {p1}; volumes: {p2}; política de reinício: {p3}",
  "be.resources.solicitadoCapacidadeClasseAcesso":
    "Solicitado: {p1}; capacidade: {p2}; classe: {p3}; acesso: {p4}; volume: {p5}",
  "be.resources.suspensos": "Suspensos",
  "be.resources.terminando": "Terminando",
  "be.resources.tipoNaoInformado": "tipo não informado",
  "be.resources.todosHosts": "Todos os hosts",
  "be.resources.trueFalseNaoInformados":
    "{condition}: {yes} true, {no} false, {unknown} não informados",
  "be.resources.ultimoAgendamento": "Último agendamento",
  "be.resources.ultimoSucesso": "Último sucesso",
  "be.resources.urlsNaoRecursoDistintas":
    "; URLs não de recurso distintas: {p1}; agregação: {aggregation}",
  "be.sessionState.arquivoSessaoEstavaIlegivel":
    "O arquivo da sessão estava ilegível e foi ignorado: o aplicativo abre vazio. Ao salvar a próxima mudança, uma cópia dele é guardada ao lado.",
  "be.sessionState.arquivoSessaoFoiGravado":
    "O arquivo da sessão foi gravado por uma versão mais nova do DimKube (esquema {version}; esta entende até o {schemaVersion}): o aplicativo abre vazio. Ao salvar a próxima mudança, uma cópia dele é guardada ao lado.",
  "be.sessionState.arquivoSessaoPassavaLimite":
    "O arquivo da sessão passava do limite de {p1} KiB e foi ignorado: o aplicativo abre vazio. Ao salvar a próxima mudança, uma cópia dele é guardada ao lado.",
  "be.sessionState.naoFoiPossivelGuardar":
    "Não foi possível guardar a sessão neste computador. As abas voltam ao padrão na próxima abertura.",
  "be.sessionState.naoFoiPossivelGuardar2": "Não foi possível guardar a sessão neste computador.",
  "be.sessionState.sessaoGuardarTemDados": "A sessão a guardar tem dados inválidos.",
  "be.shared.autenticacaoRecusadaPeloCluster":
    "Autenticação recusada pelo cluster (HTTP 401). Confira suas credenciais ou o login do provedor e use Renovar autenticação.",
  "be.shared.containerNaoExisteNeste": "O container não existe neste Pod.",
  "be.shared.declarada": "declarada",
  "be.shared.desconhecida": "desconhecida",
  "be.shared.destinoConexaoInvalido": "O destino da conexão é inválido.",
  "be.shared.identificaRecursoAbertoNao":
    "{label} identifica o recurso aberto e não pode ser alterado.",
  "be.shared.metadataPrecisaSerMapa": "metadata precisa ser um mapa de campos.",
  "be.shared.nadaFoiGravado": "{message} Nada foi gravado.",
  "be.shared.nadaFoiGravado2": "Nada foi gravado.",
  "be.shared.naoFoiPossivelAbrir": "Não foi possível abrir o seletor de arquivo.",
  "be.shared.naoFoiPossivelGravar": "Não foi possível gravar o arquivo.",
  "be.shared.naoFoiPossivelRevisar": "Não foi possível revisar o YAML.",
  "be.shared.nomeContainerInvalido": "Nome de container inválido.",
  "be.shared.paginacaoExpirouServidorHttp":
    "A paginação expirou no servidor (HTTP 410). Atualize a consulta para reiniciar.",
  "be.shared.podEstaSendoExcluido": "O Pod está sendo excluído.",
  "be.shared.podNaoEstaExecucao": "O Pod não está em execução (fase {p1}).",
  "be.shared.podNaoExisteMais": "O Pod não existe mais.",
  "be.shared.precisaSerMapaTexto": "{label} precisa ser um mapa de texto.",
  "be.shared.recursoFoiRecriadoResposta":
    "O recurso foi recriado ou a resposta não corresponde ao destino. Abra o recurso novamente pela listagem. Nada foi gravado.",
  "be.shared.respostaDetalheInvalida": "Resposta de detalhe inválida.",
  "be.shared.respostaInesperadaClusterLista":
    "Resposta inesperada do cluster: lista de itens ausente.",
  "be.shared.respostaServidorNaoCorresponde":
    "A resposta do servidor não corresponde ao recurso alvo. Recarregue o recurso para conferir.",
  "be.shared.selecioneArquivoLocal": "Selecione um arquivo local.",
  "be.shared.semPermissaoListar": "Sem permissão para listar {p1} em {p2}",
  "be.shared.servidorRejeitouFiltrosConsulta":
    "O servidor rejeitou os filtros da consulta (HTTP 400/422). Confira o nome e o seletor de labels.",
  "be.shared.stringdataConvertidoDataPelo":
    "stringData é convertido em data pelo servidor e nunca volta na leitura.",
  "be.shared.tempoLimiteSExcedido": "Tempo limite de {p1} s excedido.",
  "be.shared.valoresPrecisamSerTexto": "Os valores de {label} precisam ser texto.",
  "be.shared.yamlCarregadoNaoPode": "O YAML carregado não pôde ser lido. Abra o recurso novamente.",
  "be.terminal.esseShellNaoEsta": "Esse shell não está disponível nesta máquina.",
  "be.terminal.promptComando": "Prompt de Comando",
  "be.terminalTargets.atalhoTerminalControladorSo":
    "O atalho de terminal por controlador só vale para Deployments, StatefulSets, DaemonSets, ReplicaSets e Jobs.",
  "be.terminalTargets.listaPodsPassouLimite":
    "A lista de Pods passou do limite e foi cortada, e nenhum Pod pronto apareceu nela. Nada foi aberto.",
  "be.terminalTargets.nenhumPodProntoControlado":
    "Nenhum Pod pronto é controlado por este recurso. Nada foi aberto.",
  "be.terminalTargets.nomeNamespaceInvalido": "Nome de namespace inválido.",
  "be.terminalTargets.seletorRecursoEstaAusente":
    "O seletor do recurso está ausente, vazio ou inválido: nenhum Pod foi procurado.",
  "be.watch.atualizacaoDesconhecidaEncerrada": "Atualização desconhecida ou encerrada.",
  "be.watch.atualizacaoEncerradaNenhumaAba":
    "Atualização encerrada: nenhuma aba consome esta lista.",
  "be.watch.conexaoAtualizacaoInterrompidaReconectando":
    "Conexão de atualização interrompida; reconectando.",
  "be.watch.conexaoFoiSubstituidaReabra":
    "A conexão foi substituída; reabra a visão para atualizar de novo.",
  "be.watch.conexaoInvalida": "Conexão inválida.",
  "be.watch.consumidorAtualizacaoInvalido": "Consumidor de atualização inválido.",
  "be.watch.destinoAtualizacaoInvalido": "Destino de atualização inválido.",
  "be.watch.falhaAtualizarNovaTentativa": "Falha ao atualizar; nova tentativa em andamento.",
  "be.watch.limiteAtualizacoesContinuasConexao":
    "Limite de {p1} atualizações contínuas por conexão atingido. Feche abas ou desligue a atualização contínua.",
  "be.watch.limiteAtualizacoesContinuasSimultaneas":
    "Limite de {p1} atualizações contínuas simultâneas atingido. Feche abas ou desligue a atualização contínua.",
  "be.watch.listaNaoInformouResourceversion": "A lista não informou resourceVersion.",
  "be.watch.listaParcialAtualizacaoContinua":
    "Lista parcial: a atualização contínua exige a lista completa. Refine os filtros ou use Atualizar.",
  "be.watch.paginacaoExpirouServidorHttp": "A paginação expirou no servidor (HTTP 410).",
  "be.watch.respostaInesperadaCluster": "Resposta inesperada do cluster.",
  "be.watch.semPermissaoObservar": "Sem permissão para observar {p1} em {p2}",
  "be.watch.versaoListaMudouDurante": "A versão da lista mudou durante a paginação; recarregando.",
  "be.watch.versaoObservadaExpirouServidor":
    "A versão observada expirou no servidor (HTTP 410); a lista será recarregada.",
  "be.workloadOps.aguardandoControladorObservarMudanca":
    "Aguardando o controlador observar a mudança.",
  "be.workloadOps.atualizandoReplicasNovaRevisao": "Atualizando as réplicas para a nova revisão.",
  "be.workloadOps.concluidaSAtivaS":
    "{updated} de {desired} concluída(s), {ready} ativa(s), {available} falha(s).",
  "be.workloadOps.concluido": "Concluído.",
  "be.workloadOps.concluidoExecucaoOesSucesso":
    "Concluído: {updated} de {desired} execução(ões) com sucesso.",
  "be.workloadOps.deDisponiveis": "{available} de {desired} disponíveis.",
  "be.workloadOps.deploymentEstaPausadoReiniciar":
    "O Deployment está pausado: reiniciar não teria efeito até ele ser retomado. Nada foi gravado.",
  "be.workloadOps.escalaPedidaReplicaS":
    "Escala pedida: de {current} para {replicas} réplica(s). O controlador ainda precisa atuar: acompanhe o rollout.",
  "be.workloadOps.estaOperacaoNaoEsta":
    "Esta operação não está disponível para este tipo de recurso.",
  "be.workloadOps.estrategiaOndeleteSoAtualiza":
    "A estratégia OnDelete só atualiza ao excluir Pods: não há rollout a acompanhar.",
  "be.workloadOps.falha": "Falha: {p1}",
  "be.workloadOps.falhou": "Falhou: {p1}",
  "be.workloadOps.hpaControlaReplicasDeste":
    "Um HPA controla as réplicas deste recurso e pode desfazer a mudança. Confirme para escalar mesmo assim. Nada foi gravado.",
  "be.workloadOps.jobEstaSuspenso": "O Job está suspenso.",
  "be.workloadOps.jobNaoTerminou": "o Job não terminou",
  "be.workloadOps.minMax": "mín. {p1} · máx. {p2}",
  "be.workloadOps.naoFoiPossivelListar":
    "Não foi possível listar HPAs: não é possível saber se um HPA controla as réplicas.",
  "be.workloadOps.naoFoiPossivelVerificar":
    "Não foi possível verificar se um HPA controla as réplicas. Confirme para escalar mesmo assim. Nada foi gravado.",
  "be.workloadOps.nosAtualizados": "{updated} de {desired} nós atualizados.",
  "be.workloadOps.numeroReplicasMudouCluster":
    "O número de réplicas mudou no cluster (agora {current}, você viu {from}). Recarregue e refaça a operação. Nada foi gravado.",
  "be.workloadOps.numeroReplicasPrecisaEstar":
    "O número de réplicas precisa estar entre 0 e 10000.",
  "be.workloadOps.recursoJaEstaConfigurado":
    "O recurso já está configurado com {replicas} réplica(s).",
  "be.workloadOps.reinicioPedidoControladorCriara":
    "Reinício pedido: o controlador criará novos Pods. Acompanhe o rollout.",
  "be.workloadOps.replicaSAntigaS": "{p1} réplica(s) antiga(s) aguardando encerramento.",
  "be.workloadOps.replicasAtualizadas": "{updated} de {desired} réplicas atualizadas.",
  "be.workloadOps.replicasDisponiveis": "{available} de {updated} réplicas disponíveis.",
  "be.workloadOps.replicasProntas": "{ready} de {desired} réplicas prontas.",
  "be.workloadOps.rolloutConcluido": "Rollout concluído.",
  "be.workloadOps.rolloutEstaPausado": "O rollout está pausado.",
  "be.workloadOps.semPermissaoListarHpas":
    "Sem permissão para listar HPAs: não é possível saber se um HPA controla as réplicas.",
  "be.workspace.algumaPreferenciaNaoSegue":
    "Alguma preferência não segue as regras do workspace e não foi exportada. Nada foi gravado.",
  "be.workspace.aliasIdentificacaoForaForma": "alias com identificação fora da forma",
  "be.workspace.aliasTextoForaRegras": "alias com texto fora das regras",
  "be.workspace.arquivoContemMaterialChave":
    "O arquivo contém material de chave ou certificado (bloco PEM). Nada foi importado.",
  "be.workspace.arquivoNaoJsonLegivel":
    "O arquivo não é um JSON legível (corrompido, incompleto, binário ou fora do formato). Nada foi importado.",
  "be.workspace.arquivoNaoWorkspaceDimkube":
    'O arquivo não é um workspace do DimKube: faltam o formato "{format}" e a versão (a partir de 1). Nada foi importado.',
  "be.workspace.arquivoPassaLimiteKib":
    "O arquivo passa do limite de {p1} KiB e não foi lido. Nada foi importado.",
  "be.workspace.arquivoTemCampoEsquema":
    "O arquivo tem um campo que o esquema {workspaceVersion} não conhece ({path}). Nada foi importado.",
  "be.workspace.arquivoTemCampoProibido":
    "O arquivo tem um campo proibido ({path}): workspaces não carregam tokens, certificados, Secrets, comandos, logs nem histórico de terminal. Nada foi importado.",
  "be.workspace.atalhoForaRegras": "atalho fora das regras",
  "be.workspace.campoEstaFormatoInvalido":
    "O campo {field} está em um formato inválido. Nada foi importado.",
  "be.workspace.conexaoSemCorNem": "conexão sem cor nem favorito",
  "be.workspace.corFavoritoForaRegras": "cor ou favorito fora das regras",
  "be.workspace.entradasAlemLimiteSecao": "entradas além do limite da seção",
  "be.workspace.escolhaMenosParteExportar": "Escolha ao menos uma parte para exportar.",
  "be.workspace.estaPreVisualizacaoNao":
    "Esta pré-visualização não está mais valendo. Abra a importação de novo.",
  "be.workspace.idiomaDesconhecido": "idioma desconhecido",
  "be.workspace.naoFoiPossivelGerar": "Não foi possível gerar o workspace.",
  "be.workspace.naoFoiPossivelLer": "Não foi possível ler o arquivo.",
  "be.workspace.naoHaNadaAlterar": "Não há nada a alterar: o workspace já está aplicado.",
  "be.workspace.nomeCampoInvalido": "nome de campo inválido",
  "be.workspace.nomeWorkspaceDeveTer":
    "O nome do workspace deve ter até {maxTitleChars} caracteres, sem controle nem direção de texto.",
  "be.workspace.preferenciasMudaramDesdePre":
    "As preferências mudaram desde a pré-visualização. Abra a importação de novo para conferir.",
  "be.workspace.tabelaColunasForaRegras": "tabela com colunas fora das regras",
  "be.workspace.temaDesconhecido": "tema desconhecido",
  "be.workspace.workspaceDimkube": "Workspace do DimKube",
  "be.workspace.workspaceFoiGravadoVersao":
    "O workspace foi gravado por uma versão mais nova do DimKube (esquema {version}; esta entende até o {workspaceVersion}). Nada foi importado.",
  "be.workspace.workspaceNaoTrazNenhuma":
    "O workspace não traz nenhuma parte para importar (aparência, colunas, atalhos, aliases ou cores e favoritos). Nada foi importado.",
  "be.workspace.workspacePassariaLimiteKib":
    "O workspace passaria do limite de {p1} KiB. Desmarque alguma parte.",
  "be.helm.somenteLeitura":
    "Releases do Helm são só de leitura aqui: alterar ou excluir o registro de uma release corrompe a release. Nada foi alterado.",
  "be.helm.revisoesGuardadas": "Revisões guardadas: {p1}",
  "be.watch.semAtualizacaoContinuaReleases":
    "Releases do Helm não têm atualização contínua: use Atualizar.",
  "be.protection.contextoEstaModoSomente":
    "O contexto {name} está em modo somente leitura. Nada foi enviado ao cluster.",
  "be.protection.contextoEstaProtegidoDesbloqueie":
    "O contexto {name} está protegido. Desbloqueie-o por um prazo para alterar o cluster ou abrir terminais nele. Nada foi enviado ao cluster.",
  "be.protection.prazoDesbloqueioInvalido": "Prazo de desbloqueio inválido.",
  "be.protection.soContextoProtegidoPode": "Só um contexto protegido pode ser desbloqueado.",
  "be.portForward.estePortForwardProcurandoOutro":
    "Este port-forward está procurando outro Pod pronto do Service. Tente de novo em instantes.",
  "be.portForward.podDeixouExistir": "O Pod deixou de existir.",
  "be.portForward.podFoiRecriadoMesmo": "O Pod foi recriado com o mesmo nome (outro UID).",
  "be.portForward.podEstavaSendoExcluido": "O Pod estava sendo excluído.",
  "be.portForward.serviceTrocouPodVezes":
    "O Service trocou de Pod {p1} vezes em menos de {p2} s: o port-forward parou de segui-lo. Confira o que o derruba.",
  "be.portForward.podServiceIndicaMesmo":
    "O Pod que o Service indica é o mesmo que acabou de sair.",
  "be.portForward.nenhumPodProntoServiceApareceu":
    "Nenhum Pod pronto do Service apareceu em {p1} tentativas. O port-forward foi encerrado em vez de ficar procurando. Última resposta: {last}",
  "be.portForward.podTrocouDuasVezes":
    "O Pod trocou duas vezes enquanto a conexão abria: tente de novo.",
  "be.portForward.estaProcurandoOutroPodConexaoRecusada":
    "O port-forward está procurando outro Pod pronto do Service: a conexão foi recusada.",
  "be.portForward.soServicePodeSerSeguido":
    "Só um Service pode ser seguido: um Pod é sempre o mesmo Pod.",
  "be.portForward.portForwardSalvoDesconhecido": "Port-forward salvo desconhecido ou já removido.",
  "be.portForward.contextoPortForwardSalvoNaoCarregado":
    "O contexto deste port-forward salvo não está carregado. Importe o kubeconfig dele de novo ou remova o salvo.",
  "be.portForward.confirmeUidAntesIniciar":
    "Confirme o UID do Pod que receberá o tráfego antes de iniciar.",
  "be.preferences.limitePortForwardsSalvos":
    "O limite de {maxSaved} port-forwards salvos foi atingido. Remova algum antes de salvar outro.",
  "be.preferences.portForwardJaSalvo": "Este port-forward já está salvo.",
  "be.savedForwards.nomeSalvoDeveTer":
    "O nome do port-forward salvo deve ter de 1 a {maxAliasChars} caracteres, sem caracteres de controle nem de direção de texto.",
  "be.savedForwards.identificacaoContextoInvalida":
    "Identificação de contexto inválida para o port-forward salvo.",
  "be.savedForwards.namespaceNomeInvalido": "Namespace ou nome inválido para o port-forward salvo.",
} as const;
