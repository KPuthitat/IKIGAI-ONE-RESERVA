import { getSessionUser, userCanViewPayroll, userHasBranch } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { contentDisposition, token } from "@/lib/download-name";
import { buildWhtCert } from "@/lib/wht-cert-data";
import { generateWhtCertPdf } from "@/lib/wht-cert-pdf";

export const dynamic = "force-dynamic";

// GET /api/admin/persona/wht-certs/pdf?user=<id>&year=<YYYY> — one 50 ทวิ certificate (payroll-access admins; company = the active branch's company).
export async function GET(req: Request) {
  const user = getSessionUser();
  if (!user) return new Response("unauthenticated", { status: 401 });
  if (!userCanViewPayroll(user)) return new Response("forbidden", { status: 403 });
  const branchId = user.activeBranchId;
  if (!branchId || !userHasBranch(user, branchId)) return new Response("no_active_branch", { status: 400 });
  const q = new URL(req.url).searchParams;
  const uid = Number(q.get("user")), year = Number(q.get("year"));
  if (!Number.isInteger(uid) || uid <= 0 || !Number.isInteger(year) || year < 2020 || year > 2100) return new Response("bad_request", { status: 400 });
  const companyId = (getDb().prepare("SELECT company_id AS c FROM branches WHERE id = ?").get(branchId) as { c: number | null } | undefined)?.c ?? null;
  if (companyId == null) return new Response("no_company", { status: 400 });
  const seq = q.get("seq") ?? undefined;
  const b = buildWhtCert(uid, companyId, year, { sequenceNo: seq });
  if (!b?.data) return new Response("not_found", { status: 404 });
  const pdf = await generateWhtCertPdf(b.data);
  return new Response(pdf as unknown as BodyInit, {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": contentDisposition("inline", ["WHT50", year, token(b.employeeCode, `U${uid}`)].join("_"), "pdf") }
  });
}
