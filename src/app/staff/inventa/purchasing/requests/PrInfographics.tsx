"use client";

import { fmtMoney } from "@/lib/format";
import { KIND_LABEL, type Authority, type Detail, type Pr } from "./types";

// The budget effect and the approval status of a PR as small infographics (owner 2026-12-09: "ทำให้กะทัดรัด ไม่ยาวเป็นพืด"):
// a stacked meter per budget with the remaining amount as the headline, and the approvers as a row of avatars.

type Impact = Detail["impact"];
const SRC_TH: Record<string, string> = { forecast: "ยอดสะสม ÷ วันขาย × วันขายทั้งเดือน", actual: "ยอดขายจริงของเดือน", target: "เป้ายอดขาย", none: "ยังไม่มีฐาน" };
const bahtShort = (n: number) => `฿${fmtMoney(n)}`;

/** One stacked bar: what is already spent, what other PRs hold, what THIS PR takes — against the limit (the bar grows past it when over). */
function Meter({ title, limit, actual, others, thisPr, remaining, over, note }: { title: string; limit: number; actual: number; others: number; thisPr: number; remaining: number; over: boolean; note?: string }) {
  const total = actual + others + thisPr;
  const scale = Math.max(limit, total, 1);
  const pct = (n: number) => `${Math.max(0, Math.min(100, (n / scale) * 100))}%`;
  return (
    <div className={`rounded-xl border p-3 ${over ? "border-rose-300 bg-rose-50" : "border-slate-200 bg-white"}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 text-xs font-semibold text-slate-500 break-words">{title}</div>
        {limit > 0
          ? <div className="text-right"><div className="text-[10px] text-slate-400">คงเหลือหลังใบนี้</div><div className={`text-lg font-bold leading-tight tabular-nums ${over ? "text-rose-700" : "text-emerald-700"}`}>{bahtShort(remaining)}</div></div>
          : <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">ยังไม่ได้ตั้งงบ</span>}
      </div>
      {limit > 0 && (
        <>
          <div className="relative mt-2 h-3 overflow-hidden rounded-full bg-slate-100" role="img" aria-label={`ใช้จริง ${bahtShort(actual)} ผูกพัน ${bahtShort(others)} ใบนี้ ${bahtShort(thisPr)} จากงบ ${bahtShort(limit)}`}>
            <div className="flex h-full">
              <div className="h-full bg-slate-400" style={{ width: pct(actual) }} />
              <div className="h-full bg-amber-400" style={{ width: pct(others) }} />
              <div className={`h-full ${over ? "bg-rose-500" : "bg-brand"}`} style={{ width: pct(thisPr) }} />
            </div>
            {limit < scale && <span className="absolute inset-y-0 w-0.5 bg-slate-800" style={{ left: pct(limit) }} aria-hidden />}
          </div>
          <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-slate-600">
            <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-slate-400" />ใช้จริง {bahtShort(actual)}</span>
            {others > 0 && <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-amber-400" />ใบอื่นที่ผูกพัน {bahtShort(others)}</span>}
            <span><i className={`mr-1 inline-block h-2 w-2 rounded-full ${over ? "bg-rose-500" : "bg-brand"}`} />ใบนี้ {bahtShort(thisPr)}</span>
            <span className="text-slate-400">จากงบ {bahtShort(limit)}</span>
          </div>
        </>
      )}
      {over && <div className="mt-1 text-[11px] font-semibold text-rose-700">{note ?? "เกินงบ"}</div>}
    </div>
  );
}

export function BudgetImpactCard({ impact, pr }: { impact: Impact; pr: Pr }) {
  const u = impact.usage;
  const committedInclThis = Math.max(0, u.budget - u.actual - impact.afterRemaining);   // everything held against the budget, this PR included when it counts
  const thisPr = Math.min(pr.total, committedInclThis > 0 ? committedInclThis : pr.total);
  const others = committedInclThis - thisPr >= 0.5 ? committedInclThis - thisPr : 0;
  const q = impact.quota;
  return (
    <div>
      <div className="mb-1.5 text-xs font-semibold text-slate-500">ผลต่องบ · {pr.category}</div>
      <div className={`grid gap-2 ${q ? "sm:grid-cols-2" : ""}`}>
        <Meter title={u.scope === "month" ? `โควตาหลัก${q?.mainPct ? ` ${q.mainPct}%` : ""} · เดือน ${u.ym}` : `งบ${KIND_LABEL[pr.kind]} ของหมวดนี้ทั้งปี`} limit={u.budget} actual={u.actual} others={others} thisPr={u.budget > 0 ? thisPr : 0} remaining={impact.afterRemaining} over={impact.afterRemaining < 0 || (impact.over && !q)} note={u.scope === "month" && q ? "เกินโควตาหลัก ต้องใส่เหตุผลและต้องมี C-level ร่วมอนุมัติ" : "เกินงบหมวด ต้องมีเหตุผล"} />
        {q && <Meter title={`โควตาสำรอง${q.ceilingPct ? ` ${q.ceilingPct}%` : ""} · รวมเงินสำรอง`} limit={q.monthBudget} actual={Math.max(0, q.spent - pr.total)} others={0} thisPr={Math.min(pr.total, q.spent)} remaining={q.remaining} over={q.over} note="เกินโควตาสำรอง ต้องใส่เหตุผลและต้องมี CEO ร่วมอนุมัติ" />}
      </div>
      {q?.dayOver && q.dayBudget != null && q.daySpent != null && (
        <div className="mt-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900">
          <b>เกินโควตาของวันนี้</b> ใบขอซื้อวัตถุดิบที่คีย์ในวันที่ {q.day} รวม {bahtShort(q.daySpent)} เกินโควตาต่อวัน {bahtShort(q.dayBudget)} อยู่ {bahtShort(q.daySpent - q.dayBudget)} (โควตารายเดือน หารด้วยจำนวนวันขาย) เป็นเพียงคำเตือน ยังส่งได้ตามปกติ ผู้อนุมัติจะเห็นข้อความนี้
        </div>
      )}
      {q?.paceOver && q.paceBudget != null && (
        <div className="mt-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900">
          <b>ยอดสะสมของเดือนนี้เกินกว่าที่ควรใช้ถึงวันนี้</b> ใช้ไปแล้ว {bahtShort(q.spent)} เทียบกับ {bahtShort(q.paceBudget)} ที่ควรใช้ถึงวันนี้ ถ้าสั่งเกินต่อเนื่อง โควตาจะหมดก่อนสิ้นเดือน {q.daysLeft ? `เหลือโควตา ${bahtShort(Math.max(0, q.remaining))} สำหรับอีก ${q.daysLeft} วันขาย (เฉลี่ยวันละ ${bahtShort(Math.max(0, q.perDayLeft ?? 0))})` : ""}
        </div>
      )}
      {(impact.parts?.length ?? 0) > 1 && (
        <div className="mt-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs">
          <div className="mb-1 font-semibold text-slate-500">ใบนี้มีสินค้าหลายหมวดหมู่ แต่ละหมวดตัดงบของตัวเอง</div>
          <ul className="divide-y divide-slate-100">
            {impact.parts!.map((p) => (
              <li key={p.category} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 py-1">
                <span className="min-w-0 flex-1 break-words text-slate-700">{p.category}</span>
                <span className="tabular-nums text-slate-500">ใบนี้ {bahtShort(p.share)}</span>
                <span className={`tabular-nums font-semibold ${p.over ? "text-rose-700" : "text-emerald-700"}`}>{p.usage.budget > 0 ? `คงเหลือ ${bahtShort(p.afterRemaining)}` : "ยังไม่ได้ตั้งงบ"}{p.over ? " · เกินงบ" : ""}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {u.scope === "month" && u.calc && (
        <div className="mt-1.5 rounded-lg bg-slate-50 px-3 py-1.5 text-[11px] leading-relaxed text-slate-600">
          งบเดือนนี้ = ยอดคาดการณ์ <b>{bahtShort(u.calc.forecast)}</b> ({SRC_TH[u.calc.forecastSource] ?? u.calc.forecastSource}) × เป้า <b>{u.calc.pct}%</b> = <b>{bahtShort(u.budget)}</b> · หักใช้จริงสะสมเดือนนี้ <b>{bahtShort(u.calc.mtd)}</b>{u.committed > 0 ? <> และใบที่ผูกพัน <b>{bahtShort(u.committed)}</b></> : null} → คงเหลือ <b>{bahtShort(u.remaining)}</b>
        </div>
      )}
    </div>
  );
}

const initial = (name: string) => name.replace(/^(นางสาว|นาย|นาง|น\.ส\.|นพ\.|พญ\.|ดร\.)\s*/, "").trim().charAt(0) || "?";

/** A short label for a person: the nickname in brackets ("… (เกฟ)"), else the first name without the title. */
export function shortName(full: string): string {
  const nick = /\(([^)]+)\)/.exec(full)?.[1]?.trim();
  if (nick) return nick;
  const t = full.replace(/\s*\(.*\)\s*$/, "").replace(/^(นางสาว|นาย|นาง|น\.ส\.|คุณ|ดร\.|นพ\.|พญ\.)\s*/, "").trim();
  return t.split(/\s+/)[0] || full;
}

/** Circle (✓ / ✕ / initial) with the person's short name underneath, so two people with the same initial are told apart. */
function Avatar({ name, state, role }: { name: string; state: "done" | "rejected" | "waiting"; role?: string }) {
  const cls = state === "done" ? "bg-emerald-500 text-white" : state === "rejected" ? "bg-rose-500 text-white" : "border-2 border-dashed border-amber-400 bg-amber-50 text-amber-700";
  return (
    <span title={role ? `${name} · ${role}` : name} className="inline-flex w-14 flex-col items-center gap-0.5 text-center">
      <span className={`inline-flex h-8 w-8 items-center justify-center rounded-full text-sm font-bold ${cls}`}>{state === "done" ? "✓" : state === "rejected" ? "✕" : initial(name)}</span>
      <span className="w-full truncate text-[10px] leading-tight text-slate-600">{shortName(name)}</span>
      {role && <span className="w-full truncate text-[9px] leading-tight text-slate-400">{role}</span>}
    </span>
  );
}

export function ApprovalCard({ a, status, pr }: { a: Authority; status: Pr["status"]; pr: Pr }) {
  const done = a.approvals.filter((x) => x.decision === "approve"), rej = a.approvals.filter((x) => x.decision === "reject");
  const shown = a.eligible.slice(0, 5), more = a.eligible.length - shown.length;
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-semibold text-slate-700">การอนุมัติ</div>
        <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] text-slate-600">{pr.payAccountName ? `จ่ายจาก ${pr.payAccountName}` : "ไม่ได้ระบุบัญชี"}</span>
      </div>
      <div className="rounded-lg bg-slate-50 px-3 py-1.5 text-xs text-slate-700"><span className="text-slate-400">เกณฑ์ </span><b>{a.ruleText}</b>{a.ruleSource === "reserve" && <span className="ml-1.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">เกินโควตาหลัก · C-level ร่วมอนุมัติ</span>}{a.ruleSource === "over_quota" && <span className="ml-1.5 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700">เกินโควตาสำรอง · CEO ร่วมอนุมัติ</span>}{a.ruleSource === "fund" && <span className="ml-1.5 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">ในวงเงินที่เบิกไว้</span>}{a.department ? <span className="ml-1.5 rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">แผนก{a.department}</span> : null}</div>

      <div className="flex flex-wrap items-center gap-1.5">
        {a.approvals.map((x) => <Avatar key={`d${x.userId}`} name={x.name} role={x.asText ? x.asText.replace("ในฐานะ", "") : x.top ? "ผู้บริหารสูงสุด" : undefined} state={x.decision === "approve" ? "done" : "rejected"} />)}
        {!a.approved && status === "submitted" && shown.map((e) => <Avatar key={`w${e.id}`} name={e.name} state="waiting" />)}
        {!a.approved && status === "submitted" && more > 0 && <span className="text-xs text-slate-500">+{more}</span>}
      </div>
      <div className="flex flex-wrap gap-1.5 text-[11px]">
        {(done.length > 0 || a.approved) ? <span className="rounded-full bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-800">อนุมัติ {done.length}</span> : <span className="rounded-full bg-slate-100 px-2 py-0.5 font-semibold text-slate-600">ยังไม่มีผู้อนุมัติ</span>}
        {rej.length > 0 && <span className="rounded-full bg-rose-50 px-2 py-0.5 font-semibold text-rose-800">ไม่อนุมัติ {rej.length}</span>}
        {status === "submitted" && !a.approved && done.length > 0 && <span className="rounded-full bg-amber-50 px-2 py-0.5 font-semibold text-amber-800">{a.remainingText}</span>}
        {a.approved && <span className="rounded-full bg-emerald-100 px-2 py-0.5 font-semibold text-emerald-900">ครบตามเกณฑ์</span>}
      </div>

      {(a.approvals.length > 0 || (status === "submitted" && a.eligible.length > 0)) && (
        <details className="text-xs text-slate-600">
          <summary className="cursor-pointer select-none text-slate-500">รายละเอียดผู้อนุมัติ</summary>
          <ul className="mt-1 space-y-0.5">
            {a.approvals.map((x) => <li key={x.userId} className={x.decision === "approve" ? "text-emerald-700" : "text-rose-700"}>{x.decision === "approve" ? "✓" : "✕"} {x.name}{x.asText ? ` · ${x.asText}` : x.top ? " (ผู้บริหารสูงสุด)" : ""} · {x.at}{x.note ? ` — ${x.note}` : ""}</li>)}
            {status === "submitted" && !a.approved && a.eligible.map((e) => <li key={e.id} className="text-slate-500">… {e.name} · รออยู่</li>)}
          </ul>
        </details>
      )}
    </div>
  );
}
