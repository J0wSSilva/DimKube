# Getting started and connecting

[← Tutorial index](README.md)

## Before you start

You need:

- a kubeconfig file (usually `~/.kube/config`) with access to a cluster;
- a build of DimKube: follow [Build from a clean checkout](../../../README.md#build-from-a-clean-checkout), as there is no
  published installer yet;
- optionally `kubectl`, used by the console and by container terminals.

Only Windows 11 has been tested. See the [compatibility matrix](../../COMPATIBILIDADE.md) (in Portuguese). To switch the app to
English, open Preferences with `Ctrl+,`.

## Trust the kubeconfig

A kubeconfig can run programs on your computer to sign in, so DimKube asks first. Check the listed sources and click
**Trust and connect**.

![Trust prompt with the Trust and connect button](../../images/tutorial/en/01-confiar.png)

Trust covers the whole file and lasts until you close the app. To bring in another kubeconfig, open **Context actions** in
the sidebar.

## See your resources

The blocks on the left are contexts: click to add or remove one from the list. The bottom bar says whether each one
answered and which Kubernetes version it runs. If one cluster fails, the others still show up.

![Pods from two contexts](../../images/tutorial/en/02-lista.png)

## Mark your contexts

In **Colors and favorites**, give each context a color and star the ones you use most. In **Environment aliases**, give
it a nickname. In **Context actions**, import, reload or renew authentication.

![A favorite context and a colored context](../../images/tutorial/en/36-contextos.png)

---

[← Tutorial index](README.md)
