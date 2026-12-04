import { NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/auth";
import { logPersonaAction } from "@/lib/db";
import { approveRegistration, listRegistrations, saveRegistration, VendorRegError, VENDOR_REG_ERROR_TH } from "@/lib/vendor-checklist";

// ทะเบียน vendor + Check list 8 ข้อ (owner 2026-12-03). Purchasing staff (accounta.manage) fill it in; super_admin / an admin of the branch approves.
//   GET            → the branch's vendors with their checklist and status
//   POST {…}       → register a new vendor or save the checklist of one (all eight answered → รออนุมัติ; saved by an approver → อนุมัติแล้ว)
//   POST {approve} → approve a vendor that is waiting

const Checklist = z.object({
  vat: z.enum(["yes", "no"]).nullable().optional(),
  creditDays: z.number().int().min(0).max(365).nullable().optional(),
  payMethods: z.array(z.string()).max(10).optional(),
  invoiceType: z.string().nullable().optional(),
  billWithGoods: z.enum(["yes", "no"]).nullable().optional(),
  docsOnline: z.enum(["yes", "no"]).nullable().optional(),
  docsChannel: z.string().max(100).optional(),
  deliveryDays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  leadDays: z.number().int().min(0).max(90).nullable().optional()
});
const Save = z.object({
  vendorId: z.number().int().positive().nullable().optional(),
  name: z.string().trim().min(1).max(200),
  taxId: z.string().trim().max(30).nullable().optional(),
  category: z.string().trim().max(100).nullable().optional(),
  contact: z.string().trim().max(200).nullable().optional(),
  checklist: Checklist
});
const Approve = z.object({ approve: z.number().int().positive() });

function actorOf(user: ReturnType<typeof requirePermission>, branchId: number) {
  return { id: user.id, canApprove: user.role === "super_admin" || (user.role === "admin" && user.adminBranchIds.includes(branchId)) };
}
const fail = (e: unknown) => {
  if (e instanceof VendorRegError) return NextResponse.json({ ok: false, error: e.code, message: VENDOR_REG_ERROR_TH[e.code] }, { status: e.code === "forbidden" ? 403 : e.code === "not_found" ? 404 : 400 });
  throw e;
};

export async function GET() {
  const user = requirePermission("accounta.manage");
  if (user.activeBranchId == null) return NextResponse.json({ error: "no_active_branch" }, { status: 400 });
  return NextResponse.json({ ok: true, vendors: listRegistrations(user.activeBranchId), canApprove: actorOf(user, user.activeBranchId).canApprove });
}

export async function POST(req: Request) {
  const user = requirePermission("accounta.manage");
  const branchId = user.activeBranchId;
  if (branchId == null) return NextResponse.json({ error: "no_active_branch" }, { status: 400 });
  const body = await req.json().catch(() => ({}));
  const actor = actorOf(user, branchId);
  const ap = Approve.safeParse(body);
  try {
    if (ap.success) {
      approveRegistration(ap.data.approve, branchId, actor);
      logPersonaAction(user.id, "vendor.approve", ap.data.approve);
      return NextResponse.json({ ok: true, vendors: listRegistrations(branchId) });
    }
    const p = Save.safeParse(body);
    if (!p.success) return NextResponse.json({ ok: false, error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
    const d = p.data;
    const id = saveRegistration(branchId, actor, { ...d, checklist: { vat: d.checklist.vat ?? null, creditDays: d.checklist.creditDays ?? null, payMethods: (d.checklist.payMethods ?? []) as never, invoiceType: (d.checklist.invoiceType ?? null) as never,
      billWithGoods: d.checklist.billWithGoods ?? null, docsOnline: d.checklist.docsOnline ?? null, docsChannel: d.checklist.docsChannel ?? "", deliveryDays: d.checklist.deliveryDays ?? [], leadDays: d.checklist.leadDays ?? null } });
    logPersonaAction(user.id, d.vendorId ? "vendor.checklist" : "vendor.register", id);
    return NextResponse.json({ ok: true, id, vendors: listRegistrations(branchId) });
  } catch (e) { return fail(e); }
}
