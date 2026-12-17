// นกฮูกสำรวจ (owner 2026-12-16): an admin asks the staff a few questions — e.g. "who joins the New Year party?" — and sees the tally.
// Rules enforced here (all survey queries live in this file):
//  - audience = active employees (role staff/admin, not disabled/resigned/terminated/test), in the survey's branch or every branch;
//  - everyone answers once and may change the answer until the survey closes (by hand, or after its last day);
//  - question kinds: single choice, multiple choice, head-count ("how many come, yourself included?"), free text;
//  - an anonymous survey never shows who answered what — not even to the admin (names are dropped here, not in the screen);
//  - employees never see other people's answers.
import { getDb } from "./db";
import { sqlNameWithPrefix } from "./name";

export type QuestionKind = "single" | "multi" | "count" | "text";
export const KIND_LABEL: Record<QuestionKind, string> = { single: "เลือกข้อเดียว", multi: "เลือกได้หลายข้อ", count: "จำนวนคน", text: "พิมพ์ความเห็น" };

export type SurveyErrorCode =
  | "invalid_title" | "no_questions" | "too_many_questions" | "invalid_question" | "invalid_options" | "invalid_date"
  | "not_found" | "closed" | "not_audience" | "invalid_answer" | "missing_answer" | "no_audience";
export class SurveyError extends Error { constructor(public code: SurveyErrorCode, message?: string) { super(message ?? code); } }
export const SURVEY_ERROR_TH: Record<SurveyErrorCode, string> = {
  invalid_title: "กรุณาใส่ชื่อแบบสำรวจ (ไม่เกิน 120 ตัวอักษร)",
  no_questions: "ต้องมีอย่างน้อย 1 คำถาม",
  too_many_questions: "ใส่ได้ไม่เกิน 12 คำถาม",
  invalid_question: "ทุกคำถามต้องมีข้อความ (ไม่เกิน 200 ตัวอักษร)",
  invalid_options: "คำถามแบบเลือกต้องมีตัวเลือก 2 ถึง 12 ข้อ และแต่ละข้อไม่ว่าง (ไม่เกิน 80 ตัวอักษร)",
  invalid_date: "วันสุดท้ายที่ตอบได้ไม่ถูกต้อง",
  not_found: "ไม่พบแบบสำรวจนี้",
  closed: "แบบสำรวจนี้ปิดรับคำตอบแล้ว",
  not_audience: "ท่านไม่ได้อยู่ในกลุ่มผู้ตอบแบบสำรวจนี้",
  invalid_answer: "คำตอบบางข้อไม่ถูกต้อง",
  missing_answer: "กรุณาตอบคำถามที่จำเป็นให้ครบ",
  no_audience: "ไม่พบผู้ได้รับแบบสำรวจที่เลือก กรุณาเลือกอย่างน้อย 1 คน"
};

export const MAX_QUESTIONS = 12;
const bkkToday = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
const nowIso = () => new Date().toISOString();

export type QuestionInput = { kind: QuestionKind; label: string; options?: string[]; maxCount?: number; required?: boolean };
export type SurveyInput = { title: string; description?: string; anonymous?: boolean; branchId?: number | null; /** hand-picked audience; empty/absent = every active person (of branchId when given) */ userIds?: number[]; closesOn?: string | null; questions: QuestionInput[] };
export type Question = { id: number; position: number; kind: QuestionKind; label: string; options: string[]; maxCount: number; required: boolean };
export type AnswerValue = string | string[] | number;

type SurveyRow = { id: number; title: string; description: string; status: "open" | "closed"; anonymous: number; branch_id: number | null; closes_on: string | null; created_at: string; closed_at: string | null; inv?: number; branch_name?: string | null };
export type Survey = { id: number; title: string; description: string; anonymous: boolean; branchId: number | null; branchName: string | null; closesOn: string | null; createdAt: string; closedAt: string | null; open: boolean; /** audience was hand-picked */ custom: boolean };
const toSurvey = (r: SurveyRow, today = bkkToday()): Survey => ({
  id: r.id, title: r.title, description: r.description, anonymous: r.anonymous === 1, branchId: r.branch_id, branchName: r.branch_name ?? null,
  closesOn: r.closes_on, createdAt: r.created_at, closedAt: r.closed_at, custom: (r.inv ?? 0) > 0, open: r.status === "open" && (!r.closes_on || today <= r.closes_on)
});
const SURVEY_COLS = "s.id, s.title, s.description, s.status, s.anonymous, s.branch_id, s.closes_on, s.created_at, s.closed_at, b.name AS branch_name, (SELECT COUNT(*) FROM survey_invitees i WHERE i.survey_id = s.id) AS inv";

const ACTIVE = "u.role IN ('staff','admin') AND u.status NOT IN ('disabled','resigned','terminated') AND COALESCE(u.is_test_account,0) = 0";

/** The ids of everyone the survey is for. */
export function audienceIds(branchId: number | null): number[] {
  return (getDb().prepare(`SELECT u.id FROM users u WHERE ${ACTIVE} AND (? IS NULL OR EXISTS (SELECT 1 FROM user_branches ub WHERE ub.user_id = u.id AND ub.branch_id = ?))`).all(branchId, branchId) as Array<{ id: number }>).map((r) => r.id);
}
/** Who a survey is for: its hand-picked invitees (still active), else the branch / everyone rule. */
export function audienceOf(surveyId: number, branchId: number | null): number[] {
  const db = getDb();
  if (db.prepare("SELECT 1 FROM survey_invitees WHERE survey_id = ? LIMIT 1").get(surveyId))
    return (db.prepare(`SELECT u.id FROM survey_invitees i JOIN users u ON u.id = i.user_id WHERE i.survey_id = ? AND ${ACTIVE}`).all(surveyId) as Array<{ id: number }>).map((r) => r.id);
  return audienceIds(branchId);
}
function inAudience(s: { id: number; branchId: number | null }, userId: number): boolean {
  if (getDb().prepare("SELECT 1 FROM survey_invitees WHERE survey_id = ? LIMIT 1").get(s.id))
    return !!getDb().prepare(`SELECT 1 FROM survey_invitees i JOIN users u ON u.id = i.user_id WHERE i.survey_id = ? AND i.user_id = ? AND ${ACTIVE}`).get(s.id, userId);
  return !!getDb().prepare(`SELECT 1 FROM users u WHERE u.id = ? AND ${ACTIVE} AND (? IS NULL OR EXISTS (SELECT 1 FROM user_branches ub WHERE ub.user_id = u.id AND ub.branch_id = ?))`).get(userId, s.branchId, s.branchId);
}

// ── create / close ──────────────────────────────────────────────────────────

function cleanQuestion(q: QuestionInput): Required<QuestionInput> {
  const label = (q.label ?? "").trim();
  if (!label || label.length > 200) throw new SurveyError("invalid_question");
  if (!["single", "multi", "count", "text"].includes(q.kind)) throw new SurveyError("invalid_question");
  let options: string[] = [];
  if (q.kind === "single" || q.kind === "multi") {
    options = (q.options ?? []).map((o) => (o ?? "").trim());
    if (options.length < 2 || options.length > 12 || options.some((o) => !o || o.length > 80) || new Set(options).size !== options.length) throw new SurveyError("invalid_options");
  }
  const maxCount = q.kind === "count" ? Math.min(20, Math.max(1, Math.floor(q.maxCount ?? 5))) : 5;
  return { kind: q.kind, label, options, maxCount, required: q.required !== false };
}

export function createSurvey(input: SurveyInput, createdBy: number): number {
  const title = (input.title ?? "").trim();
  if (!title || title.length > 120) throw new SurveyError("invalid_title");
  if (!input.questions?.length) throw new SurveyError("no_questions");
  if (input.questions.length > MAX_QUESTIONS) throw new SurveyError("too_many_questions");
  const qs = input.questions.map(cleanQuestion);
  const closesOn = input.closesOn || null;
  const db0 = getDb();
  const wanted = Array.from(new Set((input.userIds ?? []).filter((n) => Number.isInteger(n) && n > 0)));
  const invitees = wanted.length ? (db0.prepare(`SELECT u.id FROM users u WHERE ${ACTIVE} AND u.id IN (${wanted.map(() => "?").join(",")})`).all(...wanted) as Array<{ id: number }>).map((r) => r.id) : [];
  if (wanted.length && !invitees.length) throw new SurveyError("no_audience");
  // the LINE card goes to a branch's group only when every invitee works at that one branch
  let branchId = input.branchId ?? null;
  if (invitees.length) {
    const bs = (db0.prepare(`SELECT DISTINCT branch_id b FROM user_branches WHERE user_id IN (${invitees.map(() => "?").join(",")})`).all(...invitees) as Array<{ b: number }>).map((r) => r.b);
    branchId = bs.length === 1 ? bs[0] : null;
  }
  if (closesOn && (!/^\d{4}-\d{2}-\d{2}$/.test(closesOn) || closesOn < bkkToday())) throw new SurveyError("invalid_date");
  const db = getDb();
  return db.transaction(() => {
    const id = Number(db.prepare("INSERT INTO surveys (title, description, anonymous, branch_id, closes_on, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(title, (input.description ?? "").trim().slice(0, 1000), input.anonymous ? 1 : 0, branchId, closesOn, createdBy, nowIso()).lastInsertRowid);
    for (const uid of invitees) db.prepare("INSERT INTO survey_invitees (survey_id, user_id) VALUES (?, ?)").run(id, uid);
    const ins = db.prepare("INSERT INTO survey_questions (survey_id, position, kind, label, options, max_count, required) VALUES (?, ?, ?, ?, ?, ?, ?)");
    qs.forEach((q, i) => ins.run(id, i + 1, q.kind, q.label, JSON.stringify(q.options), q.maxCount, q.required ? 1 : 0));
    return id;
  })();
}

/** Edit the details of an existing survey: the description and the closing date (owner 2026-12-17: the survey lacked a way to fill in details afterwards). */
export function updateSurveyDetails(id: number, d: { description?: string; closesOn?: string | null }): void {
  if (!getSurvey(id)) throw new SurveyError("not_found");
  if (d.closesOn && (!/^\d{4}-\d{2}-\d{2}$/.test(d.closesOn) || d.closesOn < bkkToday())) throw new SurveyError("invalid_date");
  const db = getDb();
  if (d.description !== undefined) db.prepare("UPDATE surveys SET description = ? WHERE id = ?").run(d.description.trim().slice(0, 1000), id);
  if (d.closesOn !== undefined) db.prepare("UPDATE surveys SET closes_on = ? WHERE id = ?").run(d.closesOn || null, id);
}
export function closeSurvey(id: number): void {
  const r = getDb().prepare("UPDATE surveys SET status = 'closed', closed_at = ? WHERE id = ? AND status = 'open'").run(nowIso(), id);
  if (!r.changes && !getDb().prepare("SELECT 1 FROM surveys WHERE id = ?").get(id)) throw new SurveyError("not_found");
}
/** Make a survey anonymous after the fact (owner 2026-12-17). One way only: going back would show who answered what to people who were told it is secret. */
export function makeSurveyAnonymous(id: number): void {
  const r = getDb().prepare("UPDATE surveys SET anonymous = 1 WHERE id = ?").run(id);
  if (!r.changes) throw new SurveyError("not_found");
}
export function reopenSurvey(id: number): void {
  const r = getDb().prepare("UPDATE surveys SET status = 'open', closed_at = NULL, closes_on = CASE WHEN closes_on < ? THEN NULL ELSE closes_on END WHERE id = ?").run(bkkToday(), id);
  if (!r.changes) throw new SurveyError("not_found");
}

/** Delete a survey with its questions, answers and reminder marks (for test surveys). Permanent — the screen asks first. */
export function deleteSurvey(id: number): void {
  const db = getDb();
  if (!db.prepare("SELECT 1 FROM surveys WHERE id = ?").get(id)) throw new SurveyError("not_found");
  db.transaction(() => {
    db.prepare("DELETE FROM survey_answers WHERE question_id IN (SELECT id FROM survey_questions WHERE survey_id = ?)").run(id);
    db.prepare("DELETE FROM survey_responses WHERE survey_id = ?").run(id);
    db.prepare("DELETE FROM survey_questions WHERE survey_id = ?").run(id);
    db.prepare("DELETE FROM payment_reminders WHERE kind = 'survey_due' AND ref_id = ?").run(id);
    db.prepare("DELETE FROM surveys WHERE id = ?").run(id);
  })();
}

// ── reading ─────────────────────────────────────────────────────────────────

export function questionsOf(surveyId: number): Question[] {
  return (getDb().prepare("SELECT id, position, kind, label, options, max_count, required FROM survey_questions WHERE survey_id = ? ORDER BY position, id").all(surveyId) as
    Array<{ id: number; position: number; kind: QuestionKind; label: string; options: string; max_count: number; required: number }>)
    .map((r) => ({ id: r.id, position: r.position, kind: r.kind, label: r.label, options: JSON.parse(r.options || "[]") as string[], maxCount: r.max_count, required: r.required === 1 }));
}

export function getSurvey(id: number): Survey | null {
  const r = getDb().prepare(`SELECT ${SURVEY_COLS} FROM surveys s LEFT JOIN branches b ON b.id = s.branch_id WHERE s.id = ?`).get(id) as SurveyRow | undefined;
  return r ? toSurvey(r) : null;
}

export type AdminSurveyRow = Survey & { audience: number; responded: number; questionCount: number };
export function listForAdmin(): AdminSurveyRow[] {
  const rows = getDb().prepare(`SELECT ${SURVEY_COLS},
      (SELECT COUNT(*) FROM survey_responses r WHERE r.survey_id = s.id) AS responded,
      (SELECT COUNT(*) FROM survey_questions q WHERE q.survey_id = s.id) AS qn
    FROM surveys s LEFT JOIN branches b ON b.id = s.branch_id ORDER BY s.id DESC LIMIT 100`).all() as Array<SurveyRow & { responded: number; qn: number }>;
  return rows.map((r) => ({ ...toSurvey(r), audience: audienceOf(r.id, r.branch_id).length, responded: r.responded, questionCount: r.qn }));
}

export type UserSurveyRow = Survey & { answered: boolean };
/** Surveys this person is asked (open ones first, then the recently closed). */
export function listForUser(userId: number): UserSurveyRow[] {
  const rows = getDb().prepare(`SELECT ${SURVEY_COLS}, EXISTS(SELECT 1 FROM survey_responses r WHERE r.survey_id = s.id AND r.user_id = ?) AS answered
    FROM surveys s LEFT JOIN branches b ON b.id = s.branch_id
    WHERE CASE WHEN EXISTS (SELECT 1 FROM survey_invitees i WHERE i.survey_id = s.id) THEN EXISTS (SELECT 1 FROM survey_invitees i WHERE i.survey_id = s.id AND i.user_id = ?)
               ELSE (s.branch_id IS NULL OR EXISTS (SELECT 1 FROM user_branches ub WHERE ub.user_id = ? AND ub.branch_id = s.branch_id)) END
    ORDER BY s.id DESC LIMIT 40`).all(userId, userId, userId) as Array<SurveyRow & { answered: number }>;
  const list = rows.map((r) => ({ ...toSurvey(r), answered: r.answered === 1 }));
  return [...list.filter((s) => s.open), ...list.filter((s) => !s.open).slice(0, 5)];
}
/** Open surveys this person has not answered yet (for the banner). */
export function pendingCount(userId: number): number {
  try { return listForUser(userId).filter((s) => s.open && !s.answered).length; } catch { return 0; }
}

export type MyAnswers = Record<number, AnswerValue>;
export function myAnswers(surveyId: number, userId: number): MyAnswers {
  const out: MyAnswers = {};
  for (const r of getDb().prepare("SELECT a.question_id AS qid, a.value FROM survey_answers a JOIN survey_questions q ON q.id = a.question_id WHERE q.survey_id = ? AND a.user_id = ?").all(surveyId, userId) as Array<{ qid: number; value: string }>) {
    try { out[r.qid] = JSON.parse(r.value) as AnswerValue; } catch { /* a damaged value is shown as unanswered */ }
  }
  return out;
}

// ── answering ───────────────────────────────────────────────────────────────

/** Check one answer against its question; returns the cleaned value, or null when the question is left blank. */
function cleanAnswer(q: Question, v: unknown): AnswerValue | null {
  if (v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0)) return null;
  if (q.kind === "single") { if (typeof v !== "string" || !q.options.includes(v)) throw new SurveyError("invalid_answer"); return v; }
  if (q.kind === "multi") {
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || !q.options.includes(x))) throw new SurveyError("invalid_answer");
    return q.options.filter((o) => (v as string[]).includes(o));            // in the order of the choices, no repeats
  }
  if (q.kind === "count") { const n = typeof v === "number" ? v : Number(v); if (!Number.isInteger(n) || n < 0 || n > q.maxCount) throw new SurveyError("invalid_answer"); return n; }
  if (typeof v !== "string") throw new SurveyError("invalid_answer");
  const t = v.trim(); return t ? t.slice(0, 500) : null;
}

/** Save (or change) this person's answers. Open surveys only; a blank optional question is stored as nothing. */
export function submitAnswers(surveyId: number, userId: number, answers: Record<string, unknown>): void {
  const s = getSurvey(surveyId);
  if (!s) throw new SurveyError("not_found");
  if (!s.open) throw new SurveyError("closed");
  if (!inAudience(s, userId)) throw new SurveyError("not_audience");
  const qs = questionsOf(surveyId);
  const cleaned = qs.map((q) => ({ q, v: cleanAnswer(q, answers[String(q.id)]) }));
  if (cleaned.some(({ q, v }) => q.required && v === null)) throw new SurveyError("missing_answer");
  const db = getDb(), now = nowIso();
  db.transaction(() => {
    for (const { q, v } of cleaned) {
      if (v === null) db.prepare("DELETE FROM survey_answers WHERE question_id = ? AND user_id = ?").run(q.id, userId);
      else db.prepare("INSERT INTO survey_answers (question_id, user_id, value, answered_at) VALUES (?, ?, ?, ?) ON CONFLICT(question_id, user_id) DO UPDATE SET value = excluded.value, answered_at = excluded.answered_at").run(q.id, userId, JSON.stringify(v), now);
    }
    db.prepare("INSERT INTO survey_responses (survey_id, user_id, answered_at) VALUES (?, ?, ?) ON CONFLICT(survey_id, user_id) DO UPDATE SET answered_at = excluded.answered_at").run(surveyId, userId, now);
  })();
}

/** One tap on a LINE card: answer a single-choice question only. The person counts as "responded" once every required question has an answer
 *  (the rest is finished on the web form), so a half-answered survey keeps nudging them. */
export function saveQuickAnswer(surveyId: number, userId: number, questionId: number, option: string): { survey: Survey; complete: boolean } {
  const s = getSurvey(surveyId);
  if (!s) throw new SurveyError("not_found");
  if (!s.open) throw new SurveyError("closed");
  if (!inAudience(s, userId)) throw new SurveyError("not_audience");
  const qs = questionsOf(surveyId);
  const q = qs.find((x) => x.id === questionId);
  if (!q || q.kind !== "single" || !q.options.includes(option)) throw new SurveyError("invalid_answer");
  const db = getDb(), now = nowIso();
  db.transaction(() => {
    db.prepare("INSERT INTO survey_answers (question_id, user_id, value, answered_at) VALUES (?, ?, ?, ?) ON CONFLICT(question_id, user_id) DO UPDATE SET value = excluded.value, answered_at = excluded.answered_at").run(q.id, userId, JSON.stringify(option), now);
  })();
  const mine = myAnswers(surveyId, userId);
  const complete = qs.every((x) => !x.required || mine[x.id] !== undefined);
  if (complete) db.prepare("INSERT INTO survey_responses (survey_id, user_id, answered_at) VALUES (?, ?, ?) ON CONFLICT(survey_id, user_id) DO UPDATE SET answered_at = excluded.answered_at").run(surveyId, userId, now);
  return { survey: s, complete };
}

/** Open surveys whose last day is today or tomorrow, and how many people have not finished them. */
export function dueSoon(today: string): Array<{ survey: Survey; audience: number; responded: number }> {
  const tomorrow = new Date(new Date(`${today}T00:00:00Z`).getTime() + 86400_000).toISOString().slice(0, 10);
  const rows = getDb().prepare(`SELECT ${SURVEY_COLS} FROM surveys s LEFT JOIN branches b ON b.id = s.branch_id WHERE s.status = 'open' AND s.closes_on IS NOT NULL AND s.closes_on BETWEEN ? AND ?`).all(today, tomorrow) as SurveyRow[];
  return rows.map((r) => {
    const survey = toSurvey(r, today);
    return { survey, audience: audienceOf(r.id, r.branch_id).length, responded: (getDb().prepare("SELECT COUNT(*) n FROM survey_responses WHERE survey_id = ?").get(r.id) as { n: number }).n };
  }).filter((x) => x.survey.open && x.responded < x.audience);
}

// ── results (admin) ─────────────────────────────────────────────────────────

export type OptionTally = { option: string; count: number; names: string[] };
export type QuestionResult =
  | { question: Question; kind: "single" | "multi"; answered: number; options: OptionTally[] }
  | { question: Question; kind: "count"; answered: number; totalPeople: number; spread: Array<{ value: number; count: number }>; names: Array<{ name: string; value: number }> }
  | { question: Question; kind: "text"; answered: number; items: Array<{ text: string; name: string | null }> };
export type SurveyResults = { survey: Survey; audience: number; responded: number; notResponded: string[]; questions: QuestionResult[] };

/** The tally. For an anonymous survey every name list is empty — the names are never read, so no screen can leak them. */
export function resultsOf(surveyId: number): SurveyResults {
  const survey = getSurvey(surveyId);
  if (!survey) throw new SurveyError("not_found");
  const db = getDb(), named = !survey.anonymous;
  const nameOf = new Map<number, string>();
  const audience = audienceOf(survey.id, survey.branchId);
  if (named) for (const r of db.prepare(`SELECT u.id, ${sqlNameWithPrefix("u")} AS name FROM users u WHERE ${ACTIVE}`).all() as Array<{ id: number; name: string }>) nameOf.set(r.id, r.name);
  const responders = new Set((db.prepare("SELECT user_id FROM survey_responses WHERE survey_id = ?").all(surveyId) as Array<{ user_id: number }>).map((r) => r.user_id));
  const questions: QuestionResult[] = questionsOf(surveyId).map((q) => {
    const rows = db.prepare("SELECT user_id, value FROM survey_answers WHERE question_id = ? ORDER BY answered_at, user_id").all(q.id) as Array<{ user_id: number; value: string }>;
    const parsed = rows.flatMap((r) => { try { return [{ uid: r.user_id, v: JSON.parse(r.value) as AnswerValue, name: named ? nameOf.get(r.user_id) ?? "" : "" }]; } catch { return []; } });
    if (q.kind === "single" || q.kind === "multi") {
      const options = q.options.map((option) => {
        const hit = parsed.filter((p) => (Array.isArray(p.v) ? p.v.includes(option) : p.v === option));
        return { option, count: hit.length, names: named ? hit.map((p) => p.name).filter(Boolean) : [] };
      });
      return { question: q, kind: q.kind, answered: parsed.length, options };
    }
    if (q.kind === "count") {
      const nums = parsed.map((p) => ({ ...p, n: Number(p.v) }));
      const spread = [...new Set(nums.map((p) => p.n))].sort((a, b) => a - b).map((value) => ({ value, count: nums.filter((p) => p.n === value).length }));
      return { question: q, kind: "count", answered: nums.length, totalPeople: nums.reduce((s, p) => s + p.n, 0), spread, names: named ? nums.map((p) => ({ name: p.name, value: p.n })).filter((x) => x.name) : [] };
    }
    return { question: q, kind: "text", answered: parsed.length, items: parsed.map((p) => ({ text: String(p.v), name: named ? p.name || null : null })) };
  });
  return {
    survey, audience: audience.length, responded: responders.size,
    notResponded: named ? audience.filter((id) => !responders.has(id)).map((id) => nameOf.get(id) ?? "").filter(Boolean) : [],
    questions
  };
}

/** A plain-text digest (for pasting into a LINE group). */
export function resultsText(r: SurveyResults): string {
  const lines = [`สรุปผลสำรวจ: ${r.survey.title}`, `ตอบแล้ว ${r.responded} จาก ${r.audience} คน`];
  for (const q of r.questions) {
    lines.push("", `${q.question.position}. ${q.question.label}`);
    if (q.kind === "single" || q.kind === "multi") for (const o of q.options) lines.push(`- ${o.option}: ${o.count} คน`);
    else if (q.kind === "count") lines.push(`รวม ${q.totalPeople} คน (จากผู้ตอบ ${q.answered} คน)`);
    else lines.push(`ความเห็น ${q.answered} รายการ`);
  }
  return lines.join("\n");
}
