# DimKube tutorials

[Leia em português](../pt/README.md)

One tutorial per feature, with screens from the app itself connected to two disposable test clusters (`loja-dev` and `loja-prod`). Names created inside the clusters are in Portuguese.

> DimKube acts with **your** credentials. Creating, editing, scaling or deleting changes the real cluster. Learn on a test cluster.

## Features

1. [Getting started and connecting](01-getting-started.md)
2. [Browse, search and filter](02-browse-and-filter.md)
3. [Details, relations, YAML, events and logs](03-inspect.md)
4. [Terminals and port-forward](04-terminals-and-port-forward.md)
5. [Scale, restart and roll back](05-scale-restart-rollback.md)
6. [Create, edit YAML and patch](06-create-and-edit.md)
7. [Delete and run a CronJob](07-delete-and-jobs.md)
8. [Secrets, CRDs and Helm](08-secrets-crds-helm.md)
9. [Health, kubectl console and diagnostics](09-health-console-diagnostics.md)
10. [Protect important contexts](10-context-protection.md)
11. [Shortcuts, split view and preferences](11-shortcuts-and-preferences.md)

## Every resource kind

| Group                                                 | Kinds                                                                                       |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| [Workloads](recursos/01-workloads.md)                 | Pods, Deployments, StatefulSets, ReplicaSets, DaemonSets, Jobs, CronJobs, PodTemplates      |
| [Cluster](recursos/02-cluster.md)                     | Nodes, Namespaces, Events, PriorityClasses, RuntimeClasses, Leases, CSRs                    |
| [Networking](recursos/03-networking.md)               | Services, EndpointSlices, Ingresses, NetworkPolicies, IngressClasses                        |
| [Configuration](recursos/04-configuration.md)         | ConfigMaps, Secrets, ServiceAccounts, LimitRanges, ResourceQuotas                           |
| [Storage](recursos/05-storage.md)                     | PVCs, PVs, StorageClasses, CSIDrivers, CSINodes, VolumeAttachments, VolumeAttributesClasses |
| [Availability](recursos/06-availability.md)           | HPAs, PDBs                                                                                  |
| [Access control (RBAC)](recursos/07-rbac.md)          | Roles, ClusterRoles, RoleBindings, ClusterRoleBindings                                      |
| [Extensions and admission](recursos/08-extensions.md) | CRDs, ValidatingWebhooks, MutatingWebhooks, AdmissionPolicies, AdmissionPolicyBindings      |
| [Helm](recursos/09-helm.md)                           | HelmReleases                                                                                |

## Updating the pictures

[`scripts/tutorial/capture.mjs`](../../../scripts/tutorial/capture.mjs) retakes every picture in both languages; instructions are at the top of the file. Use only the disposable clusters and look at the pictures before publishing.
