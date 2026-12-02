import { getSessionUser } from "@/lib/auth";
import { contentDisposition, token } from "@/lib/download-name";
import { buildWhtCert, isWhtYearReleased } from "@/lib/wht-cert-data";
import { generateWhtCertPdf } from "@/lib/wht-cert-pdf";

export const dynamic = "force-dynamic";

// GET ?company=<id>&year=<YYYY> — the signed-in employee's OWN 50 ทวิ. Only for a (company, year) the admin has released; never another person's.
export async function GET(req: Request) {
  const user = getSessionUser();
  if (!user) return new Response("unauthenticated", { status: 401 });
  const q = new URL(req.url).searchParams;
  const companyId = Number(q.get("company")), year = Number(q.get("year"));
  if (!Number.isInteger(companyId) || companyId <= 0 || !Number.isInteger(year)) return new Response("bad_request", { status: 400 });
  if (!isWhtYearReleased(companyId, year)) return new Response("not_released", { status: 403 });
  const b = buildWhtCert(user.id, companyId, year);
  if (!b?.data) return new Response("not_found", { status: 404 });
  const pdf = await generateWhtCertPdf(b.data);
  return new Response(pdf as unknown as BodyInit, {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": contentDisposition("attachment", ["WHT50", year, token(b.employeeCode, `U${user.id}`)].join("_"), "pdf") }
  });
}
