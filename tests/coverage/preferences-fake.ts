import type {
  ConnectionProtection,
  ConnectionMark,
  Preferences,
  PreferencesChange,
  PreferencesView,
  WorkspaceExportSections,
  WorkspaceLine,
  WorkspacePreview,
  WorkspaceSectionPlan,
} from "../../src/types";

/** What a chosen workspace file holds (the Rust tests prove how a real one is read and refused). */
export type WorkspaceFile = {
  name?: string;
  language?: Preferences["language"];
  theme?: Preferences["theme"];
  aliases?: Record<string, string>;
  columns?: Record<string, string[]>;
  shortcuts?: Record<string, string>;
  connections?: Record<string, ConnectionMark>;
  ignored?: string[];
};

const label = (key: string) => {
  const [source, name] = JSON.parse(key) as [string, string];
  return `${name} · ${source}`;
};

/** The same merge the backend does: add or replace by key, never remove, appearance replaced. */
function planWorkspace(current: Preferences, file: WorkspaceFile) {
  const next = structuredClone(current);
  const sections: WorkspaceSectionPlan[] = [];
  const start = (section: WorkspaceSectionPlan["section"]): WorkspaceSectionPlan => ({
    section,
    added: 0,
    changed: 0,
    unchanged: 0,
    skipped: 0,
    lines: [],
    moreLines: 0,
  });
  const note = (plan: WorkspaceSectionPlan, line: WorkspaceLine) => {
    if (plan.lines.length < 100) plan.lines.push(line);
    else plan.moreLines += 1;
  };
  if (file.language !== undefined || file.theme !== undefined) {
    const plan = start("appearance");
    for (const field of ["language", "theme"] as const) {
      const wanted = file[field];
      if (wanted === undefined) continue;
      if (next[field] === wanted) plan.unchanged += 1;
      else {
        plan.changed += 1;
        note(plan, { label: field, before: next[field], after: wanted });
        next[field] = wanted as never;
      }
    }
    sections.push(plan);
  }
  const merge = <T extends string | string[] | ConnectionMark>(
    section: "aliases" | "columns" | "shortcuts" | "connections",
    incoming: Record<string, T> | undefined,
    limit: number,
    name: (key: string) => string,
    show: (value: T) => string,
  ) => {
    if (incoming === undefined) return;
    const plan = start(section);
    const target = next[section] as Record<string, T>;
    for (const [key, value] of Object.entries(incoming)) {
      const existing = target[key];
      if (existing !== undefined && show(existing) === show(value)) plan.unchanged += 1;
      else if (existing !== undefined) {
        plan.changed += 1;
        note(plan, { label: name(key), before: show(existing), after: show(value) });
        target[key] = value;
      } else if (Object.keys(target).length >= limit) plan.skipped += 1;
      else {
        plan.added += 1;
        note(plan, { label: name(key), before: null, after: show(value) });
        target[key] = value;
      }
    }
    sections.push(plan);
  };
  merge("aliases", file.aliases, 200, label, (value) => value);
  merge("connections", file.connections, 200, label, (value) =>
    [value.color, value.favorite ? "favorite" : null].filter(Boolean).join(", "),
  );
  merge(
    "columns",
    file.columns,
    64,
    (key) => key,
    (value) => value.join(", "),
  );
  merge(
    "shortcuts",
    file.shortcuts,
    64,
    (key) => key,
    (value) => value,
  );
  return { next, sections };
}

/**
 * A stand-in for the backend's preferences commands, with the same observable behaviour for the
 * changes the screen makes (the Rust tests prove the real one). `file` is what a "saved file"
 * would hold between sessions: build a second fake from `fake.view` to simulate restarting.
 */
export function fakePreferences(initial?: Partial<PreferencesView>) {
  const state: PreferencesView = {
    preferences: {
      protection: {},
      forwards: [],
      density: "compact",
      startScreen: "list",
      language: "pt-BR",
      theme: "dark",
      aliases: {},
      columns: {},
      shortcuts: {},
      connections: {},
    },
    schemaVersion: 7,
    migratedFrom: null,
    dropped: 0,
    problem: null,
    backup: null,
    ...initial,
  };
  const calls: { command: string; args: unknown }[] = [];
  /** The workspace side: the file the next dialog picks, why it would be refused, what was exported. */
  const workspace = {
    file: null as WorkspaceFile | null,
    refusal: null as string | null,
    pending: null as { id: number; preview: WorkspacePreview; file: WorkspaceFile } | null,
    nextId: 1,
    exports: [] as { name: string | null; sections: WorkspaceExportSections }[],
  };
  const snapshot = (): PreferencesView => structuredClone(state);

  function apply(change: PreferencesChange) {
    const p = state.preferences;
    if (change.kind === "alias") {
      if (change.alias === null || change.alias.trim() === "") delete p.aliases[change.key];
      else p.aliases[change.key] = change.alias;
    } else if (change.kind === "columns") {
      if (change.hidden.length === 0) delete p.columns[change.view];
      else p.columns[change.view] = change.hidden;
    } else if (change.kind === "language") p.language = change.value;
    else if (change.kind === "theme") p.theme = change.value;
    else if (change.kind === "density") p.density = change.value;
    else if (change.kind === "startScreen") p.startScreen = change.value;
    else if (change.kind === "shortcut") {
      if (change.combo === null) delete p.shortcuts[change.action];
      else p.shortcuts[change.action] = change.combo;
    } else if (change.kind === "connectionColor" || change.kind === "connectionFavorite") {
      const mark: ConnectionMark = p.connections[change.key] ?? { color: null, favorite: false };
      if (change.kind === "connectionColor") mark.color = change.color;
      else mark.favorite = change.favorite;
      if (mark.color === null && !mark.favorite) delete p.connections[change.key];
      else p.connections[change.key] = mark;
    } else if (change.kind === "connectionProtection") {
      if (change.mode === null) delete p.protection[change.key];
      else p.protection[change.key] = change.mode;
      if (change.mode !== "protected") delete guard.unlocked[guard.ids[change.key] ?? ""];
    } else if (change.kind === "savedForwardAdd") {
      const next = Math.max(0, ...p.forwards.map((saved) => Number(saved.id.slice(3)))) + 1;
      p.forwards.push({ ...change.forward, id: `sf-${next}` });
    } else if (change.kind === "savedForwardRemove") {
      p.forwards = p.forwards.filter((saved) => saved.id !== change.id);
    } else {
      // Like the real store, resetting never touches the saved forwards.
      if (change.scope === "all" || change.scope === "connections") p.connections = {};
      if (change.scope === "all" || change.scope === "aliases") p.aliases = {};
      if (change.scope === "all" || change.scope === "columns") p.columns = {};
      if (change.scope === "all" || change.scope === "shortcuts") p.shortcuts = {};
      if (change.scope === "all" || change.scope === "appearance") {
        p.language = "pt-BR";
        p.theme = "dark";
        p.density = "compact";
        p.startScreen = "list";
      }
    }
    // A saved change leaves nothing pending, like the real store: a file that could not be used
    // has been moved aside by now, and an old one is rewritten in the current shape.
    if (state.problem && state.problem.kind !== "save-failed") {
      state.backup =
        state.problem.kind === "newer" ? "preferences.json.newer" : "preferences.json.corrupt";
      state.problem = null;
    }
    state.migratedFrom = null;
    state.dropped = 0;
  }

  /**
   * The guard of the backend, as far as the screen sees it. The fake keeps no connections: `ids`
   * maps the key of a context to its connection id, and `unlocked` holds the seconds left of each
   * unlock (it never runs down by itself). What is protected comes from the saved preferences, so a
   * mark set through `preferences_update` shows up here like in the real thing.
   */
  const guard: {
    ids: Record<string, string>;
    unlocked: Record<string, number>;
    calls: { command: string; args: unknown }[];
  } = { ids: {}, unlocked: {}, calls: [] };

  const statuses = (): ConnectionProtection[] =>
    Object.entries(state.preferences.protection).flatMap(([key, mode]) => {
      const connectionId = guard.ids[key];
      if (connectionId === undefined) return [];
      return [
        {
          connectionId,
          mode,
          unlockedSeconds: mode === "protected" ? (guard.unlocked[connectionId] ?? null) : null,
        },
      ];
    });

  function protection(command: string, args?: unknown): unknown {
    if (command === "protection_status") return structuredClone(statuses());
    guard.calls.push({ command, args });
    const { connectionId, minutes } = args as { connectionId: string; minutes?: number };
    const found = statuses().find((entry) => entry.connectionId === connectionId);
    if (command === "protection_lock") {
      delete guard.unlocked[connectionId];
      return { connectionId, mode: found?.mode ?? "normal", unlockedSeconds: null };
    }
    if (found === undefined || found.mode !== "protected")
      throw "Só um contexto protegido pode ser desbloqueado.";
    if (![5, 15, 30, 60].includes(minutes ?? 0)) throw "Prazo de desbloqueio inválido.";
    guard.unlocked[connectionId] = (minutes ?? 0) * 60;
    return { connectionId, mode: "protected", unlockedSeconds: guard.unlocked[connectionId] };
  }

  return {
    state,
    calls,
    workspace,
    guard,
    view: snapshot,
    /** Answers the three commands; returns `undefined` for anything else. */
    handle(command: string, args?: unknown): unknown {
      if (command.startsWith("protection_")) return protection(command, args);
      if (command.startsWith("workspace_")) {
        calls.push({ command, args });
        if (command === "workspace_export") {
          workspace.exports.push(args as (typeof workspace.exports)[number]);
          return "dimkube-workspace.json";
        }
        if (command === "workspace_import_cancel") {
          workspace.pending = null;
          return true;
        }
        if (command === "workspace_import_preview") {
          workspace.pending = null;
          if (workspace.refusal !== null) throw workspace.refusal;
          if (workspace.file === null) return null;
          const { sections } = planWorkspace(state.preferences, workspace.file);
          const ignored = workspace.file.ignored ?? [];
          const preview: WorkspacePreview = {
            id: workspace.nextId++,
            fileName: "equipe.json",
            name: workspace.file.name ?? null,
            fileVersion: 2,
            migratedFrom: null,
            sections,
            ignored: ignored.length,
            ignoredReasons: ignored,
            changes: sections.reduce((total, plan) => total + plan.added + plan.changed, 0),
          };
          workspace.pending = { id: preview.id, preview, file: workspace.file };
          return structuredClone(preview);
        }
        // workspace_import_apply
        const { id } = args as { id: number };
        const pending = workspace.pending;
        if (pending === null || pending.id !== id)
          throw "Esta pré-visualização não está mais valendo. Abra a importação de novo.";
        workspace.pending = null;
        const done = planWorkspace(state.preferences, pending.file);
        if (JSON.stringify(done.sections) !== JSON.stringify(pending.preview.sections))
          throw "As preferências mudaram desde a pré-visualização. Abra a importação de novo para conferir.";
        state.preferences = done.next;
        return snapshot();
      }
      if (!command.startsWith("preferences_")) return undefined;
      calls.push({ command, args });
      if (command === "preferences_update") apply((args as { change: PreferencesChange }).change);
      if (command === "preferences_import_legacy") {
        const parsed: unknown = JSON.parse((args as { json: string }).json);
        // Only keys of the form ["source","context"] come in, like the real import.
        const valid = (key: string) => {
          try {
            const parts: unknown = JSON.parse(key);
            return Array.isArray(parts) && parts.length === 2;
          } catch {
            return false;
          }
        };
        for (const [key, alias] of Object.entries(parsed as Record<string, string>))
          if (valid(key)) state.preferences.aliases[key] ??= alias;
      }
      return snapshot();
    },
  };
}
