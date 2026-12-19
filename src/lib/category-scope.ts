// Pure helpers (client-safe) for per-branch categories (owner 2026-12-19). The category NAME is the key every document stores; a branch may
// show it under another name, hide it, or own a category nobody else sees.
export type CategoryScopeData = { hidden: Record<number, string[]>; alias: Record<number, Record<string, string>>; only: Record<string, number> };

export const EMPTY_SCOPE: CategoryScopeData = { hidden: {}, alias: {}, only: {} };

/** The categories this branch may pick, each with its own label. Without a branch every category stays. */
export function visibleCategories<T extends { name: string }>(cats: T[], scope: CategoryScopeData | undefined, branchId: number | null | undefined): Array<T & { label: string }> {
  const sc = scope ?? EMPTY_SCOPE;
  return cats
    .filter((c) => branchId == null || ((sc.only[c.name] == null || sc.only[c.name] === branchId) && !(sc.hidden[branchId] ?? []).includes(c.name)))
    .map((c) => ({ ...c, label: (branchId != null && sc.alias[branchId]?.[c.name]) || c.name }));
}

/** The label a branch uses for a category name (falls back to the name itself). */
export function categoryLabel(name: string, scope: CategoryScopeData | undefined, branchId: number | null | undefined): string {
  return (branchId != null && scope?.alias[branchId]?.[name]) || name;
}
