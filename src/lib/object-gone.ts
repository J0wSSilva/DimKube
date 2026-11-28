import { findBackendMessage } from "./backend-messages.ts";
import type { WriteBlock } from "./write-guard.ts";

/**
 * An object opened in a detail tab that is no longer there. The tab keeps the last
 * content it saw, says so in words with the time it noticed, and every write control of the tab is
 * off. The state belongs to the UID of the tab: another object with the same name is never this one.
 */
export type Gone = {
  /** `removed`: nothing answers to this UID any more. `replaced`: another UID now has the name. */
  state: "removed" | "replaced";
  /** When the tab noticed (milliseconds since the epoch), as the screen clock said. */
  at: number;
  /** `watch`: the continuous update said so. `reload`: the cluster answered a read of the tab. */
  how: "watch" | "reload";
};

/**
 * What the backend's refusal of a detail read says about the object, by the fixed sentence it sent
 * (found by its catalog entry, never by a pattern over free text). 404 on the object, or
 * its CRD gone, is removed; the identity check that finds another UID is a replacement; anything
 * else (network, 403, timeout, invalid reference) says nothing about the object and is not here.
 */
export function goneFromError(failure: unknown): Gone["state"] | null {
  if (typeof failure !== "string") return null;
  const key = findBackendMessage(failure.trim())?.key;
  if (key === "be.lib.recursoSolicitadoNaoFoi" || key === "be.customResources.crdNaoExisteNeste") {
    return "removed";
  }
  if (key === "be.resourceDetail.recursoFoiRecriadoResposta") return "replaced";
  return null;
}

/** The block every write control of the tab shows while the object is gone. */
export function goneBlock(gone: Gone | null, name: string): WriteBlock | null {
  return gone === null ? null : { mode: gone.state, name };
}
