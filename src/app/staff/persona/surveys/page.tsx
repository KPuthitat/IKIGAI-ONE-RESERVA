import type { Metadata } from "next";
import { requireUser } from "@/lib/auth";
import { listForUser, myAnswers, questionsOf } from "@/lib/surveys";
import EmptyState from "@/app/components/EmptyState";
import Mascot from "@/app/components/Mascot";
import SurveyForm from "./SurveyForm";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "แบบสำรวจ · NOKHOOK OS" };

// /staff/persona/surveys — the questions นกฮูก is asking this employee (e.g. who joins the New Year party).
export default function StaffSurveysPage() {
  const user = requireUser();
  const surveys = listForUser(user.id);
  const waiting = surveys.filter((s) => s.open && !s.answered).length;
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="flex items-center gap-3">
        <Mascot pose={waiting ? "notes" : "thumbs"} size={72} className="flex-shrink-0" />
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-slate-800">แบบสำรวจ</h1>
          <p className="text-sm text-slate-500">{waiting ? `มี ${waiting} เรื่องที่รอท่านตอบ` : "ท่านตอบครบแล้ว"}</p>
        </div>
      </div>
      {surveys.length === 0 && <EmptyState>ยังไม่มีแบบสำรวจ</EmptyState>}
      {surveys.map((s) => (
        <article key={s.id} className={`card space-y-4 !rounded-3xl ${s.open && !s.answered ? "border-amber-300" : ""}`}>
          <div className="flex items-start justify-between gap-3">
            <h2 className="text-lg font-bold text-slate-800">{s.title}</h2>
            {!s.open ? <span className="pill pill-slate flex-shrink-0">ปิดแล้ว</span> : s.answered ? <span className="pill pill-emerald flex-shrink-0">ตอบแล้ว</span> : <span className="pill pill-amber flex-shrink-0">รอท่านตอบ</span>}
          </div>
          {s.description && <p className="whitespace-pre-line text-sm text-slate-600">{s.description}</p>}
          {s.open
            ? <SurveyForm surveyId={s.id} anonymous={s.anonymous} closesOn={s.closesOn} questions={questionsOf(s.id)} initial={myAnswers(s.id, user.id)} answered={s.answered} />
            : <p className="text-sm text-slate-500">แบบสำรวจนี้ปิดรับคำตอบแล้ว</p>}
        </article>
      ))}
    </div>
  );
}
