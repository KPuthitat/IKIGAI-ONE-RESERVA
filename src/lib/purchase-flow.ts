// Where is this purchase right now? (owner 2026-11-26) One model for the flow chart: Memo → signatures → PR → approvals → PO → goods → bills.
// A purchase may skip the memo (a PR opened directly) — those steps show as "ข้าม". Funding requests have their own shorter chain.
import { getDb } from "./db";
import { approvalState } from "./pr-authority";
import { getPo, getPr, listLinkedBills, listItems, listPrs, type PrRow, type Viewer } from "./purchasing";
import { getMemoDetail, listMemos, type MemoDetail } from "./memos";
import { getCompare, type Scope } from "./quotes";

export type StepState = "done" | "current" | "todo" | "skipped" | "failed";
export type FlowPerson = { id?: number; name: string; status: "done" | "waiting" | "rejected"; at?: string | null };
export type FlowStep = { key: string; label: string; state: StepState; lines: string[]; people: FlowPerson[] };
export type Flow = {
  kind: "purchase" | "funding"; steps: FlowStep[]; headline: string; waitingOn: string[]; waitingIds: number[]; finished: boolean; failed: boolean;
  memoId: number | null; memoNo: string | null; prId: number | null; prNo: string | null; poNo: string | null;
};

const step = (key: string, label: string, state: StepState, lines: string[] = [], people: FlowPerson[] = []): FlowStep => ({ key, label, state, lines, people });
/** Who the headline names: up to two names, else how many (the full list is on the step itself). */
const whoText = (names: string[]): string => (names.length === 0 ? "" : names.length <= 2 ? names.join(", ") : `${names.length} ท่านมีสิทธิ์`);
/** One line on the chart about the quote comparison: how many rivals and who won, or why none were needed. */
function compareLine(scope: Scope, id: number): string {
  const c = getCompare(scope, id);
  if (c.soleSource) return "เทียบราคา: เป็นรายเดียวในตลาด (ระบุเหตุผลแล้ว)";
  if (c.quotes.length === 0) return c.required ? "เทียบราคา: ยังไม่มีใบเสนอราคา" : "";
  const won = c.quotes.find((q) => q.id === c.chosenQuoteId);
  return `เทียบราคา ${c.quotes.length} ราย${won ? ` · เลือก ${won.vendorName}` : " · ยังไม่ได้เลือก"}`;
}

/** Build the chart from a memo and/or a PR (either one is enough; the other is found through the link between them). */
export function buildFlow(args: { memoId?: number | null; prId?: number | null }): Flow {
  const db = getDb();
  let memoId = args.memoId ?? null, prId = args.prId ?? null;
  if (memoId == null && prId != null) memoId = (db.prepare("SELECT memo_id FROM purchase_requests WHERE id = ?").get(prId) as { memo_id: number | null } | undefined)?.memo_id ?? null;
  if (prId == null && memoId != null) prId = (db.prepare("SELECT pr_id FROM memos WHERE id = ?").get(memoId) as { pr_id: number | null } | undefined)?.pr_id ?? null;
  const memo: MemoDetail | null = memoId != null ? getMemoDetail(memoId) : null;
  if (memo?.kind === "funding") return fundingFlow(memo);
  const pr: PrRow | null = prId != null ? getPr(prId) : null;

  const steps: FlowStep[] = [];
  let headline = "", waitingOn: string[] = [], failed = false, finished = false;
  const stopAt = (msg: string) => { failed = true; headline = msg; };

  // 1–2: memo and its signatures (skipped when the PR was opened directly)
  if (!memo) {
    steps.push(step("memo", "Memorandum บันทึกข้อความ", "skipped", ["เปิดใบขอซื้อโดยตรง — ไม่ผ่านบันทึกข้อความ", ...(pr ? [pr.memoSkipReason.trim() ? `เหตุผลที่ข้ามบันทึกข้อความ: ${pr.memoSkipReason.trim()}` : "ยังไม่ได้ระบุเหตุผลที่ข้ามบันทึกข้อความ"] : [])]));
    steps.push(step("sign", "Memorandum signing ลงนามบันทึกข้อความ", "skipped"));
  } else {
    const memoOk = memo.status !== "draft";
    steps.push(step("memo", "Memorandum บันทึกข้อความ", memoOk ? "done" : memo.status === "cancelled" ? "failed" : "current",
      [`${memo.memoNo} · ${memo.authorName}`, compareLine("memo", memo.id), memo.status === "draft" ? "ร่าง — ยังไม่ส่งขอลงนาม" : memo.status === "cancelled" ? "ยกเลิก" : ""].filter(Boolean)));
    const people: FlowPerson[] = memo.signers.map((s) => ({ id: s.userId, name: s.name, status: s.status === "signed" ? "done" : s.status === "rejected" ? "rejected" : "waiting", at: s.signedAt }));
    const waiting = people.filter((p) => p.status === "waiting").map((p) => p.name);
    const rejected = people.find((p) => p.status === "rejected");
    const signed = memo.status === "approved" || memo.status === "pr_opened";
    const signState: StepState = signed ? "done" : memo.status === "pending" ? "current" : memo.status === "rejected" || memo.status === "cancelled" ? "failed" : "todo";
    steps.push(step("sign", "Memorandum signing ลงนามบันทึกข้อความ", signState, [`ลงนามแล้ว ${memo.signed}/${memo.signerCount}`], people));
    if (memo.status === "draft") headline = "บันทึกข้อความยังเป็นร่าง — รอผู้เขียนส่งขอลงนาม", waitingOn = [memo.authorName];
    else if (memo.status === "pending") { headline = `รอลงนามบันทึกข้อความ: ${whoText(waiting)}`; waitingOn = waiting; }
    else if (memo.status === "rejected") stopAt(`บันทึกข้อความไม่ได้รับความเห็นชอบ${rejected ? ` (${rejected.name})` : ""} — รอผู้เขียนแก้ไขแล้วส่งใหม่`);
    else if (memo.status === "cancelled") stopAt("บันทึกข้อความถูกยกเลิก");
    else if (memo.status === "approved") { headline = `บันทึกข้อความลงนามครบแล้ว — รอ ${memo.authorName} เปิดใบขอซื้อ`; waitingOn = [memo.authorName]; }
  }

  // 3–4: PR and its approvals
  const prStarted = !!pr && pr.status !== "draft";
  steps.push(step("pr", "Purchase request (PR) ออกใบขอซื้อ", pr ? (pr.status === "cancelled" ? "failed" : pr.status === "draft" ? "current" : "done") : memo?.status === "approved" ? "current" : "todo",
    pr ? [`${pr.prNo} · ${pr.requestedByName}`, memo ? "" : compareLine("pr", pr.id), pr.status === "draft" ? "ร่าง — ยังไม่ส่งอนุมัติ" : ""].filter(Boolean) : memo?.status === "approved" ? ["ดึงรายการจากบันทึกข้อความมาให้อัตโนมัติ"] : []));
  if (pr) {
    const ap = pr.status === "draft" ? null : approvalState(pr.id);
    const people: FlowPerson[] = ap ? [...ap.approvals.map((a) => ({ id: a.userId, name: a.name, status: a.decision === "approve" ? "done" as const : "rejected" as const, at: a.at })),
      ...(ap.approved ? [] : ap.eligible.map((e) => ({ id: e.id, name: e.name, status: "waiting" as const })))] : [];
    const state: StepState = pr.status === "rejected" ? "failed" : pr.status === "draft" ? "todo" : pr.status === "submitted" ? "current" : pr.status === "cancelled" ? "failed" : "done";
    steps.push(step("approve", "Purchase request (PR) approval อนุมัติใบขอซื้อ", state, ap ? [`เกณฑ์: ${ap.ruleText}`, ...(ap.approved ? ["ครบตามเกณฑ์"] : ap.approveCount > 0 ? [ap.remainingText] : [])] : [], people));
    if (pr.status === "draft") { headline = "ใบขอซื้อยังเป็นร่าง — รอผู้ขอส่งอนุมัติ"; waitingOn = [pr.requestedByName]; }
    else if (pr.status === "submitted" && ap) { const w = ap.eligible.map((e) => e.name); headline = `รออนุมัติใบขอซื้อ: ${ap.remainingText}${w.length ? ` (${whoText(w)})` : ""}`; waitingOn = w; }
    else if (pr.status === "rejected") stopAt(`ใบขอซื้อไม่อนุมัติ${pr.decisionNote ? `: ${pr.decisionNote}` : ""}`);
    else if (pr.status === "cancelled") stopAt("ใบขอซื้อถูกยกเลิก");
  } else {
    steps.push(step("approve", "ใบขอซื้อ approval อนุมัติใบขอซื้อ", "todo"));
  }

  // 5–7: PO, goods, bills
  const po = pr ? getPo(pr.id) : null;
  const afterApproval = !!pr && ["approved", "ordered", "received", "closed"].includes(pr.status);
  steps.push(step("po", "Purchase order (PO) ออกใบสั่งซื้อ", po ? "done" : pr?.status === "approved" ? "current" : "todo", po ? [`${po.poNo} · ${po.vendorName}`, po.expectedDate ? `กำหนดส่ง ${po.expectedDate}` : ""].filter(Boolean) : pr?.status === "approved" ? ["รอแอดมินสาขา/ผู้บริหารเปิดใบสั่งซื้อ"] : []));
  const toStock = pr ? listItems(pr.id).some((i) => i.inventaItemId) : false;
  steps.push(step("receive", "Goods receipt รับสินค้า", pr?.status === "received" || pr?.status === "closed" ? "done" : pr?.status === "ordered" ? "current" : "todo",
    po?.receivedAt ? [`รับเมื่อ ${po.receivedAt}`, po.stockAppliedAt ? "เพิ่มเข้าสต๊อก INVENTA แล้ว" : toStock ? "" : ""].filter(Boolean) : toStock ? ["รับแล้วสต๊อก INVENTA เพิ่มเอง"] : []));
  const bills = pr ? listLinkedBills(pr.id).length : 0;
  steps.push(step("bill", "Bill matching & close ผูกบิลและปิดงาน", pr?.status === "closed" ? "done" : pr?.status === "received" ? "current" : "todo", pr && (pr.status === "received" || pr.status === "closed") ? [`ผูกบิลแล้ว ${bills} ใบ`] : []));
  if (!failed && afterApproval) {
    if (pr!.status === "approved") { headline = "ใบขอซื้ออนุมัติแล้ว — รอเปิดใบสั่งซื้อ"; waitingOn = ["แอดมินสาขา / ผู้บริหาร"]; }
    else if (pr!.status === "ordered") { headline = `สั่งซื้อแล้ว (${po?.poNo ?? "ใบสั่งซื้อ"}) — รอรับของ`; waitingOn = ["แอดมินสาขา"]; }
    else if (pr!.status === "received") { headline = "รับของแล้ว — รอผูกบิลที่ลงบัญชีเพื่อปิดงาน"; waitingOn = ["ฝ่ายบัญชี"]; }
    else if (pr!.status === "closed") { headline = "เสร็จสิ้น — ผูกบิลครบแล้ว"; finished = true; }
  }
  if (!headline) headline = "ยังไม่เริ่ม";
  void prStarted;
  return { kind: "purchase", steps, headline, waitingOn, waitingIds: waitingIdsOf(steps, memo, pr), finished, failed, memoId, memoNo: memo?.memoNo ?? null, prId: pr?.id ?? null, prNo: pr?.prNo ?? null, poNo: po?.poNo ?? null };
}

/** Ids of the people the purchase is waiting on right now (signers / approvers / the author), so "waiting for me" can be told apart. */
function waitingIdsOf(steps: FlowStep[], memo: MemoDetail | null, pr: PrRow | null): number[] {
  const cur = steps.find((s) => s.state === "current");
  if (!cur) return [];
  const ids = cur.people.filter((p) => p.status === "waiting" && p.id != null).map((p) => p.id as number);
  if (!ids.length) {
    if (cur.key === "pr") { if (pr) ids.push(pr.requestedBy); else if (memo) ids.push(memo.authorId); }
    if (cur.key === "memo" && memo) ids.push(memo.authorId);
  }
  return ids;
}

/** Funding request (SCB → KBANK): memo → signatures → awaiting transfer → transferred. */
function fundingFlow(memo: MemoDetail): Flow {
  const db = getDb();
  const t = db.prepare("SELECT status, transferred_on, actual_amount, out_line_id FROM fund_transfers WHERE memo_id = ? ORDER BY id DESC LIMIT 1").get(memo.id) as { status: string; transferred_on: string | null; actual_amount: number | null; out_line_id: number | null } | undefined;
  const people: FlowPerson[] = memo.signers.map((s) => ({ id: s.userId, name: s.name, status: s.status === "signed" ? "done" : s.status === "rejected" ? "rejected" : "waiting", at: s.signedAt }));
  const waiting = people.filter((p) => p.status === "waiting").map((p) => p.name);
  const signed = memo.status === "approved";
  const failed = memo.status === "rejected" || memo.status === "cancelled" || t?.status === "cancelled";
  const steps = [
    step("memo", "Funding memorandum บันทึกข้อความขอเบิกเงิน", memo.status === "draft" ? "current" : "done", [`${memo.memoNo} · ${memo.authorName}`, `${memo.fromAccountName ?? ""} → ${memo.toAccountName ?? ""}`]),
    step("sign", "Signing ลงนาม", signed ? "done" : memo.status === "pending" ? "current" : failed ? "failed" : "todo", [`ลงนามแล้ว ${memo.signed}/${memo.signerCount}`], people),
    step("transfer", "Finance transfer ฝ่ายการเงินโอนเงิน", t?.status === "transferred" ? "done" : t?.status === "awaiting" ? "current" : t?.status === "cancelled" ? "failed" : "todo", t?.status === "awaiting" ? ["รอบันทึกว่าโอนแล้ว (หรือรอจับคู่จาก statement)"] : []),
    step("funds", "Funds received เงินเข้าบัญชีจัดซื้อ", t?.status === "transferred" ? "done" : "todo", t?.status === "transferred" ? [`โอนเมื่อ ${t.transferred_on ?? "—"}${t.actual_amount != null ? ` · ฿${t.actual_amount.toLocaleString("th-TH")}` : ""}`, t.out_line_id != null ? "จับคู่จาก statement อัตโนมัติ" : ""].filter(Boolean) : [])
  ];
  let headline = "", waitingOn: string[] = [], finished = false;
  if (memo.status === "draft") { headline = "บันทึกข้อความยังเป็นร่าง — รอผู้เขียนส่งขอลงนาม"; waitingOn = [memo.authorName]; }
  else if (memo.status === "pending") { headline = `รอลงนาม: ${whoText(waiting)}`; waitingOn = waiting; }
  else if (failed) headline = memo.status === "rejected" ? "บันทึกข้อความไม่ได้รับความเห็นชอบ" : "ยกเลิกแล้ว";
  else if (t?.status === "awaiting") { headline = "ลงนามครบแล้ว — รอฝ่ายการเงินโอนเงิน"; waitingOn = ["ฝ่ายการเงิน"]; }
  else if (t?.status === "transferred") { headline = "โอนเงินแล้ว — พร้อมให้ฝ่ายจัดซื้อใช้"; finished = true; }
  return { kind: "funding", steps, headline, waitingOn, waitingIds: waitingIdsOf(steps, memo, null), finished, failed, memoId: memo.id, memoNo: memo.memoNo, prId: null, prNo: null, poNo: null };
}

// ── the tracker: every purchase still moving ──
export type FlowRow = { key: string; kind: "purchase" | "funding"; title: string; number: string; amount: number; branchName: string; waitingMe: boolean; flow: Flow };

/** Purchases that are not finished: memos (with their PR when there is one) and PRs opened directly. People waiting for me come first. */
export function listInFlight(viewer: Viewer, branchIds: number[]): FlowRow[] {
  const rows: FlowRow[] = [];
  const memos = listMemos(viewer).filter((m) => m.status !== "cancelled");
  const seenMemo = new Set(memos.map((m) => m.id));
  for (const m of memos) {
    const flow = buildFlow({ memoId: m.id });
    if (flow.finished) continue;
    if (m.prId) { const st = getPr(m.prId)?.status; if (st === "cancelled" || st === "closed") continue; }
    rows.push({ key: `m${m.id}`, kind: flow.kind, title: m.subject, number: m.prNo ? `${m.memoNo} → ${m.prNo}` : m.memoNo, amount: m.total, branchName: m.branchName, waitingMe: flow.waitingIds.includes(viewer.userId), flow });
  }
  for (const p of listPrs({ branchIds, status: ["draft", "submitted", "approved", "ordered", "received"] })) {
    if (p.memoId != null && seenMemo.has(p.memoId)) continue;
    const flow = buildFlow({ prId: p.id });
    if (flow.finished) continue;
    rows.push({ key: `p${p.id}`, kind: "purchase", title: p.title, number: p.poNo ? `${p.prNo} → ${p.poNo}` : p.prNo, amount: p.total, branchName: p.branchName, waitingMe: flow.waitingIds.includes(viewer.userId), flow });
  }
  return rows.sort((a, b) => Number(b.waitingMe) - Number(a.waitingMe));
}

// ── the overview: how many purchases sit at each step (owner 2026-12-09) ──
export type StageGroup = { label: string; n: number; tone: "ok" | "bad" | "mute" };
export type StageSummary = { key: "memo" | "sign" | "pr" | "approve" | "po" | "receive" | "bill"; pending: number; groups: StageGroup[] };

/** Per step: what is waiting there right now (all time) and, for the year so far, what passed it / was turned down. */
export function stageSummary(viewer: Viewer, branchIds: number[], now = new Date(Date.now() + 7 * 3600_000)): StageSummary[] {
  const year = String(now.getUTCFullYear());
  const memos = listMemos(viewer).filter((m) => m.kind === "purchase");
  const memoThisYear = memos.filter((m) => m.createdAt.slice(0, 4) === year);
  const prs = listPrs({ branchIds });
  const prYear = listPrs({ branchIds, year: Number(year) });
  const cnt = <T,>(l: T[], f: (x: T) => boolean) => l.filter(f).length;
  const st = (...s: string[]) => (p: { status: string }) => s.includes(p.status);
  const after = ["approved", "ordered", "received", "closed"];
  return [
    { key: "memo", pending: cnt(memos, st("draft")), groups: [{ label: "เปิดใบขอซื้อตรง (ข้ามบันทึกข้อความ)", n: cnt(prYear, (p) => p.memoId == null && p.status !== "draft" && p.status !== "cancelled"), tone: "mute" }] },
    { key: "sign", pending: cnt(memos, st("pending")), groups: [
      { label: "ลงนามครบ", n: cnt(memoThisYear, st("approved", "pr_opened")), tone: "ok" },
      { label: "ไม่เห็นชอบ", n: cnt(memoThisYear, st("rejected")), tone: "bad" }] },
    { key: "pr", pending: cnt(prs, st("draft")) + cnt(memos, (m) => m.status === "approved" && m.prId == null), groups: [{ label: "ส่งขออนุมัติแล้ว", n: cnt(prYear, (p) => p.status !== "draft" && p.status !== "cancelled"), tone: "ok" }] },
    { key: "approve", pending: cnt(prs, st("submitted")), groups: [
      { label: "อนุมัติ", n: cnt(prYear, (p) => after.includes(p.status)), tone: "ok" },
      { label: "ปฏิเสธ", n: cnt(prYear, st("rejected")), tone: "bad" }] },
    { key: "po", pending: cnt(prs, st("approved")), groups: [{ label: "ออกใบสั่งซื้อแล้ว", n: cnt(prYear, st("ordered", "received", "closed")), tone: "ok" }] },
    { key: "receive", pending: cnt(prs, st("ordered")), groups: [{ label: "รับของแล้ว", n: cnt(prYear, st("received", "closed")), tone: "ok" }] },
    { key: "bill", pending: cnt(prs, st("received")), groups: [{ label: "ปิดงานแล้ว", n: cnt(prYear, st("closed")), tone: "ok" }] }
  ];
}
