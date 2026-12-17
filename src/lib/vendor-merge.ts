// Merge duplicate vendors (owner 2026-12-07): "ให้เหลืออันที่ถูกต้องอันเดียว". One branch's vendor master (inventa_suppliers) has near-twin rows
// ("Freshket" / "FRESHKET จำกัด" / "Fresh ket"). The owner picks the right one; the others are folded into it:
//   • rows that point at a twin by id (INVENTA items / order lines, PR, PO, memo, quote) are re-pointed;
//   • bills and recurring bills carry the vendor NAME only → the twin's name is rewritten to the right one (payroll / SVC / DF bills excluded);
//   • blanks of the kept vendor (tax id, category, LINE group …) are filled from the twin;
//   • the twin is NOT deleted: it stays inactive with merged_into, and every changed row id (with its old name) is recorded so the merge can be undone.
// Everything runs in one transaction.

import { getDb } from "./db";

export type VendorUsage = { bills: number; items: number; prs: number };
export type SimilarVendor = { id: number; name: string; tax_id: string | null; category: string | null; line_group_id: string | null; reg_status: string | null; usage: VendorUsage };
export type SimilarGroup = { vendors: SimilarVendor[]; suggestedKeepId: number; reasons: string[] };
export class VendorMergeError extends Error { constructor(public code: "invalid" | "not_found" | "branch_mismatch" | "already_undone" | "keep_inactive" | "name_taken") { super(code); } }

const norm = (s: string) => (s ?? "").toLowerCase().replace(/บริษัท|จำกัด|\(มหาชน\)|หจก\.?|ห้างหุ้นส่วน|ร้าน|co\.?,?|ltd\.?|inc\.?/g, "").replace(/[\s.\-_,()'"/]/g, "");
/** Payee names that are staff, not trading partners (owner 2026-12-17: "พนักงาน ไม่ใช่คู่ค้า") — "พนักงานประจำ …", or a name that contains an employee's full name
 *  ("กรมสรรพากร · ภาษีหัก ณ ที่จ่าย (นาย …)"). Such rows stay out of the vendor list and the look-alike suggestions. */
export function employeeNameMatcher(): (name: string) => boolean {
  const compact = (t: string) => (t ?? "").replace(/\s+/g, "");
  const names = (getDb().prepare("SELECT display_name FROM users WHERE role IN ('staff','admin') AND TRIM(COALESCE(display_name,'')) <> ''").all() as Array<{ display_name: string }>)
    .map((r) => compact(r.display_name)).filter((n) => n.length >= 6);
  return (name) => {
    const c = compact(name);
    return /^พนักงาน/.test(c) || names.some((n) => c.includes(n));
  };
}
const digits = (s: string | null) => (s ?? "").replace(/\D/g, "");

function lev(a: string, b: string): number {
  const m = a.length, n = b.length;
  if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

/** The company-branch marker inside a name — "(สาขาที่ 00267)", "สาขาศรีราชา", "สำนักงานใหญ่" — or null. Two names with DIFFERENT markers are two branches of
 *  the same company and are kept apart, even with the same tax id (owner 2026-12-08). */
export function branchMarker(name: string): string | null {
  const m = (name ?? "").match(/สาขา(?:ที่)?\s*([^()\s][^()]*)/);
  if (m) return m[1].replace(/[\s.\-_,]/g, "").toLowerCase() || null;
  if (/สำนักงานใหญ่|head\s*office/i.test(name ?? "")) return "hq";
  return null;
}
const markerDiffers = (a: string, b: string) => { const x = branchMarker(a), y = branchMarker(b); return x != null && y != null && x !== y; };

/** Why two vendors look like twins (empty = not similar). */
export function similarityReason(a: { name: string; tax_id: string | null }, b: { name: string; tax_id: string | null }): string {
  if (markerDiffers(a.name, b.name)) return "";   // different branches of one company: separate vendors
  const ta = digits(a.tax_id), tb = digits(b.tax_id);
  if (ta.length >= 10 && ta === tb) return "เลขผู้เสียภาษีเดียวกัน";
  const x = norm(a.name), y = norm(b.name);
  if (!x || !y) return "";
  if (x === y) return "ชื่อเหมือนกัน (ต่างแค่เว้นวรรค/คำนำหน้า)";
  const [s, l] = x.length <= y.length ? [x, y] : [y, x];
  if (s.length >= 4 && l.includes(s)) return "ชื่อหนึ่งอยู่ในอีกชื่อ";
  // a typo, not a different word: at most 2 letters (and ≤10% of the name) — "การประปา…" vs "การไฟฟ้า…" differ by a whole word and must NOT match
  const d = lev(x, y), longest = Math.max(x.length, y.length);
  if (longest >= 5 && d <= Math.min(2, Math.max(1, Math.floor(longest * 0.1)))) return "สะกดใกล้เคียงกัน";
  return "";
}

function usageOf(branchId: number, v: { id: number; name: string }): VendorUsage {
  const db = getDb();
  const n = (sql: string, ...p: Array<string | number>) => (db.prepare(sql).get(...p) as { n: number }).n;
  return {
    bills: n("SELECT COUNT(*) n FROM accounta_expenses WHERE branch_id = ? AND TRIM(vendor_name) = ? COLLATE NOCASE AND payroll_period_id IS NULL AND svc_payout_batch_id IS NULL AND df_round_id IS NULL", branchId, v.name.trim()),
    items: n("SELECT COUNT(*) n FROM inventa_items WHERE supplier_id = ?", v.id),
    prs: n("SELECT COUNT(*) n FROM purchase_requests WHERE vendor_id = ?", v.id)
  };
}

/** Groups of look-alike active vendors of a branch, each with a suggested keeper (tax id, approved registration, most used). */
export function similarVendorGroups(branchId: number): SimilarGroup[] {
  const isStaff = employeeNameMatcher();
  const rows = (getDb().prepare("SELECT id, name, tax_id, category, line_group_id, reg_status FROM inventa_suppliers WHERE branch_id = ? AND active = 1 ORDER BY id").all(branchId) as Array<Omit<SimilarVendor, "usage">>)
    .filter((r) => !isStaff(r.name));
  const ignored = new Set((getDb().prepare("SELECT a_id, b_id FROM vendor_merge_ignores WHERE branch_id = ?").all(branchId) as Array<{ a_id: number; b_id: number }>).map((r) => `${r.a_id}|${r.b_id}`));
  const parent = rows.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < rows.length; i++) for (let j = i + 1; j < rows.length; j++) {
    if (ignored.has(`${Math.min(rows[i].id, rows[j].id)}|${Math.max(rows[i].id, rows[j].id)}`)) continue;
    const r = similarityReason(rows[i], rows[j]);
    if (!r) continue;
    parent[find(i)] = find(j);
  }
  const groups = new Map<number, number[]>();
  rows.forEach((_, i) => { const r = find(i); groups.set(r, [...(groups.get(r) ?? []), i]); });
  const out: SimilarGroup[] = [];
  // Union-find chains look-alikes transitively, so a vendor with no branch marker could pull "สาขาที่ 00267" and "สาขาที่ 01086" into one group, and an
  // ignored pair could stay together through a third vendor. Split every group into conflict-free parts (no two members are different branches or an
  // ignored pair); a part with 2+ vendors is offered.
  const conflict = (i: number, j: number) => markerDiffers(rows[i].name, rows[j].name) || ignored.has(`${Math.min(rows[i].id, rows[j].id)}|${Math.max(rows[i].id, rows[j].id)}`);
  for (const idxAll of Array.from(groups.values())) {
    if (idxAll.length < 2) continue;
    const parts: number[][] = [];
    for (const i of [...idxAll].sort((p, q) => rows[p].id - rows[q].id)) {
      const home = parts.find((pt) => pt.every((j) => !conflict(i, j)));
      if (home) home.push(i); else parts.push([i]);
    }
    for (const idx of parts) {
      if (idx.length < 2) continue;
      const vendors = idx.map((i) => ({ ...rows[i], usage: usageOf(branchId, rows[i]) }));
      const score = (v: SimilarVendor) => (digits(v.tax_id).length >= 10 ? 1000 : 0) + (v.reg_status === "approved" ? 500 : 0) + v.usage.bills + v.usage.items * 3 + v.usage.prs * 3;
      const best = [...vendors].sort((x, y) => score(y) - score(x) || x.id - y.id)[0];
      const reasons = new Set<string>();
      for (let x = 0; x < idx.length; x++) for (let y = x + 1; y < idx.length; y++) { const r = similarityReason(rows[idx[x]], rows[idx[y]]); if (r) reasons.add(r); }
      out.push({ vendors, suggestedKeepId: best.id, reasons: reasons.size ? Array.from(reasons) : ["ชื่อใกล้เคียงกัน"] });
    }
  }
  return out.sort((a, b) => b.vendors.length - a.vendors.length || a.vendors[0].name.localeCompare(b.vendors[0].name));
}

type Row = { id: number; name: string };
type Rows = { prs: Row[]; pos: Row[]; memos: Row[]; quotes: Row[]; bills: Row[]; recurring: Row[] };
type Undo = Rows & {
  items: number[]; orderLines: number[];
  filled: Record<string, { before: string | null; after: string | null }>;
  finalName?: string;
  /** when the kept vendor was renamed: the old/new name and the rows that carried the old one */
  keepRename?: { from: string; to: string } & Rows;
};

const FILL = ["tax_id", "category", "line_group_id", "contact", "order_cycle", "lead_time", "pay_cycle"] as const;
const NOT_PAYROLL = "payroll_period_id IS NULL AND svc_payout_batch_id IS NULL AND df_round_id IS NULL";
const emptyRows = (): Rows => ({ prs: [], pos: [], memos: [], quotes: [], bills: [], recurring: [] });

/** "These are NOT duplicates — keep them separate": every pair among the given vendors is remembered and never offered again. */
export function ignoreVendorPairs(branchId: number, ids: number[], userId: number): number {
  const db = getDb();
  const ok = previewVendors(branchId, ids).map((x) => x.id).sort((p, q) => p - q);
  const ins = db.prepare("INSERT OR IGNORE INTO vendor_merge_ignores (branch_id, a_id, b_id, created_by) VALUES (?,?,?,?)");
  let n = 0;
  db.transaction(() => { for (let i = 0; i < ok.length; i++) for (let j = i + 1; j < ok.length; j++) n += ins.run(branchId, ok[i], ok[j], userId).changes; })();
  return n;
}

/** Vendors (active, this branch) with their usage — for a hand-picked merge. */
export function previewVendors(branchId: number, ids: number[]): SimilarVendor[] {
  const out: SimilarVendor[] = [];
  for (const id of Array.from(new Set(ids))) {
    const r = getDb().prepare("SELECT id, name, tax_id, category, line_group_id, reg_status FROM inventa_suppliers WHERE id = ? AND branch_id = ? AND active = 1").get(id, branchId) as Omit<SimilarVendor, "usage"> | undefined;
    if (r) out.push({ ...r, usage: usageOf(branchId, r) });
  }
  return out;
}

/**
 * Fold `mergeIds` into `keepId`. `finalName` (optional) is the name the merged vendor ends up with — the kept vendor is renamed to it, and EVERY place
 * that used any of the names or ids (items, order lines, PR, PO, memo, quote, bills and recurring bills by their name) is updated to it.
 */
export function mergeVendors(args: { branchId: number; keepId: number; mergeIds: number[]; userId: number; finalName?: string | null }): { merged: number; changed: number; finalName: string } {
  const db = getDb();
  const ids = Array.from(new Set(args.mergeIds));
  if (ids.length === 0 || ids.includes(args.keepId)) throw new VendorMergeError("invalid");
  const get = (id: number) => db.prepare("SELECT * FROM inventa_suppliers WHERE id = ?").get(id) as (Record<string, string | number | null> & { id: number; name: string; branch_id: number; active: number }) | undefined;
  const keep = get(args.keepId);
  if (!keep) throw new VendorMergeError("not_found");
  if (keep.branch_id !== args.branchId) throw new VendorMergeError("branch_mismatch");
  if (!keep.active) throw new VendorMergeError("keep_inactive");
  const twins = ids.map((id) => get(id));
  for (const t of twins) { if (!t) throw new VendorMergeError("not_found"); if (t.branch_id !== args.branchId) throw new VendorMergeError("branch_mismatch"); if (!t.active) throw new VendorMergeError("keep_inactive"); }
  const finalName = (args.finalName ?? "").trim() || keep.name;
  if (finalName.length > 200) throw new VendorMergeError("invalid");
  if (finalName !== keep.name) {
    // the new name must not already belong to some OTHER active vendor of the branch
    const clash = db.prepare("SELECT id FROM inventa_suppliers WHERE branch_id = ? AND active = 1 AND id <> ? AND TRIM(name) = ? COLLATE NOCASE").all(args.branchId, keep.id, finalName) as Array<{ id: number }>;
    if (clash.some((c) => !ids.includes(c.id))) throw new VendorMergeError("name_taken");
  }

  let changed = 0;
  db.transaction(() => {
    const named = (sql: string, ...p: Array<string | number>) => db.prepare(sql).all(...p) as Row[];
    const ids_ = (sql: string, ...p: Array<string | number>) => (db.prepare(sql).all(...p) as Array<{ id: number }>).map((r) => r.id);
    // 1) the kept vendor is renamed: everything that carried its old name (by id, or bills by name) follows
    let keepRename: Undo["keepRename"];
    if (finalName !== keep.name) {
      const kr: Rows = emptyRows();
      for (const [key, table] of [["prs", "purchase_requests"], ["pos", "purchase_orders"], ["memos", "memos"], ["quotes", "purchase_quotes"]] as const) {
        kr[key] = named(`SELECT id, vendor_name AS name FROM ${table} WHERE vendor_id = ?`, keep.id);
        db.prepare(`UPDATE ${table} SET vendor_name = ? WHERE vendor_id = ?`).run(finalName, keep.id);
      }
      kr.bills = named(`SELECT id, vendor_name AS name FROM accounta_expenses WHERE branch_id = ? AND TRIM(vendor_name) = ? COLLATE NOCASE AND ${NOT_PAYROLL}`, args.branchId, keep.name.trim());
      for (const b of kr.bills) db.prepare("UPDATE accounta_expenses SET vendor_name = ? WHERE id = ?").run(finalName, b.id);
      kr.recurring = named("SELECT id, vendor_name AS name FROM accounta_recurring_expenses WHERE branch_id = ? AND TRIM(vendor_name) = ? COLLATE NOCASE", args.branchId, keep.name.trim());
      for (const r of kr.recurring) db.prepare("UPDATE accounta_recurring_expenses SET vendor_name = ? WHERE id = ?").run(finalName, r.id);
      db.prepare("UPDATE inventa_suppliers SET name = ? WHERE id = ?").run(finalName, keep.id);
      keepRename = { from: keep.name, to: finalName, ...kr };
      changed += kr.prs.length + kr.pos.length + kr.memos.length + kr.quotes.length + kr.bills.length + kr.recurring.length;
    }
    // 2) each twin is folded in
    for (const t of twins as NonNullable<typeof twins[number]>[]) {
      const u: Undo = { ...emptyRows(), items: [], orderLines: [], filled: {}, finalName };
      u.items = ids_("SELECT id FROM inventa_items WHERE supplier_id = ?", t.id);
      db.prepare("UPDATE inventa_items SET supplier_id = ? WHERE supplier_id = ?").run(keep.id, t.id);
      u.orderLines = ids_("SELECT id FROM inventa_order_lines WHERE supplier_id = ?", t.id);
      db.prepare("UPDATE inventa_order_lines SET supplier_id = ? WHERE supplier_id = ?").run(keep.id, t.id);
      for (const [key, table] of [["prs", "purchase_requests"], ["pos", "purchase_orders"], ["memos", "memos"], ["quotes", "purchase_quotes"]] as const) {
        u[key] = named(`SELECT id, vendor_name AS name FROM ${table} WHERE vendor_id = ?`, t.id);
        db.prepare(`UPDATE ${table} SET vendor_id = ?, vendor_name = ? WHERE vendor_id = ?`).run(keep.id, finalName, t.id);
      }
      // bills are matched by NAME only (accounta_expenses.vendor_id points at the legacy vendor table, not this master) and only the name is
      // rewritten; payroll / SVC / DF bills are never touched
      u.bills = named(`SELECT id, vendor_name AS name FROM accounta_expenses WHERE branch_id = ? AND TRIM(vendor_name) = ? COLLATE NOCASE AND TRIM(vendor_name) <> ? AND ${NOT_PAYROLL}`, args.branchId, t.name.trim(), finalName);
      for (const b of u.bills) db.prepare("UPDATE accounta_expenses SET vendor_name = ? WHERE id = ?").run(finalName, b.id);
      u.recurring = named("SELECT id, vendor_name AS name FROM accounta_recurring_expenses WHERE branch_id = ? AND TRIM(vendor_name) = ? COLLATE NOCASE AND TRIM(vendor_name) <> ?", args.branchId, t.name.trim(), finalName);
      for (const r of u.recurring) db.prepare("UPDATE accounta_recurring_expenses SET vendor_name = ? WHERE id = ?").run(finalName, r.id);

      // fill the kept vendor's blanks from the twin
      const cur = get(keep.id)!;
      for (const f of FILL) {
        const have = String(cur[f] ?? "").trim(), add = t[f] == null ? "" : String(t[f]).trim();
        if (!have && add) { db.prepare(`UPDATE inventa_suppliers SET ${f} = ? WHERE id = ?`).run(add, keep.id); u.filled[f] = { before: (cur[f] as string | null) ?? null, after: add }; }
      }
      db.prepare("UPDATE inventa_suppliers SET active = 0, merged_into = ? WHERE id = ?").run(keep.id, t.id);
      // anything an earlier merge folded into this twin now belongs to the kept vendor too
      db.prepare("UPDATE inventa_suppliers SET merged_into = ? WHERE merged_into = ?").run(keep.id, t.id);

      if (keepRename) { u.keepRename = keepRename; keepRename = undefined; }   // the rename is undone together with the first twin's merge record
      const n = u.items.length + u.orderLines.length + u.prs.length + u.pos.length + u.memos.length + u.quotes.length + u.bills.length + u.recurring.length;
      changed += n;
      db.prepare("INSERT INTO vendor_merges (branch_id, keep_id, keep_name, merged_id, merged_name, undo_json, summary, merged_by) VALUES (?,?,?,?,?,?,?,?)")
        .run(args.branchId, keep.id, finalName, t.id, t.name, JSON.stringify(u),
          `บิล ${u.bills.length + u.recurring.length} · สินค้า ${u.items.length} · ใบขอซื้อ ${u.prs.length} · ใบสั่งซื้อ ${u.pos.length}${u.keepRename ? ` · เปลี่ยนชื่อจาก “${u.keepRename.from}”` : ""}`, args.userId);
    }
  })();
  return { merged: ids.length, changed, finalName };
}

export function undoMerge(mergeId: number, branchId: number, userId: number): void {
  const db = getDb();
  const m = db.prepare("SELECT * FROM vendor_merges WHERE id = ? AND branch_id = ?").get(mergeId, branchId) as { id: number; keep_id: number; keep_name: string; merged_id: number; undo_json: string; undone_at: string | null } | undefined;
  if (!m) throw new VendorMergeError("not_found");
  if (m.undone_at) throw new VendorMergeError("already_undone");
  const u = JSON.parse(m.undo_json) as Undo;
  const keep = db.prepare("SELECT active, name FROM inventa_suppliers WHERE id = ?").get(m.keep_id) as { active: number; name: string } | undefined;
  if (!keep || !keep.active) throw new VendorMergeError("keep_inactive");
  const cur = (u.finalName ?? m.keep_name).trim();
  db.transaction(() => {
    const ph = (a: unknown[]) => a.map(() => "?").join(",");
    if (u.items.length) db.prepare(`UPDATE inventa_items SET supplier_id = ? WHERE supplier_id = ? AND id IN (${ph(u.items)})`).run(m.merged_id, m.keep_id, ...u.items);
    if (u.orderLines.length) db.prepare(`UPDATE inventa_order_lines SET supplier_id = ? WHERE supplier_id = ? AND id IN (${ph(u.orderLines)})`).run(m.merged_id, m.keep_id, ...u.orderLines);
    for (const [key, table] of [["prs", "purchase_requests"], ["pos", "purchase_orders"], ["memos", "memos"], ["quotes", "purchase_quotes"]] as const)
      for (const r of u[key]) db.prepare(`UPDATE ${table} SET vendor_id = ?, vendor_name = ? WHERE id = ? AND vendor_id = ?`).run(m.merged_id, r.name, r.id, m.keep_id);
    for (const b of u.bills) db.prepare("UPDATE accounta_expenses SET vendor_name = ? WHERE id = ? AND TRIM(vendor_name) = ? COLLATE NOCASE").run(b.name, b.id, cur);
    for (const r of u.recurring) db.prepare("UPDATE accounta_recurring_expenses SET vendor_name = ? WHERE id = ? AND TRIM(vendor_name) = ? COLLATE NOCASE").run(r.name, r.id, cur);
    for (const [f, v] of Object.entries(u.filled)) db.prepare(`UPDATE inventa_suppliers SET ${f} = ? WHERE id = ? AND ${f} = ?`).run(v.before, m.keep_id, v.after);
    const kr = u.keepRename;
    if (kr) {   // the kept vendor gets its old name back, with the rows that carried it
      for (const [key, table] of [["prs", "purchase_requests"], ["pos", "purchase_orders"], ["memos", "memos"], ["quotes", "purchase_quotes"]] as const)
        for (const r of kr[key]) db.prepare(`UPDATE ${table} SET vendor_name = ? WHERE id = ? AND vendor_id = ?`).run(r.name, r.id, m.keep_id);
      for (const b of kr.bills) db.prepare("UPDATE accounta_expenses SET vendor_name = ? WHERE id = ? AND TRIM(vendor_name) = ? COLLATE NOCASE").run(b.name, b.id, kr.to);
      for (const r of kr.recurring) db.prepare("UPDATE accounta_recurring_expenses SET vendor_name = ? WHERE id = ? AND TRIM(vendor_name) = ? COLLATE NOCASE").run(r.name, r.id, kr.to);
      db.prepare("UPDATE inventa_suppliers SET name = ? WHERE id = ? AND name = ?").run(kr.from, m.keep_id, kr.to);
    }
    db.prepare("UPDATE inventa_suppliers SET active = 1, merged_into = NULL WHERE id = ?").run(m.merged_id);
    db.prepare("UPDATE vendor_merges SET undone_at = datetime('now'), undone_by = ? WHERE id = ?").run(userId, m.id);
  })();
}

export type MergeLogRow = { id: number; keepName: string; mergedName: string; summary: string; mergedAt: string; undone: boolean };
export function recentMerges(branchId: number, limit = 10): MergeLogRow[] {
  return (getDb().prepare("SELECT id, keep_name, merged_name, summary, merged_at, undone_at FROM vendor_merges WHERE branch_id = ? ORDER BY id DESC LIMIT ?").all(branchId, limit) as Array<{ id: number; keep_name: string; merged_name: string; summary: string; merged_at: string; undone_at: string | null }>)
    .map((r) => ({ id: r.id, keepName: r.keep_name, mergedName: r.merged_name, summary: r.summary, mergedAt: r.merged_at, undone: !!r.undone_at }));
}

/** A name that was merged away still resolves to the vendor it became (so typing the old name never creates a twin again). */
export function mergedTargetByName(branchId: number, name: string): number | null {
  const r = getDb().prepare(`SELECT s.merged_into AS t FROM inventa_suppliers s JOIN inventa_suppliers k ON k.id = s.merged_into AND k.active = 1
    WHERE s.branch_id = ? AND s.active = 0 AND s.merged_into IS NOT NULL AND TRIM(s.name) = ? COLLATE NOCASE LIMIT 1`).get(branchId, name.trim()) as { t: number } | undefined;
  return r?.t ?? null;
}
