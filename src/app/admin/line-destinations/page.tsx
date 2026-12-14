// /admin/line-destinations — one page for every LINE group / person the system messages, and which notification goes where (owner 2026-12-13).
import type { Metadata } from "next";
import { requireSuperAdmin } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { allRoutes, EVENTS, listDestinations } from "@/lib/line-routing";
import LineLogo from "@/app/components/LineLogo";
import LineDestinationsClient from "./LineDestinationsClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ปลายทางไลน์ · NOKHOOK OS" };

export default function LineDestinationsPage() {
  requireSuperAdmin();
  const db = getDb();
  const branches = db.prepare("SELECT id, name FROM branches ORDER BY name").all() as Array<{ id: number; name: string }>;
  const people = db.prepare("SELECT id, display_name AS name, nickname_th AS nick FROM users WHERE line_user_id IS NOT NULL AND line_user_id != '' AND status NOT IN ('disabled','resigned','terminated') AND COALESCE(is_test_account,0) = 0 ORDER BY display_name").all() as Array<{ id: number; name: string; nick: string | null }>;
  return (
    <div className="space-y-4">
      <div>
        <h1 className="flex items-center gap-2.5 text-2xl font-bold text-slate-800"><LineLogo size={30} />ปลายทางไลน์</h1>
        <p className="max-w-3xl text-sm text-slate-500">เก็บกลุ่มและบุคคลที่ระบบส่งไลน์ไปหาไว้ที่เดียว แล้วเลือกว่าการแจ้งเตือนแต่ละอย่างไปที่ไหน กลุ่มที่เชิญบอทเข้าไปจะขึ้นในรายการเอง ไม่ต้องคัดลอก ID</p>
      </div>
      <LineDestinationsClient destinations={listDestinations()} routes={allRoutes()} events={EVENTS} branches={branches} people={people} />
    </div>
  );
}
