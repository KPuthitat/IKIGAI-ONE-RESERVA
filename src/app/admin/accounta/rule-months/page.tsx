import type { Metadata } from "next";
import Link from "next/link";
import { requirePermission } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { costRuleBreakdown, monthBounds, salesRevenueInRange } from "@/lib/accounta-db";
import CostRuleBar from "../daybook/CostRuleBar";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ACCOUNTA · กฎ 100% รายเดือน" };

const TH_MON_FULL = ["", "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const todayBkk = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);

// กฎ 100% รายเดือน (owner 2026-12-08): the 12 months of a year top to bottom, each with the same bar as the daybook, for this branch or the whole company.
export default function RuleMonthsPage({ searchParams }: { searchParams: { year?: string; scope?: string } }) {
  const user = requirePermission("accounta.manage");
  const branchId = user.activeBranchId ?? null;
  if (branchId == null) {
    return (
      <div className="space-y-4">
        <Link href="/admin/accounta" className="text-sm text-slate-500 hover:text-brand">← กลับ ACCOUNTA</Link>
        <div className="card text-sm text-slate-500">กรุณาเลือกสาขาที่มุมบนซ้ายก่อน แล้วเปิดหน้านี้อีกครั้ง</div>
      </div>
    );
  }
  const db = getDb();
  const branch = db.prepare("SELECT name, company_id FROM branches WHERE id = ?").get(branchId) as { name: string; company_id: number | null } | undefined;
  const companyId = branch?.company_id ?? null;
  const today = todayBkk();
  const nowYear = Number(today.slice(0, 4)), nowMonth = Number(today.slice(5, 7));
  const y = /^\d{4}$/.test(searchParams.year ?? "") ? Number(searchParams.year) : nowYear;
  const scope: "branch" | "company" = searchParams.scope === "company" && companyId != null ? "company" : "branch";
  const yearOptions = [nowYear, nowYear - 1, nowYear - 2];
  const href = (o: { year?: number; scope?: string }) => `/admin/accounta/rule-months?year=${o.year ?? y}&scope=${o.scope ?? scope}`;

  const months = Array.from({ length: 12 }, (_, i) => {
    const m = i + 1, month = `${y}-${String(m).padStart(2, "0")}`;
    const b = monthBounds(month);
    const who = scope === "company" ? { companyId } : { branchId };
    const sales = salesRevenueInRange({ ...who, ...b });
    const rule = costRuleBreakdown({ ...who, ...b, sales });
    const future = y > nowYear || (y === nowYear && m > nowMonth);
    const current = y === nowYear && m === nowMonth;
    return { m, month, rule, future, current, empty: sales <= 0 && rule.costTotal <= 0 && rule.excluded <= 0 };
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <Link href="/admin/accounta" className="text-sm text-slate-500 hover:text-brand">← กลับ ACCOUNTA</Link>
        <div className="flex items-center gap-1">
          {yearOptions.map((o) => (
            <Link key={o} href={href({ year: o })} className={`px-3 py-1 rounded-full text-sm ${o === y ? "bg-brand text-white font-semibold" : "text-slate-500 hover:bg-slate-100"}`}>พ.ศ. {o + 543}</Link>
          ))}
        </div>
      </div>
      <div>
        <h1 className="text-xl font-bold text-slate-800">Monthly 100% rule · กฎ 100% รายเดือน พ.ศ. {y + 543}</h1>
        <p className="text-xs text-slate-500">ยอดขายแต่ละเดือน = 100% แยกเป็นต้นทุนแต่ละหมวดและกำไร เรียงเดือน 1–12 จากบนลงล่าง · กดชื่อเดือนเพื่อเปิดรายละเอียด</p>
      </div>
      <div className="flex items-center gap-1">
        <Link href={href({ scope: "branch" })} className={`px-3 py-1 rounded-full text-sm ${scope === "branch" ? "bg-slate-800 text-white font-semibold" : "text-slate-500 hover:bg-slate-100"}`}>เฉพาะสาขา {branch?.name ?? ""}</Link>
        {companyId != null && <Link href={href({ scope: "company" })} className={`px-3 py-1 rounded-full text-sm ${scope === "company" ? "bg-slate-800 text-white font-semibold" : "text-slate-500 hover:bg-slate-100"}`}>รวมทั้งบริษัท</Link>}
      </div>
      <div className="space-y-3">
        {months.map((r) => (
          r.empty ? (
            <div key={r.month} className="card flex items-center justify-between text-sm text-slate-400">
              <span className="font-semibold">{TH_MON_FULL[r.m]} {y + 543}</span>
              <span className="text-xs">{r.future ? "ยังไม่ถึงเดือนนี้" : "ไม่มีข้อมูลในเดือนนี้"}</span>
            </div>
          ) : (
            <CostRuleBar key={r.month} rule={r.rule} compact label={`${TH_MON_FULL[r.m]} ${y + 543}`} note={r.current ? "เดือนนี้ยังไม่จบ — ต้นทุนอาจยังไม่ครบ" : undefined}
              href={scope === "branch" ? `/admin/accounta/daybook?period=month&anchor=${r.month}-15` : `/admin/accounta/company?month=${r.month}`} />
          )
        ))}
      </div>
    </div>
  );
}
