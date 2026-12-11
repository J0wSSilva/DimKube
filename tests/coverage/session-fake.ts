import { EMPTY_SESSION, sessionOk } from "../../src/lib/session-contract";
import type { SavedSession, SessionView } from "../../src/types";

/**
 * Stands in for the backend session store (`session_state.rs`; its Rust tests prove the real one).
 * It keeps what was saved where a page reload cannot reach it, refuses a session that breaks a rule
 * with the backend's sentence, and records every call so a test can say what was (not) asked.
 */
export function fakeSession(initial: Partial<SessionView> = {}) {
  let view: SessionView = {
    remember: true,
    session: structuredClone(EMPTY_SESSION),
    dropped: 0,
    problem: null,
    ...initial,
  };
  const calls: { command: string; args: unknown }[] = [];
  let failing = false;
  return {
    calls,
    /** While true, a save fails as if the disk refused it. */
    get failing() {
      return failing;
    },
    set failing(value: boolean) {
      failing = value;
    },
    /** Every session the screen asked to keep, in order. */
    get saves(): SavedSession[] {
      return calls
        .filter((call) => call.command === "session_state_save")
        .map((call) => (call.args as { session: SavedSession }).session);
    },
    get view(): SessionView {
      return structuredClone(view);
    },
    handle(command: string, args: unknown): unknown {
      calls.push({ command, args: structuredClone(args) });
      if (command === "session_state_get") return structuredClone(view);
      if (command === "session_state_save") {
        const { session } = args as { session: SavedSession };
        if (failing) throw "Não foi possível guardar a sessão neste computador.";
        if (!sessionOk(session)) throw "A sessão a guardar tem dados inválidos.";
        if (view.remember) view = { ...view, session: structuredClone(session), dropped: 0 };
        return undefined;
      }
      if (command === "session_state_remember") {
        const { remember } = args as { remember: boolean };
        view = {
          ...view,
          remember,
          session: remember ? view.session : structuredClone(EMPTY_SESSION),
        };
        return structuredClone(view);
      }
      throw new Error(`Comando inesperado no backend de sessão: ${command}`);
    },
  };
}

/**
 * What a screen test that does not care about the session needs from the IPC double: nothing was
 * saved and every save is accepted, so the memory of the screen never shows a failure by accident.
 */
export function quietSession(command: string): unknown {
  if (command === "session_state_save") return undefined;
  return { remember: true, session: structuredClone(EMPTY_SESSION), dropped: 0, problem: null };
}
