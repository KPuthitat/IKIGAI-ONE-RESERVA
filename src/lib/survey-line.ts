// The survey card for the staff LINE group (owner 2026-12-16): นกฮูก posts the question with one button per answer of the FIRST
// single-choice question, plus a button to answer everything on the web. A tap is tied to the LINE account that is linked to an employee
// (users.line_user_id), signed with the channel secret like the other owl cards. Reminders go to the same group.
import crypto from "node:crypto";
import { getDb, getSystemSettings } from "./db";
import { routeFor } from "./line-routing";
import { sendLinePush } from "./line";
import { getPlatformChannel } from "./messaging-channels";
import { claimReminder } from "./payment-reminders";
import { SurveyError, dueSoon, getSurvey, questionsOf, saveQuickAnswer, audienceOf, type Question, type Survey } from "./surveys";

const SEC = 45 * 86400;
const sign = (body: string, secret: string) => crypto.createHmac("sha256", secret).update(body).digest("hex").slice(0, 20);
const baseUrl = () => (process.env.NEXT_PUBLIC_PUBLIC_BASE_URL || "").replace(/\/$/, "");
const dmy = (d: string) => d.split("-").reverse().join("/");

/** postback data: owl_sv:<survey>:<question>:<option index>:<expiry>:<sig> (well under LINE's 300-character limit). */
export function surveyData(surveyId: number, questionId: number, optionIdx: number, secret: string, nowSec = Math.floor(Date.now() / 1000)): string {
  const body = `owl_sv:${surveyId}:${questionId}:${optionIdx}:${nowSec + SEC}`;
  return `${body}:${sign(body, secret)}`;
}

export type SurveyCardOpts = { reminder?: { responded: number; audience: number } };

/** Pure: the card. Buttons for the first question only when it is a single-choice one. */
export function surveyFlex(s: Survey, qs: Question[], secret: string, appUrl: string, o: SurveyCardOpts = {}) {
  const first = qs[0];
  const text = (t: string, x: Record<string, unknown> = {}) => ({ type: "text", text: t, size: "sm", color: "#1a1a2e", wrap: true, ...x });
  const body: unknown[] = [];
  if (o.reminder) body.push(text(`ตอบแล้ว ${o.reminder.responded} จาก ${o.reminder.audience} คน ยังไม่ตอบ ${Math.max(0, o.reminder.audience - o.reminder.responded)} คน`, { weight: "bold", color: "#b45309" }));
  if (s.description) body.push(text(s.description, { margin: "md" }));
  if (first) body.push(text(`${first.label}${qs.length > 1 ? ` (และอีก ${qs.length - 1} คำถามในระบบ)` : ""}`, { weight: "bold", margin: "md" }));
  const meta = [s.custom ? "เฉพาะผู้ที่ได้รับเชิญ" : s.branchName ? `เฉพาะสาขา ${s.branchName}` : "พนักงานทุกสาขา", s.closesOn ? `ตอบได้ถึงวันที่ ${dmy(s.closesOn)}` : "", s.anonymous ? "ไม่แสดงชื่อผู้ตอบ" : ""].filter(Boolean).join(" · ");
  body.push(text(meta, { color: "#64748b", size: "xs", margin: "md" }));
  const footer: unknown[] = [];
  if (first?.kind === "single") first.options.slice(0, 10).forEach((opt, i) => footer.push({ type: "button", style: i === 0 ? "primary" : "secondary", color: i === 0 ? "#0FA596" : undefined, height: "sm", action: { type: "postback", label: opt.slice(0, 20), data: surveyData(s.id, first.id, i, secret), displayText: opt.slice(0, 300) } }));
  footer.push({ type: "button", style: "link", height: "sm", action: { type: "uri", label: qs.length > 1 || first?.kind !== "single" ? "ตอบแบบสำรวจในระบบ" : "เปิดในระบบ", uri: `${appUrl}/staff/persona/surveys` } });
  return {
    type: "flex" as const, altText: `${o.reminder ? "เตือน: " : "แบบสำรวจ: "}${s.title}`,
    contents: {
      type: "bubble", size: "giga",
      header: { type: "box", layout: "vertical", backgroundColor: "#0FA596", paddingAll: "18px", contents: [
        { type: "text", text: o.reminder ? "เตือนแบบสำรวจ" : "แบบสำรวจ", color: "#D5F5F0", size: "xxs", weight: "bold" },
        { type: "text", text: s.title, color: "#ffffff", size: "lg", weight: "bold", wrap: true, margin: "sm" }
      ] },
      body: { type: "box", layout: "vertical", spacing: "xs", paddingAll: "18px", contents: body },
      footer: { type: "box", layout: "vertical", spacing: "sm", paddingAll: "12px", contents: footer }
    }
  };
}

/** Where the card goes: the "survey.new" route, else the branch's staff group, else the company-wide staff group. */
export function surveyGroups(branchId: number | null): string[] {
  const db = getDb();
  return routeFor("survey.new", branchId, () => [
    branchId != null ? (db.prepare("SELECT staff_group_id g FROM branches WHERE id = ?").get(branchId) as { g: string | null } | undefined)?.g?.trim() : null,
    getSystemSettings().global_staff_group_id?.trim()
  ].filter(Boolean).slice(0, 1) as string[]).ids;
}

/** Fire-and-forget safe: a missing group or token is a quiet skip — creating a survey must never fail because LINE is not set up. */
export async function sendSurveyCard(surveyId: number, o: SurveyCardOpts = {}): Promise<{ ok: boolean; skipped?: string; error?: string; groups?: number }> {
  const s = getSurvey(surveyId);
  if (!s) return { ok: false, skipped: "not_found" };
  const groups = surveyGroups(s.branchId);
  if (!groups.length) return { ok: false, skipped: "no_group" };
  const ch = getPlatformChannel();
  if (!ch?.channel_token?.trim()) return { ok: false, skipped: "platform_oa_not_configured" };
  const msg = surveyFlex(s, questionsOf(surveyId), ch.channel_secret ?? "", baseUrl(), o);
  let sent = 0, err: string | undefined;
  for (const to of groups) {
    const r = await sendLinePush(ch.channel_token, { to, messages: [msg as never] }).catch((e) => ({ ok: false, status: 0, error: String(e) }));
    if (r.ok) sent++; else err = (r as { error?: string }).error ?? `line_${(r as { status: number }).status}`;
  }
  return { ok: sent > 0, groups: sent, error: sent ? undefined : err };
}

/** The reminder for a survey: counts of who has answered, once a day per survey. */
export async function sendSurveyReminder(surveyId: number): Promise<{ ok: boolean; skipped?: string; error?: string }> {
  const s = getSurvey(surveyId);
  if (!s) return { ok: false, skipped: "not_found" };
  const r = await sendSurveyCard(surveyId, { reminder: { responded: (getDb().prepare("SELECT COUNT(*) n FROM survey_responses WHERE survey_id = ?").get(surveyId) as { n: number }).n, audience: audienceOf(s.id, s.branchId).length } });
  return r;
}

/** Cron, from 09:00: a survey whose last day is today or tomorrow reminds the group once a day (only while someone has not answered). Returns how many were sent. */
export async function runSurveyReminders(today: string): Promise<number> {
  let n = 0;
  for (const d of dueSoon(today)) {
    if (!claimReminder("survey_due", d.survey.id, today)) continue;
    const r = await sendSurveyReminder(d.survey.id);
    if (r.ok) n++; else getDb().prepare("DELETE FROM payment_reminders WHERE kind = 'survey_due' AND ref_id = ? AND day = ?").run(d.survey.id, today);   // no group yet → try again later
  }
  return n;
}

/** A tap on an answer button. Returns the text to reply with, or null to stay silent (forged / unrelated). */
export function handleSurveyPostback(a: { data: string; lineUserId?: string; secret: string; nowSec?: number }): string | null {
  const p = a.data.split(":");
  if (p.length !== 6 || p[0] !== "owl_sv") return null;
  const good = sign(p.slice(0, 5).join(":"), a.secret);
  if (p[5].length !== good.length || !crypto.timingSafeEqual(Buffer.from(p[5]), Buffer.from(good))) return null;
  if ((a.nowSec ?? Math.floor(Date.now() / 1000)) > Number(p[4])) return "ปุ่มนี้หมดอายุแล้ว กรุณาตอบในระบบที่เมนู PERSONA › แบบสำรวจ";
  const db = getDb();
  const u = a.lineUserId ? db.prepare("SELECT id, display_name FROM users WHERE line_user_id = ? AND status NOT IN ('disabled','resigned','terminated')").get(a.lineUserId) as { id: number; display_name: string } | undefined : undefined;
  if (!u) return "ไม่พบบัญชี LINE นี้ในระบบ กรุณากดปุ่ม “ตอบแบบสำรวจในระบบ” เพื่อเข้าสู่ระบบแล้วตอบ";
  const survey = getSurvey(Number(p[1]));
  const q = survey ? questionsOf(survey.id).find((x) => x.id === Number(p[2])) : undefined;
  const option = q?.options[Number(p[3])];
  if (!survey) return "แบบสำรวจนี้ถูกลบแล้ว";
  if (!q || option === undefined) return null;
  try {
    const r = saveQuickAnswer(survey.id, u.id, q.id, option);
    const who = survey.anonymous ? "" : `${u.display_name} `;
    const shown = survey.anonymous ? "" : ` “${option}”`;
    return `${who}บันทึกคำตอบแล้ว${shown}${r.complete ? "" : " ยังมีคำถามที่เหลือ กรุณาตอบต่อในระบบที่เมนู PERSONA › แบบสำรวจ"}`;
  } catch (e) {
    if (e instanceof SurveyError) return e.code === "closed" ? "แบบสำรวจนี้ปิดรับคำตอบแล้ว" : e.code === "not_audience" ? "ท่านไม่ได้อยู่ในกลุ่มผู้ตอบแบบสำรวจนี้" : "บันทึกคำตอบไม่สำเร็จ กรุณาตอบในระบบ";
    throw e;
  }
}
