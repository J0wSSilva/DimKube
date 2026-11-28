# Security policy

DimKube runs on your machine with your own Kubernetes credentials. A flaw in it can send a command to the wrong cluster, leak a credential, or run something you did not mean to run, so please report problems privately and give us time to fix them.

## Reporting a vulnerability

**Do not open a public issue, pull request or discussion for a vulnerability.**

Report it through GitHub private vulnerability reporting, which only the maintainer can read:

<https://github.com/J0wSSilva/DimKube/security/advisories/new>

Availability of this channel: it is GitHub private vulnerability reporting, which exists only on a public repository with the feature turned on. If the link answers with "404", the channel is not open yet.

Until it opens, or if it ever stops working, open a public issue that says only "I need a private channel for a security report" and contains **no technical detail**. The maintainer answers there and arranges a private route. No other contact is published here on purpose: this file never lists an address the maintainer did not confirm.

A useful report includes:

- the DimKube version or commit and the Windows build you used;
- what you did, what you expected and what happened;
- a minimal reproduction with synthetic data;
- what an attacker needs (a malicious kubeconfig, a malicious cluster, a local process, and so on).

**Never send** a real kubeconfig, token, certificate, private key or Secret value, not even to us. Redact them or replace them with synthetic values.

## What to expect

DimKube is maintained by one person, so these are goals and not a service level:

- an acknowledgement within a week;
- an assessment and a plan, or a reason why it is not a vulnerability, within a month;
- a fix and a coordinated disclosure, crediting you if you want to be credited.

## Supported versions

Only the latest pre-release, 0.1.0, and `main` receive security fixes. Fixes land on `main` and go out in the next version.

## Scope

In scope: the application code in this repository, including the IPC commands between the interface and the Rust backend, kubeconfig handling and credential-plugin trust, the `kubectl` console, container and local terminals, port-forward, the handling of Secrets, and the preferences and workspace files.

Out of scope: vulnerabilities in Kubernetes, in your cluster or its RBAC, in `kubectl` or a credential plugin you chose to trust, and in third-party dependencies that do not affect DimKube (report those upstream). Findings that need a kubeconfig you already trusted to run its plugin are expected behaviour: the trust prompt tells you that trusting a kubeconfig lets it run local programs.

## What we have already reviewed

The authors reviewed the code for security on 1 November 2026. It is not an independent audit, and it does not cover features added after that date.
DimKube has no auto-updater, no telemetry and no DimKube server.
