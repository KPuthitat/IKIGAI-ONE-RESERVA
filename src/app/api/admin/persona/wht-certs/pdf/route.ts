import { getSessionUser, userCanViewPayroll, userHasBranch } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { contentDisposition, token } from "@/lib/download-name";
import { findWhtCert } from "@/lib/wht-cert-data";
import { generateWhtCertPdf } from "@/lib/wht-cert-pdf";

export const dynamic = "force-dynamic";

// GET /api/admin/persona/wht-certs/pdf?user=<id>&ym=YYYY-MM&mode=monthly|each&key=<cert key> — one 50 ทวิ (payroll-access admins; company = the active branch's company).
export async function GET(req: Request) {
  const user = getSessionUser();
  if (!user) return new Response("unauthenticated", { status: 401 });
  if (!userCanViewPayroll(user)) return new Response("forbidden", { status: 403 });
  const branchId = user.activeBranchId;
  if (!branchId || !userHasBranch(user, branchId)) return new Response("no_active_branch", { status: 400 });
  const q = new URL(req.url).searchParams;
  const uid = Number(q.get("user")), ym = q.get("ym") ?? "", key = q.get("key") ?? "m", mode = q.get("mode") === "each" ? "each" : "monthly";
  if (!Number.isInteger(uid) || uid <= 0 || !/^\d{4}-\d{2}$/.test(ym)) return new Response("bad_request", { status: 400 });
  const companyId = (getDb().prepare("SELECT company_id AS c FROM branches WHERE id = ?").get(branchId) as { c: number | null } | undefined)?.c ?? null;
  if (companyId == null) return new Response("no_company", { status: 400 });
  const c = findWhtCert(companyId, ym, mode, uid, key);
  if (!c) return new Response("not_found", { status: 404 });
  const pdf = await generateWhtCertPdf(c.data);
  return new Response(pdf as unknown as BodyInit, {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": contentDisposition("inline", ["WHT50", ym, c.certDate, token(c.employeeCode, `U${uid}`)].join("_"), "pdf") }
  });
}
