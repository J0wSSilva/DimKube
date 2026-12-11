/**
 * The commands of the palette: what the person can ask for by name, and the rules
 * that find them. No React and no DOM here, so the Node tests read it as it is.
 *
 * A command only moves the screen (a tab, a resource list, the focus, the selected contexts) or
 * changes a local preference (the theme). A command that leads to a change in a cluster ("New
 * resource") only opens the form: validating and applying there still ask for the confirmation they
 * always asked for, and a protected or read-only context still blocks them. Nothing here calls the
 * backend, and nothing here reaches the network.
 */
import type { IconName } from "./icons.ts";
import type { MessageKey, Translate } from "./i18n.ts";
import { RESOURCES } from "./resources.ts";
import type { ResourceKind } from "../types";
import { THEME_CHOICES, type ThemeChoice } from "./theme-choices.ts";

export const COMMAND_GROUPS = ["actions", "goto", "resource", "context", "theme"] as const;
export type CommandGroup = (typeof COMMAND_GROUPS)[number];

export type Command = {
  /** Stable id. The "G then a key" sequences name commands by it. */
  id: string;
  group: CommandGroup;
  /** What the person reads, and what a screen reader says. */
  label: string;
  /** More words that find it (not shown). */
  keywords?: string;
  /** A short second line (shown). */
  note?: string;
  icon: IconName;
  /** The keys that already do the same, as text (["F5"], ["Alt+Shift+1", "G then B"]). */
  keys?: string[];
  /** Leads to a change in a cluster: the command only opens the form, which asks as always. */
  write?: boolean;
  /** The choice that is in use now (the theme). */
  current?: boolean;
  /** Matches rank below the others (names that come from the data, such as an open tab). */
  weak?: boolean;
  run: () => void;
};

/** What the catalog needs to know about the app, and what it can ask the app to do. */
export type CatalogEnv = {
  t: Translate;
  /** The words of a key, by action id ("F5", "Ctrl+Shift+P"; "G" for the sequence prefix). */
  combos: Readonly<Record<string, string>>;
  kind: ResourceKind;
  customOpen: boolean;
  /** Every tab of the main area, in order; `closable` tells which one a command may close. */
  tabs: readonly { id: string; label: string; closable: boolean; detail: boolean }[];
  activeTab: string;
  contexts: readonly { id: string; label: string }[];
  selectedContexts: readonly string[];
  theme: ThemeChoice;
  canSplit: boolean;
  split: boolean;
  go: {
    list: () => void;
    health: () => void;
    kubectl: () => void;
    terminal: () => void;
    portForwards: () => void;
    diagnostics: () => void;
    preferences: () => void;
    sidebar: () => void;
    contexts: () => void;
    content: () => void;
    tab: (id: string) => void;
  };
  act: {
    refresh: () => void;
    search: () => void;
    newResource: () => void;
    toggleSplit: () => void;
    closeTab: () => void;
    nextTab: () => void;
    previousTab: () => void;
    shortcuts: () => void;
  };
  setKind: (kind: ResourceKind) => void;
  selectContexts: (ids: string[]) => void;
  setTheme: (theme: ThemeChoice) => void;
  /** The sequence key of a command, when it has one ("H" for `go.health`). */
  sequenceKey: (command: string) => string | null;
};

const groupName = (group: string): MessageKey => `group.${group}` as MessageKey;
const themeName = (theme: ThemeChoice): MessageKey => `theme.${theme}` as MessageKey;

/** The command list for the state the app is in now, in the order the palette shows them. */
export function buildCommands(env: CatalogEnv): Command[] {
  const { t, combos } = env;
  const prefix = combos["go-prefix"];
  const sequence = (command: string) => {
    const key = env.sequenceKey(command);
    return key === null ? undefined : t("palette.keysSequence", { prefix, key });
  };
  const keysOf = (...parts: (string | undefined)[]) => {
    const list = parts.filter((part): part is string => part !== undefined);
    return list.length > 0 ? list : undefined;
  };
  const combo = (action: string) => combos[action];
  const commands: Command[] = [];
  const add = (command: Command) => commands.push(command);

  // --- actions
  add({
    id: "act.refresh",
    group: "actions",
    label: t("shortcut.refresh"),
    keywords: t("palette.kw.refresh"),
    icon: "refresh",
    keys: keysOf(combo("refresh")),
    run: env.act.refresh,
  });
  add({
    id: "act.search",
    group: "actions",
    label: t("shortcut.focus-search"),
    keywords: t("palette.kw.search"),
    icon: "search",
    keys: keysOf(combo("focus-search")),
    run: env.act.search,
  });
  add({
    id: "act.new-resource",
    group: "actions",
    label: t("tabs.create"),
    keywords: t("palette.kw.create"),
    note: t("palette.writeNote"),
    icon: "plus",
    write: true,
    run: env.act.newResource,
  });
  if (env.canSplit || env.split) {
    add({
      id: "act.split",
      group: "actions",
      label: env.split ? t("split.end") : t("split.start"),
      keywords: t("palette.kw.split"),
      icon: "split",
      run: env.act.toggleSplit,
    });
  }
  if (env.tabs.find((tab) => tab.id === env.activeTab)?.closable) {
    add({
      id: "act.close-tab",
      group: "actions",
      label: t("shortcut.close-tab"),
      keywords: t("palette.kw.close"),
      icon: "close",
      keys: keysOf(combo("close-tab")),
      run: env.act.closeTab,
    });
  }
  if (env.tabs.length > 1) {
    add({
      id: "act.next-tab",
      group: "actions",
      label: t("shortcut.next-tab"),
      icon: "chevron-right",
      keys: keysOf(combo("next-tab")),
      run: env.act.nextTab,
    });
    add({
      id: "act.previous-tab",
      group: "actions",
      label: t("shortcut.previous-tab"),
      icon: "chevron-right",
      keys: keysOf(combo("previous-tab")),
      run: env.act.previousTab,
    });
  }
  add({
    id: "act.shortcuts",
    group: "actions",
    label: t("shortcut.open-shortcuts"),
    keywords: t("palette.kw.help"),
    icon: "info",
    keys: keysOf(combo("open-shortcuts")),
    run: env.act.shortcuts,
  });

  // --- go to
  const goTo = (
    id: string,
    name: string,
    icon: IconName,
    run: () => void,
    keywords?: string,
    keys?: string,
  ) =>
    add({
      id,
      group: "goto",
      label: t("palette.goTo", { name }),
      keywords,
      icon,
      keys: keysOf(keys, sequence(id)),
      run,
    });
  goTo("go.list", t("palette.listName"), "columns", env.go.list, t("palette.kw.list"));
  goTo("go.health", t("tabs.health"), "pulse", env.go.health, t("palette.kw.health"));
  goTo("go.kubectl", t("tabs.kubectl"), "prompt", env.go.kubectl, t("palette.kw.kubectl"));
  goTo("go.terminal", t("tabs.terminal"), "terminal", env.go.terminal, t("palette.kw.terminal"));
  goTo(
    "go.port-forwards",
    t("tabs.portForwards"),
    "plug",
    env.go.portForwards,
    t("palette.kw.portForwards"),
  );
  goTo(
    "go.diagnostics",
    t("tabs.diagnostics"),
    "eye",
    env.go.diagnostics,
    t("palette.kw.diagnostics"),
  );
  goTo(
    "go.preferences",
    t("tabs.preferences"),
    "sliders",
    env.go.preferences,
    t("palette.kw.preferences"),
    combo("open-preferences"),
  );
  add({
    id: "go.sidebar",
    group: "goto",
    label: t("shortcut.focus-sidebar"),
    icon: "chevron-right",
    keys: keysOf(combo("focus-sidebar"), sequence("go.sidebar")),
    run: env.go.sidebar,
  });
  add({
    id: "go.contexts",
    group: "goto",
    label: t("shortcut.focus-contexts"),
    icon: "chevron-right",
    keys: keysOf(combo("focus-contexts"), sequence("go.contexts")),
    run: env.go.contexts,
  });
  add({
    id: "go.content",
    group: "goto",
    label: t("shortcut.focus-content"),
    icon: "chevron-right",
    keys: keysOf(combo("focus-content"), sequence("go.content")),
    run: env.go.content,
  });
  for (const tab of env.tabs) {
    if (!tab.detail) continue;
    add({
      id: `tab.${tab.id}`,
      group: "goto",
      label: t("palette.goTab", { name: tab.label }),
      weak: true,
      icon: "chevron-right",
      current: tab.id === env.activeTab,
      run: () => env.go.tab(tab.id),
    });
  }

  // --- resources
  for (const resource of RESOURCES) {
    add({
      id: `kind.${resource.id}`,
      group: "resource",
      label: t("palette.resource", { name: resource.label }),
      keywords: `${resource.id} ${t(groupName(resource.group))}`,
      note: t(groupName(resource.group)),
      icon: "columns",
      keys: keysOf(sequence(`kind.${resource.id}`)),
      current: resource.id === env.kind && !env.customOpen,
      run: () => env.setKind(resource.id),
    });
  }

  // --- contexts
  const selected = new Set(env.selectedContexts);
  const order = env.contexts.map((context) => context.id);
  if (env.contexts.length > 1 && selected.size !== env.contexts.length) {
    add({
      id: "ctx.all",
      group: "context",
      label: t("palette.ctxAll"),
      keywords: t("palette.kw.all"),
      icon: "check",
      run: () => env.selectContexts([...order]),
    });
  }
  for (const context of env.contexts) {
    const chosen = selected.has(context.id);
    const only = chosen && selected.size === 1;
    if (!only) {
      add({
        id: `ctx.only.${context.id}`,
        group: "context",
        label: t("palette.ctxOnly", { name: context.label }),
        keywords: `${context.id} ${t("palette.kw.ctx")}`,
        icon: "check",
        run: () => env.selectContexts([context.id]),
      });
    }
    if (env.contexts.length > 1 && !only) {
      add({
        id: `ctx.toggle.${context.id}`,
        group: "context",
        label: t(chosen ? "palette.ctxRemove" : "palette.ctxAdd", { name: context.label }),
        keywords: `${context.id} ${t("palette.kw.ctx")}`,
        icon: "check",
        run: () => {
          const next = new Set(selected);
          if (!next.delete(context.id)) next.add(context.id);
          env.selectContexts(order.filter((id) => next.has(id)));
        },
      });
    }
  }

  // --- theme
  for (const theme of THEME_CHOICES) {
    add({
      id: `theme.${theme}`,
      group: "theme",
      label: t("palette.theme", { name: t(themeName(theme)) }),
      keywords: t("palette.kw.theme"),
      icon: "sliders",
      current: env.theme === theme,
      run: () => env.setTheme(theme),
    });
  }
  return commands;
}

/** Lower case, no accents, single spaces: how a command and a query are compared. */
export function normalize(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** How many results the palette draws at most; more are reached by typing more. */
export const MAX_RESULTS = 100;

/**
 * 0 = the label starts with the word, 1 = a word of the label starts with it, 2 = the label has it
 * inside, 3 = only the other words (note, keywords, group) have it, null = not found.
 */
function rankOf(token: string, label: string, rest: string): number | null {
  if (label.startsWith(token)) return 0;
  if (label.includes(` ${token}`)) return 1;
  if (label.includes(token)) return 2;
  if (rest.includes(token)) return 3;
  return null;
}

export type Found = { command: Command; score: number };

/**
 * The commands that have every word of the query, each group ordered by how well the words match.
 * An empty query lists everything in catalog order. Groups come in the order of their best match
 * (ties: the order of `COMMAND_GROUPS`), so a query that names a resource shows resources first.
 */
export function filterCommands(
  commands: readonly Command[],
  query: string,
  groupNames: Readonly<Record<CommandGroup, string>>,
): Command[] {
  const tokens = normalize(query).split(" ").filter(Boolean);
  const found: Found[] = [];
  for (const command of commands) {
    const label = normalize(command.label);
    const rest = normalize(
      `${command.keywords ?? ""} ${command.note ?? ""} ${groupNames[command.group]}`,
    );
    let score = command.weak ? 1 : 0;
    let all = true;
    for (const token of tokens) {
      const rank = rankOf(token, label, rest);
      if (rank === null) {
        all = false;
        break;
      }
      score += rank;
    }
    if (all) found.push({ command, score });
  }
  const best = new Map<CommandGroup, number>();
  for (const { command, score } of found) {
    best.set(command.group, Math.min(best.get(command.group) ?? Infinity, score));
  }
  const groups = COMMAND_GROUPS.filter((group) => best.has(group)).sort(
    (a, b) => best.get(a)! - best.get(b)!,
  );
  // Array.prototype.sort is stable: equal scores keep the catalog order.
  return groups.flatMap((group) =>
    found
      .filter((item) => item.command.group === group)
      .sort((a, b) => a.score - b.score)
      .map((item) => item.command),
  );
}
