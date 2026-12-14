import { NextResponse } from "next/server";
import { z } from "zod";
import { getDraftReportDataClinical, getSectionNotes, listSubmittedSubjects, parseSubjectKey, saveSectionNote } from "@/lib/annual-checkup-db";
import { handleClinical, isUnlocked } from "@/lib/annual-checkup-api";
import { reportFor } from "@/lib/health-report/pdf-data";
import { draftSectionNotes } from "@/lib/health-report/auto-notes";

// POST {roundId, subjects?: ["u12","e5"]} — the system drafts "สรุปผล" + "คำแนะนำของแพทย์" for every section box that is still EMPTY
// (owner 2026-12-14). Default: everyone already sent to the doctor. The approver doctor, unlocked; he reviews and edits before verifying.
// A box the doctor (or an earlier draft) has written in is never touched.
const Body = z.object({ roundId: z.number().int().positive(), subjects: z.array(z.string().regex(/^[ue]\d+$/)).max(500).optional() });

export async function POST(req: Request) {
  return handleClinical(async (user) => {
    const p = Body.safeParse(await req.json().catch(() => ({})));
    if (!p.success) return NextResponse.json({ ok: false, error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
    const roundId = p.data.roundId;
    const keys = p.data.subjects ?? listSubmittedSubjects(user, roundId);
    const unlocked = isUnlocked(user);
    let people = 0, boxes = 0, kept = 0;
    for (const k of keys) {
      const subject = parseSubjectKey(k);
      if (!subject) continue;
      const d = getDraftReportDataClinical(user, roundId, subject);
      if (!d) continue;
      const have = new Map(getSectionNotes(user, roundId, subject).map((n) => [n.section, n]));
      let wrote = false;
      for (const dn of draftSectionNotes(reportFor(d).report)) {
        const cur = have.get(dn.section);
        const sum = (cur?.summary_text ?? "").trim(), rec = (cur?.recommendation_text ?? "").trim();
        if (sum && rec) { kept++; continue; }
        saveSectionNote(user, roundId, subject, dn.section, { summary: sum || dn.summary, recommendation: rec || dn.recommendation }, { licenseUnlocked: unlocked });
        boxes++; wrote = true;
      }
      if (wrote) people++;
    }
    return NextResponse.json({ ok: true, people, sections: boxes, kept });
  });
}
