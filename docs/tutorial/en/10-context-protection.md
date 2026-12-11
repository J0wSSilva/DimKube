# Protect important contexts

[← Tutorial index](README.md)

Under **Context protection**, choose for each one:

| Option        | What happens                                                             |
| ------------- | ------------------------------------------------------------------------ |
| **Normal**    | Changes ask for the usual confirmation                                   |
| **Protected** | Changes, terminals and port-forward only after unlocking, for a set time |
| **Read-only** | Changes are never sent                                                   |

![A context marked as Protected](../../images/tutorial/en/37-protecao.png)

On a protected context, the buttons explain why they are blocked.

![Blocked actions on a protected context](../../images/tutorial/en/38-protegido-bloqueia.png)

Protection prevents mistakes inside DimKube. It does not replace the cluster's permissions (RBAC) and does not apply to
`kubectl` used outside the app.

---

[← Tutorial index](README.md)
