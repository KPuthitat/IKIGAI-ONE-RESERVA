import type { Report, RSection } from "@/lib/health-report/report";
import { glueCompany } from "@/lib/text";
import { withArrow } from "@/lib/health-report/interpret";
import { overallDoctorText, sectionDoctorText } from "@/lib/health-report/doctor-text";
import HealthFontsReady from "./HealthFontsReady";

// The health check-up report on screen (mobile first), in the main system's design set (cards, stat tiles, pills, soft tables) — NOT a copy of the booklet (owner 2026-12-15).
// A flag is always a WORD (สูง / ต่ำ / ผิดปกติ) next to the colour, never colour alone. Server component: nothing here fetches.
// Owner 2026-12-15: layout only; every value and every word the doctor wrote is shown exactly as before.

const TH_MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
export const thaiLongDate = (iso: string | null | undefined) => { if (!iso) return "—"; const [y, m, d] = iso.slice(0, 10).split("-").map(Number); return `${d} ${TH_MONTHS[m - 1]} ${y + 543}`; };

type Row = RSection["rows"][number];

function Bar({ th, en, badge }: { th: string; en?: string; badge?: React.ReactNode }) {
  return (
    <h2 className="flex items-start justify-between gap-3">
      <span className="min-w-0"><span className="block text-[19px] font-bold leading-snug text-slate-800">{th}</span>{en && <span className="block text-[12.5px] leading-snug text-slate-400">{en}</span>}</span>
      {badge}
    </h2>
  );
}

/** Text the doctor wrote: kept line for line. */
const Para = ({ text, className = "" }: { text: string; className?: string }) => <p className={`whitespace-pre-line break-words ${className}`}>{text}</p>;

function Explain({ text }: { text: string }) {
  return (
    <details className="mt-2">
      <summary className="btn-sm cursor-pointer select-none list-none">รายการนี้คืออะไร</summary>
      <p className="mt-2 whitespace-pre-line rounded-xl bg-slate-50 px-3 py-2.5 text-[13.5px] leading-relaxed text-slate-700">{text}</p>
    </details>
  );
}

/** The reference range with its unit (owner 2026-12-14: unit on both the value and the reference). Words such as "Normal (ปกติ)" take no unit. */
function refWithUnit(r: Row): string {
  if (!r.ref) return "—";
  return r.unit && /\d/.test(r.ref) ? `${r.ref} ${r.unit}` : r.ref;
}

function DoctorBox({ title, en, children }: { title: string; en?: string; children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-brand/15 bg-brand/[0.05] px-4 py-3.5 text-[15px] leading-relaxed text-slate-800">
      <div className="font-bold leading-snug text-brand-dark">{title}{en && <span className="ml-2 text-[12px] font-normal text-slate-400">{en}</span>}</div>
      <div className="mt-1.5">{children}</div>
    </div>
  );
}
const Lines = ({ items }: { items: string[] }) => {
  // the doctor's own numbering ("1. …") is kept as it is; plain lines get a bullet
  const numbered = items.every((l) => /^\d+[.)]\s/.test(l));
  if (items.length === 1) return <Para text={items[0]} />;
  return <ul className="space-y-1.5">{items.map((l, i) => <li key={i} className={numbered ? "" : "flex gap-2"}>{!numbered && <span aria-hidden className="shrink-0 text-brand/60">•</span>}<span className="min-w-0 whitespace-pre-line break-words">{l}</span></li>)}</ul>;
};

function Section({ s, years, fileHref }: { s: RSection; years: number[]; fileHref: (id: number) => string }) {
  const yearsShown = years.length ? years : [0];
  const bad = s.rows.filter((r) => r.flagWord).length;
  const dt = sectionDoctorText(s);
  return (
    <section className="card space-y-4 scroll-mt-16 !p-4 sm:!p-6" id={`sec-${s.key}`}>
      <Bar th={s.th} en={s.en} badge={s.rows.length > 0 ? (bad ? <span className="pill pill-rose">นอกเกณฑ์ {bad} รายการ</span> : <span className="pill pill-emerald">อยู่ในเกณฑ์</span>) : undefined} />
      {s.intro && <Para text={s.intro.body} className="text-[15px] leading-relaxed text-slate-600" />}
      {s.rows.length > 0 && (
        <>
          {/* wide screens: a soft table */}
          <div className="hidden overflow-x-auto sm:block">
            <table className="data-table">
              <thead><tr>
                <th>ค่าที่ตรวจได้</th>
                {yearsShown.map((y, i) => <th key={y} className="text-center">{y || "ผล"}{i === yearsShown.length - 1 && y ? " (ล่าสุด)" : ""}</th>)}
                <th className="text-center">ค่าอ้างอิง</th>
              </tr></thead>
              <tbody>
                {s.rows.map((r) => (
                  <tr key={r.code} className={r.flagWord ? "bg-rose-50/60" : ""}>
                    <td><div className="font-bold text-slate-800">{r.en}</div><div className="text-[12.5px] text-slate-500">{r.th}</div>{r.explain && <Explain text={r.explain} />}</td>
                    {r.cells.map((c, k) => {
                      const cur = k === r.cells.length - 1;
                      return (
                        <td key={k} className={`text-center hr-num ${cur ? `font-bold ${r.flagWord ? "text-rose-700" : "text-slate-800"}` : "text-slate-400"}`}>
                          {c.text}{cur && c.text !== "-" && r.unit ? <span className="block text-[11.5px] font-normal text-slate-400">{r.unit}</span> : null}
                          {cur && r.flagWord ? <span className="pill pill-rose mt-1">{withArrow(r.flagWord)}</span> : null}
                        </td>
                      );
                    })}
                    <td className="text-center text-[12.5px] text-slate-500 whitespace-pre-line">{refWithUnit(r)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {/* phones: a plain list, one row per item (no card inside a card) */}
          <ul className="-mx-1 divide-y divide-slate-100 sm:hidden">
            {s.rows.map((r) => {
              const cur = r.cells[r.cells.length - 1];
              const before = r.cells.slice(0, -1).filter((c) => c.text !== "-");
              const longVal = (cur?.text ?? "").length > 14;
              return (
                <li key={r.code} className={`rounded-xl px-2 py-3 ${r.flagWord ? "bg-rose-50/60" : ""}`}>
                  <div className={longVal ? "space-y-1.5" : "flex items-start justify-between gap-3"}>
                    <div className="min-w-0"><div className="break-words font-bold leading-snug text-slate-800">{r.en}</div><div className="text-[12.5px] leading-snug text-slate-500">{r.th}</div></div>
                    <div className={longVal ? "" : "max-w-[50%] shrink-0 text-right"}>
                      <div className={`hr-num break-words font-bold leading-snug ${longVal ? "text-[15px]" : "text-[18px]"} ${r.flagWord ? "text-rose-700" : "text-slate-800"}`}>{cur?.text}{r.unit && cur?.text !== "-" && <span className="ml-1 text-[12px] font-normal text-slate-400">{r.unit}</span>}</div>
                      {r.flagWord && <span className="pill pill-rose mt-0.5">{withArrow(r.flagWord)}</span>}
                    </div>
                  </div>
                  {(r.ref || before.length > 0) && <div className="mt-1 text-[12.5px] leading-snug text-slate-500">{r.ref && <span className="whitespace-pre-line">ค่าอ้างอิง {refWithUnit(r)}</span>}{before.length > 0 && <span className="hr-num">{r.ref ? " · " : ""}ปีก่อน {before.map((c) => `${c.year}: ${c.text}`).join(", ")}</span>}</div>}
                  {r.explain && <Explain text={r.explain} />}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {s.file && <a href={fileHref(s.file.resultId)} target="_blank" rel="noopener" className="btn-secondary w-full sm:w-auto">เปิดภาพหรือไฟล์ผลตรวจ</a>}
      {dt.summary.length > 0 && <DoctorBox title="สรุปผล" en="Summary"><Lines items={dt.summary} /></DoctorBox>}
      {dt.recommendation.length > 0 && <DoctorBox title="คำแนะนำโดยแพทย์" en="Doctor's recommendation"><Lines items={dt.recommendation} /></DoctorBox>}
      {s.edu && (
        <details>
          <summary className="btn-secondary cursor-pointer select-none list-none !h-auto !min-h-[48px] !justify-start !whitespace-normal !rounded-2xl !py-3 text-left text-[14px] leading-snug">ความรู้เพิ่มเติม: {s.edu.title.split("·")[0].trim()}</summary>
          <Para text={s.edu.body} className="mt-2 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-[14px] leading-relaxed text-slate-700" />
        </details>
      )}
    </section>
  );
}

export default function HealthReportView({ report, fileHref, consultUrl, pdfHref }: { report: Report; fileHref: (resultId: number) => string; consultUrl: string | null; pdfHref?: string }) {
  const h = report.header, sm = report.summary;
  const totalRows = report.sections.reduce((n, x) => n + x.rows.length, 0);
  const outCount = report.sections.reduce((n, x) => n + x.rows.filter((r) => r.flagWord).length, 0);
  const verdictCls = sm.overall.verdict === "ปกติ" ? "pill-emerald" : sm.overall.verdict === "ผิดปกติ" ? "pill-rose" : "pill-amber";
  const doc = overallDoctorText(report);
  return (
    <article className="hr hr-wait space-y-5 text-[15px]">
      <HealthFontsReady />

      {/* who and how it went */}
      <section className="card space-y-5 !p-5 sm:!p-6">
        <div>
          <div className="text-[13px] text-slate-500">{report.roundName} · วันที่ตรวจ {thaiLongDate(h.examDate)}</div>
          <h1 className="mt-1 break-words text-[24px] font-bold leading-snug text-slate-800">{h.name}</h1>
          {sm.overall.verdict && <div className="mt-2.5"><span className={`pill ${verdictCls} !px-3.5 !py-1.5 !text-[14px]`}>ผลการตรวจสุขภาพโดยรวม: {sm.overall.verdict}</span></div>}
        </div>
        <div className="grid grid-cols-3 gap-2.5">
          <div className="stat-tile !p-3 text-center"><div className="stat-value !text-[26px]">{totalRows}</div><div className="stat-label">รายการที่ตรวจ</div></div>
          <div className="stat-tile is-emerald !p-3 text-center"><div className="stat-value !text-[26px]">{Math.max(0, totalRows - outCount)}</div><div className="stat-label">อยู่ในเกณฑ์</div></div>
          <div className={`stat-tile !p-3 text-center ${outCount ? "is-rose" : ""}`}><div className="stat-value !text-[26px]">{outCount}</div><div className="stat-label">นอกเกณฑ์อ้างอิง</div></div>
        </div>
        {doc.summary.length > 0 && <DoctorBox title="แปลผลโดยแพทย์"><Lines items={doc.summary} /></DoctorBox>}
        {doc.recommendation.length > 0 && <DoctorBox title="คำแนะนำทางอาชีวเวชศาสตร์"><Lines items={doc.recommendation} /></DoctorBox>}
        {(consultUrl || pdfHref) && (
          <div className="grid gap-2 sm:grid-cols-2">
            {pdfHref && <a href={pdfHref} target="_blank" rel="noopener" className="btn-primary min-h-[48px]">ดาวน์โหลดเล่มผลตรวจ (PDF)</a>}
            {consultUrl && <a href={consultUrl} target="_blank" rel="noopener" className="btn-secondary min-h-[48px]">ปรึกษาแพทย์</a>}
          </div>
        )}
      </section>

      {/* jump to a section (sticks to the top while scrolling); a dot marks a section with items outside the reference */}
      {report.sections.length > 1 && (
        <nav aria-label="ไปยังหมวด" className="sticky top-0 z-10 -mx-4 border-b border-slate-200/70 bg-white/90 px-4 py-2 backdrop-blur print:hidden">
          <ul className="no-scrollbar flex gap-2 overflow-x-auto">
            {report.sections.map((x) => <li key={x.key} className="shrink-0"><a href={`#sec-${x.key}`} className="chip min-h-[40px]">{x.rows.some((r) => r.flagWord) && <span aria-hidden className="h-2 w-2 rounded-full bg-rose-500" />}{x.th}</a></li>)}
          </ul>
        </nav>
      )}

      {/* general information */}
      <section className="card space-y-3 !p-4 sm:!p-6">
        <Bar th="ข้อมูลทั่วไป" en="General information" />
        <dl className="divide-y divide-slate-100">
          {[["วันที่ตรวจสุขภาพ", thaiLongDate(h.examDate)], ["ชื่อ - นามสกุล", h.name], ["อายุ", h.age != null ? `${h.age} ปี` : "—"], ["ชื่อบริษัท", h.company ? glueCompany(h.company) : "—"], ["รหัสพนักงาน", h.employeeCode ?? "—"], ["ตำแหน่ง", h.position ?? "—"], ["แผนก", h.department ?? "—"]].map(([k, v]) => (
            <div key={k} className="grid grid-cols-[7.5rem_1fr] gap-3 py-2.5 text-[15px]"><dt className="text-slate-500">{k}</dt><dd className="break-words font-bold text-slate-800">{v}</dd></div>
          ))}
        </dl>
      </section>

      {report.sections.map((s) => <Section key={s.key} s={s} years={report.years} fileHref={fileHref} />)}

      {(report.pending ?? []).length > 0 && (
        <section className="card space-y-1 !p-4 sm:!p-6">
          <Bar th="รายการที่รอผลตรวจ" en="Results to follow" />
          <p className="text-[15px] text-slate-700">รอผลตรวจ จะแจ้งผลให้ทราบอีกครั้งเมื่อผลออก</p>
          <ul className="list-disc pl-5 text-[15px] text-slate-800">{(report.pending ?? []).map((p) => <li key={p.key}>{p.th}</li>)}</ul>
        </section>
      )}

      <footer className="space-y-2 border-t border-slate-200 pb-6 pt-6 text-center text-[13px] text-slate-500">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/health-report/logos.png" alt="AT HOME CLINIC และ OMNIA HEALTH" width={160} height={40} className="mx-auto h-9 w-auto mix-blend-multiply" />
      </footer>
    </article>
  );
}
