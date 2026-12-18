// Matching chest X-ray files to the people of a round (owner 2026-12-18). Writes nothing: it only answers, for each file name, who the
// file belongs to and whether it can be attached. The files themselves are attached one by one through the existing, audited
// /api/annual-checkup/file/upload route, so who may write and the locks stay the gateway's.
//
// A file is matched by what is in its NAME, never guessed: the examination code (AHC69-0001), or the employee code, or the full name
// (prefix and spaces ignored). Zero or several people → the file is reported, not attached.
import type Database from "better-sqlite3";
import { chestXrayOrders } from "../annual-checkup-db";
import { nameKey, normExamCode, roundSubjects, type Subject } from "./lab-import";

export type XrayMatch = {
  name: string;
  status: "ready" | "replace" | "no_person" | "ambiguous" | "no_order" | "locked" | "bad_type";
  orderId?: number; who?: string;
};
const EXAM_CODE = /[A-Za-z]{2,6}\d{2}-\d{2,6}/;
const OK_TYPE = /\.(pdf|jpe?g|png|webp)$/i;

export function matchXrayFiles(db: Database.Database, roundId: number, names: string[]): XrayMatch[] {
  const subjects = roundSubjects(db, roundId);
  const orders = chestXrayOrders(roundId);
  const orderOf = (s: Subject) => orders.find((o) => (s.userId != null ? o.user_id === s.userId : o.external_id === s.externalId));
  const seen = new Set<number>();
  return names.map((name): XrayMatch => {
    if (!OK_TYPE.test(name)) return { name, status: "bad_type" };
    const stem = name.replace(/\.[^.]+$/, "");
    const hits = new Map<string, Subject>();
    const code = stem.match(EXAM_CODE)?.[0];
    if (code) for (const s of subjects) if (s.examCode && normExamCode(s.examCode) === normExamCode(code)) hits.set(s.key, s);
    if (hits.size === 0) {
      const k = nameKey(stem.replace(/[_\-.]+/g, " "));
      const tokens = stem.split(/[\s_()]+/).filter(Boolean).map((t) => t.toLowerCase());
      for (const s of subjects) {
        if (s.employeeCode && tokens.includes(s.employeeCode.toLowerCase())) hits.set(s.key, s);
        else if (k.length >= 4 && (k.includes(nameKey(s.name)) || nameKey(s.name) === k) && nameKey(s.name).length >= 4) hits.set(s.key, s);
      }
    }
    if (hits.size === 0) return { name, status: "no_person" };
    if (hits.size > 1) return { name, status: "ambiguous" };
    const s = [...hits.values()][0];
    const o = orderOf(s);
    if (!o || o.order_status === "waived") return { name, status: "no_order", who: s.label };
    if (o.result_status && o.result_status !== "draft") return { name, status: "locked", orderId: o.id, who: s.label };
    if (seen.has(o.id)) return { name, status: "ambiguous", who: s.label };   // two files for one person in this batch
    seen.add(o.id);
    return { name, status: o.file_path ? "replace" : "ready", orderId: o.id, who: s.label };
  });
}
