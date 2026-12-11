# Create, edit YAML and patch

[← Tutorial index](README.md)

## Create a resource

Click **New resource**, pick the context and write the YAML. Use **Validate on the server (dry-run)**, which stores
nothing, then **Create…** and **Create in the cluster**.

![Creating a ConfigMap with confirmation](../../images/tutorial/en/19-criar-recurso.png)

In short windows the screen scrolls with the mouse wheel down to the **Create…** button.

## Edit the YAML

On the **YAML** tab, click **Edit YAML**. A table shows what changes. Validate on the server before **Apply…**.

![An edit validated and ready to apply](../../images/tutorial/en/55-editar-validado.png)

The fields DimKube itself wrote before (when it created the object, applied a patch or scaled it) are yours: the edit
is applied without a question, the first edit of an object DimKube created included.

If **another tool** (such as kubectl or Helm) owns a field you changed, the server refuses and nothing is stored. You
can give up, or tick that you understand and click **Apply taking over ownership**.

![Field ownership conflict](../../images/tutorial/en/20-editar-conflito.png)

**Deleting** a field, a list item or a whole map in the YAML removes it from the cluster. The same rule applies: if
another tool also owns what you deleted, or the cluster records no owner for it, the conflict is shown and nothing is
removed until you take over. A field with a default value (such as `imagePullPolicy`) comes back filled in by the server.

## Partial patch

To change one field without editing the whole YAML, click **Partial patch** on the **YAML** tab, write the fragment in
JSON, validate it on the server and confirm.

![A validated patch waiting for confirmation](../../images/tutorial/en/49-patch-confirmar.png)

![Applied patch](../../images/tutorial/en/50-patch-aplicado.png)

## Objects managed by Argo CD or Flux

When an object carries the mark of an Argo CD Application, or of a Flux Kustomization or HelmRelease, its detail shows a
warning with the name of the owner. The same warning appears before you apply, send a patch, scale, restart, roll back
or delete; in a batch delete, the confirmation says how many items are marked.

**Observed** is what the object says. **Hypothesis** is what may happen: a manual change may be reverted or may drift
from Git. The warning blocks nothing; to prevent writes, use context protection.

No warning does not prove that nobody manages the object: Argo CD installations that mark objects by label only are not
detected, and Pods and other objects created by controllers do not inherit the warning. In a tab that was restored or
opened from a relation, load the details to check. The `kubectl` console and the terminals show no warning.

---

[← Tutorial index](README.md)
