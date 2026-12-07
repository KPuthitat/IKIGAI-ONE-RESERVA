// Lessons learned written against a branch comparison (owner 2026-12-07). Stored per branch PAIR (order-insensitive), period and parameter.
import { getDb } from "./db";

export type CompareNote = { paramKey: string; note: string; updatedByName: string | null; updatedAt: string };
export type NoteScope = { a: number; b: number; kind: "month" | "week"; key: string };

const pair = (a: number, b: number): [number, number] => (a < b ? [a, b] : [b, a]);
export const OVERALL = "_overall";

export function listNotes(s: NoteScope): CompareNote[] {
  const [lo, hi] = pair(s.a, s.b);
  return (getDb().prepare(
    `SELECT n.param_key AS paramKey, n.note, u.display_name AS updatedByName, n.updated_at AS updatedAt
       FROM branch_compare_notes n LEFT JOIN users u ON u.id = n.updated_by
      WHERE n.branch_lo = ? AND n.branch_hi = ? AND n.period_kind = ? AND n.period_key = ?`
  ).all(lo, hi, s.kind, s.key) as CompareNote[]);
}

/** Save (or, when the text is blank, delete) one note. */
export function saveNote(s: NoteScope, paramKey: string, note: string, userId: number): void {
  const [lo, hi] = pair(s.a, s.b);
  const text = note.trim().slice(0, 2000);
  const db = getDb();
  if (!text) {
    db.prepare("DELETE FROM branch_compare_notes WHERE branch_lo = ? AND branch_hi = ? AND period_kind = ? AND period_key = ? AND param_key = ?").run(lo, hi, s.kind, s.key, paramKey);
    return;
  }
  db.prepare(
    `INSERT INTO branch_compare_notes (branch_lo, branch_hi, period_kind, period_key, param_key, note, updated_by)
     VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(branch_lo, branch_hi, period_kind, period_key, param_key)
     DO UPDATE SET note = excluded.note, updated_by = excluded.updated_by, updated_at = datetime('now')`
  ).run(lo, hi, s.kind, s.key, paramKey, text, userId);
}
