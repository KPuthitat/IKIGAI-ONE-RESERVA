import { NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/auth";
import { verifyAdminPin } from "@/lib/admin-pin";
import { logPersonaAction } from "@/lib/db";
import { compareBranches } from "@/lib/branch-compare";
import { comparableBranches, parsePeriod } from "@/lib/compare-access";
import { listNotes, saveNote, OVERALL } from "@/lib/branch-compare-notes";
import { notifyHodGroup } from "@/lib/purchase-notify";
import { getLineGroupId } from "@/lib/salesa-db";

// ANALYTICA branch comparison (owner 2026-12-07).
//   GET  ?a&b&p&m&d      → the comparison + the notes written for it
//   POST {action:"note",  a, b, p, m|d, param, note}   → save / clear one lesson
//   POST {action:"send",  a, b, p, m|d, pin}           → push the summary to the branches' HOD LINE group(s) (PIN, like the other REPORTA sends)

export const dynamic = "force-dynamic";

const today = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
const baseUrl = () => (process.env.NEXT_PUBLIC_PUBLIC_BASE_URL || "").replace(/\/$/, "");

function resolve(user: ReturnType<typeof requirePermission>, a: number, b: number) {
  const allowed = new Map(comparableBranches(user).map((x) => [x.id, x.name]));
  if (!Number.isInteger(a) || !Number.isInteger(b) || a === b || !allowed.has(a) || !allowed.has(b)) return null;
  return { A: { id: a, name: allowed.get(a)! }, B: { id: b, name: allowed.get(b)! } };
}

export async function GET(req: Request) {
  const user = requirePermission("reporta.manage");
  const q = new URL(req.url).searchParams;
  const br = resolve(user, Number(q.get("a")), Number(q.get("b")));
  if (!br) return NextResponse.json({ error: "invalid_branches", message: "เลือกสองสาขาที่ต่างกันและมีสิทธิ์เข้าถึง" }, { status: 400 });
  const { period, key } = parsePeriod({ p: q.get("p"), m: q.get("m"), d: q.get("d") }, today());
  const comparison = compareBranches(br.A, br.B, period, today());
  return NextResponse.json({ ok: true, comparison, notes: listNotes({ a: br.A.id, b: br.B.id, kind: period.kind, key }) });
}

const Base = { a: z.number().int().positive(), b: z.number().int().positive(), p: z.enum(["month", "week"]).optional(), m: z.string().optional(), d: z.string().optional() };
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("note"), ...Base, param: z.string().min(1).max(60), note: z.string().max(2000) }).strict(),
  z.object({ action: z.literal("send"), ...Base, pin: z.string().max(8) }).strict(),
  z.object({ action: z.literal("preview"), ...Base }).strict()
]);

/** The reason a LINE push failed, in plain Thai (codes from notifyHodGroup / sendLinePush). */
function whyTh(code: string | null): string {
  if (!code) return "ไม่ทราบสาเหตุ";
  if (code === "no_group") return "ยังไม่ได้ตั้งกลุ่ม LINE หัวหน้างานของสาขา";
  if (code === "platform_oa_not_configured") return "ยังไม่ได้ตั้งค่าบัญชีไลน์ทางการของระบบ";
  if (code === "line_429" || /429|quota|monthly limit/i.test(code)) return "โควตาข้อความไลน์ของเดือนนี้หมด";
  if (code === "line_401" || /401|invalid.*token|authenticat/i.test(code)) return "โทเคนบัญชีไลน์ไม่ถูกต้องหรือหมดอายุ";
  if (code === "line_400" || code === "line_404" || /not.*member|invalid.*to|400|404/i.test(code)) return "ส่งเข้ากลุ่มไม่ได้ อาจเป็นเพราะบอทไม่ได้อยู่ในกลุ่มแล้ว หรือรหัสกลุ่มไม่ถูกต้อง";
  return `รหัสข้อผิดพลาด ${code}`;
}

export async function POST(req: Request) {
  const user = requirePermission("reporta.manage");
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  const d = parsed.data;
  const br = resolve(user, d.a, d.b);
  if (!br) return NextResponse.json({ error: "invalid_branches", message: "เลือกสองสาขาที่ต่างกันและมีสิทธิ์เข้าถึง" }, { status: 400 });
  const { period, key } = parsePeriod({ p: d.p ?? null, m: d.m ?? null, d: d.d ?? null }, today());

  if (d.action === "note") {
    saveNote({ a: br.A.id, b: br.B.id, kind: period.kind, key }, d.param === "overall" ? OVERALL : d.param, d.note, user.id);
    logPersonaAction(user.id, "branch_compare.note", br.A.id);
    return NextResponse.json({ ok: true, notes: listNotes({ a: br.A.id, b: br.B.id, kind: period.kind, key }) });
  }

  if (d.action === "preview") {
    // what the card will say and where it goes, before anything is sent (owner 2026-12-29)
    const cmp = compareBranches(br.A, br.B, period, today());
    const lines = [`${br.A.name} เทียบ ${br.B.name} · ${cmp.range.label}`, ...cmp.summary.slice(0, 3), ...cmp.highlights.slice(0, 4).map((h) => `• ${h.text}`)];
    const to = [br.A, br.B].map((b) => ({ branch: b.name, hasGroup: !!getLineGroupId(b.id), group: getLineGroupId(b.id) }));
    const shared = to[0].group && to[0].group === to[1].group;
    return NextResponse.json({ ok: true, title: "เทียบสองสาขา · ถอดบทเรียน", lines, button: "เปิดดูการเทียบ",
      destinations: shared ? [{ label: `${br.A.name} และ ${br.B.name} (กลุ่มเดียวกัน)`, hasGroup: true }] : to.map((t) => ({ label: t.branch, hasGroup: t.hasGroup })) });
  }
  const gate = verifyAdminPin(user.id, d.pin);
  if (!gate.ok) return NextResponse.json({ error: gate.reason, message: gate.reason === "no_pin" ? "ยังไม่ได้ตั้ง PIN" : "PIN ไม่ถูกต้อง" }, { status: gate.reason === "no_pin" ? 400 : 403 });
  const cmp = compareBranches(br.A, br.B, period, today());
  if (!cmp.a.hasData && !cmp.b.hasData) return NextResponse.json({ error: "no_data", message: "ช่วงนี้ยังไม่มีข้อมูลยอดขายของทั้งสองสาขา" }, { status: 400 });
  const url = `${baseUrl()}/admin/reporta/compare?a=${br.A.id}&b=${br.B.id}&p=${period.kind}&${period.kind === "month" ? `m=${key}` : `d=${key}`}`;
  const lines = [`${br.A.name} เทียบ ${br.B.name} · ${cmp.range.label}`, ...cmp.summary.slice(0, 3), ...cmp.highlights.slice(0, 4).map((h) => `• ${h.text}`)];
  // One card per distinct HOD group (the branches often share one).
  const groups = new Map<string, number>();
  for (const id of [br.A.id, br.B.id]) { const g = getLineGroupId(id); if (g && !groups.has(g)) groups.set(g, id); }
  if (groups.size === 0) return NextResponse.json({ error: "no_group", message: "ยังไม่ได้ตั้งกลุ่ม LINE หัวหน้างานของทั้งสองสาขา (ตั้งที่ ANALYTICA → ตั้งค่ากลุ่ม LINE)" }, { status: 400 });
  let sent = 0, failed = 0, why: string | null = null;
  for (const branchId of groups.values()) {
    try {
      const r = await notifyHodGroup(branchId, { title: "เทียบสองสาขา · ถอดบทเรียน", lines, url, button: "เปิดดูการเทียบ" });
      if (r.ok) sent++; else { failed++; why = r.skipped ?? r.error ?? why; }
    } catch (e) { failed++; why = e instanceof Error ? e.message : "error"; console.error("[compare] send failed", e); }
  }
  logPersonaAction(user.id, "branch_compare.send", br.A.id);
  // say WHY (owner 2026-12-29: a bare "ส่งไม่สำเร็จ" gave nothing to act on); 424 rather than 502 so a reverse proxy never swaps the JSON for its own error page
  if (sent === 0) return NextResponse.json({ error: "send_failed", message: `ส่ง LINE ไม่สำเร็จ: ${whyTh(why)}` }, { status: 424 });
  return NextResponse.json({ ok: true, sent, failed });
}
