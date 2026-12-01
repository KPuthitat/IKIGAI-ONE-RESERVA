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
export const metadata: Metadata = { title: "ตรวจตกหล่น Service Charge · PERSONA" };

// Who is about to lose Service Charge (owner 2026-11-30). Read-only: shows what the calculation will drop while the roster can still be fixed.
const THAI_MONTH = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
const dm = (d: string) => `${Number(d.slice(8, 10))} ${THAI_MONTH[Number(d.slice(5, 7)) - 1]}`;
const monthTh = (ym: string) => `${THAI_MONTH[Number(ym.slice(5, 7)) - 1]} ${Number(ym.slice(0, 4)) + 543}`;
const shift = (ym: string, n: number) => { const [y, m] = ym.split("-").map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7); };
const who = (p: LeakPerson) => <span className="font-medium">{p.employeeCode ? `${p.employeeCode} · ` : ""}{p.name}</span>;

function Section({ title, count, tone, effect, fix, children }: { title: string; count: number; tone: "bad" | "warn" | "ok"; effect: string; fix: string; children: React.ReactNode }) {
  const chip = tone === "ok" ? "bg-emerald-100 text-emerald-800" : tone === "bad" ? "bg-rose-100 text-rose-700" : "bg-amber-100 text-amber-800";
  return (
    <section className="card space-y-2" aria-label={title}>
      <div className="flex flex-wrap items-center gap-2"><h2 className="font-bold text-slate-800">{title}</h2><span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${chip}`}>{count === 0 ? "ไม่พบ" : `${count} รายการ`}</span></div>
      <p className="text-sm text-slate-600"><b>ผลต่อ SVC:</b> {effect}</p>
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
  const est = (uid: number, date: string) => { const d = lostAt.get(`${uid}:${date}`); return d ? <span className="tabular-nums text-emerald-800 font-semibold">≈ ฿{fmtMoney(d.amount)}{d.assumed ? <span className="text-[11px] font-normal text-slate-500"> (สมมติ 8 ชม.)</span> : null}{d.dayAmount <= 0 ? <span className="text-[11px] font-normal text-amber-700"> (วันนี้ยังไม่ลงยอด SVC)</span> : null}</span> : null; };
  const roster = (ym: string) => `/admin/persona/roster?month=${ym}`;
  const posOpts = listPositions(branch.id).map((p) => ({ id: p.id, label: p.title }));
  const shiftOpts = listShiftCodes(branch.id).filter((s) => s.kind === "work").map((s) => ({ id: s.id, label: `${s.code}${s.name ? ` · ${s.name}` : ""} (${s.start_time}–${s.end_time})` }));
  const needsPin = hasAdminPin(user.id);

  return (
    <div className="space-y-4">
      <div>
        <Link href={`/admin/persona/service-charge?month=${month}`} className="text-sm text-slate-500 hover:text-brand">← Service Charge</Link>
        <h1 className="text-2xl font-bold text-slate-800 mt-1">ตรวจตกหล่น Service Charge</h1>
        <p className="text-sm text-slate-500">{branch.name} · ดูก่อนปิดเดือนว่าใครกำลังจะเสียสิทธิ์ เพราะ SVC นับเฉพาะวันที่มีกะในตารางงานและลงเวลาครบ หน้านี้ดูอย่างเดียว ไม่แก้ตารางหรือยอดใด ๆ</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Link className="chip" href={`/admin/persona/service-charge/check?month=${shift(month, -1)}`}>← {monthTh(shift(month, -1))}</Link>
        <span className="chip chip-active">{monthTh(month)}</span>
        <Link className="chip" href={`/admin/persona/service-charge/check?month=${shift(month, 1)}`}>{monthTh(shift(month, 1))} →</Link>
        <span className="flex-1" />
        <Link className="btn-primary min-h-[44px] px-4 inline-flex items-center" href={roster(month)}>เปิดตารางงานเดือนนี้</Link>
      </div>

      <div className={`rounded-xl border px-4 py-3 text-sm font-medium ${c.total === 0 ? "bg-emerald-50 border-emerald-200 text-emerald-900" : "bg-amber-50 border-amber-200 text-amber-900"}`} role="status">
        {c.total === 0 ? "ไม่พบรายการที่จะทำให้ใครตกหล่น SVC ในเดือนนี้และเดือนถัดไป" : `พบ ${c.total} รายการที่ควรแก้ก่อนปิดเดือน`}
      </div>

      {lost.length > 0 && (
        <section className="card space-y-2" aria-label="ประมาณการ SVC ที่ตกหล่น">
          <div className="flex flex-wrap items-center gap-2"><h2 className="font-bold text-slate-800">ประมาณการ SVC ที่ตกหล่น รายคน</h2><span className="rounded-full px-2.5 py-0.5 text-xs font-semibold bg-emerald-100 text-emerald-800">รวม ≈ ฿{fmtMoney(lostTotal)}</span></div>
          <p className="text-sm text-slate-600">ถ้าวันที่ตกหล่นด้านล่างนับได้ แต่ละคนจะได้ประมาณเท่านี้ (ส่วนแบ่งก่อนหัก ณ ที่จ่ายและก่อนเกณฑ์ขาด/ลา/สาย) ใช้ดูว่าควรชดเชยคนละเท่าไหร่ <b>เฉพาะวันที่ทำงานจริง</b> ถ้าแก้ตารางหรือเวลาให้ถูกต้อง ระบบจะคำนวณยอดจริงให้เองในหน้า Service Charge จะไม่ต้องโอนชดเชยด้วยมือ</p>
          <ul className="divide-y divide-slate-100 text-sm">
            {lost.map((p) => <li key={p.userId} className="py-2 flex flex-wrap items-center gap-x-3 gap-y-1">{who(p)}<span className="text-slate-500">{p.days.length} วัน</span><span className="flex-1" /><b className="tabular-nums text-emerald-800">≈ ฿{fmtMoney(p.total)}</b></li>)}
          </ul>
          <p className="text-[11px] text-slate-500">วันที่ลืมลงเวลาเข้า/ออก ประมาณจากกะ 8 ชั่วโมง จนกว่าจะยืนยันเวลาจริง · ยอดจริงอาจต่างเล็กน้อย เพราะคนที่ถูกเพิ่มเข้ามาทำให้ตัวหารของวันนั้นเปลี่ยน</p>
        </section>
      )}

      <Section title="ลงเวลาในวันที่ไม่มีกะในตาราง" count={c.unrostered.length} tone="bad"
        effect="วันนั้นไม่ได้ SVC เลย ระบบตัดทิ้งพร้อมข้อความ “ลงเวลาวันที่ไม่มีกะในตาราง”"
        fix={`ถ้าเป็นวันที่ทำงานจริง ให้ลงกะวันนั้นในตารางงาน (${branch.name}) แล้ว SVC คำนวณใหม่เองเมื่อเปิดหน้านี้อีกครั้ง ถ้าไม่ใช่ ให้ตรวจเรื่องการลงเวลา`}>
        <ul className="divide-y divide-slate-100 text-sm">
          {c.unrostered.map((u) => <li key={`${u.userId}:${u.date}`} className="py-2 flex flex-wrap items-center gap-x-3 gap-y-1"><span className="w-16 tabular-nums text-slate-500">{dm(u.date)}</span>{who(u)}<span className="text-slate-500 tabular-nums">เข้า {u.clockIn ?? "—"} · ออก {u.clockOut ?? "—"}</span>{est(u.userId, u.date)}{u.approvedRequest && <span className="chip bg-sky-100 text-sky-800 text-[11px]">มีคำขอเพิ่มกะอนุมัติแล้ว แต่ยังไม่อยู่ในตาราง</span>}{u.request && <RosterFixButton requestId={u.request.id} defaultPositionId={u.request.positionId} defaultShiftCodeId={u.request.shiftCodeId} positions={posOpts} shifts={shiftOpts} needsPin={needsPin} />}</li>)}
        </ul>
      </Section>

      <Section title="ลืมลงเวลาเข้าหรือออก" count={c.missingPunch.length} tone="warn"
        effect="วันนั้นถูกตัดออกจาก SVC (ไม่รับรองเวลา) ส่วนค่าตอบแทนรายวันยังคิดตามตาราง"
        fix="ให้พนักงานหรือหัวหน้ายืนยัน/แก้เวลาที่หน้าลงเวลา แล้ววันนั้นจะกลับมานับ">
        <ul className="divide-y divide-slate-100 text-sm">
          {c.missingPunch.map((u) => <li key={`${u.userId}:${u.date}`} className="py-2 flex flex-wrap items-center gap-x-3 gap-y-1"><span className="w-16 tabular-nums text-slate-500">{dm(u.date)}</span>{who(u)}<span className="text-slate-500 tabular-nums">{u.kind === "no_out" ? `เข้า ${u.clockIn ?? "—"} · ไม่มีเวลาออก` : `ไม่มีเวลาเข้า · ออก ${u.clockOut ?? "—"}`}</span>{est(u.userId, u.date)}</li>)}
        </ul>
      </Section>

      <Section title={`ไม่มีกะเลยทั้งเดือน (${monthTh(month)})`} count={c.noRoster.length} tone="warn"
        effect="ไม่มีวันที่ลงตารางให้นับ จึงไม่ได้ SVC และประเมินเกณฑ์ขาด/ลา/สายไม่ได้"
        fix="ลงกะในตารางงานให้ครบ หรือถ้าคนนี้ไม่ควรรับ SVC ให้ปิดที่หน้าพนักงาน (ไม่รับ SVC)">
        <ul className="grid gap-1 sm:grid-cols-2 text-sm">{c.noRoster.map((p) => <li key={p.userId} className="py-1">{who(p)}</li>)}</ul>
      </Section>

      <Section title={`เดือนถัดไป (${monthTh(c.next.yearMonth)}) ยังไม่มีกะ`} count={c.next.noRoster.length} tone="warn"
        effect={`วันที่ 1 ของเดือนใหม่ถ้าไม่มีกะ พนักงานลงเวลาเข้าไม่ได้ และถ้าลงได้ก็ไม่ได้ SVC (ตอนนี้ตารางเดือนนั้นลงไว้ ${c.next.assignments} กะ)`}
        fix="ลงตารางเดือนถัดไปให้ครบก่อนสิ้นเดือน แล้วกดประกาศตาราง">
        <div className="flex flex-wrap items-center gap-2"><Link className="btn-secondary min-h-[44px] px-4 inline-flex items-center text-sm" href={roster(c.next.yearMonth)}>เปิดตารางเดือน {monthTh(c.next.yearMonth)}</Link></div>
        <ul className="grid gap-1 sm:grid-cols-2 text-sm">{c.next.noRoster.map((p) => <li key={p.userId} className="py-1">{who(p)}</li>)}</ul>
      </Section>
    </div>
  );
}
