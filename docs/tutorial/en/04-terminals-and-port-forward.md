# Terminals and port-forward

[← Tutorial index](README.md)

The **Actions** tab of a Pod holds the terminal and port-forward.

![Actions tab of a Pod](../../images/tutorial/en/11-acoes.png)

## Terminal in a container

Choose the container and shell and click **Open terminal in the container**.

![Commands inside a container](../../images/tutorial/en/12-terminal-container.png)

This terminal is **not read-only**: what you type runs inside the container.

## Open a port-forward

1. Click **Check ports and target** and pick the Pod port.
2. Enter the local port.
3. Optionally name it and click **Save this port-forward**.
4. Click **Open port-forward**.

![Port-forward form](../../images/tutorial/en/13-port-forward-abrir.png)

## Follow your port-forwards

The **Port-forwards** screen lists open and saved ones. You can test the access and close each one.

![Open and saved port-forwards](../../images/tutorial/en/14-port-forwards.png)

The port is reachable only from your computer. A saved port-forward never starts on its own.

## Local terminal

The **Terminal** button opens a shell **on your computer**, with your permissions. A `kubectl delete` there skips
DimKube's confirmations.

![Local terminal](../../images/tutorial/en/31-terminal-local.png)

---

[← Tutorial index](README.md)
