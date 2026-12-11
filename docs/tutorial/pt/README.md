# Tutoriais do DimKube

[Read in English](../en/README.md)

Um tutorial por funcionalidade, com telas do próprio aplicativo ligado a dois clusters de teste descartáveis (`loja-dev` e `loja-prod`).

> O DimKube age com as **suas** credenciais. Criar, editar, escalar ou excluir muda o cluster de verdade. Aprenda em um cluster de teste.

## Funcionalidades

1. [Primeiros passos e conexão](01-primeiros-passos.md)
2. [Navegar, buscar e filtrar](02-navegar-e-filtrar.md)
3. [Detalhes, relações, YAML, eventos e logs](03-investigar.md)
4. [Terminais e port-forward](04-terminais-e-port-forward.md)
5. [Aumentar réplicas, reiniciar e reverter](05-escalar-reiniciar-reverter.md)
6. [Criar, editar YAML e patch](06-criar-e-editar.md)
7. [Excluir e rodar CronJob](07-excluir-e-jobs.md)
8. [Secrets, CRDs e Helm](08-secrets-crds-helm.md)
9. [Saúde, console kubectl e diagnóstico](09-saude-console-diagnostico.md)
10. [Proteger contextos importantes](10-protecao-de-contextos.md)
11. [Atalhos, tela dividida e preferências](11-atalhos-e-preferencias.md)

## Todos os tipos de recurso

| Grupo                                             | Tipos                                                                                       |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| [Workloads](recursos/01-workloads.md)             | Pods, Deployments, StatefulSets, ReplicaSets, DaemonSets, Jobs, CronJobs, PodTemplates      |
| [Cluster](recursos/02-cluster.md)                 | Nodes, Namespaces, Events, PriorityClasses, RuntimeClasses, Leases, CSRs                    |
| [Rede](recursos/03-rede.md)                       | Services, EndpointSlices, Ingresses, NetworkPolicies, IngressClasses                        |
| [Configuração](recursos/04-configuracao.md)       | ConfigMaps, Secrets, ServiceAccounts, LimitRanges, ResourceQuotas                           |
| [Armazenamento](recursos/05-armazenamento.md)     | PVCs, PVs, StorageClasses, CSIDrivers, CSINodes, VolumeAttachments, VolumeAttributesClasses |
| [Disponibilidade](recursos/06-disponibilidade.md) | HPAs, PDBs                                                                                  |
| [Permissões (RBAC)](recursos/07-rbac.md)          | Roles, ClusterRoles, RoleBindings, ClusterRoleBindings                                      |
| [Extensões e admissão](recursos/08-extensoes.md)  | CRDs, ValidatingWebhooks, MutatingWebhooks, AdmissionPolicies, AdmissionPolicyBindings      |
| [Helm](recursos/09-helm.md)                       | HelmReleases                                                                                |

## Atualizar as imagens

O roteiro [`scripts/tutorial/capture.mjs`](../../../scripts/tutorial/capture.mjs) refaz as capturas nos dois idiomas; as instruções estão no começo do arquivo. Use só os clusters descartáveis e confira as imagens antes de publicar.
