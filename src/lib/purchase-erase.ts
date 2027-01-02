import { getDb } from "./db";

// Erase a TEST purchase request / order, and give a later one its number (owner 2027-01-02: PR/PO-2027-0001 was a test, but 0001 was already written in a bank memo,
// so the real 0002 must become 0001). System owner only (the route checks role + PIN). A document that touched real money or books is never erased:
// it must be cancelled instead. The erased rows are kept as a JSON snapshot in purchase_erasures.

export class EraseError extends Error {
  constructor(public code: "not_found" | "has_bills" | "money_moved" | "has_dependents" | "reason_required" | "number_taken" | "bad_number" | "other_year", message: string) { super(message); }
}

type Pr = { id: number; pr_no: string; branch_id: number };
/** The same number with another running part: PR-2027-0003 → PR-2027-0007 (4 digits), PR-NAMA-2027-0003 likewise, PR-NAMA-270102003 → PR-NAMA-270102007 (3 digits, its own date kept). null = unknown format or too big. */
const OLD_SEQ = /^((?:PR|PO)-(?:[A-Z0-9]{2,6}-)?\d{4}-)(\d{4})$/;
const DAY_SEQ = /^((?:PR|PO)-[A-Z0-9]{2,6}-\d{6})(\d{3})$/;
function withSeq(no: string, seq: number): string | null {
  const o = OLD_SEQ.exec(no); if (o) return `${o[1]}${String(seq).padStart(4, "0")}`;
  const d = DAY_SEQ.exec(no); if (d && seq <= 999) return `${d[1]}${String(seq).padStart(3, "0")}`;
  return null;
}

export function eraseTestPurchase(prId: number, reason: string, byUserId: number): { prNo: string; poNo: string | null; refsErased: number } {
  const why = (reason ?? "").trim();
  if (why.length < 5) throw new EraseError("reason_required", "ระบุเหตุผลอย่างน้อย 5 ตัวอักษร");
  const db = getDb();
  return db.transaction(() => {
    const pr = db.prepare("SELECT * FROM purchase_requests WHERE id = ?").get(prId) as (Pr & Record<string, unknown>) | undefined;
    if (!pr) throw new EraseError("not_found", "ไม่พบใบขอซื้อ");
    const po = db.prepare("SELECT * FROM purchase_orders WHERE pr_id = ?").get(prId) as ({ id: number; po_no: string; pay_expense_id: number | null; pay_status: string | null } & Record<string, unknown>) | undefined;
    if (po) {
      if ((db.prepare("SELECT COUNT(*) AS n FROM purchase_order_bills WHERE po_id = ?").get(po.id) as { n: number }).n > 0) throw new EraseError("has_bills", "ใบสั่งซื้อนี้ผูกกับบิลใน ACCOUNTA แล้ว ลบไม่ได้ ให้ยกเลิกแทน");
      if (po.pay_expense_id != null || po.pay_status === "paid") throw new EraseError("money_moved", "ใบสั่งซื้อนี้บันทึกการชำระเงินแล้ว ลบไม่ได้ ให้ยกเลิกแทน");
    }
    const refs = db.prepare("SELECT * FROM transfer_refs WHERE pr_id = ?").all(prId) as Array<{ id: number; code: string; status: string; expense_id: number | null; bank_line_id: number | null }>;
    if (refs.some((r) => r.expense_id != null || r.bank_line_id != null || r.status === "booked" || r.status === "cleared")) throw new EraseError("money_moved", "รหัสโอนของใบนี้ถูกบันทึกบัญชีหรือจับคู่กับ statement แล้ว ลบไม่ได้ ให้ยกเลิกแทน");
    for (const r of refs) {
      for (const t of ["petty_topups", "sweep_transfers", "petty_bank_payments"]) {
        if ((db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE ref_id = ?`).get(r.id) as { n: number }).n > 0) throw new EraseError("has_dependents", `รหัสโอน ${r.code} ถูกใช้ในรายการอื่นแล้ว ลบไม่ได้`);
      }
    }
    const snapshot = {
      pr, po: po ?? null, refs,
      items: db.prepare("SELECT * FROM purchase_request_items WHERE pr_id = ?").all(prId),
      approvals: db.prepare("SELECT * FROM pr_approvals WHERE pr_id = ?").all(prId),
      memos: db.prepare("SELECT id, memo_no FROM memos WHERE pr_id = ?").all(prId)
    };
    db.prepare("INSERT INTO purchase_erasures (pr_no, po_no, branch_id, reason, snapshot, erased_by) VALUES (?,?,?,?,?,?)").run(pr.pr_no, po?.po_no ?? null, pr.branch_id, why, JSON.stringify(snapshot), byUserId);
    db.prepare("UPDATE memos SET pr_id = NULL WHERE pr_id = ?").run(prId);
    db.prepare("DELETE FROM transfer_refs WHERE pr_id = ?").run(prId);
    if (po) db.prepare("DELETE FROM purchase_orders WHERE id = ?").run(po.id);       // bills cascade (none by the check above)
    db.prepare("DELETE FROM purchase_requests WHERE id = ?").run(prId);              // items + approvals cascade
    return { prNo: pr.pr_no, poNo: po?.po_no ?? null, refsErased: refs.length };
  })();
}

/** Give a request (and its order) the number PR/PO-YYYY-{seq}, provided nobody holds it. With renumberCodes, its transfer codes take the lowest free running numbers too. */
export function renumberPurchase(prId: number, seq: number, renumberCodes: boolean): { prNo: string; poNo: string | null; codes: string[] } {
  if (!Number.isInteger(seq) || seq < 1 || seq > 9999) throw new EraseError("bad_number", "เลขที่ไม่ถูกต้อง");
  const db = getDb();
  return db.transaction(() => {
    const pr = db.prepare("SELECT id, pr_no FROM purchase_requests WHERE id = ?").get(prId) as { id: number; pr_no: string } | undefined;
    if (!pr) throw new EraseError("not_found", "ไม่พบใบขอซื้อ");
    const newPr = withSeq(pr.pr_no, seq);
    if (!newPr) throw new EraseError("bad_number", "รูปแบบเลขที่ใบขอซื้อเดิมไม่รู้จัก หรือเลขที่ไม่อยู่ในช่วงที่ใช้ได้");
    const po = db.prepare("SELECT id, po_no FROM purchase_orders WHERE pr_id = ?").get(prId) as { id: number; po_no: string } | undefined;
    const newPo = po ? withSeq(po.po_no, seq) : null;
    if (po && !newPo) throw new EraseError("bad_number", "รูปแบบเลขที่ใบสั่งซื้อเดิมไม่รู้จัก หรือเลขที่ไม่อยู่ในช่วงที่ใช้ได้");
    if (newPr !== pr.pr_no && db.prepare("SELECT 1 FROM purchase_requests WHERE pr_no = ?").get(newPr)) throw new EraseError("number_taken", `เลข ${newPr} มีอยู่แล้ว`);
    if (po && newPo && newPo !== po.po_no && db.prepare("SELECT 1 FROM purchase_orders WHERE po_no = ?").get(newPo)) throw new EraseError("number_taken", `เลข ${newPo} มีอยู่แล้ว`);
    db.prepare("UPDATE purchase_requests SET pr_no = ? WHERE id = ?").run(newPr, prId);
    if (po && newPo) db.prepare("UPDATE purchase_orders SET po_no = ? WHERE id = ?").run(newPo, po.id);
    const codes: string[] = [];
    if (renumberCodes) {
      const refs = db.prepare("SELECT id, code FROM transfer_refs WHERE pr_id = ? ORDER BY id").all(prId) as Array<{ id: number; code: string }>;
      for (const r of refs) {
        const head = /^[A-Z]{2,3}\d{4}/.exec(r.code)?.[0];
        if (!head || r.code.length !== head.length + 4) { codes.push(r.code); continue; }            // old hyphenated codes are left alone
        let k = 1;
        while (db.prepare("SELECT 1 FROM transfer_refs WHERE code = ? AND id <> ?").get(`${head}${String(k).padStart(4, "0")}`, r.id)) k++;
        const code = `${head}${String(k).padStart(4, "0")}`;
        if (code !== r.code) db.prepare("UPDATE transfer_refs SET code = ? WHERE id = ?").run(code, r.id);
        codes.push(code);
      }
    }
    return { prNo: newPr, poNo: po ? newPo : null, codes };
  })();
}
