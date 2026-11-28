# Aumentar réplicas, reiniciar e reverter

[← Índice dos tutoriais](README.md)

Abra um Deployment ou StatefulSet, vá em **Ações** e clique em **Carregar estado para operar**.

![Lista de Deployments](../../images/tutorial/pt/15-deployments.png)

![Operações de um Deployment com aviso de HPA](../../images/tutorial/pt/16-operacoes.png)

Ao escalar, confira o alvo. Se um HPA controla as réplicas, ele pode desfazer a mudança, e o app pede que você
confirme que entendeu.

![Confirmação de escala](../../images/tutorial/pt/17-escalar-confirmar.png)

Depois de **Escalar no cluster**, o app mostra o resultado.

![Resultado depois de escalar](../../images/tutorial/pt/43-escalar-feito.png)

Para recriar os Pods sem mudar a configuração, clique em **Reiniciar…**, confira o alvo e confirme em **Reiniciar no
cluster**.

![Confirmação de reinício](../../images/tutorial/pt/44-reiniciar-confirmar.png)

**Ver histórico de revisões** permite voltar o template do Pod de um Deployment a uma revisão anterior.

![Histórico de revisões](../../images/tutorial/pt/18-historico.png)

Para voltar a uma versão anterior, clique em **Reverter…** na revisão desejada, confira o alvo e confirme em **Reverter no
cluster**.

![Confirmação de reversão](../../images/tutorial/pt/45-reverter-confirmar.png)

![Resultado da reversão](../../images/tutorial/pt/46-revertido.png)

---

[← Índice dos tutoriais](README.md)
