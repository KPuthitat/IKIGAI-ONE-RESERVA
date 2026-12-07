// Which branches a user may compare in ANALYTICA (owner 2026-12-07): a super admin sees every branch, everyone else the
// branches they belong to. Shared by the page and the compare APIs so they can never disagree.
import { getDb } from "./db";
import type { SessionUser } from "./auth";
import type { ComparePeriodInput } from "./branch-compare";

export function comparableBranches(user: Pick<SessionUser, "role" | "branches">): Array<{ id: number; name: string }> {
  if (user.role === "super_admin") {
    return getDb().prepare("SELECT id, name FROM branches WHERE status != 'closed' OR status IS NULL ORDER BY display_order, name").all() as Array<{ id: number; name: string }>;
  }
  return user.branches.map((b) => ({ id: b.id, name: b.name }));
}

/** Parse ?p=month|week&m=YYYY-MM&d=YYYY-MM-DD into a period (defaults to the current month). */
export function parsePeriod(q: { p?: string | null; m?: string | null; d?: string | null }, todayIso: string): { period: ComparePeriodInput; key: string } {
  if (q.p === "week") {
    const d = q.d && /^\d{4}-\d{2}-\d{2}$/.test(q.d) ? q.d : todayIso;
    const dt = new Date(`${d}T00:00:00Z`); const dow = dt.getUTCDay();
    dt.setUTCDate(dt.getUTCDate() - (dow === 0 ? 6 : dow - 1));
    const monday = dt.toISOString().slice(0, 10);
    return { period: { kind: "week", date: monday }, key: monday };
  }
  const ym = q.m && /^\d{4}-(0[1-9]|1[0-2])$/.test(q.m) ? q.m : todayIso.slice(0, 7);
  return { period: { kind: "month", ym }, key: ym };
}
