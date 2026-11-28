# Saúde, console kubectl e diagnóstico

[← Índice dos tutoriais](README.md)

## Saúde dos contextos

![Resumo de saúde por contexto](../../images/tutorial/pt/28-saude.png)

**Ver problemas** lista os objetos. **OBSERVADO** é o que o cluster respondeu; **HIPÓTESE** é algo a conferir, não uma
causa confirmada.

![Lista de problemas observados](../../images/tutorial/pt/29-saude-problemas.png)

## Console kubectl

1. Clique em **Localizar kubectl**.
2. Escolha a conexão e o namespace.
3. Escreva o comando **sem** a palavra `kubectl`, por exemplo `get pods`.
4. Clique em **Mostrar comando**, confira o destino e clique em **Executar**.

![Console kubectl com a saída de get pods](../../images/tutorial/pt/30-console.png)

Só comandos de leitura são aceitos, e pipes, redirecionamentos e variáveis não são interpretados.

## Quando algo não conecta

Em **Diagnóstico**, confira o que existe no seu computador e clique em **Diagnosticar** para testar o caminho até o
cluster, etapa por etapa.

![Diagnóstico de dependências e conectividade](../../images/tutorial/pt/32-diagnostico.png)

---

[← Índice dos tutoriais](README.md)
