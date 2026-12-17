import { useSyncExternalStore } from "react";

/** A sidebar row as seen by the reorder UI. `key` is stable across refreshes. */
export interface SidebarRowEntry {
  key: string;
  label: string;
}

/**
 * Sorts rows by the saved order. Rows not in the saved list keep their natural
 * position relative to each other and go after the ordered ones.
 */
export function applyRowOrder<T extends { key: string }>(rows: readonly T[], order: readonly string[]): T[] {
  const rank = new Map(order.map((key, index) => [key, index]));
  return rows
    .map((row, index) => ({ row, index, rank: rank.get(row.key) ?? Number.POSITIVE_INFINITY }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((item) => item.row);
}

/** Returns the full key list after moving `key` one step up (-1) or down (+1). */
export function moveRow(keys: readonly string[], key: string, direction: -1 | 1): string[] {
  const next = [...keys];
  const from = next.indexOf(key);
  const to = from + direction;
  if (from < 0 || to < 0 || to >= next.length) return next;
  [next[from], next[to]] = [next[to] as string, next[from] as string];
  return next;
}

// The sidebar publishes what it renders so the settings screen can list the same
// rows (both live in this client bundle).
let published: SidebarRowEntry[] = [];
const listeners = new Set<() => void>();

export function publishSidebarRows(rows: SidebarRowEntry[]): void {
  const same =
    rows.length === published.length &&
    rows.every((row, i) => row.key === published[i]?.key && row.label === published[i]?.label);
  if (same) return;
  published = rows;
  for (const listener of listeners) listener();
}

export function usePublishedSidebarRows(): SidebarRowEntry[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => published,
    () => published,
  );
}
