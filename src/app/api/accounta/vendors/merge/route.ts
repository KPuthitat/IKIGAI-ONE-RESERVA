import { NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/auth";
import { verifyAdminPin } from "@/lib/admin-pin";
import { logPersonaAction } from "@/lib/db";
import { listVendorsManage } from "@/lib/accounta-db";
import { mergeVendors, undoMerge, similarVendorGroups, recentMerges, previewVendors, ignoreVendorPairs, VendorMergeError } from "@/lib/vendor-merge";

// POST /api/accounta/vendors/merge — fold look-alike vendors of THIS branch into the right one (PIN), or undo a merge (PIN).
//   { action: "merge", keep_id, merge_ids: [..], pin }   { action: "undo", merge_id, pin }

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("ignore"), ids: z.array(z.number().int().positive()).min(2).max(30) }),
  z.object({ action: z.literal("preview"), ids: z.array(z.number().int().positive()).min(1).max(30) }),
  z.object({ action: z.literal("merge"), keep_id: z.number().int().positive(), merge_ids: z.array(z.number().int().positive()).min(1).max(30), final_name: z.string().trim().max(200).nullable().optional(), pin: z.string() }),
  z.object({ action: z.literal("undo"), merge_id: z.number().int().positive(), pin: z.string() })
]);

const ERR_TH: Record<string, string> = {
  invalid: "เลือกรายการไม่ถูกต้อง", not_found: "ไม่พบ vendor", branch_mismatch: "vendor อยู่คนละสาขา", already_undone: "รายการนี้ย้อนกลับไปแล้ว",
  keep_inactive: "vendor ที่เลือกถูกปิด/รวมไปแล้ว", name_taken: "ชื่อนี้ตรงกับ vendor อื่นที่ไม่ได้เลือกรวม — เลือกรวมด้วย หรือใช้ชื่ออื่น"
};

export async function POST(req: Request) {
  const user = requirePermission("accounta.manage");
  const branchId = user.activeBranchId ?? null;
  if (branchId == null) return NextResponse.json({ error: "no_active_branch" }, { status: 400 });
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  if (parsed.data.action === "ignore") {
    ignoreVendorPairs(branchId, parsed.data.ids, user.id);
    logPersonaAction(user.id, "accounta.vendor.merge_ignore", parsed.data.ids[0]);
    return NextResponse.json({ ok: true, vendors: listVendorsManage(branchId), groups: similarVendorGroups(branchId), merges: recentMerges(branchId) });
  }
  if (parsed.data.action === "preview") return NextResponse.json({ ok: true, vendors: previewVendors(branchId, parsed.data.ids) });
  const pin = verifyAdminPin(user.id, parsed.data.pin);
  if (!pin.ok) return NextResponse.json({ error: pin.reason, message: pin.reason === "no_pin" ? "ยังไม่ได้ตั้ง PIN" : "PIN ไม่ถูกต้อง" }, { status: pin.reason === "no_pin" ? 400 : 403 });
  try {
    if (parsed.data.action === "merge") {
      const r = mergeVendors({ branchId, keepId: parsed.data.keep_id, mergeIds: parsed.data.merge_ids, userId: user.id, finalName: parsed.data.final_name ?? null });
      logPersonaAction(user.id, "accounta.vendor.merge", parsed.data.keep_id);
      return NextResponse.json({ ok: true, ...r, vendors: listVendorsManage(branchId), groups: similarVendorGroups(branchId), merges: recentMerges(branchId) });
    }
    undoMerge(parsed.data.merge_id, branchId, user.id);
    logPersonaAction(user.id, "accounta.vendor.merge_undo", parsed.data.merge_id);
    return NextResponse.json({ ok: true, vendors: listVendorsManage(branchId), groups: similarVendorGroups(branchId), merges: recentMerges(branchId) });
  } catch (e) {
    if (e instanceof VendorMergeError) return NextResponse.json({ error: e.code, message: ERR_TH[e.code] ?? "ไม่สำเร็จ" }, { status: 409 });
    throw e;
  }
}
