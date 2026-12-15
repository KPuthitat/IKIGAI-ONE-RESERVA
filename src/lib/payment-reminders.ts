// Payment reminders for the accounting team (owner 2026-12-16):
//   1. a purchase order on "ชำระล่วงหน้า" — told at once when it is issued, then every morning until someone records the payment
//   2. a credit bill that has a due date — told 3 days before it falls due (the existing digest still covers "due today / overdue")
// Cycle bills ("ชำระตามรอบของผู้ขาย") have no due date, so there is nothing to remind about until the cycle date is known.
// Every message is claimed once per (kind, item, day) in payment_reminders, so a cron that pings every few minutes cannot repeat it.
import { getDb, getSystemSettings } from "./db";
import { sendLinePush } from "./line";
import { getPlatformChannel } from "./messaging-channels";
import { noticeFlex } from "./special-duty-notify";
import { routeFor } from "./line-routing";

const fmt = (n: number) => n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const baseUrl = () => (process.env.NEXT_PUBLIC_PUBLIC_BASE_URL || "").replace(/\/$/, "");

/** True the first time (kind, ref, day) is claimed, false after. */
export function claimReminder(kind: string, refId: number, day: string): boolean {
  return getDb().prepare("INSERT OR IGNORE INTO payment_reminders (kind, ref_id, day) VALUES (?, ?, ?)").run(kind, refId, day).changes > 0;
}

export type UnpaidAdvancePo = { prId: number; poNo: string; prNo: string; vendorName: string; total: number; branchId: number; branchName: string; issuedAt: string };

/** POs issued on "ชำระล่วงหน้า" whose payment is not recorded yet (a cancelled PR drops out). */
export function listUnpaidAdvancePos(branchId?: number | null): UnpaidAdvancePo[] {
  const rows = getDb().prepare(`
    SELECT po.pr_id AS prId, po.po_no AS poNo, pr.pr_no AS prNo, po.vendor_name AS vendorName, po.total AS total,
           pr.branch_id AS branchId, b.name AS branchName, po.issued_at AS issuedAt
      FROM purchase_orders po
      JOIN purchase_requests pr ON pr.id = po.pr_id
      LEFT JOIN branches b ON b.id = pr.branch_id
     WHERE pr.pay_terms = 'advance' AND COALESCE(po.pay_status, 'pending') != 'paid'
       AND pr.status NOT IN ('cancelled', 'rejected', 'draft')
       AND (? IS NULL OR pr.branch_id = ?)
     ORDER BY po.issued_at ASC, po.id ASC`).all(branchId ?? null, branchId ?? null) as UnpaidAdvancePo[];
  return rows;
}

/** Where accounting reminders go: the event's route, else the executive/HR group the due-bill digest already uses. */
function accountingGroups(eventKey: string, branchId: number | null): string[] {
  return routeFor(eventKey, branchId, () => [getSystemSettings().recruita_exec_group_id]).ids;
}
async function pushTo(groups: string[], message: ReturnType<typeof noticeFlex>): Promise<boolean> {
  const token = getPlatformChannel()?.channel_token?.trim();
  if (!token || groups.length === 0) return false;
  let any = false;
  for (const g of groups) {
    const r = await sendLinePush(token, { to: g, messages: [message] }).catch(() => null);
    if (r?.ok) any = true; else console.warn(`[payment-reminder] ${g}: ${r?.error ?? r?.status ?? "failed"}`);
  }
  return any;
}

/** Pure: the card for one PO that is waiting for payment (issue notice and reminder share it). */
export function advancePoCard(po: Pick<UnpaidAdvancePo, "poNo" | "prNo" | "vendorName" | "total" | "branchName" | "prId">, reminder: boolean) {
  return noticeFlex({
    title: reminder ? "ใบสั่งซื้อรอชำระเงิน" : "ออกใบสั่งซื้อแบบชำระล่วงหน้า",
    lines: [`${po.poNo} ← ${po.prNo} · ${po.branchName}`, `ผู้ขาย: ${po.vendorName || "-"}`, `ยอดที่ต้องชำระ ฿${fmt(po.total)}`, reminder ? "ยังไม่มีการบันทึกว่าชำระแล้ว" : "กรุณาชำระเงินก่อนผู้ขายส่งของ แล้วบันทึกการชำระที่ใบสั่งซื้อ"],
    url: `${baseUrl()}/staff/inventa/purchasing/orders?pr=${po.prId}`, button: "เปิดใบสั่งซื้อ"
  });
}
/** Pure: one digest card for several unpaid advance POs (the daily morning reminder). */
export function advancePoDigest(pos: UnpaidAdvancePo[]) {
  const total = pos.reduce((s, p) => s + p.total, 0);
  return noticeFlex({
    title: `ใบสั่งซื้อรอชำระเงิน ${pos.length} รายการ`,
    lines: [...pos.slice(0, 12).map((p) => `${p.poNo} · ${p.branchName} · ${p.vendorName || "-"} · ฿${fmt(p.total)}`), ...(pos.length > 12 ? [`และอีก ${pos.length - 12} รายการ`] : []), `รวม ฿${fmt(total)}`],
    url: `${baseUrl()}/admin/accounta/expenses`, button: "ดูรายการรอชำระ"
  });
}

/** Called when a PO is issued: tell accounting at once if it is on advance payment. */
export async function notifyAdvancePoIssued(po: UnpaidAdvancePo): Promise<void> {
  if (!claimReminder("adv_po_issued", po.prId, "once")) return;
  await pushTo(accountingGroups("po.payment.accounting", po.branchId), advancePoCard(po, false));
}

const alreadySent = (kind: string, refId: number, day: string): boolean => !!getDb().prepare("SELECT 1 FROM payment_reminders WHERE kind = ? AND ref_id = ? AND day = ?").get(kind, refId, day);

/** Cron, from 09:00: one digest of every PO still waiting for payment (the ones issued today were just announced).
 *  Marked as sent only when a card really went out, so a missing LINE group never burns the day. */
export async function runAdvancePoDailyReminder(today: string): Promise<number> {
  if (alreadySent("adv_po_daily", 0, today)) return 0;
  const pos = listUnpaidAdvancePos().filter((p) => p.issuedAt.slice(0, 10) < today);
  if (pos.length === 0) return 0;
  const byBranch = new Map<number, UnpaidAdvancePo[]>();
  for (const p of pos) byBranch.set(p.branchId, [...(byBranch.get(p.branchId) ?? []), p]);
  let any = false;
  for (const [branchId, list] of byBranch) {
    if (await pushTo(accountingGroups("po.payment.accounting", branchId), advancePoDigest(list))) any = true;
  }
  if (any) claimReminder("adv_po_daily", 0, today);
  return any ? pos.length : 0;
}

export type SoonDueBill = { id: number; vendorName: string | null; amount: number; dueDate: string; branchId: number | null; branchName: string | null };
/** Unpaid confirmed bills falling due in 1..days days (today's are covered by the due-today digest), not announced yet. */
export function listBillsDueSoon(today: string, days = 3): SoonDueBill[] {
  const end = new Date(`${today}T00:00:00Z`); end.setUTCDate(end.getUTCDate() + days);
  const endIso = end.toISOString().slice(0, 10);
  const rows = getDb().prepare(`
    SELECT e.id, e.vendor_name AS vendorName, e.amount_total AS amount, e.due_date AS dueDate, e.branch_id AS branchId, b.name AS branchName
      FROM accounta_expenses e LEFT JOIN branches b ON b.id = e.branch_id
     WHERE e.review_status = 'confirmed' AND e.payment_status = 'unpaid' AND e.due_date IS NOT NULL
       AND e.due_date > ? AND e.due_date <= ?
     ORDER BY e.due_date ASC, e.amount_total DESC`).all(today, endIso) as SoonDueBill[];
  return rows.filter((r) => !getDb().prepare("SELECT 1 FROM payment_reminders WHERE kind = 'bill_due_soon' AND ref_id = ?").get(r.id));
}
export function billsDueSoonCard(bills: SoonDueBill[]) {
  const total = bills.reduce((s, b) => s + b.amount, 0);
  return noticeFlex({
    title: `บิลใกล้ครบกำหนดชำระ ${bills.length} รายการ`,
    lines: [...bills.slice(0, 12).map((b) => `${b.dueDate} · ${b.vendorName ?? "ไม่ระบุผู้จำหน่าย"}${b.branchName ? ` · ${b.branchName}` : ""} · ฿${fmt(b.amount)}`), ...(bills.length > 12 ? [`และอีก ${bills.length - 12} รายการ`] : []), `รวม ฿${fmt(total)}`],
    url: `${baseUrl()}/admin/accounta/expenses`, button: "ดูรายการบิล"
  });
}
/** Cron, from 09:00: warn once per bill, 3 days ahead. */
export async function runBillsDueSoonReminder(today: string): Promise<number> {
  const bills = listBillsDueSoon(today, 3);
  if (bills.length === 0) return 0;
  const sent = await pushTo(accountingGroups("bill.due.soon", null), billsDueSoonCard(bills));
  if (sent) for (const b of bills) claimReminder("bill_due_soon", b.id, "once");
  return sent ? bills.length : 0;
}
