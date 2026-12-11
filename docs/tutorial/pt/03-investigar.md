# Detalhes, relações, YAML, eventos e logs

[← Índice dos tutoriais](README.md)

Clique no nome, ou selecione a linha e aperte `Enter`. O recurso abre em uma aba. Clique em **Carregar detalhes e
eventos** para ler o estado atual; a aba não se atualiza sozinha.

![Visão geral de um Pod](../../images/tutorial/pt/06-detalhe.png)

## Relações

**Carregar relações** mostra quem é dono do objeto, o que ele controla e o que o Pod usa (ServiceAccount, ConfigMaps,
volumes). Cada relação pode ser aberta.

![Dono de um Pod nas relações](../../images/tutorial/pt/07-relacoes.png)

## YAML

![YAML de um Pod](../../images/tutorial/pt/08-yaml.png)

## Eventos

Eventos costumam explicar por que algo não sobe. **Contagem** diz quantas vezes se repetiu.

![Eventos de um Pod](../../images/tutorial/pt/09-eventos.png)

## Logs

1. Na aba **Logs**, clique em **Carregar origens** e escolha os containers.
2. Marque **Timestamps** se quiser o histograma.
3. Clique em **Ler logs**.

![Logs com histograma e níveis](../../images/tutorial/pt/10-logs.png)

Filtre por texto, esconda níveis, use **Pausar tela** para ler com calma e exporte as linhas exibidas. Em um Deployment
ou ReplicaSet, os logs de vários Pods aparecem juntos.

---

[← Índice dos tutoriais](README.md)
