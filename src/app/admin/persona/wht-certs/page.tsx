import Link from "next/link";
import { requireAdmin, userCanViewPayroll } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { isWhtYearReleased, listWhtCerts } from "@/lib/wht-cert-data";
import { apiUrl } from "@/lib/url";
import ReleaseButton from "./ReleaseButton";

export const dynamic = "force-dynamic";
export const metadata = { title: "หนังสือรับรองภาษี 50 ทวิ" };

const baht = (n: number) => n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Owner 2026-12-01 — certificates built from the money actually paid. Review the figures here, then release the year to employees.
export default function WhtCertsPage({ searchParams }: { searchParams: { year?: string } }) {
  const user = requireAdmin();
  if (!userCanViewPayroll(user)) return <div className="card text-sm text-slate-600">หน้านี้สำหรับผู้ที่มีสิทธิ์ดูข้อมูลเงินเดือนเท่านั้น</div>;
  const branchId = user.activeBranchId;
  const co = branchId ? (getDb().prepare("SELECT c.id, c.name_th FROM branches b JOIN companies c ON c.id = b.company_id WHERE b.id = ?").get(branchId) as { id: number; name_th: string } | undefined) : undefined;
  if (!co) return <div className="card text-sm text-slate-600">สาขาที่เลือกยังไม่ได้ผูกกับบริษัท</div>;
  const thisYear = new Date(Date.now() + 7 * 3600_000).getUTCFullYear();
  const year = Number(searchParams.year) || thisYear - 1;
  const list = listWhtCerts(co.id, year);
  const released = isWhtYearReleased(co.id, year);
  const total = (f: (b: (typeof list)[number]) => number) => list.reduce((s, b) => s + f(b), 0);
  const withWarnings = list.filter((b) => b.warnings.length > 0).length;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-bold mt-1">หนังสือรับรองการหักภาษี ณ ที่จ่าย (50 ทวิ)</h1>
        <p className="text-sm text-slate-600 mt-1">
          ผู้จ่ายเงิน: <b>{co.name_th}</b> · ปีภาษี <b>{year + 543}</b> — สร้างจากเงินที่จ่ายจริงแล้วเท่านั้น (รอบเงินเดือนที่ทำจ่ายแล้ว และเซอร์วิสชาร์จที่ทำจ่ายแล้วซึ่งวันโอนอยู่ในปีนี้)
        </p>
        <div className="flex gap-2 mt-2 text-xs">
          {[thisYear, thisYear - 1, thisYear - 2].map((y) => <Link key={y} href={`?year=${y}`} className={`chip ${y === year ? "chip-active" : ""}`}>ปี {y + 543}</Link>)}
        </div>
      </div>

      <div className="card flex items-center justify-between gap-3 flex-wrap">
        <div className="text-sm">
          <b>{list.length}</b> ฉบับ · ยอดจ่ายรวม <b>{baht(total((b) => b.salary.paid + b.svc.paid))}</b> · ภาษีหักรวม <b>{baht(total((b) => b.salary.tax + b.svc.tax))}</b> บาท
          {withWarnings > 0 && <span className="ml-2 text-amber-700">· ต้องตรวจ {withWarnings} ราย</span>}
        </div>
        <ReleaseButton year={year} released={released} />
      </div>
      <p className="text-xs text-slate-500">ก่อนกด "เปิดให้พนักงานดาวน์โหลด" ให้บัญชีตรวจตัวเลขและตัวอย่าง PDF แต่ละราย พนักงานจะเห็นเฉพาะเอกสารของตัวเองหลังจากเปิดแล้ว (ปิดกลับได้ทุกเมื่อ)</p>

      <div className="card overflow-x-auto">
        {list.length === 0 ? <p className="text-sm text-slate-500">ไม่พบการจ่ายเงินในปีนี้</p> : (
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-slate-500"><th className="py-1">#</th><th>พนักงาน</th><th className="text-right">เงินเดือนที่จ่าย</th><th className="text-right">ภาษี</th><th className="text-right">เซอร์วิสชาร์จ</th><th className="text-right">ภาษี</th><th className="text-right">ประกันสังคม</th><th>ข้อควรตรวจ</th><th /></tr></thead>
            <tbody>
              {list.map((b, i) => (
                <tr key={b.userId} className="border-t align-top">
                  <td className="py-1.5">{i + 1}</td>
                  <td><b>{b.employeeCode ?? "—"}</b> {b.payeeName}</td>
                  <td className="text-right">{baht(b.salary.paid)}</td><td className="text-right">{baht(b.salary.tax)}</td>
                  <td className="text-right">{baht(b.svc.paid)}</td><td className="text-right">{baht(b.svc.tax)}</td>
                  <td className="text-right">{baht(b.sso)}</td>
                  <td className="text-xs text-amber-700">{b.warnings.join(" · ")}</td>
                  <td className="text-right whitespace-nowrap"><a className="text-xs underline" target="_blank" href={apiUrl(`/api/admin/persona/wht-certs/pdf?user=${b.userId}&year=${year}&seq=${i + 1}`)}>ดู PDF</a></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
