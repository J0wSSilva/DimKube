/**
 * The sentences the Rust backend sends as plain text, in English. A sentence is matched whole, with its
 * `{name}` slots standing for the parts the backend fills in (see `backend-messages.ts`).
 * Generated from the production code once; `tests/backend-messages.test.ts` keeps it in step with the Rust source.
 */
export const backendEn = {
  "be.authentication.ambientePluginRecusado":
    "The plugin's environment has a variable that loads code (LD_*, DYLD_* or equivalent) or a network path in the PATH or equivalent. Remove it from the kubeconfig and reload the source.",
  "be.authentication.argumentosAmbientePluginInvalidos":
    "The plugin's arguments or environment are invalid. Fix the kubeconfig and reload the source.",
  "be.authentication.authProviderLegadoNao":
    "The legacy auth-provider is not supported in this flow. Update the kubeconfig to a provider exec plugin and reload the source.",
  "be.authentication.execcredentialV1ExigeInteractivemode":
    "ExecCredential v1 requires interactiveMode in the kubeconfig. Fix the file and reload the source.",
  "be.authentication.facaLoginFerramentaProvedor":
    "Sign in with the provider's tool outside DimKube and use Renew authentication to try again.",
  "be.authentication.informacoesClusterAusentesPlugin":
    "The cluster information is missing for the plugin.",
  "be.authentication.naoFoiPossivelAguardar": "Could not wait for the plugin.",
  "be.authentication.naoFoiPossivelIniciar":
    "Could not start the authentication plugin. Check the executable and its dependencies.",
  "be.authentication.naoFoiPossivelIsolar":
    "Could not isolate the authentication plugin to stop it safely.",
  "be.authentication.naoFoiPossivelLer": "Could not read the plugin response.",
  "be.authentication.naoFoiPossivelPreparar": "Could not prepare the plugin.",
  "be.authentication.pluginAutenticacaoFalhou": "The authentication plugin failed. {login}",
  "be.authentication.pluginAutenticacaoNaoEncontrado":
    "Authentication plugin not found. Install the provider's tool and check the PATH of the DimKube process; if you changed the PATH, reopen the app.",
  "be.authentication.pluginDevolveuCredenciaisExpiradas":
    "The plugin returned expired credentials. {login}",
  "be.authentication.pluginExigeTerminalInterativo":
    "The plugin requires an interactive terminal. Sign in outside DimKube and set up a mode without a terminal before reloading the source.",
  "be.authentication.pluginNaoDefineExecutavel":
    "The plugin does not define a valid executable. Fix the kubeconfig and reload the source.",
  "be.authentication.programaDefinidoKubeconfig": "program defined in the kubeconfig",
  "be.authentication.respostaPluginExcedeLimite": "The plugin response exceeds the 1 MiB limit.",
  "be.authentication.respostaPluginInvalidaVerifique":
    "Invalid plugin response. Check the version and configuration of the provider's tool.",
  "be.authentication.semPermissaoExecutarPlugin":
    "No permission to run the authentication plugin. Check the executable's permissions.",
  "be.authentication.tempoLimitePluginExcedido": "The plugin timed out. {login}",
  "be.authentication.useExecutavelPluginNao":
    "Use a plugin executable, not a .bat or .cmd file. Fix the kubeconfig and reload the source.",
  "be.authentication.usuarioKubeconfigMisturaExec":
    "The kubeconfig user mixes exec with other credentials. Set up a single method and reload the source.",
  "be.authentication.versaoPluginNaoSuportada":
    "Unsupported plugin version. Use ExecCredential v1 or v1beta1.",
  "be.connections.arquivoContemNomesContexto": "The file contains duplicate context names.",
  "be.connections.conexaoNaoEncontradaRecarregue": "Connection not found. Reload the connections.",
  "be.connections.confieOrigemKubeconfigAntes":
    "Trust the kubeconfig source before connecting; it can run local plugins.",
  "be.connections.configuracaoMudouConsulteNovamente":
    "The configuration changed. Query again after trusting the source.",
  "be.connections.fonteIndisponivelRecarregueKubeconfig":
    "Source unavailable. Reload the kubeconfig before trusting it.",
  "be.connections.kubeconfigExcedeLimite10": "The kubeconfig exceeds the 10 MiB limit.",
  "be.connections.kubeconfigPadraoKubeconfigKube":
    "Default kubeconfig (KUBECONFIG or ~/.kube/config)",
  "be.connections.naoFoiPossivelAbrir": "Could not open the selected file.",
  "be.connections.naoFoiPossivelLer": "Could not read the selected file.",
  "be.connections.selecioneConexaoValidaRecarregada": "Select a valid, reloaded connection.",
  "be.connections.selecioneConexoesValidasConfiadas":
    "Select valid, trusted connections before renewing authentication.",
  "be.containerExec.aguardando": "waiting: {reason}",
  "be.containerExec.aguardando2": "waiting",
  "be.containerExec.aindaNaoTemEstado": "{kind} has no state yet: wait for the Pod to start.",
  "be.containerExec.comandoPassaBytes": "The command is over {maxCommand} bytes.",
  "be.containerExec.comandoSoValeOpcao": "A command only applies with the direct command option.",
  "be.containerExec.comandoTemCaracteresControle":
    "The command has control or text-direction characters.",
  "be.containerExec.comandoTemPalavrasDemais":
    "The command has too many words (at most {maxWords}, program included).",
  "be.containerExec.containerInicializacao": "The init container",
  "be.containerExec.containerInicializacaoSoAceita":
    "An init container only accepts a terminal while it runs.",
  "be.containerExec.informeProgramaExecutarContainer": "Enter the program to run in the container.",
  "be.containerExec.naoEstaExecucao": "{kind} is not running ({p1}).{p2}",
  "be.containerExec.oContainer": "The container",
  "be.containerExec.palavraComandoPassaBytes": "A word of the command is over {maxWord} bytes.",
  "be.containerExec.podsWindowsNaoSao": "Windows Pods are not supported by the container terminal.",
  "be.containerExec.programaDeveSerNome":
    "The program must be a name (like ls) or an absolute path in the container (like /usr/bin/ls), without spaces; the arguments go in the other field.",
  "be.containerExec.semEstado": "no state",
  "be.containerExec.shellDesconhecidoEscolhaAutomatico":
    "Unknown shell: choose automatic, sh, bash, ash or direct command.",
  "be.containerExec.terminado": "terminated",
  "be.containerExec.terminado2": "terminated: {reason}",
  "be.containerExec.terminalContainerSoEsta": "The container terminal is only available for Pods.",
  "be.cronjobJob.cronjobNaoTemJobtemplate": "The CronJob has no jobTemplate with a spec.",
  "be.cronjobJob.estaOperacaoSoEsta": "This operation is only available for CronJobs.",
  "be.cronjobJob.jaExisteJobNome": "A Job with the generated name already exists; try again.",
  "be.cronjobJob.jobCriadoPartirCronjob": "Job {name} created from the CronJob. Follow the result.",
  "be.cronjobJob.naoFoiPossivelMontar": "Could not build the Job.",
  "be.cronjobJob.respostaServidorNaoCorresponde":
    "The server response does not match the requested Job. Check the namespace's Job list.",
  "be.customResources.apiDescobertaNaoOferece":
    "The discovered API does not offer list and read for this resource.",
  "be.customResources.crdAindaNaoFoi": "The CRD has not been established by the cluster yet.",
  "be.customResources.crdEstaSendoRemovido":
    "The CRD is being removed; its instances cannot be listed.",
  "be.customResources.crdNaoCorrespondeDestino":
    "The CRD does not match the target (group or plural differ).",
  "be.customResources.crdNaoExisteNeste":
    "The CRD {name} does not exist in this cluster: it was removed or is not installed.",
  "be.customResources.crdNaoServeNenhuma": "The CRD serves no version.",
  "be.customResources.descobertaApi": "API discovery",
  "be.customResources.descobertaClusterDivergeCrd":
    "Cluster discovery differs from the CRD (plural or scope). Refresh the query.",
  "be.customResources.desconhecido": "Unknown",
  "be.customResources.destinoRecursoCustomizadoInvalido": "Invalid custom resource target.",
  "be.customResources.emRemocao": "; being removed",
  "be.customResources.escopoCrdAusenteInvalido": "The CRD scope is missing or invalid.",
  "be.customResources.kindCrdAusenteInvalido": "The CRD kind is missing or invalid.",
  "be.customResources.kindVersaoGeracaoLabels":
    "Kind: {p1}; version: {p2}; generation: {generation}; labels: {p3}; owners: {p4}; finalizers: {p5}{p6}",
  "be.customResources.naoPronto": "Not ready",
  "be.customResources.oCrd": "the CRD {name}",
  "be.customResources.pronto": "Ready",
  "be.customResources.respostaCrdInvalida": "Invalid CRD response.",
  "be.customResources.semPermissaoLer": "No permission to read {what} in {context}",
  "be.customResources.versaoRecursoNaoMais":
    "The resource version is no longer served by this CRD.",
  "be.deleteBatch.confirmacaoNaoConfereRecursos":
    "The confirmation does not match the batch's resources.",
  "be.deleteBatch.haLotesDemaisAndamento": "Too many batches in progress in this window.",
  "be.deleteBatch.loteDesconhecidoEncerrado": "Unknown or finished batch.",
  "be.deleteBatch.loteRepeteMesmoRecurso": "The batch repeats the same resource.",
  "be.deleteBatch.loteSoPodeTer": "A batch can only have resources from a single context.",
  "be.deleteBatch.loteTem1Recursos": "A batch has 1 to {maxItems} resources.",
  "be.deleteBatch.nadaFoiExcluido": "{message} Nothing was deleted.",
  "be.deleteBatch.namespacesCrdsLevamTudo":
    "Namespaces and CRDs take everything that depends on them with them and can only be deleted one at a time.",
  "be.deleteBatch.naoEnviadoLoteFoi":
    "Not sent: the batch was interrupted before this item. Nothing was deleted.",
  "be.deploymentRollback.deploymentEstaPausadoRetome":
    "The Deployment is paused: resume it before rolling back.",
  "be.deploymentRollback.estaJaRevisaoExecucao": "This is already the running revision.",
  "be.deploymentRollback.estaRevisaoTemMesmo":
    "This revision has the same template as the current Deployment.",
  "be.deploymentRollback.naoFoiPossivelMontar": "Could not build the rollback object.",
  "be.deploymentRollback.reversaoPedidaRevisaoTemplate":
    "Rollback requested to revision {revision}: the Pod template was restored. Follow the rollout; replicas, ConfigMaps, Secrets and data were not undone.",
  "be.deploymentRollback.revisaoNaoExisteMais":
    "The revision no longer exists (the cluster keeps only the most recent ones).",
  "be.deploymentRollback.revisaoNaoTemTemplate": "The revision has no Pod template.",
  "be.deploymentRollback.rollbackSoEstaDisponivel": "Rollback is only available for Deployments.",
  "be.diagnostics.selecioneConexaoValida": "Select a valid connection.",
  "be.kubectl.argumentoExcedeLimiteCaracteres":
    "An argument exceeds the limit of {maxArgLen} characters.",
  "be.kubectl.argumentosNaoPodemTer": "Arguments cannot have control characters.",
  "be.kubectl.argumentosNaoPodemTer2":
    "Arguments cannot have characters that change the text direction.",
  "be.kubectl.argumentosVaziosNaoSao": "Empty arguments are not accepted.",
  "be.kubectl.arquivoInformadoNaoExecutavel": "The given file is not executable.",
  "be.kubectl.caminhoInformadoNaoArquivo": "The given path is not a file.",
  "be.kubectl.caminhoKubectlInvalido": "The kubectl path is invalid.",
  "be.kubectl.clusterInfoNaoAceita":
    '"cluster-info" accepts neither subcommands nor loose words in this console; write flag values with "=" (--request-timeout=5s).',
  "be.kubectl.comandoExcedeLimiteArgumentos":
    "The command exceeds the limit of {maxArgs} arguments.",
  "be.kubectl.executavelPrecisaChamarScripts":
    "The executable must be named {binaryName}; scripts and other programs are not accepted.",
  "be.kubectl.flagNaoPermitidaContexto":
    "The flag {p1} is not allowed: the context, kubeconfig, server, identity and namespace are fixed by DimKube.",
  "be.kubectl.informeCaminhoAbsolutoKubectl": 'Enter the absolute path of kubectl, without "..".',
  "be.kubectl.informeComandoKubectlExemplo": "Enter the kubectl command (for example: get pods).",
  "be.kubectl.informeNamespaceValidoLetras":
    "Enter a valid namespace (lowercase letters, numbers and hyphens).",
  "be.kubectl.kubeconfigConexao": "<connection kubeconfig>",
  "be.kubectl.kubectlNaoFoiEncontrado": "kubectl was not found at the given path.",
  "be.kubectl.kubectlNaoRespondeuS": "kubectl did not respond in {p1} s and was stopped.",
  "be.kubectl.kubectlPrecisaEstarDisco": "kubectl must be on a local disk, not on a network share.",
  "be.kubectl.kubectlTerminouErroInformar":
    "kubectl finished with an error while reporting the version.",
  "be.kubectl.naoFoiEncontradoPath":
    "{binaryName} was not found in the PATH. Install kubectl outside DimKube and reopen the app, or give the path of the executable.",
  "be.kubectl.naoFoiPossivelAguardar": "Could not wait for kubectl.",
  "be.kubectl.naoFoiPossivelIniciar":
    "Could not start kubectl. Check the executable and its dependencies.",
  "be.kubectl.naoFoiPossivelLer": "Could not read the kubectl version.",
  "be.kubectl.primeiroArgumentoDeveSer":
    "The first argument must be the kubectl verb, before any flag.",
  "be.kubectl.respostaVersaoExcedeLimite": "The version response exceeds the 64 KiB limit.",
  "be.kubectl.respostaVersaoNaoKubectl":
    "The version response is not from a kubectl. Check the given executable.",
  "be.kubectl.semPermissaoExecutarKubectl":
    "No permission to run kubectl. Check the file's permissions.",
  "be.kubectl.soAceitaNesteConsole":
    '"{verb}" only accepts {p1} in this console, right after the verb.',
  "be.kubectl.verboNaoEstaLista":
    'The verb "{p1}" is not in the console\'s read list ({p2}). Verbs that change the cluster, open sessions or run plugins are refused.',
  "be.kubectlRun.conexaoFoiRecarregadaDeixou":
    "The connection was reloaded or is no longer trusted; the run was stopped.",
  "be.kubectlRun.execucaoCancelada": "Run canceled.",
  "be.kubectlRun.execucaoFoiEncerradaPorque":
    "The run was stopped because the console stopped following it.",
  "be.kubectlRun.execucaoKubectlDesconhecidaEncerrada": "Unknown or finished kubectl run.",
  "be.kubectlRun.jaExisteExecucaoAndamento":
    "A run is already in progress for this target (connection and namespace). Cancel it or wait for it to finish.",
  "be.kubectlRun.limiteExecucoesKubectlSimultaneas":
    "The limit of {limit} simultaneous kubectl runs was reached. Cancel a run to open another.",
  "be.kubectlRun.naoFoiPossivelAguardar": "Could not wait for kubectl to finish.",
  "be.kubectlRun.naoFoiPossivelCriar": "Could not create the run's temporary kubeconfig.",
  "be.kubectlRun.naoFoiPossivelIsolar": "Could not isolate the kubectl process to stop it safely.",
  "be.kubectlRun.naoFoiPossivelPreparar": "Could not prepare the connection's kubeconfig.",
  "be.kubectlStore.arquivoSalvoConsoleEstava":
    "The console's saved file was unreadable and was ignored.",
  "be.kubectlStore.favoritoAceitaMaximo8": "A favorite accepts at most 8 parameters.",
  "be.kubectlStore.jaExisteFavoritoEsse": "A favorite with that name already exists.",
  "be.kubectlStore.limiteFavoritosFoiAtingido":
    "The limit of {maxFavorites} favorites was reached.",
  "be.kubectlStore.naoFoiPossivelSalvar":
    "Could not save the history and favorites on this computer.",
  "be.kubectlStore.nomeFavoritoDeveTer":
    "The favorite's name must be 1 to {maxName} characters, without control characters.",
  "be.kubectlStore.parametroInvalidoUseLetras":
    "Invalid parameter: use ${nome} with lowercase letters, numbers and _ (up to 32), starting with a letter.",
  "be.lib.acessoNegadoPeloCluster": "Access denied by the cluster (HTTP 403).",
  "be.lib.arquivoKubeconfigNaoEncontrado": "Kubeconfig file not found.",
  "be.lib.arquivosKubeconfigTemKind": "The KUBECONFIG files have incompatible kind or apiVersion.",
  "be.lib.clusterRetornouErroHttp": "The cluster returned an error (HTTP {code}).",
  "be.lib.contextoNaoEncontradoKubeconfig": "Context not found in the kubeconfig.",
  "be.lib.currentContextKubeconfigNao":
    "The kubeconfig's current-context is not in the list of contexts.",
  "be.lib.falhaAutenticarCredenciaisKubeconfig":
    "Failed to authenticate with the kubeconfig credentials.",
  "be.lib.falhaCarregarCertificadosTls":
    "Failed to load the kubeconfig's TLS certificates. Check the configured CA, certificate and key.",
  "be.lib.falhaCarregarKubeconfig": "Failed to load the kubeconfig.",
  "be.lib.falhaConsultarCluster": "Failed to query the cluster.",
  "be.lib.falhaConsultarContexto": "Failed to query the context.",
  "be.lib.falhaRedeConectarCluster":
    "Network failure while connecting to the cluster. Check the address, DNS, VPN and proxy.",
  "be.lib.falhaTlsClusterConfira":
    "TLS failure with the cluster. Check the CA, the certificate's validity and the server name in the kubeconfig.",
  "be.lib.kubeconfigContemYamlInvalido": "The kubeconfig contains invalid YAML.",
  "be.lib.kubeconfigNaoDefineCurrent": "The kubeconfig does not define a current-context.",
  "be.lib.namespaceInvalidoUseAte":
    "Invalid namespace. Use up to 63 lowercase letters, numbers or hyphens, starting and ending with a letter or number.",
  "be.lib.naoFoiPossivelCarregar": "Could not load the kubeconfig configuration.",
  "be.lib.naoFoiPossivelImportar": "Could not import the kubeconfig.",
  "be.lib.naoFoiPossivelInterpretar": "Could not interpret the cluster version.",
  "be.lib.naoFoiPossivelLer": "Could not read the kubeconfig file.",
  "be.lib.naoFoiPossivelLocalizar": "Could not locate the kubeconfig.",
  "be.lib.naoFoiPossivelRecarregar": "Could not reload the sources. Try again.",
  "be.lib.protocoloProxyNaoSuportado":
    "Unsupported proxy protocol. Use an HTTP or HTTPS proxy in the kubeconfig.",
  "be.lib.recursoSolicitadoNaoFoi":
    "The requested resource was not found in the cluster API (HTTP 404).",
  "be.lib.recursoSolicitadoNaoFoi2": "The requested resource was not found in the cluster API.",
  "be.lib.respostaVersaoClusterEsta": "The cluster version response is incomplete.",
  "be.lib.tempoEsgotadoConsultar": "Timed out while querying {context}",
  "be.lib.urlProxyInvalidaKubeconfig": "Invalid proxy URL in the kubeconfig or the environment.",
  "be.logs.clusterContinuaEncerrandoLeitura":
    "The cluster keeps closing the read; reconnections exhausted. Lines may be missing or repeated when reading again.",
  "be.logs.clusterEncerrouLeituraFim":
    "The cluster ended the read (end of logs, restart or container exit). Lines may be missing or repeated when reading again.",
  "be.logs.clusterRecusouLeituraContainer":
    "The cluster refused the read: the container has not started yet or there is no previous instance.",
  "be.logs.conexaoFoiSubstituidaAbra": "The connection was replaced; open the logs again.",
  "be.logs.conexaoLogsEncerradaPelo":
    "Log connection closed by the cluster; reconnecting. Lines may be missing or repeated.",
  "be.logs.conteudoExportarGrandeDemais": "The content to export is too large.",
  "be.logs.escolha1OrigensLogs": "Choose 1 to {maxSources} log sources.",
  "be.logs.esteTipoNaoTem": "This kind has no logs to read.",
  "be.logs.leituraEncerrada": "Read finished.",
  "be.logs.leituraLogsDesconhecidaEncerrada": "Unknown or finished log read.",
  "be.logs.leiturasTerminaramNormalmenteVeja":
    "{ended} of {p1} reads finished normally; see the state of each source.",
  "be.logs.limiteLeiturasLogsSimultaneas":
    "The limit of {limit} simultaneous log reads was reached. Stop a read to open another.",
  "be.logs.logsSoEstaoDisponiveis": "Logs are only available for Pods.",
  "be.logs.origemLogsRepetida": "Repeated log source.",
  "be.logs.origensLeituraSaoSo": "The sources of a read belong to a single connection.",
  "be.logs.periodoDeveTer1": "The period must be from 1 second to 7 days.",
  "be.logs.podContainerNaoEncontrado": "Pod or container not found.",
  "be.logs.podContainerNaoEncontrado2": "Pod or container not found",
  "be.logs.seletorWorkloadEstaAusente":
    "The workload's selector is missing, empty or invalid: no Pod was searched.",
  "be.logs.semPermissaoLerEste": "No permission to read this Pod.",
  "be.logs.semPermissaoLerLogs": "No permission to read this Pod's logs.",
  "be.logs.use1Linhas": "Use 1 to {maxTail} lines.",
  "be.loopback.enderecoNaoEstaDisponivel": "The address {p1} is not available on this machine.",
  "be.loopback.naoFoiPossivelAbrir": "Could not open port {place}.",
  "be.loopback.naoFoiPossivelPreparar": "Could not prepare the local port.",
  "be.loopback.portaEstaUsoReservada":
    "Port {place} is in use or reserved by the system (on Windows, Hyper-V and WinNAT reserve port ranges). Choose another port.",
  "be.loopback.portaJaEstaUso":
    "Port {place} is already in use by another program. Choose another port or let DimKube pick a free one.",
  "be.loopback.semPermissaoAbrirPorta":
    "No permission to open port {place}: ports below 1024 usually require privileges. Choose a higher port.",
  "be.metrics.apiMetricasMetricsK8s":
    "The metrics API (metrics.k8s.io) does not exist in this cluster: install or enable metrics-server. No value is shown.",
  "be.metrics.apiMetricasNaoRespondeu":
    "The metrics API did not respond (unavailable or throttling requests). No value is shown.",
  "be.metrics.apiMetricasNaoRespondeu2":
    "The metrics API did not respond in time. No value is shown.",
  "be.metrics.apiMetricasRespondeuOutro":
    "The metrics API responded for another object. No value is shown.",
  "be.metrics.clusterAindaNaoColetou": "The cluster has not collected metrics for this object yet.",
  "be.metrics.metricasSoEstaoDisponiveis": "Metrics are only available for Pods and Nodes.",
  "be.metrics.respostaMetricasInvalida": "Invalid metrics response.",
  "be.metrics.semPermissaoLerMetricas": "No permission to read this object's metrics.",
  "be.portForward.acessoNegadoPeloCluster":
    "Access denied by the cluster (HTTP 403): the identity needs the `create` permission on `pods/portforward`.",
  "be.portForward.clusterNaoAceitouTunel":
    "The cluster did not accept the port-forward WebSocket tunnel. It requires Kubernetes 1.30 or newer and a proxy/VPN that allows WebSocket up to the API server.",
  "be.portForward.clusterRecusouInterrompeuEncaminhamento":
    "The cluster refused or interrupted forwarding port {port}: {p1}",
  "be.portForward.clusterRespondeuHttp404":
    "The cluster answered HTTP 404 to the tunnel: the Pod no longer exists or the server does not offer port-forward over WebSocket.",
  "be.portForward.clusterRespondeuSemUid": "The cluster answered without the resource's UID.",
  "be.portForward.confirmeUidPodRecebera":
    "Confirm the UID of the Pod that will receive the traffic before reconnecting.",
  "be.portForward.estePortForwardAinda":
    "This port-forward is still active. Stop it before reconnecting.",
  "be.portForward.estePortForwardNao":
    "This port-forward is not active: reconnect it instead of testing.",
  "be.portForward.limiteConexoesSimultaneasNeste":
    "Limit of {maxConnections} simultaneous connections on this port-forward: one connection was refused.",
  "be.portForward.limitePortForwardsSimultaneos":
    "The limit of {limit} simultaneous port-forwards was reached. Close one to open another.",
  "be.portForward.listaEndpointslicesFoiCortada":
    "The EndpointSlice list was cut at the limit of one page.",
  "be.portForward.naoFoiPossivelLer": "Could not read the opened local port.",
  "be.portForward.podEndpointFoiRecriado":
    "The endpoint's Pod was recreated after it was listed. Try again.",
  "be.portForward.podEstaSendoExcluido": "The Pod is being deleted. The port-forward was stopped.",
  "be.portForward.podFoiRecriadoNome":
    "The Pod was recreated: the name exists, but it is another Pod (different UID). The port-forward was stopped instead of redirecting the traffic. Open the resource and create another port-forward.",
  "be.portForward.podNaoExisteMais": "The Pod no longer exists. The port-forward was stopped.",
  "be.portForward.podPortForward": "the port-forward Pod",
  "be.portForward.podReceberiaTrafegoMudou":
    "The Pod that would receive the traffic changed since you reviewed (confirmed {p1}, now {p2}). Check the target again before reconnecting.",
  "be.portForward.podsWindowsNaoAceitam": "Windows Pods do not accept port-forward.",
  "be.portForward.portaJaUsadaOutro":
    "Port {p1}:{p2} is already used by another DimKube port-forward (to {p3}). Close it or choose another port.",
  "be.portForward.portaRemotaDeveEstar": "The remote port must be between 1 and 65535.",
  "be.portForward.portaServiceUsaPort":
    "The Service's port {port} uses {p1}: port-forward only forwards TCP.",
  "be.portForward.portForwardDesconhecidoJa": "Unknown or already stopped port-forward.",
  "be.portForward.portForwardFoiEncerrado":
    "The port-forward was stopped because the connection changed (reloaded, imported or renewed).",
  "be.portForward.portForwardFoiEncerrado2": "The port-forward was stopped.",
  "be.portForward.portForwardMudouEnquanto":
    "The port-forward changed while you were reviewing (it was removed or became active again). Refresh the list and try again.",
  "be.portForward.portForwardSoEsta": "Port-forward is only available for Pods and Services.",
  "be.portForward.respostaPodInvalida": "Invalid Pod response.",
  "be.portForward.serviceExternalnameApontaNome":
    "An ExternalName Service points to a DNS name, not to Pods: there is nothing to forward.",
  "be.portForward.serviceNaoDeclaraPorta":
    "The Service does not declare port {port}. Declared ports: {p1}.",
  "be.portForward.serviceNaoDeclaraPortas": "The Service declares no ports.",
  "be.portForward.serviceNaoTemEndpoints":
    "The Service has no ready endpoints: no ready Pod serves it. Check the selector, the Pods' readiness and the ports.",
  "be.portForward.tempoLimite": "Timeout",
  "be.portForward.tempoLimiteSAbrir": "Timed out after {p1} s while opening the tunnel.",
  "be.portForward.tunelAtePodAbriu":
    "The tunnel to Pod {p1} opened and port {port} was not refused.",
  "be.portForward.tunelFoiFechadoPelo":
    "The tunnel was closed by the cluster before it was confirmed.",
  "be.portForward.tunelNaoOfereceuPorta": "The tunnel did not offer the requested port.",
  "be.preferences.acaoAtalhoInvalida": "Invalid shortcut action.",
  "be.preferences.aliasDeveTerAte": "The alias must have up to {maxAliasChars} characters.",
  "be.preferences.aliasNaoPodeTer": "The alias cannot have control or text-direction characters.",
  "be.preferences.arquivoPreferenciasEstavaIlegivel":
    "The preferences file was unreadable (corrupted, incomplete or in the wrong format) and was ignored: the defaults apply, and the protection marks of the contexts no longer apply either (mark them again in “Context protection”). When the next change is saved, a copy of it is kept alongside.",
  "be.preferences.arquivoPreferenciasFoiGravado":
    "The preferences file was written by a newer version of DimKube (schema {version}; this one understands up to {schemaVersion}): the defaults apply, and the protection marks of the contexts no longer apply either (mark them again in “Context protection”). When the next change is saved, a copy of it is kept alongside.",
  "be.preferences.arquivoPreferenciasPassavaLimite":
    "The preferences file was over the limit of {p1} KiB and was ignored: the defaults apply, and the protection marks of the contexts no longer apply either (mark them again in “Context protection”). When the next change is saved, a copy of it is kept alongside.",
  "be.preferences.colunaDesconhecidaNaoPode": "Unknown column, or one that cannot be hidden.",
  "be.preferences.combinacaoTeclasInvalida": "Invalid key combination.",
  "be.preferences.corForaPaleta": "Color outside the palette.",
  "be.preferences.haAtalhosDemaisPersonalizados": "Too many custom shortcuts.",
  "be.preferences.haTabelasDemaisColunas": "Too many tables with custom columns.",
  "be.preferences.identificacaoAmbienteInvalidaAlias":
    "Invalid environment identification for the alias.",
  "be.preferences.identificacaoConexaoInvalidaCor":
    "Invalid connection identification for the color.",
  "be.preferences.identificacaoConexaoInvalidaFavorito":
    "Invalid connection identification for the favorite.",
  "be.preferences.identificacaoConexaoInvalidaProtecao":
    "Invalid connection identification for the protection.",
  "be.preferences.limiteConexoesProtegidas":
    "The limit of {maxProtected} protected connections was reached. Remove one before protecting another.",
  "be.preferences.modoProtecaoDesconhecido": "Unknown protection mode.",
  "be.preferences.idiomaDesconhecido": "Unknown language.",
  "be.preferences.limiteAliasesFoiAtingido":
    "The limit of {maxAliases} aliases was reached. Remove one before creating another.",
  "be.preferences.limiteConexoesCorFavorito":
    "The limit of {maxMarks} connections with a color or favorite was reached. Remove one before marking another.",
  "be.preferences.naoFoiPossivelSalvar":
    "Could not save the preferences on this computer. The change holds until the app is closed.",
  "be.preferences.tabelaDesconhecidaEscolhaColunas": "Unknown table for the column choice.",
  "be.preferences.temaDesconhecido": "Unknown theme.",
  "be.problems.abrirPodsRelacoesLer":
    "Open the Pods in Relations and read each one's problems panel.",
  "be.problems.abrirPodsRelacoesLer2":
    "Open the Pods in Relations and read the logs of the ones that failed.",
  "be.problems.aCarga": "the workload",
  "be.problems.algunsPodsDesejadosPodem": "Some desired Pods may be pending, starting or failing.",
  "be.problems.campoImageContainerPode": "The container's image field may be malformed.",
  "be.problems.clusterRegistrouEventosAviso":
    "The cluster recorded {reason} warning events ({total} occurrence(s)).",
  "be.problems.compararLimitDeclaradoUso":
    "Compare the declared limit with the current usage in the Metrics section and with the restart history.",
  "be.problems.condicaoDEsta": "The {kind} condition of {subject} is {status}.",
  "be.problems.condicaoPodEsta": "The Pod's {kind} condition is {status}.",
  "be.problems.conferirActivedeadlinesecondsYamlPods":
    "Check activeDeadlineSeconds in the YAML and the Pods in Relations.",
  "be.problems.conferirCampoImageContainer":
    "Check the container's image field in the YAML and the pull event message.",
  "be.problems.conferirCampoImageContainer2": "Check the container's image field in the YAML.",
  "be.problems.conferirCondicoesNodeEventos":
    "Check the node's conditions and the events of the Pods on it.",
  "be.problems.conferirCondicoesNodeRelacoes":
    "Check the node's conditions in Relations and the Pod's events.",
  "be.problems.conferirCondicoesNodeRelacoes2": "Check the node's conditions in Relations.",
  "be.problems.conferirImagepullsecretsYamlSecrets":
    "Check imagePullSecrets in the YAML (Secrets are not read here) and the event message.",
  "be.problems.conferirTolerationsNodeselectorAffinity":
    "Check tolerations, nodeSelector, affinity and PVCs in the YAML.",
  "be.problems.conferirUsoSecaoMetricas":
    "Check the usage in the Metrics section and the Pods scheduled on the node.",
  "be.problems.containerEfemero": "ephemeral container {name}",
  "be.problems.containerPodeEstarReiniciando":
    "The container may be restarting repeatedly with a growing back-off.",
  "be.problems.cotaLimitrangeServiceaccountAusente":
    "Quota, LimitRange, a missing ServiceAccount or an admission webhook may be refusing the creation of Pods.",
  "be.problems.estaAguardando": "The {label} is waiting: {reason}.",
  "be.problems.estaExecucaoMasNao": "The {label} is running, but is not ready.",
  "be.problems.eventCountSoma": "event.count (sum)",
  "be.problems.eventLasttimestampMaisRecente": "event.lastTimestamp (most recent)",
  "be.problems.eventMessageMaisRecente": "event.message (most recent)",
  "be.problems.eventosTipoWarningLigados": "Warning events linked to the object",
  "be.problems.fasePodDesconhecidaCluster": "The Pod's phase is unknown to the cluster.",
  "be.problems.foiReiniciadoVezEs": "The {label} was restarted {restarts} time(s).",
  "be.problems.haPodSPronto": "{ready} of {desired} desired Pod(s) are ready on the nodes.",
  "be.problems.haPodsRodandoNodes": "There are Pods running on nodes where they should not.",
  "be.problems.haReplicaSPronta": "{ready} of {desired} desired replica(s) are ready.",
  "be.problems.jobPodeTerLevado": "The Job may have taken longer than activeDeadlineSeconds.",
  "be.problems.kubeletNodePodeEstar":
    "The node's kubelet may have lost communication with the control plane.",
  "be.problems.kubeletPodeEstarParado":
    "The kubelet may be stopped or unreachable from the control plane.",
  "be.problems.lerLogsInstanciaAnterior":
    "Read the previous instance's logs (Logs section) and check the exit code of the last termination.",
  "be.problems.lerLogsInstanciaAnterior2":
    "Read the previous instance's logs and the state of the containers above.",
  "be.problems.lerMensagemAgendadorNesta":
    "Read the scheduler's message in this evidence and compare the requests with the nodes' capacity.",
  "be.problems.lerMensagemCondicaoEventos":
    "Read the condition's message and the FailedCreate events.",
  "be.problems.lerMensagemDestaEvidencia":
    "Read this evidence's message and check the objects it names in env, envFrom and volumes.",
  "be.problems.lerMensagemDestaEvidencia2": "Read this evidence's message and the Pod's events.",
  "be.problems.lerMensagemEventoConferir":
    "Read the event's message and check the probes in the YAML.",
  "be.problems.lerMensagemEventoConferir2":
    "Read the event's message and check the YAML's volumes and the PVC's state.",
  "be.problems.lerMensagemEventoEla":
    "Read the event's message; it usually lists how many nodes were refused and why.",
  "be.problems.lerMensagemEventoEla2":
    "Read the event's message; it usually names the rule that refused.",
  "be.problems.lerRazaoMensagemCondicao":
    "Read the condition's reason and message and the node's events.",
  "be.problems.limiteMemoriaContainerPode":
    "The container's memory limit may be lower than what the process needs.",
  "be.problems.nenhumNodePodeTer": "No node may have enough resources for the Pod's requests.",
  "be.problems.nodeEstaBloqueadoNovos": "The node is blocked for new scheduling (cordon).",
  "be.problems.nodePodeEstarRecurso":
    "The node may have a resource almost exhausted, which leads to Pod removal.",
  "be.problems.nodePodeTerFicado":
    "The node may have run out of a resource (memory, disk or PIDs) and removed the Pod.",
  "be.problems.nodePodeTerRemovido":
    "The node may have removed the Pod because of resource pressure.",
  "be.problems.nodeTemTaintEfeito": "The node has the taint {key} with effect {effect}.",
  "be.problems.nomeTagImagemPode": "The image name or tag may not exist.",
  "be.problems.oNode": "the node",
  "be.problems.painelProblemasEstaDisponivel":
    "The problems panel is available for Pods, Nodes, Deployments, ReplicaSets, StatefulSets, DaemonSets and Jobs.",
  "be.problems.podEstaFaseFailed": "The Pod is in the Failed phase.",
  "be.problems.podEstaFasePending":
    "The Pod is in the Pending phase (it has not started all its containers yet).",
  "be.problems.podEstaSendoEncerrado": "The Pod is being terminated (deletionTimestamp set).",
  "be.problems.podsDesteJobFalharam": "This Job's Pods failed.",
  "be.problems.podsJobPodemTer":
    "The Job's Pods may have failed more times than backoffLimit allows.",
  "be.problems.podsNovaVersaoPodem":
    "The new version's Pods may not be getting ready in time (image, configuration, probes or resources).",
  "be.problems.probeLivenessReadinessStartup":
    "A probe (liveness, readiness or startup) may be failing.",
  "be.problems.processoContainerPodeEstar":
    "The container's process may be failing to start or right after (command, variables, mounted files or dependencies).",
  "be.problems.procurarEventosUnhealthyConferir":
    "Look for Unhealthy events and check the readinessProbe in the YAML.",
  "be.problems.readinessProbeDeclaradaPode": "The declared readiness probe may be failing.",
  "be.problems.redeNodePodeNao":
    "The node's network may not have been set up by the network plugin.",
  "be.problems.referenciaContainerConfigmapSecret":
    "A container reference (ConfigMap, Secret or key) may not exist or be inaccessible.",
  "be.problems.registryPodeExigirCredenciais":
    "The registry may require credentials that the Pod does not reference or that the node does not have.",
  "be.problems.restricoesAgendamentoFaltaRecursos":
    "Scheduling restrictions or lack of resources may be keeping the Pod from being placed.",
  "be.problems.runtimePodeTerRecusado":
    "The runtime may have refused the command, the working directory or a mount of the container.",
  "be.problems.specReplicasStatusReadyreplicas": "spec.replicas and status.readyReplicas",
  "be.problems.statusContainerstatusesInitcontainerstatusesEphemeralcontainerstatuses":
    "status.containerStatuses, initContainerStatuses and ephemeralContainerStatuses (waiting, terminated, restarts, ready)",
  "be.problems.statusDesirednumberscheduledNumberreadyNumbermisscheduled":
    "status.desiredNumberScheduled, numberReady and numberMisscheduled",
  "be.problems.taintsNodeselectorAffinityVolumes":
    "Taints, nodeSelector, affinity or volumes may be keeping the available nodes from taking it.",
  "be.problems.terminouCodigoSaida": "The {label} finished with exit code {code}.",
  "be.problems.volumePvcConfigmapSecret":
    "A referenced volume, PVC, ConfigMap or Secret may not exist or be unavailable.",
  "be.pty.argumentosTerminalForaLimites": "Terminal arguments out of bounds.",
  "be.pty.cadaEnvioTerminalTem": "Each send to the terminal has at most {maxWrite} bytes.",
  "be.pty.diretorioInicialTerminalPrecisa":
    "The terminal's start directory must be an existing absolute directory.",
  "be.pty.limiteTerminaisSimultaneosAtingido":
    "The limit of {limit} simultaneous terminals was reached. Close a terminal to open another.",
  "be.pty.naoFoiPossivelAguardar": "Could not wait for the program to finish.",
  "be.pty.naoFoiPossivelEnviar": "Could not send to the terminal.",
  "be.pty.naoFoiPossivelIniciar":
    "Could not start the terminal. Check the program and its dependencies.",
  "be.pty.naoFoiPossivelIsolar": "Could not isolate the terminal process to stop it safely.",
  "be.pty.naoFoiPossivelRedimensionar": "Could not resize the terminal.",
  "be.pty.programaTerminalPrecisaCaminho": "The terminal program needs a valid absolute path.",
  "be.pty.tamanhoTerminalDeveTer":
    "The terminal size must be 1 to {maxRows} rows and 1 to {maxCols} columns.",
  "be.pty.terminalDesconhecidoEncerrado": "Unknown or finished terminal.",
  "be.pty.terminalFoiEncerrado": "The terminal was stopped.",
  "be.pty.terminalFoiEncerradoPorque":
    "The terminal was stopped because the screen stopped following it (for example, it was reloaded).",
  "be.pty.terminalFoiEncerradoPorque2":
    "The terminal was stopped because the connection changed (reloaded, imported or renewed).",
  "be.pty.terminalJaFoiEncerrado": "The terminal has already been stopped.",
  "be.pty.variaveisAmbienteTerminalInvalidas": "Invalid terminal environment variables.",
  "be.queryControl.consultaCancelada": "Query canceled.",
  "be.queryControl.identificadorConsultaInvalido": "Invalid query identifier.",
  "be.relations.apiNaoEncontradaCluster": "API not found in the cluster.",
  "be.relations.dependentesNaoSaoProcurados":
    "Dependents are not searched for this kind: the server does not filter by owner and scanning other kinds would be too broad.",
  "be.relations.ownerreferencesAusenteInvalido": "ownerReferences missing or invalid.",
  "be.relations.referenciasNomeInvalidoForamIgnoradas":
    "References with an invalid name were ignored.",
  "be.relations.scaletargetrefAusenteIncompleto": "scaleTargetRef missing or incomplete.",
  "be.relations.secretsNaoSaoConsultados": "Secrets are neither queried nor followed.",
  "be.relations.seletorAusenteVazioInvalido":
    "Selector missing, empty or invalid: no ReplicaSet was searched.",
  "be.relations.seletorAusenteVazioInvalido2":
    "Selector missing, empty or invalid: no Pod was searched.",
  "be.relations.seletorDeclaradoInvalidoUsa":
    "The declared selector is invalid or uses unsupported terms; no Pod was searched.",
  "be.relations.seletorVazioSelecionaTodos":
    "Empty selector: it selects all the Pods in the namespace.",
  "be.relations.semPermissaoDescobrirApi": "No permission to discover the API.",
  "be.relations.semPermissaoListarNeste": "No permission to list {p1} in this scope.",
  "be.relations.serviceNaoDeclaraSeletor": "The Service declares no selector: no Pod is selected.",
  "be.resourceApply.aplicadoServidorGravouAlteracoes": "Applied: the server wrote the changes.",
  "be.resourceApply.clusterRetornouErroHttp":
    "The cluster returned an error (HTTP {code}).{nothing}",
  "be.resourceApply.jaHaEscritaAndamento":
    "A write is already in progress on this resource. Wait for the result.",
  "be.resourceApply.naoFoiPossivelConcluir": "Could not complete the operation.",
  "be.resourceApply.oPatch": "the patch",
  "be.resourceApply.outroGerenciadorControlaCampos":
    "Another manager controls fields you changed. Nothing was written.",
  "be.resourceApply.oYaml": "the YAML",
  "be.resourceApply.recursoMudouClusterDepois":
    "The resource changed in the cluster after it was opened. Reload and redo the edit. Nothing was written.",
  "be.resourceApply.recursoNaoExisteMais": "The resource no longer exists in the cluster.{nothing}",
  "be.resourceApply.resultadoDesconhecidoConexaoFalhou":
    "The result is unknown: the connection failed or time ran out while sending. Reload the resource to check what was written.",
  "be.resourceApply.reviseYamlAntesHa":
    "Review the YAML first: it has errors or there are no changes to send to the cluster.",
  "be.resourceApply.semPermissaoAlterarEste":
    "No permission to change this resource (HTTP 403).{nothing}",
  "be.resourceApply.servidorAceitouDryRun":
    "The server accepted {p1} (dry-run). Nothing was written.",
  "be.resourceApply.servidorRecusouConteudoEnviado":
    "The server refused the content sent. Nothing was written.",
  "be.resourceApply.tomadaPropriedadeSoVale":
    "Taking ownership only applies to the apply, not to the dry-run.",
  "be.resourceCreate.apiversionInvalido": "Invalid apiVersion.",
  "be.resourceCreate.apiversionInvalidoUseGrupo":
    "Invalid apiVersion: use group/version or only the version.",
  "be.resourceCreate.apiversionObrigatorioPrecisaSer": "apiVersion is required and must be text.",
  "be.resourceCreate.campoSClusterControla":
    "{ignored} field(s) that the cluster controls (status, managedFields and the like) are not sent.",
  "be.resourceCreate.clusterNaoOfereceEste":
    "The cluster does not offer this kind (apiVersion and kind).",
  "be.resourceCreate.criadoServidorGravouRecurso": "Created: the server wrote the resource.",
  "be.resourceCreate.escolhaNamespaceMenuInforme":
    "Choose a namespace in the menu or give metadata.namespace: this kind belongs to a namespace.",
  "be.resourceCreate.esteTipoNaoPertence":
    "This kind does not belong to a namespace: remove metadata.namespace.",
  "be.resourceCreate.esteTipoNaoSuportado":
    "This kind is not supported for creation here (catalog kinds and custom resources).",
  "be.resourceCreate.esteTipoPertenceNamespace":
    "This kind belongs to a namespace: choose one in the menu or give metadata.namespace.",
  "be.resourceCreate.generatenameNaoAceitoAlvo":
    "generateName is not accepted: the confirmation target needs the full name (metadata.name).",
  "be.resourceCreate.jaExisteRecursoEste":
    "A resource with this kind, name and namespace already exists. Nothing was overwritten.",
  "be.resourceCreate.kindInvalidoUseSo": "Invalid kind: use only letters and numbers.",
  "be.resourceCreate.kindObrigatorioPrecisaSer": "kind is required and must be text.",
  "be.resourceCreate.metadataNameInvalidoEste": "Invalid metadata.name for this kind.",
  "be.resourceCreate.metadataNameObrigatorio": "metadata.name is required.",
  "be.resourceCreate.metadataNamespaceInvalido": "Invalid metadata.namespace.",
  "be.resourceCreate.namespaceTipoNaoFoi":
    "The namespace or the kind was not found in the cluster (HTTP 404).{nothing}",
  "be.resourceCreate.naoAceitoCriarServidor":
    "{label} is not accepted on create: the server sets it.",
  "be.resourceCreate.naoFoiPossivelMontar": "Could not build the resource.",
  "be.resourceCreate.naoFoiPossivelMontar2": "Could not build the request.",
  "be.resourceCreate.recursoCustomizadoCrdCluster":
    "It is a custom resource: the cluster's CRD confirms the kind, the scope and the namespace in the server validation.",
  "be.resourceCreate.respostaServidorNaoCorresponde":
    "The server response does not match the requested resource. Check the namespace and the kind's list.",
  "be.resourceCreate.resultadoDesconhecidoConexaoFalhou":
    "The result is unknown: the connection failed or time ran out while sending. The resource may have been created: check the kind's list in the namespace before trying again.",
  "be.resourceCreate.reviseYamlAntesHa":
    "Review the YAML first: it has errors that prevent creation.",
  "be.resourceCreate.semPermissaoCriarEste":
    "No permission to create this resource (HTTP 403).{nothing}",
  "be.resourceCreate.servidorAceitouYamlDry":
    "The server accepted the YAML (dry-run). Nothing was written.",
  "be.resourceCreate.servidorRecusouCriacaoConflito":
    "The server refused the creation because of a conflict (HTTP 409).{nothing}",
  "be.resourceCreate.tipoDeclaradoNaoCorresponde":
    "The declared kind does not match the cluster's CRD.",
  "be.resourceCreate.yamlPedeNamespaceMas":
    "The YAML asks for namespace {yaml}, but the open namespace is {context}. Adjust the YAML or change the namespace.",
  "be.resourceDelete.confirmacaoNaoConfereNome":
    "The confirmation does not match the resource's name.",
  "be.resourceDelete.excluidoServidorConfirmouRemocao":
    "Deleted: the server confirmed the removal.",
  "be.resourceDelete.exclusaoAceitaMasObjeto":
    "Deletion accepted, but the object still exists: finalizers or graceful termination in progress. The deletion only ends when they finish.",
  "be.resourceDelete.recursoFoiRecriadoDepois":
    "The resource was recreated after it was opened (the UID precondition failed). Nothing was deleted.",
  "be.resourceDelete.recursoFoiRecriadoResposta":
    "The resource was recreated or the response does not match the target. Open the resource again from the list. Nothing was deleted.",
  "be.resourceDetail.naoFoiPossivelGerar": "Could not generate the resource's YAML.",
  "be.resourceDetail.recursoFoiRecriadoResposta":
    "The resource was recreated or the response does not match this tab's target. Open the resource again from the list.",
  "be.resourceDetail.referenciaRecursoInvalida": "Invalid resource reference.",
  "be.resourceEdit.alteracaoOesCamposCluster":
    "{ignored} change(s) in fields that the cluster controls (status, managedFields and the like) have no effect.",
  "be.resourceEdit.documentoPrecisaSerObjeto":
    "The document must be a Kubernetes object (a map of fields).",
  "be.resourceEdit.esteObjetoImutavelServidor":
    "This object is immutable: the server will refuse changes to data and to immutable.",
  "be.resourceEdit.haMaisDocumentoYaml":
    "There is more than one YAML document; send one object at a time.",
  "be.resourceEdit.metadataResourceversionIdentificaVersao":
    "metadata.resourceVersion identifies the loaded version and cannot be changed.",
  "be.resourceEdit.objetoGrandeDemaisEditar":
    "The object is too large to edit here (limit of 1 MiB).",
  "be.resourceEdit.podUsoAceitaPoucas":
    "A Pod in use accepts few changes (images, tolerations and deadline); the server will refuse the other spec fields.",
  "be.resourceEdit.tipoSecretNaoPode": "A Secret's type cannot be changed after it is created.",
  "be.resourceEdit.valoresBinarydataPrecisamEstar": "The binaryData values must be in base64.",
  "be.resourceEdit.valoresDataPrecisamEstar": "The data values must be in base64.",
  "be.resourceEdit.yamlContemCaractereControle":
    "The YAML contains a control character that is not allowed.",
  "be.resourceEdit.yamlContemCaractereReordena":
    "The YAML contains a character that reorders or hides text.",
  "be.resourceEdit.yamlEstaVazio": "The YAML is empty.",
  "be.resourceEdit.yamlInvalido": "Invalid YAML.",
  "be.resourceEdit.yamlInvalido2": "Invalid YAML: {first}",
  "be.resourcePatch.diretivasStrategicMergeChaves":
    "Strategic merge directives (keys with $) are not accepted here: use the YAML editor.",
  "be.resourcePatch.mergePatchListaEnviada":
    "In a merge patch, a list sent replaces the server's whole list.",
  "be.resourcePatch.metadataControladoPeloCluster":
    "metadata.{key} is controlled by the cluster and cannot be changed.",
  "be.resourcePatch.metadataIdentificaRecursoAberto":
    "metadata.{key} identifies the open resource and cannot be changed.",
  "be.resourcePatch.metadataResourceversionPrecondicaoApp":
    "metadata.resourceVersion is the precondition the app sets (the loaded version): do not give it.",
  "be.resourcePatch.naoFoiPossivelRevisar": "Could not review the patch.",
  "be.resourcePatch.numaListaServidorDecide":
    "In a list, the server decides whether to merge by key or replace; check in the dry-run.",
  "be.resourcePatch.objetoGrandeDemaisAlterar":
    "The object is too large to change here (limit of 1 MiB).",
  "be.resourcePatch.recursosCustomizadosCrdsNao":
    "Custom resources and CRDs do not accept strategic merge patch: use merge patch.",
  "be.resourcePatch.revisePatchAntesHa":
    "Review the patch first: it has errors or there are no changes to send to the cluster.",
  "be.resourcePatch.statusControladoPeloCluster":
    "status is controlled by the cluster and cannot be changed by patch.",
  "be.resourcePatch.valoresPrecisamEstarBase64": "The values of {label} must be in base64.",
  "be.resourceQuery.continuacaoInvalidaExpiradaAtualize":
    "Invalid or expired continuation. Refresh the query.",
  "be.resourceQuery.nomeExatoInvalido": "Invalid exact name.",
  "be.resourceQuery.seletorLabelsInvalido": "Invalid label selector.",
  "be.resources.1Padrao": "1 (default)",
  "be.resources.agenda": "Schedule",
  "be.resources.agendamentoBloqueadoCordon": "Scheduling: blocked (cordon)",
  "be.resources.agendamentoHabilitado": "Scheduling: enabled",
  "be.resources.alvoReplicasAtualDesejado":
    "Target: {target}; replicas: {p1} current, {p2} desired; limits: {p3}–{p4}; declared metrics: {metrics}",
  "be.resources.armazenada": "stored",
  "be.resources.ativa": "Active",
  "be.resources.attacherNoVolumeErro": "Attacher: {p1}; node: {p2}; volume: {p3}; error: {p4}",
  "be.resources.backendPadraoRecurso": "Default backend: resource {group}/{kind}/{name}",
  "be.resources.backendPadraoServicePorta": "Default backend: Service {name} (port {port})",
  "be.resources.capacidade": "Capacity",
  "be.resources.capacidadeClasseAcessoRecuperacao":
    "Capacity: {p1}; class: {p2}; access: {p3}; reclaim: {p4}; claim: {p5}",
  "be.resources.conclusoes": "{succeeded}/{desired} completions",
  "be.resources.conclusoesMetaNaoInformada": "{succeeded} completions; goal not given",
  "be.resources.concorrencia": "Concurrency",
  "be.resources.controladorParametros": "Controller: {p1}; parameters: {p2}",
  "be.resources.declarado": "declared",
  "be.resources.degradado": "Degraded",
  "be.resources.desconhecida": "Unknown",
  "be.resources.disponivel": "Available",
  "be.resources.enderecosReportados": "Reported addresses: {p1}",
  "be.resources.estabelecido": "Established",
  "be.resources.fuso": "Time zone",
  "be.resources.grupoKindEscopoVersoes": "Group: {p1}; kind: {p2}; scope: {p3}; versions: {shown}",
  "be.resources.habilitados": "Enabled",
  "be.resources.inativa": "Inactive",
  "be.resources.informacoesPodCapacidadeFsgroup":
    "Pod information: {p1}; capacity: {p2}; fsGroupPolicy: {p3}; modes: {p4}",
  "be.resources.ingressEgressPadrao": "Ingress, Egress (default)",
  "be.resources.ingressPadrao": "Ingress (default)",
  "be.resources.jobsAtivos": "Active Jobs: {p1}",
  "be.resources.minimoDisponivelMaximoIndisponivel":
    "Minimum available: {p1}; maximum unavailable: {p2}; healthy: {p3} current, {p4} desired; expected pods: {p5}",
  "be.resources.motivoObjetoOcorrenciasUltima":
    "Reason: {p1}; object: {object}; occurrences: {count}; last: {p2}",
  "be.resources.nao": "No",
  "be.resources.naoDeclarada": "not declared",
  "be.resources.naoDeclarado": "not declared",
  "be.resources.naoDeclarados": "not declared",
  "be.resources.naoEstabelecido": "Not established",
  "be.resources.naoInformada": "not given",
  "be.resources.naoInformado": "not given",
  "be.resources.naoInformado2": "Not given",
  "be.resources.naoInformados": "not given",
  "be.resources.naoPadrao": "No (default)",
  "be.resources.naoServida": "not served",
  "be.resources.naoVinculado": "not bound",
  "be.resources.nenhum": "None",
  "be.resources.nenhumaExplicito": "none (explicit)",
  "be.resources.nenhumDriver": "no drivers",
  "be.resources.obsoleta": "deprecated",
  "be.resources.padraoGlobalPreempcao": "Global default: {p1}; preemption: {p2}",
  "be.resources.parametrosDeclarados": "Declared parameters: {p1}",
  "be.resources.podsTodosNamespace": "Pods: all in the namespace",
  "be.resources.progredindo": "Progressing",
  "be.resources.provisionadorRecuperacaoVinculoExpansao":
    "Provisioner: {p1}; reclaim: {p2}; binding: {p3}; expansion: {p4}",
  "be.resources.recursoInvalidoUsePods":
    "Invalid resource: use pods, deployments, statefulsets, replicasets, daemonsets, jobs, cronjobs, nodes, endpointslices, ingresses, networkpolicies, configmaps, serviceaccounts, secrets, persistentvolumeclaims, persistentvolumes, storageclasses, horizontalpodautoscalers, poddisruptionbudgets, roles, clusterroles, rolebindings, clusterrolebindings, services, namespaces, events, customresourcedefinitions, ingressclasses, priorityclasses, runtimeclasses, csidrivers, csinodes, volumeattachments, volumeattributesclasses, leases, limitranges, resourcequotas, podtemplates, certificatesigningrequests, validatingwebhookconfigurations, mutatingwebhookconfigurations, validatingadmissionpolicies, validatingadmissionpolicybindings or helmreleases.",
  "be.resources.referenciaSubjectsUsuariosGrupos":
    "Reference: {p1}; subjects: {p2}; users: {p3}; groups: {p4}; ServiceAccounts: {p5}; others: {p6}",
  "be.resources.regras": "{label} rules: {p1}",
  "be.resources.regrasVerbosDistintosRecursos":
    "Rules: {p1}; distinct verbs: {p2}; distinct resources: {p3}",
  "be.resources.replicas": "{available}/{desired} replicas",
  "be.resources.seletorPods": "Pod selector: {p1}",
  "be.resources.semClaim": "no claim",
  "be.resources.servida": "served",
  "be.resources.sim": "Yes",
  "be.resources.duracaoTransicoesRenovada": "Duration: {p1}; transitions: {p2}; renewed: {p3}",
  "be.resources.semTitular": "no holder",
  "be.resources.tiposCamposDeclarados": "Types: {p1}; declared fields: {p2}",
  "be.resources.usoEscopos": "Usage: {p1}; scopes: {p2}",
  "be.resources.signatarioUsuarioGruposUsosValidade":
    "Signer: {p1}; user: {p2}; groups: {p3}; usages: {p4}; requested validity: {p5}",
  "be.resources.failurepolicySideeffectsTimeoutMatchpolicyRegrasOperacoes":
    "failurePolicy: {p1}; sideEffects: {p2}; timeout: {p3}; matchPolicy: {p4}; rules: {p5}; operations: {p6}",
  "be.resources.failurepolicySideeffectsTimeoutMatchpolicyReinvocationpolicyRegrasOperacoes":
    "failurePolicy: {p1}; sideEffects: {p2}; timeout: {p3}; matchPolicy: {p4}; reinvocationPolicy: {p5}; rules: {p6}; operations: {p7}",
  "be.resources.validacoesVariaveisParamkindRegras":
    "Validations: {p1}; variables: {p2}; paramKind: {p3}; rules: {p4}",
  "be.resources.politicaParamref": "Policy: {p1}; paramRef: {p2}",
  "be.resources.nenhumMinusculo": "none",
  "be.resources.initContainersVolumesRestartpolicy":
    "Init containers: {p1}; volumes: {p2}; restart policy: {p3}",
  "be.resources.solicitadoCapacidadeClasseAcesso":
    "Requested: {p1}; capacity: {p2}; class: {p3}; access: {p4}; volume: {p5}",
  "be.resources.suspensos": "Suspended",
  "be.resources.terminando": "Terminating",
  "be.resources.tipoNaoInformado": "kind not given",
  "be.resources.todosHosts": "All hosts",
  "be.resources.trueFalseNaoInformados":
    "{condition}: {yes} true, {no} false, {unknown} not reported",
  "be.resources.ultimoAgendamento": "Last schedule",
  "be.resources.ultimoSucesso": "Last success",
  "be.resources.urlsNaoRecursoDistintas":
    "; distinct non-resource URLs: {p1}; aggregation: {aggregation}",
  "be.sessionState.arquivoSessaoEstavaIlegivel":
    "The session file was unreadable and was ignored: the app opens empty. When the next change is saved, a copy of it is kept alongside.",
  "be.sessionState.arquivoSessaoFoiGravado":
    "The session file was written by a newer version of DimKube (schema {version}; this one understands up to {schemaVersion}): the app opens empty. When the next change is saved, a copy of it is kept alongside.",
  "be.sessionState.arquivoSessaoPassavaLimite":
    "The session file was over the limit of {p1} KiB and was ignored: the app opens empty. When the next change is saved, a copy of it is kept alongside.",
  "be.sessionState.naoFoiPossivelGuardar":
    "Could not keep the session on this computer. The tabs go back to the default the next time the app opens.",
  "be.sessionState.naoFoiPossivelGuardar2": "Could not keep the session on this computer.",
  "be.sessionState.sessaoGuardarTemDados": "The session to keep has invalid data.",
  "be.shared.autenticacaoRecusadaPeloCluster":
    "Authentication refused by the cluster (HTTP 401). Check your credentials or the provider's sign-in and use Renew authentication.",
  "be.shared.containerNaoExisteNeste": "The container does not exist in this Pod.",
  "be.shared.declarada": "declared",
  "be.shared.desconhecida": "unknown",
  "be.shared.destinoConexaoInvalido": "The connection target is invalid.",
  "be.shared.identificaRecursoAbertoNao":
    "{label} identifies the open resource and cannot be changed.",
  "be.shared.metadataPrecisaSerMapa": "metadata must be a map of fields.",
  "be.shared.nadaFoiGravado": "{message} Nothing was written.",
  "be.shared.nadaFoiGravado2": "Nothing was written.",
  "be.shared.naoFoiPossivelAbrir": "Could not open the file picker.",
  "be.shared.naoFoiPossivelGravar": "Could not write the file.",
  "be.shared.naoFoiPossivelRevisar": "Could not review the YAML.",
  "be.shared.nomeContainerInvalido": "Invalid container name.",
  "be.shared.paginacaoExpirouServidorHttp":
    "Pagination expired on the server (HTTP 410). Refresh the query to restart.",
  "be.shared.podEstaSendoExcluido": "The Pod is being deleted.",
  "be.shared.podNaoEstaExecucao": "The Pod is not running (phase {p1}).",
  "be.shared.podNaoExisteMais": "The Pod no longer exists.",
  "be.shared.precisaSerMapaTexto": "{label} must be a map of text.",
  "be.shared.recursoFoiRecriadoResposta":
    "The resource was recreated or the response does not match the target. Open the resource again from the list. Nothing was written.",
  "be.shared.respostaDetalheInvalida": "Invalid detail response.",
  "be.shared.respostaInesperadaClusterLista":
    "Unexpected cluster response: the list of items is missing.",
  "be.shared.respostaServidorNaoCorresponde":
    "The server response does not match the target resource. Reload the resource to check.",
  "be.shared.selecioneArquivoLocal": "Select a local file.",
  "be.shared.semPermissaoListar": "No permission to list {p1} in {p2}",
  "be.shared.servidorRejeitouFiltrosConsulta":
    "The server rejected the query's filters (HTTP 400/422). Check the name and the label selector.",
  "be.shared.stringdataConvertidoDataPelo":
    "stringData is converted into data by the server and never comes back on read.",
  "be.shared.tempoLimiteSExcedido": "Timeout of {p1} s exceeded.",
  "be.shared.valoresPrecisamSerTexto": "The values of {label} must be text.",
  "be.shared.yamlCarregadoNaoPode": "The loaded YAML could not be read. Open the resource again.",
  "be.terminal.esseShellNaoEsta": "That shell is not available on this machine.",
  "be.terminal.promptComando": "Command Prompt",
  "be.terminalTargets.atalhoTerminalControladorSo":
    "The controller terminal shortcut only works for Deployments, StatefulSets, DaemonSets, ReplicaSets and Jobs.",
  "be.terminalTargets.listaPodsPassouLimite":
    "The list of Pods went over the limit and was cut, and no ready Pod showed up in it. Nothing was opened.",
  "be.terminalTargets.nenhumPodProntoControlado":
    "No ready Pod is controlled by this resource. Nothing was opened.",
  "be.terminalTargets.nomeNamespaceInvalido": "Invalid namespace name.",
  "be.terminalTargets.seletorRecursoEstaAusente":
    "The resource selector is missing, empty or invalid: no Pod was looked up.",
  "be.watch.atualizacaoDesconhecidaEncerrada": "Unknown or finished update.",
  "be.watch.atualizacaoEncerradaNenhumaAba": "Update stopped: no tab consumes this list.",
  "be.watch.conexaoAtualizacaoInterrompidaReconectando":
    "Update connection interrupted; reconnecting.",
  "be.watch.conexaoFoiSubstituidaReabra":
    "The connection was replaced; reopen the view to update again.",
  "be.watch.conexaoInvalida": "Invalid connection.",
  "be.watch.consumidorAtualizacaoInvalido": "Invalid update consumer.",
  "be.watch.destinoAtualizacaoInvalido": "Invalid update target.",
  "be.watch.falhaAtualizarNovaTentativa": "Failed to update; a new attempt is in progress.",
  "be.watch.limiteAtualizacoesContinuasConexao":
    "The limit of {p1} live updates per connection was reached. Close tabs or turn off live updates.",
  "be.watch.limiteAtualizacoesContinuasSimultaneas":
    "The limit of {p1} simultaneous live updates was reached. Close tabs or turn off live updates.",
  "be.watch.listaNaoInformouResourceversion": "The list did not report resourceVersion.",
  "be.watch.listaParcialAtualizacaoContinua":
    "Partial list: live updates need the complete list. Refine the filters or use Refresh.",
  "be.watch.paginacaoExpirouServidorHttp": "Pagination expired on the server (HTTP 410).",
  "be.watch.respostaInesperadaCluster": "Unexpected cluster response.",
  "be.watch.semPermissaoObservar": "No permission to watch {p1} in {p2}",
  "be.watch.versaoListaMudouDurante": "The list's version changed during pagination; reloading.",
  "be.watch.versaoObservadaExpirouServidor":
    "The watched version expired on the server (HTTP 410); the list will be reloaded.",
  "be.workloadOps.aguardandoControladorObservarMudanca":
    "Waiting for the controller to observe the change.",
  "be.workloadOps.atualizandoReplicasNovaRevisao": "Updating the replicas to the new revision.",
  "be.workloadOps.concluidaSAtivaS":
    "{updated} of {desired} completed, {ready} active, {available} failed.",
  "be.workloadOps.concluido": "Completed.",
  "be.workloadOps.concluidoExecucaoOesSucesso":
    "Completed: {updated} of {desired} run(s) succeeded.",
  "be.workloadOps.deDisponiveis": "{available} of {desired} available.",
  "be.workloadOps.deploymentEstaPausadoReiniciar":
    "The Deployment is paused: restarting would have no effect until it is resumed. Nothing was written.",
  "be.workloadOps.escalaPedidaReplicaS":
    "Scale requested: from {current} to {replicas} replica(s). The controller still has to act: follow the rollout.",
  "be.workloadOps.estaOperacaoNaoEsta":
    "This operation is not available for this kind of resource.",
  "be.workloadOps.estrategiaOndeleteSoAtualiza":
    "The OnDelete strategy only updates when Pods are deleted: there is no rollout to follow.",
  "be.workloadOps.falha": "Failure: {p1}",
  "be.workloadOps.falhou": "Failed: {p1}",
  "be.workloadOps.hpaControlaReplicasDeste":
    "An HPA controls this resource's replicas and may undo the change. Confirm to scale anyway. Nothing was written.",
  "be.workloadOps.jobEstaSuspenso": "The Job is suspended.",
  "be.workloadOps.jobNaoTerminou": "the Job has not finished",
  "be.workloadOps.minMax": "min. {p1} · max. {p2}",
  "be.workloadOps.naoFoiPossivelListar":
    "Could not list HPAs: it is not possible to know whether an HPA controls the replicas.",
  "be.workloadOps.naoFoiPossivelVerificar":
    "Could not check whether an HPA controls the replicas. Confirm to scale anyway. Nothing was written.",
  "be.workloadOps.nosAtualizados": "{updated} of {desired} nodes updated.",
  "be.workloadOps.numeroReplicasMudouCluster":
    "The number of replicas changed in the cluster (now {current}, you saw {from}). Reload and redo the operation. Nothing was written.",
  "be.workloadOps.numeroReplicasPrecisaEstar":
    "The number of replicas must be between 0 and 10000.",
  "be.workloadOps.recursoJaEstaConfigurado":
    "The resource is already set to {replicas} replica(s).",
  "be.workloadOps.reinicioPedidoControladorCriara":
    "Restart requested: the controller will create new Pods. Follow the rollout.",
  "be.workloadOps.replicaSAntigaS": "{p1} old replica(s) waiting to stop.",
  "be.workloadOps.replicasAtualizadas": "{updated} of {desired} replicas updated.",
  "be.workloadOps.replicasDisponiveis": "{available} of {updated} replicas available.",
  "be.workloadOps.replicasProntas": "{ready} of {desired} replicas ready.",
  "be.workloadOps.rolloutConcluido": "Rollout complete.",
  "be.workloadOps.rolloutEstaPausado": "The rollout is paused.",
  "be.workloadOps.semPermissaoListarHpas":
    "No permission to list HPAs: it is not possible to know whether an HPA controls the replicas.",
  "be.workspace.algumaPreferenciaNaoSegue":
    "Some preference does not follow the workspace rules and was not exported. Nothing was written.",
  "be.workspace.aliasIdentificacaoForaForma": "alias with an identification of the wrong shape",
  "be.workspace.aliasTextoForaRegras": "alias with text outside the rules",
  "be.workspace.arquivoContemMaterialChave":
    "The file contains key or certificate material (PEM block). Nothing was imported.",
  "be.workspace.arquivoNaoJsonLegivel":
    "The file is not readable JSON (corrupted, incomplete, binary or in the wrong format). Nothing was imported.",
  "be.workspace.arquivoNaoWorkspaceDimkube":
    'The file is not a DimKube workspace: the format "{format}" and the version (from 1) are missing. Nothing was imported.',
  "be.workspace.arquivoPassaLimiteKib":
    "The file is over the limit of {p1} KiB and was not read. Nothing was imported.",
  "be.workspace.arquivoTemCampoEsquema":
    "The file has a field that schema {workspaceVersion} does not know ({path}). Nothing was imported.",
  "be.workspace.arquivoTemCampoProibido":
    "The file has a forbidden field ({path}): workspaces do not carry tokens, certificates, Secrets, commands, logs or terminal history. Nothing was imported.",
  "be.workspace.atalhoForaRegras": "shortcut outside the rules",
  "be.workspace.campoEstaFormatoInvalido":
    "The field {field} is in an invalid format. Nothing was imported.",
  "be.workspace.conexaoSemCorNem": "connection with neither color nor favorite",
  "be.workspace.corFavoritoForaRegras": "color or favorite outside the rules",
  "be.workspace.entradasAlemLimiteSecao": "entries beyond the section's limit",
  "be.workspace.escolhaMenosParteExportar": "Choose at least one part to export.",
  "be.workspace.estaPreVisualizacaoNao": "This preview is no longer valid. Open the import again.",
  "be.workspace.idiomaDesconhecido": "unknown language",
  "be.workspace.naoFoiPossivelGerar": "Could not generate the workspace.",
  "be.workspace.naoFoiPossivelLer": "Could not read the file.",
  "be.workspace.naoHaNadaAlterar": "There is nothing to change: the workspace is already applied.",
  "be.workspace.nomeCampoInvalido": "invalid field name",
  "be.workspace.nomeWorkspaceDeveTer":
    "The workspace name must have up to {maxTitleChars} characters, without control or text-direction characters.",
  "be.workspace.preferenciasMudaramDesdePre":
    "The preferences changed since the preview. Open the import again to check.",
  "be.workspace.tabelaColunasForaRegras": "table with columns outside the rules",
  "be.workspace.temaDesconhecido": "unknown theme",
  "be.workspace.workspaceDimkube": "DimKube workspace",
  "be.workspace.workspaceFoiGravadoVersao":
    "The workspace was written by a newer version of DimKube (schema {version}; this one understands up to {workspaceVersion}). Nothing was imported.",
  "be.workspace.workspaceNaoTrazNenhuma":
    "The workspace brings no part to import (appearance, columns, shortcuts, aliases or colors and favorites). Nothing was imported.",
  "be.workspace.workspacePassariaLimiteKib":
    "The workspace would go over the limit of {p1} KiB. Uncheck some part.",
  "be.helm.somenteLeitura":
    "Helm releases are read-only here: changing or deleting a release record corrupts the release. Nothing was changed.",
  "be.helm.revisoesGuardadas": "Stored revisions: {p1}",
  "be.watch.semAtualizacaoContinuaReleases": "Helm releases have no live updates: use Refresh.",
  "be.protection.contextoEstaModoSomente":
    "The context {name} is read-only. Nothing was sent to the cluster.",
  "be.protection.contextoEstaProtegidoDesbloqueie":
    "The context {name} is protected. Unlock it for a limited time to change the cluster or open terminals in it. Nothing was sent to the cluster.",
  "be.protection.prazoDesbloqueioInvalido": "Invalid unlock period.",
  "be.protection.soContextoProtegidoPode": "Only a protected context can be unlocked.",
  "be.portForward.estePortForwardProcurandoOutro":
    "This port-forward is looking for another ready Pod of the Service. Try again in a moment.",
  "be.portForward.podDeixouExistir": "The Pod no longer exists.",
  "be.portForward.podFoiRecriadoMesmo": "The Pod was recreated with the same name (another UID).",
  "be.portForward.podEstavaSendoExcluido": "The Pod was being deleted.",
  "be.portForward.serviceTrocouPodVezes":
    "The Service moved to another Pod {p1} times in less than {p2} s: the port-forward stopped following it. Check what is taking it down.",
  "be.portForward.podServiceIndicaMesmo":
    "The Pod the Service points to is the same one that just went away.",
  "be.portForward.nenhumPodProntoServiceApareceu":
    "No ready Pod of the Service showed up in {p1} attempts. The port-forward was ended instead of searching forever. Last answer: {last}",
  "be.portForward.podTrocouDuasVezes":
    "The Pod changed twice while the connection was opening: try again.",
  "be.portForward.estaProcurandoOutroPodConexaoRecusada":
    "The port-forward is looking for another ready Pod of the Service: the connection was refused.",
  "be.portForward.soServicePodeSerSeguido":
    "Only a Service can be followed: a Pod is always the same Pod.",
  "be.portForward.portForwardSalvoDesconhecido": "Unknown or already removed saved port-forward.",
  "be.portForward.contextoPortForwardSalvoNaoCarregado":
    "The context of this saved port-forward is not loaded. Import its kubeconfig again or remove the saved one.",
  "be.portForward.confirmeUidAntesIniciar":
    "Confirm the UID of the Pod that will receive the traffic before starting.",
  "be.preferences.limitePortForwardsSalvos":
    "The limit of {maxSaved} saved port-forwards was reached. Remove one before saving another.",
  "be.preferences.portForwardJaSalvo": "This port-forward is already saved.",
  "be.savedForwards.nomeSalvoDeveTer":
    "The name of the saved port-forward must have 1 to {maxAliasChars} characters, with no control or text-direction characters.",
  "be.savedForwards.identificacaoContextoInvalida":
    "Invalid context identification for the saved port-forward.",
  "be.savedForwards.namespaceNomeInvalido": "Invalid namespace or name for the saved port-forward.",
} as const;
