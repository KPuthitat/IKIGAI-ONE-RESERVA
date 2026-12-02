import { getSessionUser } from "@/lib/auth";
import { contentDisposition, token } from "@/lib/download-name";
import { findWhtCert, whtMonthRelease } from "@/lib/wht-cert-data";
import { generateWhtCertPdf } from "@/lib/wht-cert-pdf";

export const dynamic = "force-dynamic";

// GET ?company=<id>&ym=YYYY-MM&key=<cert key> — the signed-in employee's OWN 50 ทวิ. Only for a month the admin has released; never another person's.
export async function GET(req: Request) {
  const user = getSessionUser();
  if (!user) return new Response("unauthenticated", { status: 401 });
  const q = new URL(req.url).searchParams;
  const companyId = Number(q.get("company")), ym = q.get("ym") ?? "", key = q.get("key") ?? "m";
  if (!Number.isInteger(companyId) || companyId <= 0 || !/^\d{4}-\d{2}$/.test(ym)) return new Response("bad_request", { status: 400 });
  const rel = whtMonthRelease(companyId, ym);
  if (!rel) return new Response("not_released", { status: 403 });
  const c = findWhtCert(companyId, ym, rel.mode, user.id, key);
  if (!c) return new Response("not_found", { status: 404 });
  const pdf = await generateWhtCertPdf(c.data);
  return new Response(pdf as unknown as BodyInit, {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": contentDisposition("attachment", ["WHT50", ym, c.certDate, token(c.employeeCode, `U${user.id}`)].join("_"), "pdf") }
  });
}
