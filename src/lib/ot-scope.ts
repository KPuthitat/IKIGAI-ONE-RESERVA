// Who may see / decide an OT request (owner 2026-12-09): super_admin everything;
// an admin ONLY the branches they administer. A record with no branch is visible
// to every admin (legacy rows). Executives/admins of OTHER branches no longer see
// or approve this branch's OT.
import type { SessionUser } from "@/lib/auth";

type Scope = Pick<SessionUser, "role" | "adminBranchIds">;

export function otBranchAllowed(user: Scope, branchId: number | null): boolean {
  if (user.role === "super_admin") return true;
  if (branchId == null) return true;
  return user.adminBranchIds.includes(branchId);
}

/** SQL fragment + params restricting `ot_requests o` to the admin's branches (null = no restriction). */
export function otBranchClause(user: Scope): { sql: string; params: number[] } | null {
  if (user.role === "super_admin") return null;
  const ids = user.adminBranchIds;
  if (ids.length === 0) return { sql: "AND o.branch_id IS NULL", params: [] };
  return { sql: `AND (o.branch_id IS NULL OR o.branch_id IN (${ids.map(() => "?").join(",")}))`, params: ids };
}
