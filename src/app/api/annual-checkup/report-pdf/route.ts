import { getDraftReportDataClinical, getReportDataClinical, parseSubjectKey } from "@/lib/annual-checkup-db";
import { handleClinical } from "@/lib/annual-checkup-api";
import { generateReportPdf } from "@/lib/health-report/report-pdf";
import { generateTemplateReportPdf } from "@/lib/health-report/template-pdf";
import { reportDisposition, reportFor } from "@/lib/health-report/pdf-data";

// GET ?roundId=&subject=u12|e5 — clinical staff print the booklet of a person whose results are released (the person's own view of it).
// &tpl=1 — PILOT (owner 2026-12-08): cover, general information and CBC built ON the Canva master pages (values written onto the template) instead of
// the re-drawn layout; the other sections are not in it yet.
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
    if (sp.get("tpl") === "1") {
      const name = disposition.replace("HealthReportA5_", "TEMPLATE_PILOT_HealthReportA5_").replace("attachment", "inline");
      return new Response(await generateTemplateReportPdf(report, { draft }) as unknown as BodyInit, { headers: { "Content-Type": "application/pdf", "Content-Disposition": name } }) as never;
    }
    return new Response(await generateReportPdf(report, { consultUrl, draft }) as unknown as BodyInit, { headers: { "Content-Type": "application/pdf", "Content-Disposition": disposition } }) as never;
  });
}
