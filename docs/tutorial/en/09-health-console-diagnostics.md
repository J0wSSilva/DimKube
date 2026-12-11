# Health, kubectl console and diagnostics

[← Tutorial index](README.md)

## Health of your contexts

![Health summary per context](../../images/tutorial/en/28-saude.png)

**Show problems** lists the objects. What is marked as observed came from the cluster; a hypothesis is something to check,
not a confirmed cause.

![Observed problems](../../images/tutorial/en/29-saude-problemas.png)

## kubectl console

1. Click **Locate kubectl**.
2. Choose the connection and namespace.
3. Type the command **without** the word `kubectl`, for example `get pods`.
4. Click **Show command**, check the target and click **Run**.

![kubectl console showing get pods](../../images/tutorial/en/30-console.png)

Only read commands are accepted, and pipes, redirections and variables are not interpreted.

## When something does not connect

Under **Diagnostics**, check what exists on your computer and click **Diagnose** to test the path to the cluster, step by
step.

![Dependency and connectivity diagnostics](../../images/tutorial/en/32-diagnostico.png)

---

[← Tutorial index](README.md)
