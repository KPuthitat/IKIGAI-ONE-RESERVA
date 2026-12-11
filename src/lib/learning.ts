// ASCENDA learning (owner 2026-12-11). The owner shares an article link; a recipient gets credit only after the
// server saw them open it, the minimum reading time passed, every question was answered right and they confirmed.
// The external article is never copied — only its link is stored.
import { getDb } from "./db";
import { sqlNameWithPrefix } from "./name";

export class LearningError extends Error { constructor(public code: LearningErrorCode) { super(code); } }
export type LearningErrorCode = "not_found" | "not_assigned" | "archived" | "bad_url" | "no_recipients" | "invalid_recipient" | "not_opened" | "too_early" | "wrong_answers" | "not_confirmed" | "already_done" | "invalid_question";
export const LEARNING_ERROR_TH: Record<LearningErrorCode, string> = {
  not_found: "ไม่พบบทความนี้", not_assigned: "บทความนี้ไม่ได้ส่งถึงคุณ", archived: "บทความนี้ปิดแล้ว", bad_url: "ลิงก์ต้องขึ้นต้นด้วย http:// หรือ https://",
  no_recipients: "ยังไม่ได้เลือกผู้รับ", invalid_recipient: "มีผู้รับที่ไม่อยู่ในระบบหรือลาออกแล้ว", not_opened: "กรุณากดเปิดบทความก่อน",
  too_early: "ยังอ่านไม่ครบเวลาขั้นต่ำ", wrong_answers: "ตอบคำถามไม่ถูกทุกข้อ ลองอ่านบทความอีกครั้งแล้วตอบใหม่", not_confirmed: "กรุณาติ๊กยืนยันว่าอ่านจบแล้ว",
  already_done: "คุณอ่านบทความนี้ครบแล้ว", invalid_question: "คำถามต้องมีข้อความ ตัวเลือก 2–4 ข้อ และเลือกคำตอบที่ถูก"
};
export const MAX_QUESTIONS = 3;
const nowIso = () => new Date().toISOString();
/** Bangkok-local month of an ISO instant ('YYYY-MM'). */
export const bangkokMonth = (iso: string): string => new Date(new Date(iso).getTime() + 7 * 3600_000).toISOString().slice(0, 7);

/** Minimum seconds a reader must wait: 60% of the reading time, at least 30 s. */
export const minSeconds = (minutes: number): number => Math.max(30, Math.round(minutes * 60 * 0.6));
export const cleanUrl = (u: string): string => {
  const s = u.trim();
  if (!/^https?:\/\//i.test(s)) throw new LearningError("bad_url");
  try { return new URL(s).toString(); } catch { throw new LearningError("bad_url"); }
};

export type QuestionInput = { question: string; choices: string[]; correct: number };
export function cleanQuestions(qs: QuestionInput[]): QuestionInput[] {
  const out = qs.map((q) => ({ question: q.question.trim(), choices: q.choices.map((c) => c.trim()).filter(Boolean), correct: q.correct }))
    .filter((q) => q.question || q.choices.length);
  if (out.length > MAX_QUESTIONS) throw new LearningError("invalid_question");
  for (const q of out) if (!q.question || q.choices.length < 2 || q.choices.length > 4 || !Number.isInteger(q.correct) || q.correct < 0 || q.correct >= q.choices.length) throw new LearningError("invalid_question");
  return out;
}

export type Recipient = { userId: number; name: string; lineUserId: string | null };
function eligible(ids: number[]): number[] {
  if (ids.length === 0) return [];
  const q = ids.map(() => "?").join(",");
  return (getDb().prepare(`SELECT u.id FROM users u WHERE u.id IN (${q}) AND u.role IN ('staff','admin') AND u.status NOT IN ('disabled','resigned','terminated') AND COALESCE(u.is_test_account,0) = 0`).all(...ids) as Array<{ id: number }>).map((r) => r.id);
}

export function createItem(input: { title: string; url: string; note?: string; minutes: number; dueDate?: string | null; questions: QuestionInput[]; recipientIds: number[] }, actorId: number): number {
  const title = input.title.trim();
  if (!title) throw new LearningError("not_found");
  const url = cleanUrl(input.url);
  const qs = cleanQuestions(input.questions);
  const ids = [...new Set(input.recipientIds)];
  if (ids.length === 0) throw new LearningError("no_recipients");
  if (eligible(ids).length !== ids.length) throw new LearningError("invalid_recipient");
  const minutes = Math.min(120, Math.max(1, Math.round(input.minutes) || 5));
  const db = getDb();
  return db.transaction(() => {
    const id = Number(db.prepare("INSERT INTO learning_items (title, url, note, minutes, due_date, created_by, created_at) VALUES (?,?,?,?,?,?,?)")
      .run(title.slice(0, 200), url, (input.note ?? "").slice(0, 1000), minutes, input.dueDate || null, actorId, nowIso()).lastInsertRowid);
    const iq = db.prepare("INSERT INTO learning_questions (item_id, sort_no, question, choices, correct) VALUES (?,?,?,?,?)");
    qs.forEach((q, i) => iq.run(id, i + 1, q.question, JSON.stringify(q.choices), q.correct));
    const ia = db.prepare("INSERT INTO learning_assignments (item_id, user_id, added_at) VALUES (?,?,?)");
    for (const uid of ids) ia.run(id, uid, nowIso());
    return id;
  })();
}

export type ItemRow = { id: number; title: string; url: string; note: string; minutes: number; dueDate: string | null; status: "active" | "archived"; createdAt: string };
function loadItem(id: number): ItemRow {
  const r = getDb().prepare("SELECT id, title, url, note, minutes, due_date AS dueDate, status, created_at AS createdAt FROM learning_items WHERE id = ?").get(id) as ItemRow | undefined;
  if (!r) throw new LearningError("not_found");
  return r;
}
export const getItem = loadItem;

export function recipientsOf(itemId: number, only: "all" | "pending" = "all"): Recipient[] {
  return getDb().prepare(`SELECT u.id AS userId, ${sqlNameWithPrefix("u")} AS name, u.line_user_id AS lineUserId
    FROM learning_assignments a JOIN users u ON u.id = a.user_id
   WHERE a.item_id = ? ${only === "pending" ? "AND a.completed_at IS NULL" : ""} ORDER BY u.display_name`).all(itemId) as Recipient[];
}
export function markNotified(itemId: number, reminder: boolean): void {
  const db = getDb(); const now = nowIso();
  if (reminder) db.prepare("UPDATE learning_assignments SET last_reminded_at = ? WHERE item_id = ? AND completed_at IS NULL").run(now, itemId);
  else { db.prepare("UPDATE learning_assignments SET notified_at = ? WHERE item_id = ?").run(now, itemId); db.prepare("UPDATE learning_items SET sent_at = ? WHERE id = ?").run(now, itemId); }
}
export function archiveItem(id: number): void { loadItem(id); getDb().prepare("UPDATE learning_items SET status = 'archived' WHERE id = ?").run(id); }

export type StaffQuestion = { id: number; question: string; choices: string[] };
export type StaffView = { item: ItemRow; minSeconds: number; opened: boolean; openedAt: string | null; completedAt: string | null; questions: StaffQuestion[] };
function assignment(itemId: number, userId: number) {
  const a = getDb().prepare("SELECT opened_at AS openedAt, completed_at AS completedAt FROM learning_assignments WHERE item_id = ? AND user_id = ?").get(itemId, userId) as { openedAt: string | null; completedAt: string | null } | undefined;
  if (!a) throw new LearningError("not_assigned");
  return a;
}
/** What the reader sees — never the right answers. */
export function viewFor(itemId: number, userId: number): StaffView {
  const item = loadItem(itemId); const a = assignment(itemId, userId);
  const qs = (getDb().prepare("SELECT id, question, choices FROM learning_questions WHERE item_id = ? ORDER BY sort_no").all(itemId) as Array<{ id: number; question: string; choices: string }>)
    .map((q) => ({ id: q.id, question: q.question, choices: JSON.parse(q.choices) as string[] }));
  return { item, minSeconds: minSeconds(item.minutes), opened: !!a.openedAt, openedAt: a.openedAt, completedAt: a.completedAt, questions: qs };
}
/** The reader pressed "open the article": the clock starts now (server time, once). Returns the link. */
export function openItem(itemId: number, userId: number, now = nowIso()): { url: string; openedAt: string } {
  const item = loadItem(itemId); const a = assignment(itemId, userId);
  if (item.status === "archived" && !a.completedAt) throw new LearningError("archived");
  const openedAt = a.openedAt ?? now;
  if (!a.openedAt) getDb().prepare("UPDATE learning_assignments SET opened_at = ? WHERE item_id = ? AND user_id = ?").run(openedAt, itemId, userId);
  return { url: item.url, openedAt };
}
export function completeItem(itemId: number, userId: number, answers: number[], confirmed: boolean, now = nowIso()): { completedAt: string } {
  const item = loadItem(itemId); const a = assignment(itemId, userId);
  if (a.completedAt) throw new LearningError("already_done");
  if (item.status === "archived") throw new LearningError("archived");
  if (!a.openedAt) throw new LearningError("not_opened");
  if ((new Date(now).getTime() - new Date(a.openedAt).getTime()) / 1000 < minSeconds(item.minutes)) throw new LearningError("too_early");
  if (!confirmed) throw new LearningError("not_confirmed");
  const db = getDb();
  const qs = db.prepare("SELECT correct FROM learning_questions WHERE item_id = ? ORDER BY sort_no").all(itemId) as Array<{ correct: number }>;
  db.prepare("UPDATE learning_assignments SET attempts = attempts + 1 WHERE item_id = ? AND user_id = ?").run(itemId, userId);
  if (qs.length !== answers.length || qs.some((q, i) => q.correct !== answers[i])) throw new LearningError("wrong_answers");
  db.prepare("UPDATE learning_assignments SET completed_at = ? WHERE item_id = ? AND user_id = ?").run(now, itemId, userId);
  return { completedAt: now };
}

export type MyItem = { id: number; title: string; minutes: number; dueDate: string | null; status: "active" | "archived"; completedAt: string | null };
export function itemsForUser(userId: number): MyItem[] {
  return getDb().prepare(`SELECT i.id, i.title, i.minutes, i.due_date AS dueDate, i.status, a.completed_at AS completedAt
    FROM learning_assignments a JOIN learning_items i ON i.id = a.item_id
   WHERE a.user_id = ? AND (i.status = 'active' OR a.completed_at IS NOT NULL)
   ORDER BY (a.completed_at IS NOT NULL), i.created_at DESC`).all(userId) as MyItem[];
}

export type AdminItem = ItemRow & { total: number; done: number };
export function listForAdmin(): AdminItem[] {
  return getDb().prepare(`SELECT i.id, i.title, i.url, i.note, i.minutes, i.due_date AS dueDate, i.status, i.created_at AS createdAt,
      (SELECT COUNT(*) FROM learning_assignments a WHERE a.item_id = i.id) AS total,
      (SELECT COUNT(*) FROM learning_assignments a WHERE a.item_id = i.id AND a.completed_at IS NOT NULL) AS done
    FROM learning_items i ORDER BY i.created_at DESC, i.id DESC`).all() as AdminItem[];
}
export type ProgressRow = { userId: number; name: string; openedAt: string | null; completedAt: string | null; attempts: number };
export function progressOf(itemId: number): ProgressRow[] {
  loadItem(itemId);
  return getDb().prepare(`SELECT u.id AS userId, ${sqlNameWithPrefix("u")} AS name, a.opened_at AS openedAt, a.completed_at AS completedAt, a.attempts
    FROM learning_assignments a JOIN users u ON u.id = a.user_id WHERE a.item_id = ? ORDER BY (a.completed_at IS NULL), u.display_name`).all(itemId) as ProgressRow[];
}

export type CreditRow = { userId: number; name: string; items: number; minutes: number };
/** Training credit per person for one Bangkok month (a finished item = its reading minutes). */
export function creditsForMonth(ym: string): CreditRow[] {
  const rows = getDb().prepare(`SELECT u.id AS userId, ${sqlNameWithPrefix("u")} AS name, a.completed_at AS at, i.minutes
    FROM learning_assignments a JOIN users u ON u.id = a.user_id JOIN learning_items i ON i.id = a.item_id
   WHERE a.completed_at IS NOT NULL`).all() as Array<{ userId: number; name: string; at: string; minutes: number }>;
  const m = new Map<number, CreditRow>();
  for (const r of rows) {
    if (bangkokMonth(r.at) !== ym) continue;
    const c = m.get(r.userId) ?? { userId: r.userId, name: r.name, items: 0, minutes: 0 };
    c.items++; c.minutes += r.minutes; m.set(r.userId, c);
  }
  return [...m.values()].sort((a, b) => b.minutes - a.minutes || a.name.localeCompare(b.name));
}
