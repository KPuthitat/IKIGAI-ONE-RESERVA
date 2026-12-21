import type { Metadata } from "next";
import { requireAdmin } from "@/lib/auth";
import { getDb } from "@/lib/db";
import Client, { type DrawPerson } from "./Client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "จับฉลากของขวัญปีใหม่ · NOKHOOK OS" };

// Temporary page for the New Year party gift exchange (owner 2026-12-20). Nothing is written to the database:
// the draw lives in the browser that runs it. Everyone active is on the wheel; people who answered
// "ไม่เข้าร่วม" in the latest New Year survey start as not coming (the admin can put them back).
export default function GiftDrawPage() {
  requireAdmin();
  const db = getDb();
  const rows = db.prepare(`SELECT u.id, u.display_name AS name, u.nickname_th AS nickname,
      (SELECT GROUP_CONCAT(b.name, ', ') FROM user_branches ub JOIN branches b ON b.id = ub.branch_id WHERE ub.user_id = u.id) AS branches
      FROM users u WHERE u.role IN ('staff','admin','super_admin') AND u.status NOT IN ('disabled','resigned','terminated') AND (COALESCE(u.is_test_account,0) = 0 OR u.role = 'super_admin')
      ORDER BY u.display_name COLLATE NOCASE`).all() as Array<{ id: number; name: string; nickname: string | null; branches: string | null }>;

  const survey = db.prepare("SELECT id, title FROM surveys WHERE title LIKE '%ปีใหม่%' ORDER BY id DESC LIMIT 1").get() as { id: number; title: string } | undefined;
  const declined = new Set<number>();
  if (survey) {
    const q = db.prepare("SELECT id FROM survey_questions WHERE survey_id = ? ORDER BY position LIMIT 1").get(survey.id) as { id: number } | undefined;
    if (q) for (const a of db.prepare("SELECT user_id, value FROM survey_answers WHERE question_id = ?").all(q.id) as Array<{ user_id: number; value: string }>) {
      try { const v = JSON.parse(a.value); if (v === "ไม่เข้าร่วม" || (Array.isArray(v) && v.includes("ไม่เข้าร่วม"))) declined.add(a.user_id); } catch { /* skip a damaged answer */ }
    }
  }

  const people: DrawPerson[] = rows.map((r) => ({
    id: r.id, name: r.name, nickname: r.nickname?.trim() || null, branches: r.branches ?? "", declined: declined.has(r.id)
  }));
  return <Client people={people} surveyTitle={survey?.title ?? null} />;
}
