import type { ConnectionInfo } from "../types";
import { displayPath } from "./display-path.ts";

export type EnvironmentAliases = Record<string, string>;

/** Stable across session IDs; the original context and source remain untouched. */
export function aliasKey(connection: ConnectionInfo): string {
  return JSON.stringify([connection.source, connection.name]);
}

export function connectionLabels(
  connections: ConnectionInfo[],
  aliases: EnvironmentAliases = {},
): Record<string, string> {
  const display = (row: ConnectionInfo) => aliases[aliasKey(row)]?.trim() || row.name;
  const counts = new Map<string, number>();
  for (const row of connections) counts.set(display(row), (counts.get(display(row)) ?? 0) + 1);
  return Object.fromEntries(
    connections.map((row) => [
      row.id,
      (counts.get(display(row)) ?? 0) > 1
        ? `${display(row)} · ${displayPath(row.source)}${display(row) !== row.name ? ` · ${row.name}` : ""}`
        : display(row),
    ]),
  );
}

export function initialSelection(connections: ConnectionInfo[]): string[] {
  const selected = connections.find((row) => row.current) ?? connections[0];
  return selected ? [selected.id] : [];
}

export function trustedSelection(connections: ConnectionInfo[], selected: string[]): string[] {
  const allowed = new Set(
    connections.filter((row) => row.trusted && !row.error).map((row) => row.id),
  );
  return selected.filter((id) => allowed.has(id));
}
