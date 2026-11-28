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

---

[← Índice dos tutoriais](README.md)
