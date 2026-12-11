# Scale, restart and roll back

[← Tutorial index](README.md)

Open a Deployment or StatefulSet, go to **Actions** and click **Load state to operate**.

![Deployment list](../../images/tutorial/en/15-deployments.png)

![Deployment operations with an HPA warning](../../images/tutorial/en/16-operacoes.png)

When scaling, check the target. If an HPA controls the replicas it may undo your change, and the app asks you to confirm
you understand.

![Scale confirmation](../../images/tutorial/en/17-escalar-confirmar.png)

After **Scale in the cluster**, the app shows the result.

![Result after scaling](../../images/tutorial/en/43-escalar-feito.png)

To recreate the Pods without changing the configuration, click **Restart…**, check the target and confirm with
**Restart in the cluster**.

![Restart confirmation](../../images/tutorial/en/44-reiniciar-confirmar.png)

**View revision history** lets you return a Deployment's Pod template to an earlier revision.

![Revision history](../../images/tutorial/en/18-historico.png)

To go back to an earlier version, click **Roll back…** on the revision you want, check the target and confirm with **Roll
back in the cluster**.

![Rollback confirmation](../../images/tutorial/en/45-reverter-confirmar.png)

![Rollback result](../../images/tutorial/en/46-revertido.png)

---

[← Tutorial index](README.md)
