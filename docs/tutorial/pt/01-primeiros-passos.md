# Primeiros passos e conexão

[← Índice dos tutoriais](README.md)

## Antes de começar

Você precisa de:

- um arquivo kubeconfig (normalmente `~/.kube/config`) com acesso a um cluster;
- o DimKube compilado: siga [Build from a clean checkout](../../../README.md#build-from-a-clean-checkout), pois ainda não há
  instalador publicado;
- opcional: o `kubectl` instalado, usado pelo console e pelos terminais de container.

Só o Windows 11 foi testado. Veja a [matriz de compatibilidade](../../COMPATIBILIDADE.md).

## Confiar no kubeconfig

Um kubeconfig pode executar programas no seu computador para fazer login. Por isso o DimKube pergunta antes. Confira as
origens listadas e clique em **Confiar e conectar**.

![Aviso de confiança com o botão Confiar e conectar](../../images/tutorial/pt/01-confiar.png)

A confiança vale para o arquivo inteiro e só até você fechar o aplicativo. Para trazer outro kubeconfig, abra **Ações
dos contextos** na barra lateral.

## Ver os recursos

Os blocos à esquerda são os contextos: clique para incluir ou tirar um da lista. A barra de baixo diz se cada um
respondeu e qual é a versão do Kubernetes. Se um cluster falhar, os outros continuam aparecendo.

![Lista de Pods de dois contextos](../../images/tutorial/pt/02-lista.png)

## Marcar os contextos

Em **Cores e favoritos**, dê uma cor a cada contexto e marque os preferidos com a estrela. Em **Aliases de ambiente**,
dê um apelido. Em **Ações dos contextos**, importe, recarregue ou renove a autenticação.

![Contexto favorito e contexto com cor](../../images/tutorial/pt/36-contextos.png)

---

[← Índice dos tutoriais](README.md)
