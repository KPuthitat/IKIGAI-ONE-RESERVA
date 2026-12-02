import Link from "next/link";
import { requireAdmin, userCanViewPayroll } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { listWhtCerts, thaiShortDate, whtMonthRelease, type WhtMode } from "@/lib/wht-cert-data";
import { apiUrl } from "@/lib/url";
import ReleaseButton from "./ReleaseButton";

export const dynamic = "force-dynamic";
export const metadata = { title: "หนังสือรับรองภาษี 50 ทวิ" };

const baht = (n: number) => n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const TH = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const monthLabel = (ym: string) => { const [y, m] = ym.split("-").map(Number); return `${TH[m - 1]} ${y + 543}`; };
const shift = (ym: string, by: number) => { const [y, m] = ym.split("-").map(Number); return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7); };

// Owner 2026-12-01 / accountant 2026-12-02 — issued only where tax was withheld; either one certificate per month (last day) or one per payment.
export default function WhtCertsPage({ searchParams }: { searchParams: { m?: string; mode?: string } }) {
  const user = requireAdmin();
  if (!userCanViewPayroll(user)) return <div className="card text-sm text-slate-600">หน้านี้สำหรับผู้ที่มีสิทธิ์ดูข้อมูลเงินเดือนเท่านั้น</div>;
  const branchId = user.activeBranchId;
  const co = branchId ? (getDb().prepare("SELECT c.id, c.name_th FROM branches b JOIN companies c ON c.id = b.company_id WHERE b.id = ?").get(branchId) as { id: number; name_th: string } | undefined) : undefined;
  if (!co) return <div className="card text-sm text-slate-600">สาขาที่เลือกยังไม่ได้ผูกกับบริษัท</div>;
  const now = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 7);
  const ym = /^\d{4}-\d{2}$/.test(searchParams.m ?? "") ? (searchParams.m as string) : shift(now, -1);
  const released = whtMonthRelease(co.id, ym);
  const mode: WhtMode = searchParams.mode === "each" ? "each" : searchParams.mode === "monthly" ? "monthly" : released?.mode ?? "monthly";
  const list = listWhtCerts(co.id, ym, mode);
  const tot = (f: (c: (typeof list)[number]) => number) => list.reduce((s, c) => s + f(c), 0);
  const withWarnings = list.filter((c) => c.warnings.length > 0).length;
  const href = (m: string, md: WhtMode) => `?m=${m}&mode=${md}`;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-bold mt-1">หนังสือรับรองการหักภาษี ณ ที่จ่าย (50 ทวิ)</h1>
        <p className="text-sm text-slate-600 mt-1">
          ผู้จ่ายเงิน: <b>{co.name_th}</b> — ออกให้<b>เฉพาะพนักงานที่ถูกหักภาษี ณ ที่จ่าย</b> จากเงินที่จ่ายจริงแล้วเท่านั้น (รอบเงินเดือนที่ทำจ่ายแล้ว และเซอร์วิสชาร์จที่ทำจ่าย/ลงบัญชีแล้ว)
        </p>
        <div className="flex items-center gap-2 mt-3 text-xs flex-wrap">
          <Link href={href(shift(ym, -1), mode)} className="chip">‹ {monthLabel(shift(ym, -1))}</Link>
          <b className="text-sm px-2">{monthLabel(ym)}</b>
          <Link href={href(shift(ym, 1), mode)} className="chip">{monthLabel(shift(ym, 1))} ›</Link>
        </div>
        <div className="flex items-center gap-2 mt-2 text-xs flex-wrap">
          <span className="text-slate-500">รูปแบบการออก:</span>
          <Link href={href(ym, "monthly")} className={`chip ${mode === "monthly" ? "chip-active" : ""}`}>รวมทั้งเดือน (ลงวันที่สุดท้ายของเดือน)</Link>
          <Link href={href(ym, "each")} className={`chip ${mode === "each" ? "chip-active" : ""}`}>ออกทุกครั้งที่มีรอบจ่าย</Link>
        </div>
      </div>

      <div className="card flex items-center justify-between gap-3 flex-wrap">
        <div className="text-sm">
          <b>{list.length}</b> ฉบับ · ยอดจ่ายรวม <b>{baht(tot((c) => c.salary.paid + c.svc.paid))}</b> · ภาษีหักรวม <b>{baht(tot((c) => c.salary.tax + c.svc.tax))}</b> บาท
          {withWarnings > 0 && <span className="ml-2 text-amber-700">· ต้องตรวจ {withWarnings} ราย</span>}
        </div>
        <ReleaseButton ym={ym} mode={mode} released={released?.mode ?? null} />
      </div>
      <p className="text-xs text-slate-500">ให้บัญชีตรวจตัวเลขและตัวอย่าง PDF แต่ละรายก่อนกดเปิด พนักงานจะเห็นเฉพาะเอกสารของตัวเองหลังเปิดแล้ว (ปิดกลับได้ทุกเมื่อ)</p>

      <div className="card overflow-x-auto">
        {list.length === 0 ? <p className="text-sm text-slate-500">เดือนนี้ไม่มีรายการที่ถูกหักภาษี ณ ที่จ่าย</p> : (
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-slate-500"><th className="py-1">#</th><th>พนักงาน</th><th>ลงวันที่</th><th className="text-right">เงินเดือนที่จ่าย</th><th className="text-right">ภาษี</th><th className="text-right">เซอร์วิสชาร์จ</th><th className="text-right">ภาษี</th><th className="text-right">ประกันสังคม</th><th>ข้อควรตรวจ</th><th /></tr></thead>
            <tbody>
              {list.map((c, i) => (
                <tr key={`${c.userId}-${c.key}`} className="border-t align-top">
                  <td className="py-1.5">{i + 1}</td>
                  <td><b>{c.employeeCode ?? "—"}</b> {c.payeeName}</td>
                  <td className="whitespace-nowrap">{thaiShortDate(c.certDate)}</td>
                  <td className="text-right">{baht(c.salary.paid)}</td><td className="text-right">{baht(c.salary.tax)}</td>
                  <td className="text-right">{baht(c.svc.paid)}</td><td className="text-right">{baht(c.svc.tax)}</td>
                  <td className="text-right">{baht(c.sso)}</td>
                  <td className="text-xs text-amber-700">{c.warnings.join(" · ")}</td>
                  <td className="text-right whitespace-nowrap"><a className="text-xs underline" target="_blank" href={apiUrl(`/api/admin/persona/wht-certs/pdf?user=${c.userId}&ym=${ym}&mode=${mode}&key=${encodeURIComponent(c.key)}`)}>ดู PDF</a></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
