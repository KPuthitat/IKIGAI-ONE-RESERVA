"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { apiUrl } from "@/lib/url";
import HealthFontsReady from "@/app/components/HealthFontsReady";

const MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];

// Owner 2026-12-15: the booklet's colours (.hr), a label above each box so nothing is cut short ("ปี …"), no fake bold, the text shown once the font is in.
export default function DobForm({ token }: { token: string }) {
  const router = useRouter();
  const [d, setD] = useState(""), [m, setM] = useState(""), [y, setY] = useState("");
  const [mode, setMode] = useState<"dob" | "id">("dob");
  const [id4, setId4] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const thisYearBe = new Date().getFullYear() + 543;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (mode === "dob" && (!d || !m || !y)) { setErr("กรุณาเลือกวัน เดือน และปีเกิดให้ครบ"); return; }
    if (mode === "id" && !/^[A-Za-z0-9]{4}$/.test(id4.trim())) { setErr("กรุณากรอกเลขบัตร 4 ตัวท้ายให้ครบ"); return; }
    const ce = Number(y) - 543;
    setBusy(true); setErr(null);
    try {
      const r = await fetch(apiUrl("/api/annual-checkup/link/verify"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(mode === "dob" ? { token, dob: `${ce}-${m.padStart(2, "0")}-${d.padStart(2, "0")}` } : { token, idLast4: id4.trim() }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.ok) { router.refresh(); return; }
      setErr(j.message ?? "ไม่สำเร็จ กรุณาลองอีกครั้ง");
    } catch { setErr("เชื่อมต่อไม่สำเร็จ กรุณาลองอีกครั้ง"); }
    setBusy(false);
  }

  const box = "input min-h-[52px] w-full text-[16px] !pl-3 !pr-8 !bg-[position:right_0.6rem_center]";
  const label = "block text-[13px] font-bold text-slate-600 mb-1";
  return (
    <form onSubmit={submit} className="hr hr-wait mx-auto max-w-md mt-2 sm:mt-6 rounded-2xl bg-white border border-slate-200 shadow-card overflow-hidden">
      <HealthFontsReady />
      <div className="px-5 pt-6 pb-5 text-center border-b-2 hr-gold-line">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/health-report/logos.png" alt="AT HOME CLINIC และ OMNIA HEALTH" width={192} height={48} className="h-11 w-auto mx-auto" />
        <div className="mt-4 hr-navy font-extrabold text-[28px] leading-tight">Health <span className="text-[16px] font-bold">Check up report</span></div>
        <h1 className="hr-navy text-[17px] font-bold leading-snug">รายงานผลการตรวจสุขภาพ</h1>
      </div>

      <div className="px-5 py-5 space-y-4">
        <div className="hr-cream rounded-xl px-4 py-3 text-[14px] text-slate-700">ผลตรวจสุขภาพเป็นข้อมูลส่วนบุคคล ลิงก์นี้เปิดได้เฉพาะเจ้าของผลตรวจ</div>

        <p className="text-[15px] text-slate-800">{mode === "dob" ? "กรุณายืนยันตัวตนด้วยวันเดือนปีเกิดของท่าน (ปีพุทธศักราช)" : "กรุณายืนยันตัวตนด้วยเลขบัตรประจำตัวประชาชน 4 ตัวท้ายของท่าน"}</p>

        {mode === "id" ? (
          <div>
            <label htmlFor="id4" className={label}>เลขบัตร 4 ตัวท้าย</label>
            <input id="id4" inputMode="numeric" maxLength={4} autoComplete="off" value={id4} onChange={(e) => setId4(e.target.value)} className={`${box} text-center tracking-[0.3em] hr-num`} />
          </div>
        ) : (
          <div className="grid grid-cols-[5.5rem_1fr_6.5rem] gap-2">
            <div>
              <label htmlFor="dob-d" className={label}>วันที่</label>
              <select id="dob-d" className={box} value={d} onChange={(e) => setD(e.target.value)}><option value="">เลือก</option>{Array.from({ length: 31 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}</select>
            </div>
            <div>
              <label htmlFor="dob-m" className={label}>เดือน</label>
              <select id="dob-m" className={box} value={m} onChange={(e) => setM(e.target.value)}><option value="">เลือก</option>{MONTHS.map((x, i) => <option key={x} value={i + 1}>{x}</option>)}</select>
            </div>
            <div>
              <label htmlFor="dob-y" className={label}>ปี พ.ศ.</label>
              <select id="dob-y" className={box} value={y} onChange={(e) => setY(e.target.value)}><option value="">เลือก</option>{Array.from({ length: 90 }, (_, i) => thisYearBe - 15 - i).map((x) => <option key={x} value={x}>{x}</option>)}</select>
            </div>
          </div>
        )}

        {err && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[14px] text-rose-800">{err}</div>}

        <button type="submit" disabled={busy} className="hr-btn hr-btn-solid w-full disabled:opacity-60">{busy ? "กำลังตรวจสอบ" : "เปิดดูผลตรวจ"}</button>
        <button type="button" className="w-full min-h-[44px] text-[14px] text-slate-600 underline underline-offset-4" onClick={() => { setMode(mode === "dob" ? "id" : "dob"); setErr(null); }}>{mode === "dob" ? "ใช้เลขบัตรประชาชน 4 ตัวท้ายแทน" : "ใช้วันเดือนปีเกิดแทน"}</button>
        <p className="text-[13px] text-slate-500 text-center">ถ้ากรอกผิด 5 ครั้ง ลิงก์จะถูกล็อก 30 นาที</p>
      </div>
    </form>
  );
}
