# Terminais e port-forward

[← Índice dos tutoriais](README.md)

A aba **Ações** de um Pod reúne o terminal e o port-forward.

![Aba Ações de um Pod](../../images/tutorial/pt/11-acoes.png)

## Terminal no container

Escolha o container e o shell e clique em **Abrir terminal no container**.

![Comandos dentro de um container](../../images/tutorial/pt/12-terminal-container.png)

Este terminal **não é somente leitura**: o que você digitar vale dentro do container.

## Abrir um port-forward

1. Clique em **Verificar portas e destino** e escolha a porta do Pod.
2. Informe a porta local.
3. Opcional: dê um nome e clique em **Salvar este port-forward**.
4. Clique em **Abrir port-forward**.

![Formulário de port-forward](../../images/tutorial/pt/13-port-forward-abrir.png)

## Acompanhar os port-forwards

A tela **Port-forwards** mostra os abertos e os salvos. **Testar acesso** confere a porta e **Encerrar** a libera.

![Port-forwards abertos e salvos](../../images/tutorial/pt/14-port-forwards.png)

A porta fica acessível só no seu computador. Um port-forward salvo nunca inicia sozinho.

## Terminal local

O botão **Terminal** abre um shell **no seu computador**, com as suas permissões. Um `kubectl delete` ali não passa
pelas confirmações do DimKube.

![Terminal local](../../images/tutorial/pt/31-terminal-local.png)

---

[← Índice dos tutoriais](README.md)
