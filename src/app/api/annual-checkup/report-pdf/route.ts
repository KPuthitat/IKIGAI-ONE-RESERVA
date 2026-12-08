import { getDraftReportDataClinical, getReportDataClinical, getResultFileClinical, parseSubjectKey } from "@/lib/annual-checkup-db";
import { handleClinical } from "@/lib/annual-checkup-api";
import { buildBookletPdf } from "@/lib/health-report/booklet";
import { reportDisposition, reportFor } from "@/lib/health-report/pdf-data";

// GET ?roundId=&subject=u12|e5 — clinical staff print the booklet of a person whose results are released (the person's own view of it).
// The booklet is built ON the Canva master pages (owner 2026-12-08); &legacy=1 gives the older re-drawn layout.
// &draft=1 — the same booklet before release, built from every result entered so far, with "ฉบับร่าง" on every page (owner 2026-12-05).
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  return handleClinical(async (user) => {
    const sp = new URL(req.url).searchParams;
    const roundId = Number(sp.get("roundId")), subject = parseSubjectKey(sp.get("subject") ?? "");
    if (!Number.isInteger(roundId) || roundId <= 0 || !subject) return new Response("bad_request", { status: 400 }) as never;
    const draft = sp.get("draft") === "1";
    const d = draft ? getDraftReportDataClinical(user, roundId, subject) : getReportDataClinical(user, roundId, subject);
    if (!d) return new Response(draft ? "not_found" : "not_released", { status: 404 }) as never;
    const { report, consultUrl } = reportFor(d);
    // A draft opens in the browser (inline) and is named DRAFT so a saved copy cannot be mistaken for the released file.
    const disposition = draft ? reportDisposition(d, "inline").replace("HealthReportA5_", "DRAFT_HealthReportA5_") : reportDisposition(d);
    // &legacy=1 prints the older re-drawn layout (kept for comparison); the default is the Canva master with the values written on it.
    const pdf = await buildBookletPdf(report, { consultUrl, draft, legacy: sp.get("legacy") === "1", fileOf: (id) => getResultFileClinical(user, id) });
    return new Response(pdf as unknown as BodyInit, { headers: { "Content-Type": "application/pdf", "Content-Disposition": disposition } }) as never;
  });
}
