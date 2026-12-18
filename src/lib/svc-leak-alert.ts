// Daily Service Charge leak alert (owner 2026-11-30): once a day per branch, at the branch's pending-digest time, one LINE card to the HR / executive group
// when something would make people fall out of SVC. It is the svc-leak-check page's findings, trimmed to what can still be fixed today:
//   • unrostered clock-ins and missing punches of this month (and of last month during the first week, while it is still being closed)
//   • people with no shift at all this month — from the 8th on (before that the roster may simply not be entered yet)
//   • people with no shift next month — from the 20th on
// Nothing is sent when there is nothing to say; the day is stamped either way so an empty afternoon is not retried.
import { getDb } from "./db";
import { svcLeakCheck, type LeakCheck } from "./svc-leak-check";

const PUBLIC_BASE = (process.env.PUBLIC_BASE_URL ?? "https://ikigaimedihealth.com").replace(/\/$/, "");
const MAX_NAMES = 5;
const prevMonth = (ym: string) => { const [y, m] = ym.split("-").map(Number); return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7); };

export type AlertPart = { yearMonth: string; check: LeakCheck; unrostered: number; missing: number; noRoster: number; nextNoRoster: number };
export type AlertSummary = { total: number; parts: AlertPart[] };

export function alertSummary(branchId: number, today: string): AlertSummary {
  const day = Number(today.slice(8, 10));
  const cur = today.slice(0, 7);
  const months = day <= 7 ? [prevMonth(cur), cur] : [cur];
  const parts: AlertPart[] = months.map((ym) => {
    const check = svcLeakCheck(branchId, ym, today);
    const isCur = ym === cur;
    return { yearMonth: ym, check, unrostered: check.unrostered.length, missing: check.missingPunch.length,
      noRoster: isCur && day >= 8 ? check.noRoster.length : 0, nextNoRoster: isCur && day >= 20 ? check.next.noRoster.length : 0 };
  });
  return { total: parts.reduce((s, p) => s + p.unrostered + p.missing + p.noRoster + p.nextNoRoster, 0), parts };
}

const THAI_MONTH = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const dm = (d: string) => `${Number(d.slice(8, 10))} ${THAI_MONTH[Number(d.slice(5, 7)) - 1]}`;
const monthTh = (ym: string) => `${THAI_MONTH[Number(ym.slice(5, 7)) - 1]} ${Number(ym.slice(0, 4)) + 543}`;

export function svcLeakAlertFlex(args: { branchName: string; today: string; summary: AlertSummary; headerColor?: string | null }): { type: "flex"; altText: string; contents: Record<string, unknown> } {
  const color = args.headerColor || "#1a2b50";
  const block = (title: string, count: number, names: string[]): Array<Record<string, unknown>> => {
    if (count === 0) return [];
    const shown = names.slice(0, MAX_NAMES);
    return [
      { type: "box", layout: "baseline", margin: "lg", contents: [
        { type: "text", text: title, weight: "bold", size: "sm", color: "#1a2b50", flex: 3, wrap: true },
        { type: "text", text: `${count} รายการ`, size: "xs", color: "#c2334d", align: "end", flex: 1 } ] },
      ...shown.map((n) => ({ type: "text", text: `•  ${n}`, size: "xs", color: "#444444", wrap: true, margin: "xs" })),
      ...(names.length > shown.length ? [{ type: "text", text: `+ อีก ${names.length - shown.length} รายการ`, size: "xxs", color: "#888888", margin: "xs" }] : [])
    ];
  };
  const body: Array<Record<string, unknown>> = [];
  for (const p of args.summary.parts) {
    const c = p.check;
    body.push(
      ...block(`ลงเวลาวันที่ไม่มีกะ (${monthTh(p.yearMonth)})`, p.unrostered, c.unrostered.map((u) => `${u.name} · ${dm(u.date)}${u.approvedRequest ? " (มีคำขอที่อนุมัติแล้ว)" : ""}`)),
      ...block(`ลืมลงเวลาเข้า/ออก (${monthTh(p.yearMonth)})`, p.missing, c.missingPunch.map((u) => `${u.name} · ${dm(u.date)}`)),
      ...block(`ไม่มีกะเลยทั้งเดือน (${monthTh(p.yearMonth)})`, p.noRoster, c.noRoster.map((u) => u.name)),
      ...block(`เดือนหน้ายังไม่มีกะ (${monthTh(c.next.yearMonth)})`, p.nextNoRoster, c.next.noRoster.map((u) => u.name))
    );
  }
  const month = args.summary.parts[args.summary.parts.length - 1].yearMonth;
  return {
    type: "flex",
    altText: `ตรวจตกหล่น Service Charge ${args.summary.total} รายการ · ${args.branchName}`,
    contents: {
      type: "bubble", size: "mega",
      header: { type: "box", layout: "vertical", paddingAll: "16px", backgroundColor: color, contents: [
        { type: "text", text: "ตรวจตกหล่น Service Charge", size: "xs", color: "#c9b27a", weight: "bold" },
        { type: "text", text: args.branchName, size: "lg", color: "#ffffff", weight: "bold", margin: "xs", wrap: true },
        { type: "text", text: `ประจำวันที่ ${args.today} · คนเหล่านี้กำลังจะเสียสิทธิ์เซอร์วิสชาร์จ ถ้าไม่แก้`, size: "xxs", color: "#c9b27a", margin: "xs", wrap: true } ] },
      body: { type: "box", layout: "vertical", spacing: "none", paddingAll: "16px", contents: body },
      footer: { type: "box", layout: "vertical", spacing: "sm", paddingAll: "16px", contents: [
        { type: "button", style: "primary", color, height: "sm", action: { type: "uri", label: "เปิดหน้าตรวจตกหล่น", uri: `${PUBLIC_BASE}/admin/persona/service-charge/check?month=${month}` } } ] }
    }
  };
}

type Push = (flex: ReturnType<typeof svcLeakAlertFlex>) => Promise<void>;
type BranchRow = { id: number; name: string; brand_color: string | null; pending_digest_time: string | null };

/** Called by the 5-minute cron. Branches that have a pending-digest time get the alert at that time (same group, same hour as the digest). */
export async function runSvcLeakAlertDaily(args: { today: string; hhmm: string; push?: Push }): Promise<{ sent: number; checked: number }> {
  const db = getDb();
  const push: Push = args.push ?? (async (flex) => { const { notifyToHrGroup } = await import("./line"); await notifyToHrGroup(flex as never); });
  const rows = db.prepare("SELECT id, name, brand_color, pending_digest_time FROM branches WHERE status != 'closed' AND pending_digest_time IS NOT NULL AND TRIM(pending_digest_time) <> ''").all() as BranchRow[];
  let sent = 0, checked = 0;
  for (const b of rows) {
    if (args.hhmm < (b.pending_digest_time ?? "")) continue;
    // claim the day first, so a re-run (or a slow push) never sends twice
    const claim = db.prepare("INSERT OR IGNORE INTO svc_leak_alert_log (branch_id, sent_date, total) VALUES (?, ?, 0)").run(b.id, args.today);
    if (claim.changes === 0) continue;
    checked++;
    const summary = alertSummary(b.id, args.today);
    db.prepare("UPDATE svc_leak_alert_log SET total = ? WHERE branch_id = ? AND sent_date = ?").run(summary.total, b.id, args.today);
    if (summary.total === 0) continue;
    await push(svcLeakAlertFlex({ branchName: b.name, today: args.today, summary, headerColor: b.brand_color }));
    sent++;
  }
  return { sent, checked };
}
