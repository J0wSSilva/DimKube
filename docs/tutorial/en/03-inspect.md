# Details, relations, YAML, events and logs

[← Tutorial index](README.md)

Click a name, or select the row and press `Enter`. The resource opens in a tab. Click **Load details and events** to read
its current state; the tab does not refresh on its own.

![Overview of a Pod](../../images/tutorial/en/06-detalhe.png)

## Relations

**Load relations** shows who owns the object, what it controls and what the Pod uses (ServiceAccount, ConfigMaps,
volumes). Each one can be opened.

![The owner of a Pod](../../images/tutorial/en/07-relacoes.png)

## YAML

![YAML of a Pod](../../images/tutorial/en/08-yaml.png)

## Events

Events often explain why something does not start.

![Events of a Pod](../../images/tutorial/en/09-eventos.png)

## Logs

1. On the **Logs** tab, click **Load sources** and choose the containers.
2. Tick **Timestamps** if you want the histogram.
3. Click **Read logs**.

![Logs with histogram and levels](../../images/tutorial/en/10-logs.png)

Filter by text, hide levels, use **Pause screen** to read calmly and export the shown lines. On a Deployment or
ReplicaSet, logs from several Pods appear together.

---

[← Tutorial index](README.md)
