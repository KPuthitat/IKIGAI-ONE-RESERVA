import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth";
import { getDb, logPersonaAction } from "@/lib/db";
import { otBranchAllowed } from "@/lib/ot-scope";
import { canApproveOverQuota } from "@/lib/ot-quota";
import { policyGate } from "@/lib/permissions";

// POST /api/admin/persona/ot-requests/decide — approve (many at once) or reject overtime requests (owner 2026-12-13).
// With `part` only that segment (before / after the normal hours) is decided, so the approver may take one and leave or refuse the other (owner 2026-12-28).
// Decides every segment of each row that is still pending. Rejecting needs a reason; it is kept in `note` and shown to the supervisor and the staff.
// A request over the quota / budget can only be approved by an executive of the branch; it is skipped (and reported) for anyone else.
const Body = z.object({ ids: z.array(z.number().int().positive()).min(1).max(200), action: z.enum(["approve", "reject"]), reason: z.string().max(500).nullish(), part: z.enum(["early", "late"]).optional() });

export async function POST(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (user.role !== "admin" && user.role !== "super_admin") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  const d = parsed.data;
  const reason = d.reason?.trim() || null;
  if (d.action === "reject" && (reason?.length ?? 0) < 3) return NextResponse.json({ error: "reason_required", message: "ไม่อนุมัติต้องระบุเหตุผล" }, { status: 400 });

  const db = getDb();
  const status = d.action === "approve" ? "approved" : "rejected";
  const now = new Date().toISOString();
  let changed = 0;
  const skipped: Array<{ id: number; why: "exec_required" | "branch_forbidden" | "already_decided" | "not_found" | "position_forbidden"; message?: string }> = [];
  db.transaction(() => {
    for (const id of d.ids) {
      const row = db.prepare("SELECT branch_id, status, requested_from, requested_until, early_status, over_quota, est_cost FROM ot_requests WHERE id = ?").get(id) as
        { branch_id: number | null; status: string; requested_from: string | null; requested_until: string; early_status: string | null; over_quota: number; est_cost: number | null } | undefined;
      if (!row) { skipped.push({ id, why: "not_found" }); continue; }
      if (!otBranchAllowed(user, row.branch_id)) { skipped.push({ id, why: "branch_forbidden" }); continue; }
      if (d.action === "approve" && row.over_quota === 1 && !canApproveOverQuota(user.id, row.branch_id)) { skipped.push({ id, why: "exec_required" }); continue; }
      const late = d.part !== "early" && row.requested_until !== "" && row.status === "pending";
      const early = d.part !== "late" && row.requested_from != null && row.early_status === "pending";
      if (!late && !early) { skipped.push({ id, why: "already_decided" }); continue; }
      // the position policy the owner saved (permissions by position): the approver must hold "approve OT" for this branch and cost
      const gate = policyGate(user, "ot.approve", { branchId: row.branch_id, amount: row.est_cost });
      if (!gate.ok) { skipped.push({ id, why: "position_forbidden", message: gate.message }); continue; }
      const note = d.action === "reject" ? reason : null;
      if (late) db.prepare("UPDATE ot_requests SET status = ?, decided_by = ?, decided_at = ?, note = ? WHERE id = ?").run(status, user.id, now, note, id);
      if (early) db.prepare("UPDATE ot_requests SET early_status = ?, decided_by = ?, decided_at = ?, note = ? WHERE id = ?").run(status, user.id, now, note, id);
      logPersonaAction(user.id, `ot.${d.action}${late ? "" : "_early"}`, id);   // a "both" decision is logged once, as the late one
      changed++;
    }
  })();
  return NextResponse.json({ ok: true, changed, skipped });
}
