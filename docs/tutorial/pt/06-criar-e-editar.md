# Criar, editar YAML e patch

[← Índice dos tutoriais](README.md)

## Criar um recurso

Clique em **Novo recurso**, escolha o contexto e escreva o YAML. Use **Validar no servidor (dry-run)**, que não grava
nada, depois **Criar…** e **Criar no cluster**.

![Criação de um ConfigMap com confirmação](../../images/tutorial/pt/19-criar-recurso.png)

Em janelas baixas a tela rola com a roda do mouse até o botão **Criar…**.

## Editar o YAML

Na aba **YAML**, clique em **Editar YAML**. A tabela mostra o que muda. Valide no servidor antes de **Aplicar…**.

![Edição validada, pronta para aplicar](../../images/tutorial/pt/55-editar-validado.png)

Os campos que o próprio DimKube gravou antes (ao criar o objeto, ao aplicar um patch ou ao escalar) são seus: a edição
é aplicada sem pergunta, inclusive a primeira de um objeto que o DimKube criou.

Se **outra ferramenta** (como o kubectl ou o Helm) for dona de um campo que você mudou, o servidor recusa e nada é
gravado. Você pode desistir, ou marcar que entendeu e clicar em **Aplicar assumindo a propriedade**.

![Conflito de propriedade de campos](../../images/tutorial/pt/20-editar-conflito.png)

**Apagar** um campo, um item de lista ou um mapa inteiro no YAML remove-o do cluster. A mesma regra vale: se outra
ferramenta também é dona do que você apagou, ou se o cluster não registra um dono, aparece o conflito e nada é removido
até você assumir. Um campo com valor padrão (como `imagePullPolicy`) volta preenchido pelo servidor.

## Patch parcial

Para mudar um campo sem editar o YAML inteiro, clique em **Patch parcial** na aba **YAML**, escreva o trecho em JSON,
valide no servidor e confirme.

![Patch validado e pronto para confirmar](../../images/tutorial/pt/49-patch-confirmar.png)

![Patch aplicado](../../images/tutorial/pt/50-patch-aplicado.png)

## Objetos gerenciados pelo Argo CD ou pelo Flux

Quando o objeto traz a marca de uma Application do Argo CD ou de uma Kustomization ou HelmRelease do Flux, o detalhe
mostra um aviso com o nome do dono. O mesmo aviso aparece antes de aplicar, enviar um patch, escalar, reiniciar,
reverter ou excluir; na exclusão em lote, a confirmação diz quantos itens são marcados.

**Observado** é o que o objeto informa. **Hipótese** é o que pode acontecer: uma mudança manual pode ser revertida ou
divergir do Git. O aviso não bloqueia nada; para impedir escritas, use a proteção de contextos.

A falta do aviso não garante que ninguém gerencia o objeto: instalações do Argo CD que marcam os objetos só por label
não aparecem, e Pods e outros objetos criados por controladores não herdam o aviso. Em uma aba restaurada ou aberta por
uma relação, carregue os detalhes para conferir. O console `kubectl` e os terminais não mostram o aviso.

---

[← Índice dos tutoriais](README.md)
