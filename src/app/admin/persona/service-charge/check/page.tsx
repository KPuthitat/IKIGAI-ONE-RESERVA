import type { Metadata } from "next";
import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { hasAdminPin } from "@/lib/admin-pin";
import { listPositions, listShiftCodes } from "@/lib/roster";
import RosterFixButton from "./RosterFixButton";
import { getDb, type Branch } from "@/lib/db";
import { getLang } from "@/lib/lang-server";
import { t } from "@/lib/i18n";
import { svcLeakCheck, estimateLostSvc, type LeakPerson } from "@/lib/svc-leak-check";
import { fmtMoney } from "@/lib/format";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ตรวจตกหล่นเซอร์วิสชาร์จ · PERSONA" };

// Who is about to lose Service Charge (owner 2026-11-30). Read-only: shows what the calculation will drop while the roster can still be fixed.
const THAI_MONTH = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const dm = (d: string) => `${Number(d.slice(8, 10))} ${THAI_MONTH[Number(d.slice(5, 7)) - 1]}`;
const monthTh = (ym: string) => `${THAI_MONTH[Number(ym.slice(5, 7)) - 1]} ${Number(ym.slice(0, 4)) + 543}`;
const shift = (ym: string, n: number) => { const [y, m] = ym.split("-").map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7); };
const who = (p: LeakPerson) => <span className="font-medium">{p.employeeCode ? `${p.employeeCode} · ` : ""}{p.name}</span>;

function Section({ title, count, tone, effect, fix, children }: { title: string; count: number; tone: "bad" | "warn" | "ok"; effect: string; fix: string; children: React.ReactNode }) {
  const chip = tone === "ok" ? "bg-emerald-100 text-emerald-800" : tone === "bad" ? "bg-rose-100 text-rose-700" : "bg-amber-100 text-amber-800";
  return (
    <section className="card space-y-2" aria-label={title}>
      <div className="flex flex-wrap items-center gap-2"><h2 className="font-bold text-slate-800">{title}</h2><span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${chip}`}>{count === 0 ? "ไม่พบ" : `${count} รายการ`}</span></div>
      <p className="text-sm text-slate-600"><b>ผลต่อเซอร์วิสชาร์จ:</b> {effect}</p>
      {count > 0 && <p className="text-sm text-slate-600"><b>วิธีแก้:</b> {fix}</p>}
      {count > 0 && children}
    </section>
  );
}

export default function SvcCheckPage({ searchParams }: { searchParams: { month?: string } }) {
  const user = requireAdmin();
  const lang = getLang();
  if (!user.activeBranchId) return <div className="card text-sm text-slate-600">{t(lang, "admin.notAssignedBranch")}</div>;
  const branch = getDb().prepare("SELECT * FROM branches WHERE id = ?").get(user.activeBranchId) as Branch | undefined;
  if (!branch) return <div className="card text-sm text-slate-600">{t(lang, "common.error")}</div>;
  const nowYm = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 7);
  const month = /^\d{4}-\d{2}$/.test(searchParams.month ?? "") ? (searchParams.month as string) : nowYm;
  const c = svcLeakCheck(branch.id, month);
  const lost = estimateLostSvc(c);
  const lostTotal = Math.round(lost.reduce((s, p) => s + p.total, 0) * 100) / 100;
  const lostAt = new Map(lost.flatMap((p) => p.days.map((d) => [`${p.userId}:${d.date}`, d] as const)));
  const est = (uid: number, date: string) => { const d = lostAt.get(`${uid}:${date}`); return d ? <span className="tabular-nums text-emerald-800 font-semibold">≈ ฿{fmtMoney(d.amount)}{d.assumed ? <span className="text-[11px] font-normal text-slate-500"> (สมมติ 8 ชม.)</span> : null}{d.dayAmount <= 0 ? <span className="text-[11px] font-normal text-amber-700"> (วันนี้ยังไม่ลงยอดเซอร์วิสชาร์จ)</span> : null}</span> : null; };
  // the day's punches of one person on the timesheet page — where a missing time is added or corrected
  const punchHref = (userId: number, date: string) => `/admin/persona/timesheets?from=${date}&to=${date}&user_id=${userId}`;
  const roster = (ym: string) => `/admin/persona/roster?month=${ym}`;
  const posOpts = listPositions(branch.id).map((p) => ({ id: p.id, label: p.title }));
  const shiftOpts = listShiftCodes(branch.id).filter((s) => s.kind === "work").map((s) => ({ id: s.id, label: `${s.code}${s.name ? ` · ${s.name}` : ""} (${s.start_time}–${s.end_time})` }));
  const needsPin = hasAdminPin(user.id);

  return (
    <div className="space-y-4">
      <div>
        <Link href={`/admin/persona/service-charge?month=${month}`} className="text-sm text-slate-500 hover:text-brand">← Service Charge</Link>
        <h1 className="text-2xl font-bold text-slate-800 mt-1">ตรวจตกหล่นเซอร์วิสชาร์จ</h1>
        <p className="text-sm text-slate-500">{branch.name} · ดูก่อนปิดเดือนว่าใครกำลังจะเสียสิทธิ์ เพราะเซอร์วิสชาร์จ นับเฉพาะวันที่มีกะในตารางงานและลงเวลาครบ หน้านี้ดูอย่างเดียว ไม่แก้ตารางหรือยอดใด ๆ</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Link className="chip" href={`/admin/persona/service-charge/check?month=${shift(month, -1)}`}>← {monthTh(shift(month, -1))}</Link>
        <span className="chip chip-active">{monthTh(month)}</span>
        <Link className="chip" href={`/admin/persona/service-charge/check?month=${shift(month, 1)}`}>{monthTh(shift(month, 1))} →</Link>
        <span className="flex-1" />
        <Link className="btn-primary min-h-[44px] px-4 inline-flex items-center" href={roster(month)}>เปิดตารางงานเดือนนี้</Link>
      </div>

      <div className={`rounded-xl border px-4 py-3 text-sm font-medium ${c.total === 0 ? "bg-emerald-50 border-emerald-200 text-emerald-900" : "bg-amber-50 border-amber-200 text-amber-900"}`} role="status">
        {c.total === 0 ? "ไม่พบรายการที่จะทำให้ใครตกหล่นเซอร์วิสชาร์จ ในเดือนนี้และเดือนถัดไป" : `พบ ${c.total} รายการที่ควรแก้ก่อนปิดเดือน`}
      </div>

      {lost.length > 0 && (
        <section className="card space-y-2" aria-label="ประมาณการเซอร์วิสชาร์จ ที่ตกหล่น">
          <div className="flex flex-wrap items-center gap-2"><h2 className="font-bold text-slate-800">ประมาณการเซอร์วิสชาร์จ ที่ตกหล่น รายคน</h2><span className="rounded-full px-2.5 py-0.5 text-xs font-semibold bg-emerald-100 text-emerald-800">รวม ≈ ฿{fmtMoney(lostTotal)}</span></div>
          <p className="text-sm text-slate-600">ถ้าวันที่ตกหล่นด้านล่างนับได้ แต่ละคนจะได้ประมาณเท่านี้ (ส่วนแบ่งก่อนหัก ณ ที่จ่ายและก่อนเกณฑ์ขาด/ลา/สาย) ใช้ดูว่าควรชดเชยคนละเท่าไหร่ <b>เฉพาะวันที่ทำงานจริง</b> ถ้าแก้ตารางหรือเวลาให้ถูกต้อง ระบบจะคำนวณยอดจริงให้เองในหน้า Service Charge จะไม่ต้องโอนชดเชยด้วยมือ</p>
          <ul className="divide-y divide-slate-100 text-sm">
            {lost.map((p) => <li key={p.userId} className="py-2 flex flex-wrap items-center gap-x-3 gap-y-1">{who(p)}<span className="text-slate-500">{p.days.length} วัน</span><span className="flex-1" /><b className="tabular-nums text-emerald-800">≈ ฿{fmtMoney(p.total)}</b></li>)}
          </ul>
          <p className="text-[11px] text-slate-500">วันที่ลืมลงเวลาเข้า/ออก ประมาณจากกะ 8 ชั่วโมง จนกว่าจะยืนยันเวลาจริง · ยอดจริงอาจต่างเล็กน้อย เพราะคนที่ถูกเพิ่มเข้ามาทำให้ตัวหารของวันนั้นเปลี่ยน</p>
        </section>
      )}

      <Section title="ลงเวลาในวันที่ไม่มีกะในตาราง" count={c.unrostered.length} tone="bad"
        effect="วันนั้นไม่ได้เซอร์วิสชาร์จ เลย ระบบตัดทิ้งพร้อมข้อความ “ลงเวลาวันที่ไม่มีกะในตาราง”"
        fix={`ถ้าเป็นวันที่ทำงานจริง ให้ลงกะวันนั้นในตารางงาน (${branch.name}) แล้วเซอร์วิสชาร์จ คำนวณใหม่เองเมื่อเปิดหน้านี้อีกครั้ง ถ้าไม่ใช่ ให้ตรวจเรื่องการลงเวลา`}>
        <ul className="divide-y divide-slate-100 text-sm">
          {c.unrostered.map((u) => <li key={`${u.userId}:${u.date}`} className="py-2 flex flex-wrap items-center gap-x-3 gap-y-1"><span className="w-28 shrink-0 whitespace-nowrap tabular-nums text-slate-500">{dm(u.date)}</span>{who(u)}<span className="text-slate-500 tabular-nums">เข้า {u.clockIn ?? "—"} · ออก {u.clockOut ?? "—"}</span>{est(u.userId, u.date)}{u.approvedRequest && <span className="chip bg-sky-100 text-sky-800 text-[11px]">มีคำขอเพิ่มกะอนุมัติแล้ว แต่ยังไม่อยู่ในตาราง</span>}<Link className="btn-sm" href={punchHref(u.userId, u.date)}>ดูเวลาที่ลง</Link>{u.request && <RosterFixButton requestId={u.request.id} defaultPositionId={u.request.positionId} defaultShiftCodeId={u.request.shiftCodeId} positions={posOpts} shifts={shiftOpts} needsPin={needsPin} />}</li>)}
        </ul>
      </Section>

      <Section title="ลืมลงเวลาเข้าหรือออก" count={c.missingPunch.length} tone="warn"
        effect="วันนั้นถูกตัดออกจากเซอร์วิสชาร์จ (ไม่รับรองเวลา) ส่วนค่าตอบแทนรายวันยังคิดตามตาราง"
        fix="กดปุ่ม “ตรวจและแก้เวลา” ที่แต่ละรายการ ระบบพาไปหน้าเวลาลงของคนนั้นในวันนั้น เพิ่มหรือแก้เวลาเข้า-ออกได้ทันที ระบบบันทึกเหตุผลและคำนวณค่าตอบแทนใหม่ให้ หรือให้พนักงานยืนยันเวลาเองที่หน้าลงเวลาก็ได้ แล้ววันนั้นจะกลับมานับ">
        <ul className="divide-y divide-slate-100 text-sm">
          {c.missingPunch.map((u) => <li key={`${u.userId}:${u.date}`} className="py-2 flex flex-wrap items-center gap-x-3 gap-y-1"><span className="w-28 shrink-0 whitespace-nowrap tabular-nums text-slate-500">{dm(u.date)}</span>{who(u)}<span className="text-slate-500 tabular-nums">{u.kind === "no_out" ? `เข้า ${u.clockIn ?? "—"} · ไม่มีเวลาออก` : `ไม่มีเวลาเข้า · ออก ${u.clockOut ?? "—"}`}</span>{est(u.userId, u.date)}{u.cert === "pending" && <span className="chip bg-sky-100 text-sky-800 text-[11px]">พนักงานส่งรับรองเวลาแล้ว รอผู้อนุมัติ</span>}{u.cert === "approved" && <span className="chip bg-amber-100 text-amber-800 text-[11px]">อนุมัติรับรองแล้ว แต่เวลาของวันนี้ยังไม่ครบ</span>}{u.cert === "rejected" && <span className="chip bg-rose-100 text-rose-800 text-[11px]">ไม่อนุมัติการรับรองเวลา</span>}{u.nearby && <span className="chip bg-slate-100 text-slate-700 text-[11px]">มีเวลา{u.kind === "no_out" ? "ออก" : "เข้า"}ของวันข้างเคียง {u.nearby} (กะข้ามเที่ยงคืน?)</span>}<span className="flex-1" /><Link className="btn-sm is-brand" href={punchHref(u.userId, u.date)}>ตรวจและแก้เวลา</Link></li>)}
        </ul>
      </Section>

      <Section title={`ไม่มีกะเลยทั้งเดือน (${monthTh(month)})`} count={c.noRoster.length} tone="warn"
        effect="ไม่มีวันที่ลงตารางให้นับ จึงไม่ได้เซอร์วิสชาร์จ และประเมินเกณฑ์ขาด/ลา/สายไม่ได้"
        fix="ลงกะในตารางงานให้ครบ หรือถ้าคนนี้ไม่ควรรับเซอร์วิสชาร์จ ให้ปิดที่หน้าพนักงาน (ไม่รับเซอร์วิสชาร์จ)">
        <ul className="grid gap-1 sm:grid-cols-2 text-sm">{c.noRoster.map((p) => <li key={p.userId} className="py-1">{who(p)}</li>)}</ul>
      </Section>

      <Section title={`เดือนถัดไป (${monthTh(c.next.yearMonth)}) ยังไม่มีกะ`} count={c.next.noRoster.length} tone="warn"
        effect={`วันที่ 1 ของเดือนใหม่ถ้าไม่มีกะ พนักงานลงเวลาเข้าไม่ได้ และถ้าลงได้ก็ไม่ได้เซอร์วิสชาร์จ (ตอนนี้ตารางเดือนนั้นลงไว้ ${c.next.assignments} กะ)`}
        fix="ลงตารางเดือนถัดไปให้ครบก่อนสิ้นเดือน แล้วกดประกาศตาราง">
        <div className="flex flex-wrap items-center gap-2"><Link className="btn-secondary min-h-[44px] px-4 inline-flex items-center text-sm" href={roster(c.next.yearMonth)}>เปิดตารางเดือน {monthTh(c.next.yearMonth)}</Link></div>
        <ul className="grid gap-1 sm:grid-cols-2 text-sm">{c.next.noRoster.map((p) => <li key={p.userId} className="py-1">{who(p)}</li>)}</ul>
      </Section>
    </div>
  );
}
