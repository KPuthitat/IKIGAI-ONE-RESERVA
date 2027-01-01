import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth";
import { approvalNotifyLevels, setApprovalNotifyLevels } from "@/lib/pr-authority";
import { currentDoaSheet, doaShareToken, createDoaShareToken, revokeDoaShareToken, authoritySnapshot, AuthorityError, checkPin, setDoaPolicy, setAccountApprovers, setBranchExecs, setDeptPositionHolders, setFundRule, setOverQuotaRule, setPositionHolders, setPositionLimits, setTiers, setTopExec, setBranchTiers, copyBranchTiers } from "@/lib/pr-authority-admin";
import { setQuotesRequired } from "@/lib/quotes";

// Approval authority (owner only): GET → everything; POST {action: set_tiers | set_approvers | set_top}.
export const dynamic = "force-dynamic";
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("set_tiers"), accountId: z.number().int().positive().nullable(), tiers: z.array(z.object({ upTo: z.number().positive().nullable(), rule: z.string() })).max(8) }),
  z.object({ action: z.literal("set_approvers"), accountId: z.number().int().positive(), userIds: z.array(z.number().int().positive()).max(20) }),
  z.object({ action: z.literal("set_positions"), pin: z.string().optional(), branchId: z.number().int().positive(), position: z.string(), userIds: z.array(z.number().int().positive()).max(30) }),
  z.object({ action: z.literal("set_top"), pin: z.string().optional(), userId: z.number().int().positive(), value: z.boolean() }),
  z.object({ action: z.literal("set_limits"), sup: z.number().min(0).nullable().optional(), dh: z.number().min(0).nullable().optional(), bh: z.number().min(0).nullable().optional() }),
  z.object({ action: z.literal("set_over_quota_rule"), rule: z.string().min(1).max(100) }),
  z.object({ action: z.literal("set_branch_execs"), pin: z.string().optional(), branchId: z.number().int().positive(), userIds: z.array(z.number().int().positive()).max(30) }),
  z.object({ action: z.literal("set_fund_rule"), rule: z.string().min(1).max(100) }),
  z.object({ action: z.literal("set_dept_positions"), pin: z.string().optional(), branchId: z.number().int().positive(), department: z.string().min(1).max(100), position: z.string(), userIds: z.array(z.number().int().positive()).max(30) }),
  z.object({ action: z.literal("set_branch_tiers"), branchId: z.number().int().positive(), tiers: z.array(z.object({ upTo: z.number().positive().nullable(), rule: z.string() })).max(8) }),
  z.object({ action: z.literal("copy_branch_tiers"), fromBranchId: z.number().int().positive(), toBranchId: z.number().int().positive() }),
  z.object({ action: z.literal("set_quotes_required"), value: z.boolean() }),
  z.object({ action: z.literal("set_doa_policy"), policy: z.unknown(), pin: z.string().optional() }),
  z.object({ action: z.literal("set_notify_levels"), levels: z.array(z.string()).max(6) }),
  z.object({ action: z.literal("doa_share"), mode: z.enum(["create", "revoke"]), pin: z.string().optional() }),
  z.object({ action: z.literal("verify_pin"), pin: z.string() })
]);

export async function GET() {
  const u = getSessionUser();
  if (!u) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (u.role !== "super_admin") return NextResponse.json({ error: "forbidden", message: "เฉพาะเจ้าของระบบ" }, { status: 403 });
  return NextResponse.json({ ok: true, ...authoritySnapshot(), sheet: currentDoaSheet(), shareToken: doaShareToken(), notifyLevels: approvalNotifyLevels() });
}
export async function POST(req: Request) {
  const u = getSessionUser();
  if (!u) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (u.role !== "super_admin") return NextResponse.json({ error: "forbidden", message: "เฉพาะเจ้าของระบบ" }, { status: 403 });
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  try {
    const d = p.data;
    // who holds which position, and who the CEO is, are as sensitive as the policy itself: they need the owner's PIN (owner 2026-12-24)
    if (d.action === "doa_share" || d.action === "set_positions" || d.action === "set_top" || d.action === "set_branch_execs" || d.action === "set_dept_positions") checkPin(u.id, d.pin ?? "");
    if (d.action === "set_tiers") setTiers(d.accountId, d.tiers, u.id);
    else if (d.action === "set_branch_tiers") setBranchTiers(d.branchId, d.tiers, u.id);
    else if (d.action === "copy_branch_tiers") copyBranchTiers(d.fromBranchId, d.toBranchId, u.id);
    else if (d.action === "set_approvers") setAccountApprovers(d.accountId, d.userIds, u.id);
    else if (d.action === "set_positions") setPositionHolders(d.branchId, d.position, d.userIds, u.id);
    else if (d.action === "set_limits") setPositionLimits({ sup: d.sup, dh: d.dh, bh: d.bh }, u.id);
    else if (d.action === "set_branch_execs") setBranchExecs(d.branchId, d.userIds, u.id);
    else if (d.action === "set_fund_rule") setFundRule(d.rule, u.id);
    else if (d.action === "set_dept_positions") setDeptPositionHolders(d.branchId, d.department, d.position, d.userIds, u.id);
    else if (d.action === "set_over_quota_rule") setOverQuotaRule(d.rule, u.id);
    else if (d.action === "set_quotes_required") setQuotesRequired(d.value, u.id);
    else if (d.action === "set_notify_levels") setApprovalNotifyLevels(d.levels);
    else if (d.action === "doa_share") { if (d.mode === "create") createDoaShareToken(u.id); else revokeDoaShareToken(u.id); }
    else if (d.action === "verify_pin") checkPin(u.id, d.pin);
    else if (d.action === "set_doa_policy") setDoaPolicy(d.policy, u.id, d.pin);
    else setTopExec(d.userId, d.value, u.id);
    return NextResponse.json({ ok: true });
  } catch (e) { if (e instanceof AuthorityError) return NextResponse.json({ error: e.code, message: e.message }, { status: 422 }); throw e; }
}
