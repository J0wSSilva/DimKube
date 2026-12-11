import type { Relation, RelationSection, RelationsSnapshot, ResourceRef } from "../types";
import { resourceRefKey } from "./resources.ts";

const STATES = ["found", "missing", "uid-mismatch", "denied", "unavailable", "skipped"];
/** The names a Pod spec writes; only the references section carries these. */
const SPEC_VIA = [
  "spec.serviceAccountName",
  "spec.imagePullSecrets",
  "spec.volumes",
  "spec.containers.env",
  "spec.containers.envFrom",
];
const VIA = ["ownerReferences", "spec.selector", "spec.podSelector", "scaleTargetRef", ...SPEC_VIA];
const SECTIONS = ["owners", "owned", "selected", "target", "references"];
/** What a Pod spec can name; a Secret is only ever listed by name, never read. */
const REFERENCED = ["ConfigMap", "Secret", "PersistentVolumeClaim", "ServiceAccount"];
/** Most items a section lists; the backend caps lists below this and reports the rest. */
export const MAX_RELATIONS = 200;

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const nullableString = (value: unknown) => value === null || typeof value === "string";

/**
 * A relation names an object of the target's connection. Its namespace is the target's, or
 * none for a cluster-scoped object, and only a found relation carries a reference, which must
 * describe exactly that object.
 */
function relation(value: unknown, target: ResourceRef): value is Relation {
  if (
    !object(value) ||
    typeof value.kind !== "string" ||
    typeof value.name !== "string" ||
    !nullableString(value.namespace) ||
    (value.namespace !== null && value.namespace !== target.namespace) ||
    !nullableString(value.uid) ||
    typeof value.state !== "string" ||
    !STATES.includes(value.state) ||
    typeof value.via !== "string" ||
    !VIA.includes(value.via) ||
    typeof value.controller !== "boolean"
  )
    return false;
  if (value.reference === null) return value.state !== "found";
  const ref = value.reference;
  return (
    value.state === "found" &&
    object(ref) &&
    ref.connectionId === target.connectionId &&
    typeof ref.group === "string" &&
    typeof ref.version === "string" &&
    ref.version.length > 0 &&
    typeof ref.resource === "string" &&
    ref.resource.length > 0 &&
    ref.namespace === value.namespace &&
    ref.name === value.name &&
    typeof ref.name === "string" &&
    ref.name.length > 0 &&
    ref.uid === value.uid &&
    typeof ref.uid === "string" &&
    ref.uid.length > 0
  );
}

/**
 * A reference written in a Pod spec: a name, never an identity claimed by the spec. A Secret is
 * skipped, with no UID and nothing to open; the other kinds are read, so they are found with their
 * reference or missing, denied or unavailable; none can be a recreated owner.
 */
function declared(item: Relation): boolean {
  if (
    !SPEC_VIA.includes(item.via) ||
    item.controller ||
    !REFERENCED.includes(item.kind) ||
    item.state === "uid-mismatch"
  )
    return false;
  if (item.kind === "Secret")
    return item.state === "skipped" && item.uid === null && item.reference === null;
  return item.state !== "skipped";
}

function section(value: unknown, target: ResourceRef): value is RelationSection {
  return (
    object(value) &&
    typeof value.id === "string" &&
    SECTIONS.includes(value.id) &&
    Array.isArray(value.items) &&
    value.items.length <= MAX_RELATIONS &&
    value.items.every((item) => relation(item, target)) &&
    typeof value.truncated === "boolean" &&
    nullableString(value.note) &&
    nullableString(value.error) &&
    typeof value.denied === "boolean" &&
    // A failed section lists nothing; a denied one is a failed one.
    (value.error === null ? !value.denied : value.items.length === 0 && !value.truncated) &&
    (value.id === "references"
      ? value.items.every(declared)
      : // Nothing but a reference lists a name the spec wrote.
        value.items.every((item: Relation) => !SPEC_VIA.includes(item.via)) &&
        // Dependents and selections are always found objects.
        (value.id === "owners" ||
          value.items.every((item: Relation) => item.state === "found" && item.reference !== null)))
  );
}

/** Reject relations for another object, connection or namespace before they are shown. */
export function parseRelations(value: unknown, target: ResourceRef): RelationsSnapshot {
  if (
    !object(value) ||
    !object(value.reference) ||
    resourceRefKey(value.reference as ResourceRef) !== resourceRefKey(target) ||
    !Array.isArray(value.sections) ||
    value.sections.length < 1 ||
    value.sections.length > SECTIONS.length ||
    !value.sections.every((item) => section(item, target)) ||
    new Set((value.sections as RelationSection[]).map((item) => item.id)).size !==
      value.sections.length
  ) {
    throw new Error("Resposta de relações incompatível com o destino.");
  }
  return value as RelationsSnapshot;
}
