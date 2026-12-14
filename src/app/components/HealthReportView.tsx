import type { Report, RSection } from "@/lib/health-report/report";
import { glueCompany } from "@/lib/text";
import { withArrow } from "@/lib/health-report/interpret";
import HealthFontsReady from "./HealthFontsReady";

// The health check-up report on screen (mobile first), in the booklet's own colours (navy bars, grey rows, cream doctor boxes) whatever the app theme.
// A flag is always a WORD (สูง / ต่ำ / ผิดปกติ) next to the colour, never colour alone. Server component: nothing here fetches.
// Owner 2026-12-15: layout only; every value and every word the doctor wrote is shown exactly as before.

const TH_MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
export const thaiLongDate = (iso: string | null | undefined) => { if (!iso) return "—"; const [y, m, d] = iso.slice(0, 10).split("-").map(Number); return `${d} ${TH_MONTHS[m - 1]} ${y + 543}`; };

type Row = RSection["rows"][number];

function Bar({ th, en }: { th: string; en?: string }) {
  return (
    <h2 className="hr-bar rounded-xl px-4 py-2.5">
      <span className="block text-[17px] font-bold leading-snug">{th}</span>
      {en && <span className="block text-[12px] leading-snug opacity-80">{en}</span>}
    </h2>
  );
}

/** Text the doctor wrote: kept line for line. */
const Para = ({ text, className = "" }: { text: string; className?: string }) => <p className={`whitespace-pre-line break-words ${className}`}>{text}</p>;

function DashList({ items }: { items: string[] }) {
  return <ul className="space-y-1">{items.map((l, i) => <li key={i} className="flex gap-2"><span aria-hidden className="shrink-0">-</span><span className="min-w-0 whitespace-pre-line break-words">{l}</span></li>)}</ul>;
}

function Explain({ text }: { text: string }) {
  return (
    <details className="mt-2">
      <summary className="inline-flex items-center min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white text-[13px] text-slate-700 cursor-pointer select-none list-none">รายการนี้คืออะไร</summary>
      <p className="mt-2 rounded-lg bg-white border border-slate-200 px-3 py-2 text-[13px] text-slate-700 whitespace-pre-line">{text}</p>
    </details>
  );
}

/** The reference range with its unit (owner 2026-12-14: unit on both the value and the reference). Words such as "Normal (ปกติ)" take no unit. */
function refWithUnit(r: Row): string {
  if (!r.ref) return "—";
  return r.unit && /\d/.test(r.ref) ? `${r.ref} ${r.unit}` : r.ref;
}
const valueCls = (r: Row) => (r.flagWord ? "hr-red" : "text-slate-900");

function DoctorBox({ title, en, children }: { title: string; en?: string; children: React.ReactNode }) {
  return (
    <div className="hr-cream rounded-xl px-4 py-3 text-[15px] text-slate-800">
      <div className="font-bold hr-navy leading-snug">{title}{en && <span className="block text-[12px] font-normal text-slate-500">{en}</span>}</div>
      <div className="mt-1.5">{children}</div>
    </div>
  );
}

function Section({ s, years, fileHref }: { s: RSection; years: number[]; fileHref: (id: number) => string }) {
  const yearsShown = years.length ? years : [0];
  return (
    <section className="space-y-3 scroll-mt-20" id={`sec-${s.key}`}>
      <Bar th={s.th} en={s.en} />
      {s.intro && <Para text={s.intro.body} className="text-[15px] text-slate-700 px-1" />}
      {s.rows.length > 0 && (
        <>
          {/* wide screens: the table of the booklet */}
          <div className="hidden sm:block overflow-x-auto">
            <table className="w-full text-[14px] border-separate border-spacing-y-1">
              <thead><tr className="text-slate-600 text-[13px]">
                <th className="text-left py-1.5 px-3 font-bold">ค่าที่ตรวจได้</th>
                {yearsShown.map((y, i) => <th key={y} className={`py-1.5 px-2 text-center hr-num ${i === yearsShown.length - 1 ? "font-bold hr-navy" : "font-normal"}`}>{y || "ผล"}</th>)}
                <th className="py-1.5 px-2 text-center font-bold">ค่าอ้างอิง</th>
              </tr></thead>
              <tbody>
                {s.rows.map((r) => (
                  <tr key={r.code} className="align-top">
                    <td className="hr-row py-2.5 px-3 rounded-l-lg"><div className="font-bold text-slate-900">{r.en}</div><div className="text-[12px] text-slate-500">{r.th}</div>{r.explain && <Explain text={r.explain} />}</td>
                    {r.cells.map((c, k) => {
                      const cur = k === r.cells.length - 1;
                      return (
                        <td key={k} className={`hr-row py-2.5 px-2 text-center hr-num ${cur ? `font-bold ${valueCls(r)}` : "text-slate-500"}`}>
                          {c.text}{cur && c.text !== "-" && r.unit ? <span className="block text-[11px] font-normal text-slate-500">{r.unit}</span> : null}
                          {cur && r.flagWord ? <span className="block text-[12px] font-bold">{withArrow(r.flagWord)}</span> : null}
                        </td>
                      );
                    })}
                    <td className="hr-row py-2.5 px-2 text-center text-[12px] text-slate-600 whitespace-pre-line rounded-r-lg">{refWithUnit(r)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {/* phones: one card per item */}
          <ul className="sm:hidden space-y-2">
            {s.rows.map((r) => {
              const cur = r.cells[r.cells.length - 1];
              const before = r.cells.slice(0, -1).filter((c) => c.text !== "-");
              return (
                <li key={r.code} className="hr-row rounded-xl px-3.5 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0"><div className="font-bold text-slate-900 break-words leading-snug">{r.en}</div><div className="text-[12px] text-slate-500 leading-snug">{r.th}</div></div>
                    <div className={`text-right shrink-0 max-w-[50%] ${valueCls(r)}`}>
                      <div className="text-[18px] font-bold leading-snug hr-num break-words">{cur?.text}</div>
                      {r.unit && cur?.text !== "-" && <div className="text-[12px] text-slate-500 leading-snug">{r.unit}</div>}
                      {r.flagWord && <div className="text-[13px] font-bold leading-snug">{withArrow(r.flagWord)}</div>}
                    </div>
                  </div>
                  {r.ref && <div className="mt-1.5 text-[12px] text-slate-600 whitespace-pre-line">ค่าอ้างอิง {refWithUnit(r)}</div>}
                  {before.length > 0 && <div className="mt-0.5 text-[12px] text-slate-500 hr-num">ผลปีก่อน {before.map((c) => `ปี ${c.year}: ${c.text}`).join(", ")}</div>}
                  {r.explain && <Explain text={r.explain} />}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {s.lines.length > 0 && !s.note?.summary && <DoctorBox title="สรุปผลจากระบบ"><DashList items={s.lines} /></DoctorBox>}
      {s.file && <a href={fileHref(s.file.resultId)} target="_blank" rel="noopener" className="hr-btn hr-btn-line w-full sm:w-auto">เปิดภาพหรือไฟล์ผลตรวจ</a>}
      {s.note?.summary && <DoctorBox title="สรุปผล" en="Summary"><Para text={s.note.summary} /></DoctorBox>}
      {s.note?.recommendation && <DoctorBox title="คำแนะนำโดยแพทย์" en="Doctor's recommendation"><Para text={s.note.recommendation} /></DoctorBox>}
      {s.edu && (
        <details>
          <summary className="inline-flex items-center min-h-[44px] px-3.5 rounded-lg border border-slate-300 bg-white text-[14px] text-slate-700 cursor-pointer select-none list-none">ความรู้เพิ่มเติม: {s.edu.title.split("·")[0].trim()}</summary>
          <Para text={s.edu.body} className="mt-2 rounded-xl bg-white border border-slate-200 px-4 py-3 text-[14px] text-slate-700" />
        </details>
      )}
    </section>
  );
}

export default function HealthReportView({ report, fileHref, consultUrl, pdfHref }: { report: Report; fileHref: (resultId: number) => string; consultUrl: string | null; pdfHref?: string }) {
  const h = report.header, sm = report.summary;
  const totalRows = report.sections.reduce((n, x) => n + x.rows.length, 0);
  const normalVerdict = sm.overall.verdict === "ปกติ";
  return (
    <article className="hr hr-wait space-y-6 text-[15px]">
      <HealthFontsReady />

      {/* title strip, as on the booklet cover */}
      <header className="rounded-2xl bg-white border border-slate-200 px-4 py-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <div className="hr-navy font-extrabold text-[26px] leading-tight whitespace-nowrap">Health <span className="text-[15px] font-bold">Check up report</span></div>
          <div className="hr-navy text-[15px] leading-snug">รายงานผลการตรวจสุขภาพ</div>
        </div>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/health-report/logos.png" alt="AT HOME CLINIC และ OMNIA HEALTH" width={160} height={40} className="h-9 w-auto shrink-0" />
      </header>

      {/* summary card on top */}
      <section className="rounded-2xl bg-white border border-slate-200 shadow-card overflow-hidden">
        <div className="hr-bar px-4 py-3.5">
          <div className="text-[13px] opacity-85 leading-snug">{report.roundName}</div>
          <div className="text-[13px] opacity-85 leading-snug">วันที่ตรวจ {thaiLongDate(h.examDate)}</div>
          <div className="mt-1 text-[21px] font-bold leading-snug break-words">{h.name}</div>
          {sm.overall.verdict && <div className={`mt-2 inline-block rounded-full px-3 py-1 text-[14px] font-bold leading-snug ${normalVerdict ? "bg-emerald-100 text-emerald-900" : "bg-amber-100 text-amber-900"}`}>ผลการตรวจสุขภาพโดยรวม: {sm.overall.verdict}</div>}
        </div>
        <div className="p-4 space-y-4">
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="hr-row rounded-xl py-2.5"><div className="text-[24px] font-extrabold hr-navy hr-num leading-snug">{totalRows}</div><div className="text-[12px] text-slate-600 leading-snug">รายการที่ตรวจ</div></div>
            <div className="hr-row rounded-xl py-2.5"><div className="text-[24px] font-extrabold hr-green hr-num leading-snug">{Math.max(0, totalRows - sm.abnormal.length)}</div><div className="text-[12px] text-slate-600 leading-snug">อยู่ในเกณฑ์</div></div>
            <div className="hr-row rounded-xl py-2.5"><div className={`text-[24px] font-extrabold hr-num leading-snug ${sm.abnormal.length ? "hr-red" : "text-slate-400"}`}>{sm.abnormal.length}</div><div className="text-[12px] text-slate-600 leading-snug">นอกเกณฑ์อ้างอิง</div></div>
          </div>

          <div>
            <h3 className="font-bold hr-navy text-[16px] mb-2">รายการที่ต้องใส่ใจ</h3>
            {sm.abnormal.length === 0 ? <p className="text-[15px] hr-green">ไม่พบรายการที่นอกเกณฑ์อ้างอิง</p> : (
              <ul className="space-y-1.5">{sm.abnormal.map((a, i) => (
                <li key={i} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 rounded-xl bg-white border border-rose-200 px-3.5 py-2.5 min-h-[48px]">
                  <div className="min-w-[45%] flex-1"><div className="font-bold text-[14px] text-slate-900 break-words leading-snug">{a.name}</div><div className="text-[12px] text-slate-500 leading-snug">{a.section}</div></div>
                  <div className={`text-right ${a.value.length > 16 ? "basis-full" : "shrink-0"}`}><div className="font-bold text-slate-900 hr-num leading-snug break-words">{a.value}</div><div className="text-[13px] font-bold hr-red leading-snug">{withArrow(a.word)}</div></div>
                </li>
              ))}</ul>
            )}
          </div>

          {sm.overall.summary && <DoctorBox title="แปลผลโดยแพทย์"><Para text={sm.overall.summary} /></DoctorBox>}
          {sm.overall.recommendation
            ? <DoctorBox title="คำแนะนำทางอาชีวเวชศาสตร์"><Para text={sm.overall.recommendation} /></DoctorBox>
            : (sm.recommendations.length > 0 && <DoctorBox title="คำแนะนำของแพทย์"><DashList items={sm.recommendations} /></DoctorBox>)}

          {(consultUrl || pdfHref) && (
            <div className="grid gap-2 sm:grid-cols-2">
              {pdfHref && <a href={pdfHref} target="_blank" rel="noopener" className="hr-btn hr-btn-solid">ดาวน์โหลดเล่มผลตรวจ (PDF)</a>}
              {consultUrl && <a href={consultUrl} target="_blank" rel="noopener" className="hr-btn hr-btn-line">ปรึกษาแพทย์</a>}
            </div>
          )}
        </div>
      </section>

      {/* jump to a section (sticks to the top while scrolling) */}
      {report.sections.length > 1 && (
        <nav aria-label="ไปยังหมวด" className="sticky top-0 z-10 -mx-4 px-4 py-2 bg-white/95 backdrop-blur border-b border-slate-200 print:hidden">
          <ul className="flex gap-2 overflow-x-auto no-scrollbar">
            {report.sections.map((x) => <li key={x.key} className="shrink-0"><a href={`#sec-${x.key}`} className="inline-flex items-center min-h-[40px] px-3.5 rounded-full border border-slate-300 bg-white text-[14px] hr-navy whitespace-nowrap">{x.th}</a></li>)}
          </ul>
        </nav>
      )}

      {/* general information */}
      <section className="space-y-3">
        <Bar th="ข้อมูลทั่วไป" en="General information" />
        <dl className="rounded-xl bg-white border border-slate-200 px-4 py-2 divide-y divide-slate-100">
          {[["วันที่ตรวจสุขภาพ", thaiLongDate(h.examDate)], ["ชื่อ - นามสกุล", h.name], ["อายุ", h.age != null ? `${h.age} ปี` : "—"], ["ชื่อบริษัท", h.company ? glueCompany(h.company) : "—"], ["รหัสพนักงาน", h.employeeCode ?? "—"], ["ตำแหน่ง", h.position ?? "—"], ["แผนก", h.department ?? "—"]].map(([k, v]) => (
            <div key={k} className="grid grid-cols-[7.5rem_1fr] gap-3 py-2 text-[15px]"><dt className="text-slate-500">{k}</dt><dd className="font-bold text-slate-900 break-words">{v}</dd></div>
          ))}
        </dl>
      </section>

      {report.sections.map((s) => <Section key={s.key} s={s} years={report.years} fileHref={fileHref} />)}

      <footer className="border-t-2 hr-gold-line pt-4 flex flex-wrap items-center justify-between gap-3 text-[12px] text-slate-600">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/health-report/logos.png" alt="AT HOME CLINIC และ OMNIA HEALTH" width={160} height={40} className="h-9 w-auto" />
        <div className="text-right leading-snug"><div className="font-bold hr-navy">@athomeclinic.bowin</div><div>Every moment matters</div><div>Precision Health, Less Waiting</div></div>
      </footer>
    </article>
  );
}
