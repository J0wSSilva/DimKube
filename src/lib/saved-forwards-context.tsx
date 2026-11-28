import { createContext, useContext } from "react";
import type { ConnectionInfo, NewSavedForward, SavedForward } from "../types";

/**
 * The saved port-forwards of the preferences and what is needed to save and find them.
 * A forward is saved under the identity of its context (source and name), never a connection id,
 * so it finds the same context again after a reload. `save` and `remove` answer `null` when the
 * backend accepted the change and otherwise the sentence it gave (`""` when it gave none).
 */
export type SavedForwardsApi = {
  saved: SavedForward[];
  /** The contexts loaded now. */
  contexts: ConnectionInfo[];
  /** The identity key of a loaded connection, or `null` when it is not one of them. */
  keyOf: (connectionId: string) => string | null;
  save: (forward: NewSavedForward) => Promise<string | null>;
  remove: (id: string) => Promise<string | null>;
};

/** Without a provider nothing can be saved and nothing is listed. */
const NOTHING: SavedForwardsApi = {
  saved: [],
  contexts: [],
  keyOf: () => null,
  save: async () => "",
  remove: async () => "",
};

export const SavedForwardsContext = createContext<SavedForwardsApi>(NOTHING);

export function useSavedForwards(): SavedForwardsApi {
  return useContext(SavedForwardsContext);
}
