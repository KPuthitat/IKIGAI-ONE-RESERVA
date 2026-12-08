// One entry point for the booklet PDF (staff print, employee download, access link): the Canva-master pages with the values written on them
// (owner 2026-12-08), or the older re-drawn layout when asked for (&legacy=1 on the staff route). The chest x-ray / ECG pictures are read through the
// SAME access check as the file routes (each caller passes its own), so a picture is never read for someone who may not see it.
import type { Report } from "./report";
import { readStoredFile } from "../annual-checkup-api";
import { generateReportPdf } from "./report-pdf";
import { generateTemplateReportPdf, type TemplateImages } from "./template-pdf";

export type FileOf = (resultId: number) => { path: string; mime: string } | null;

async function picture(fileOf: FileOf | undefined, resultId: number | undefined): Promise<Buffer | null> {
  if (!fileOf || resultId == null) return null;
  const f = fileOf(resultId);
  if (!f || !/^image\/(png|jpe?g)$/i.test(f.mime)) return null;
  return readStoredFile(f.path);
}

export async function buildBookletPdf(report: Report, o: { consultUrl: string | null; draft?: boolean; legacy?: boolean; fileOf?: FileOf }): Promise<Buffer> {
  if (o.legacy) return generateReportPdf(report, { consultUrl: o.consultUrl, draft: o.draft });
  const images: TemplateImages = {
    cxr: await picture(o.fileOf, report.sections.find((s) => s.key === "cxr")?.file?.resultId),
    ecg: await picture(o.fileOf, report.sections.find((s) => s.key === "ecg")?.file?.resultId)
  };
  return generateTemplateReportPdf(report, { draft: o.draft, images });
}
