import { createContext, useContext } from "react";
import type { GitOpsMark } from "../types";

export type GitOpsState = {
  marks: readonly GitOpsMark[];
  /** This tab never saw the object's metadata: an empty list does not mean "not managed". */
  unread: boolean;
};

const NONE: GitOpsState = { marks: [], unread: false };

const Context = createContext<GitOpsState>(NONE);

/** The marks of the object whose detail is open; outside a detail there is nothing to say. */
export const GitOpsProvider = Context.Provider;

export function useGitOps(): GitOpsState {
  return useContext(Context);
}
