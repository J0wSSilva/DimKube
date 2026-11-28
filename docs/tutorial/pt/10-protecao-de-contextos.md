# Proteger contextos importantes

[← Índice dos tutoriais](README.md)

Em **Proteção de contextos**, escolha para cada um:

| Opção               | O que acontece                                                              |
| ------------------- | --------------------------------------------------------------------------- |
| **Normal**          | Alterações pedem a confirmação de sempre                                    |
| **Protegido**       | Alterar, abrir terminal ou port-forward só depois de desbloquear, por prazo |
| **Somente leitura** | Alterações nunca são enviadas                                               |

![Contexto marcado como Protegido](../../images/tutorial/pt/37-protecao.png)

Com o contexto protegido, os botões explicam por que estão bloqueados.

![Ações bloqueadas em um contexto protegido](../../images/tutorial/pt/38-protegido-bloqueia.png)

A proteção evita enganos dentro do DimKube. Ela não substitui as permissões (RBAC) do cluster nem vale para um
`kubectl` usado fora do aplicativo.

---

[← Índice dos tutoriais](README.md)
