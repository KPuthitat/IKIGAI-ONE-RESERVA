import type { Metadata } from "next";
import { cookies } from "next/headers";
import { getDb } from "@/lib/db";
import { getLinkReportData, resolveAccessLink } from "@/lib/annual-checkup-db";
import { LINK_COOKIE, readLinkToken } from "@/lib/annual-checkup-session";
import { buildReport } from "@/lib/health-report/report";
import { loadItems } from "@/lib/health-report/store";
import HealthReportView from "@/app/components/HealthReportView";
import HealthFontsReady from "@/app/components/HealthFontsReady";
import DobForm from "./DobForm";

export const dynamic = "force-dynamic";
// A page of someone's health results must not be indexed or cached.
export const metadata: Metadata = { title: "รายงานผลการตรวจสุขภาพ", robots: { index: false, follow: false } };

const Shell = ({ children }: { children: React.ReactNode }) => <main className="min-h-[100dvh] bg-[#F5F6FA]"><div className="mx-auto max-w-2xl px-4 py-5 sm:py-8">{children}</div></main>;

/** A link that cannot open (wrong, expired, cancelled, locked, not released): one card, the same look as the date-of-birth form. */
function Notice({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="hr hr-wait mx-auto max-w-md mt-6 rounded-2xl bg-white border border-slate-200 shadow-card px-5 py-6 text-center space-y-3">
      <HealthFontsReady />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/health-report/logos.png" alt="AT HOME CLINIC และ OMNIA HEALTH" width={160} height={40} className="h-10 w-auto mx-auto" />
      <h1 className="hr-navy text-[19px] font-bold leading-snug">{title}</h1>
      <p className="text-[15px] text-slate-700">{children}</p>
    </div>
  );
}

export default function LinkReportPage({ params }: { params: { token: string } }) {
  const st = resolveAccessLink(params.token);
  if (!st) return <Shell><Notice title="เปิดลิงก์นี้ไม่ได้">ลิงก์นี้ไม่ถูกต้อง กรุณาตรวจสอบลิงก์ หรือขอลิงก์ใหม่จากผู้ดูแล</Notice></Shell>;
  if (!st.usable && st.reason !== "locked") return <Shell><Notice title={st.reason === "expired" ? "ลิงก์หมดอายุแล้ว" : "ลิงก์ถูกยกเลิกแล้ว"}>ลิงก์นี้{st.reason === "expired" ? "หมดอายุแล้ว" : "ถูกยกเลิกแล้ว"} กรุณาขอลิงก์ใหม่จากผู้ดูแล</Notice></Shell>;
  if (!st.usable) return <Shell><Notice title="ลิงก์ถูกล็อกชั่วคราว">กรอกข้อมูลผิดหลายครั้ง กรุณาลองใหม่อีกครั้งในภายหลัง หรือติดต่อผู้ดูแล</Notice></Shell>;
  const open = readLinkToken(cookies().get(LINK_COOKIE)?.value) === st.id;
  if (!open) return <Shell><DobForm token={params.token} /></Shell>;
  const d = getLinkReportData(st.id);
  if (!d) return <Shell><Notice title="ยังดูผลไม่ได้">ผลตรวจยังไม่เปิดให้ดู หรือลิงก์ใช้ไม่ได้แล้ว</Notice></Shell>;
  const db = getDb();
  const texts = Object.fromEntries((db.prepare("SELECT key, title_th, body_th FROM annual_checkup_explanations").all() as Array<{ key: string; title_th: string | null; body_th: string }>).map((r) => [r.key, { title: r.title_th, body: r.body_th }]));
  const consultUrl = (db.prepare("SELECT value FROM annual_checkup_config WHERE key = 'consult_url'").get() as { value: string | null } | undefined)?.value?.trim() || null;
  const report = buildReport(d, loadItems(db), texts, new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10));
  return <Shell><HealthReportView report={report} consultUrl={consultUrl} pdfHref="/api/annual-checkup/link/report-pdf" fileHref={(id) => `/api/annual-checkup/link/file/${id}`} /></Shell>;
}
