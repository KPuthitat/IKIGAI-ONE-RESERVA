"use client";
import Link from "next/link";
import { useEffect, useState } from "react";

// A gentle, skippable nudge to write a new-year wish (owner 2027-01-02). Not required; "ไว้ทีหลัง" hides it for today.
export default function WishReminder({ today }: { today: string }) {
  const key = `wish-reminder-${today}`;
  const [hidden, setHidden] = useState(true);
  useEffect(() => { try { setHidden(localStorage.getItem(key) === "1"); } catch { setHidden(false); } }, [key]);
  if (hidden) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4">
      <div className="text-sm text-amber-900">
        <div className="font-semibold">ส่งความปรารถนาดีปีใหม่ถึงเพื่อนร่วมงาน</div>
        <div className="text-amber-800">เขียนคำอวยพรสั้นๆ ได้ที่กระดานคำอวยพร ไม่บังคับ</div>
      </div>
      <div className="flex gap-2">
        <Link href="/staff/newyear" className="btn-primary rounded-xl px-4 py-2 text-sm">เขียนคำอวยพร</Link>
        <button type="button" className="rounded-xl border border-amber-300 px-4 py-2 text-sm text-amber-900" onClick={() => { try { localStorage.setItem(key, "1"); } catch { /* ignore */ } setHidden(true); }}>ไว้ทีหลัง</button>
      </div>
    </div>
  );
}
