import { NextResponse } from "next/server";
import { z } from "zod";
import { getDraftReportDataClinical, getSectionNotes, listSubmittedSubjects, parseSubjectKey, saveConclusion, saveSectionNote } from "@/lib/annual-checkup-db";
import { handleClinical, isUnlocked } from "@/lib/annual-checkup-api";
import { reportFor } from "@/lib/health-report/pdf-data";
import { draftOverall, draftSectionNotes } from "@/lib/health-report/auto-notes";

// POST {roundId, subjects?: ["u12","e5"]} — the system drafts "สรุปผล" + "คำแนะนำของแพทย์" for every section box that is still EMPTY
// (owner 2026-12-14). Default: everyone already sent to the doctor. The approver doctor, unlocked; he reviews and edits before verifying.
// A box the doctor (or an earlier draft) has written in is never touched.
// redraftIfUnchanged: {subject: {section: {summary, recommendation}}} — after the drafting rules improve, a box still holding EXACTLY the
// text given here (the earlier draft, untouched by the doctor) is drafted again; any box he has edited since is left alone.
const Note = z.object({ summary: z.string().max(4000), recommendation: z.string().max(4000) });
const Body = z.object({
  roundId: z.number().int().positive(), subjects: z.array(z.string().regex(/^[ue]\d+$/)).max(500).optional(),
  redraftIfUnchanged: z.record(z.string().regex(/^[ue]\d+$/), z.record(z.string().regex(/^[a-z_]{2,20}$/), Note)).optional()
});

export async function POST(req: Request) {
  return handleClinical(async (user) => {
    const p = Body.safeParse(await req.json().catch(() => ({})));
    if (!p.success) return NextResponse.json({ ok: false, error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
    const roundId = p.data.roundId;
    const keys = p.data.subjects ?? (p.data.redraftIfUnchanged ? Object.keys(p.data.redraftIfUnchanged) : listSubmittedSubjects(user, roundId));
    const unlocked = isUnlocked(user);
    let people = 0, boxes = 0, kept = 0, overall = 0;
    for (const k of keys) {
      const subject = parseSubjectKey(k);
      if (!subject) continue;
      const d = getDraftReportDataClinical(user, roundId, subject);
      if (!d) continue;
      const have = new Map(getSectionNotes(user, roundId, subject).map((n) => [n.section, n]));
      let wrote = false;
      // draft from the report as the system alone would write it: without the section notes, so every section carries its own
      // automatic wording (the CBC / urine / chemistry sentences are only produced when no note is there yet)
      for (const dn of draftSectionNotes(reportFor({ ...d, notes: d.notes.filter((n) => n.section === "overall") }).report)) {
        const cur = have.get(dn.section);
        let sum = (cur?.summary_text ?? "").trim(), rec = (cur?.recommendation_text ?? "").trim();
        const was = p.data.redraftIfUnchanged?.[k]?.[dn.section];
        if (was && sum === was.summary.trim() && rec === was.recommendation.trim()) { sum = ""; rec = ""; }
        if (sum && rec) { kept++; continue; }
        saveSectionNote(user, roundId, subject, dn.section, { summary: sum || dn.summary, recommendation: rec || dn.recommendation }, { licenseUnlocked: unlocked });
        boxes++; wrote = true;
      }
      // the overall page (หน้า 18) and the verdict, from the section drafts — only when the doctor has not written them
      const drafts = draftSectionNotes(reportFor({ ...d, notes: d.notes.filter((n) => n.section === "overall") }).report);
      const ov = have.get("overall");
      if (!(ov?.summary_text ?? "").trim() && !(ov?.recommendation_text ?? "").trim()) {
        const o = draftOverall(drafts);
        saveSectionNote(user, roundId, subject, "overall", { summary: o.summary, recommendation: o.recommendation }, { licenseUnlocked: unlocked });
        if (!d.conclusion?.summary) saveConclusion(user, roundId, subject, { summary: o.verdict }, { licenseUnlocked: unlocked });
        overall++; wrote = true;
      }
      if (wrote) people++;
    }
    return NextResponse.json({ ok: true, people, sections: boxes, kept, overall });
  });
}
