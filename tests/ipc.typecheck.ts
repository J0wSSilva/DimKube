import { invokeCommand } from "../src/lib/ipc";

// Compile-only assertions. Never invoke native commands from Node tests.
export function checkCommandContracts() {
  // @ts-expect-error Unknown commands cannot cross the application boundary.
  void invokeCommand("list_secret_values");
  // @ts-expect-error The list command requires its typed request envelope.
  void invokeCommand("list_resources", { kind: "pods", contexts: [], namespace: null });
  void invokeCommand("list_resources", {
    // @ts-expect-error Unknown kinds are rejected before IPC.
    request: { kind: "unsupported-resources", contexts: [], namespace: null },
  });
  void invokeCommand("list_resources", {
    request: { kind: "ingresses", contexts: ["connection-a"], namespace: "team-a" },
    ticket: { lane: "foreground", generation: 1 },
  });
  void invokeCommand("list_resources", {
    request: { kind: "networkpolicies", contexts: ["connection-a"], namespace: "team-a" },
    ticket: { lane: "foreground", generation: 1 },
  });
  void invokeCommand("list_resources", {
    request: { kind: "configmaps", contexts: ["connection-a"], namespace: "team-a" },
    ticket: { lane: "foreground", generation: 1 },
  });
  void invokeCommand("list_resources", {
    request: { kind: "secrets", contexts: ["connection-a"], namespace: "team-a" },
    ticket: { lane: "foreground", generation: 1 },
  });
  // @ts-expect-error Connection IDs must be strings.
  void invokeCommand("trust_connections", { ids: [123] });
  // @ts-expect-error The result type follows the command, not a call-site assertion.
  const wrong: Promise<string> = invokeCommand("list_connections");
  void wrong;
}

export function serviceAccountContract() {
  void invokeCommand("list_resources", {
    request: { kind: "serviceaccounts", contexts: ["connection-a"], namespace: "team-a" },
    ticket: { lane: "foreground", generation: 1 },
  });
}

export function persistentVolumeClaimContract() {
  void invokeCommand("list_resources", {
    request: { kind: "persistentvolumeclaims", contexts: ["connection-a"], namespace: "team-a" },
    ticket: { lane: "foreground", generation: 1 },
  });
}

export function persistentVolumeContract() {
  void invokeCommand("list_resources", {
    request: { kind: "persistentvolumes", contexts: ["connection-a"], namespace: null },
    ticket: { lane: "foreground", generation: 1 },
  });
}

export function storageClassContract() {
  void invokeCommand("list_resources", {
    request: { kind: "storageclasses", contexts: ["connection-a"], namespace: null },
    ticket: { lane: "foreground", generation: 1 },
  });
}

export function horizontalPodAutoscalerContract() {
  void invokeCommand("list_resources", {
    request: { kind: "horizontalpodautoscalers", contexts: ["connection-a"], namespace: "team-a" },
    ticket: { lane: "foreground", generation: 1 },
  });
}

export function podDisruptionBudgetContract() {
  void invokeCommand("list_resources", {
    request: { kind: "poddisruptionbudgets", contexts: ["connection-a"], namespace: "team-a" },
    ticket: { lane: "foreground", generation: 1 },
  });
}

export function roleContract() {
  void invokeCommand("list_resources", {
    request: { kind: "roles", contexts: ["connection-a"], namespace: "team-a" },
    ticket: { lane: "foreground", generation: 1 },
  });
}

export function clusterRoleContract() {
  void invokeCommand("list_resources", {
    request: { kind: "clusterroles", contexts: ["connection-a"], namespace: null },
    ticket: { lane: "foreground", generation: 1 },
  });
}

export function roleBindingContract() {
  void invokeCommand("list_resources", {
    request: { kind: "rolebindings", contexts: ["connection-a"], namespace: "team-a" },
    ticket: { lane: "foreground", generation: 1 },
  });
}

export function clusterRoleBindingContract() {
  void invokeCommand("list_resources", {
    request: { kind: "clusterrolebindings", contexts: ["connection-a"], namespace: null },
    ticket: { lane: "foreground", generation: 1 },
  });
}

export function eventContract() {
  void invokeCommand("list_resources", {
    request: { kind: "events", contexts: ["connection-a"], namespace: "team-a" },
    ticket: { lane: "foreground", generation: 1 },
  });
}

export function crdContract() {
  void invokeCommand("list_resources", {
    request: { kind: "customresourcedefinitions", contexts: ["connection-a"], namespace: null },
    ticket: { lane: "foreground", generation: 1 },
  });
}
