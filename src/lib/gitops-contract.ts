import type { GitOpsMark, GitOpsTool } from "../types";

const TOOLS: readonly GitOpsTool[] = ["argocd", "fluxKustomization", "fluxHelmRelease"];
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** A DNS subdomain: labels joined by dots, at most 253 characters. */
const subdomain = (value: unknown) =>
  typeof value === "string" &&
  value.length <= 253 &&
  value.split(".").every((part) => LABEL.test(part));

function mark(value: unknown): value is GitOpsMark {
  if (!object(value) || !object(value.owner)) return false;
  const argo = value.tool === "argocd";
  return (
    TOOLS.includes(value.tool as GitOpsTool) &&
    subdomain(value.owner.name) &&
    (value.owner.namespace === null
      ? argo
      : typeof value.owner.namespace === "string" && LABEL.test(value.owner.namespace)) &&
    value.evidence === (argo ? "annotation" : "label") &&
    typeof value.reconcileDisabled === "boolean" &&
    (!value.reconcileDisabled || value.tool === "fluxKustomization")
  );
}

/** The GitOps marks of a detail or a row: absent, or at most one valid mark of each tool. */
export function optionalMarks(value: unknown): boolean {
  return (
    value === undefined ||
    (Array.isArray(value) &&
      value.length <= TOOLS.length &&
      value.every(mark) &&
      new Set(value.map((entry) => (entry as GitOpsMark).tool)).size === value.length)
  );
}

/** `namespace/name`, or the name alone. */
export function ownerText(entry: GitOpsMark): string {
  const { namespace, name } = entry.owner;
  return namespace === null ? name : `${namespace}/${name}`;
}

/**
 * How many of the chosen objects are marked, and how many of those carry only marks that ask not
 * to be reconciled.
 */
export function countManaged(chosen: readonly (readonly GitOpsMark[] | undefined)[]): {
  managed: number;
  disabled: number;
} {
  const marked = chosen.filter((marks) => marks !== undefined && marks.length > 0);
  return {
    managed: marked.length,
    disabled: marked.filter((marks) => marks!.every((entry) => entry.reconcileDisabled)).length,
  };
}
