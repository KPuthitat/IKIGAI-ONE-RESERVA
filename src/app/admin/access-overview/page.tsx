import Link from "next/link";
import type { Metadata } from "next";
import { requireSuperAdmin } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { permissionLabel } from "@/lib/rbac";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ภาพรวมสิทธิ์ผู้ใช้ · NOKHOOK OS" };

type U = {
  id: number; display_name: string; title_prefix: string | null; role: string; status: string; is_c_level: number | null;
  can_view_payroll: number | null; clinical_role: string | null; is_hr_analytics: number | null;
};
const ROLE_TH: Record<string, string> = { super_admin: "ผู้ดูแลระบบสูงสุด", admin: "ผู้ดูแลระบบ", staff: "พนักงาน" };

// /admin/access-overview — one read-only overview of who can reach what (owner 2027-01-02). Every setting is still changed on the PERSON
// (PERSONA → พนักงาน → แก้ไข); this page only reads them together. super_admin only.
export default function AccessOverviewPage({ searchParams }: { searchParams: { q?: string; role?: string } }) {
  requireSuperAdmin();
  const db = getDb();
  const q = (searchParams.q ?? "").trim().toLowerCase();
  const roleFilter = ["super_admin", "admin", "staff"].includes(searchParams.role ?? "") ? searchParams.role! : "";
  const users = db.prepare(
    `SELECT id, display_name, title_prefix, role, status, is_c_level, can_view_payroll, clinical_role, is_hr_analytics FROM users
      WHERE status NOT IN ('disabled','resigned') AND role IN ('staff','admin','super_admin') AND COALESCE(is_test_account, 0) = 0
      ORDER BY CASE role WHEN 'super_admin' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, display_name COLLATE NOCASE`
  ).all() as U[];
  const branches = new Map((db.prepare("SELECT id, name FROM branches").all() as Array<{ id: number; name: string }>).map((b) => [b.id, b.name]));
  const adminOf = new Map<number, number[]>(), memberOf = new Map<number, number[]>();
  for (const g of db.prepare("SELECT user_id, branch_id, COALESCE(is_admin,0) AS a FROM user_branches").all() as Array<{ user_id: number; branch_id: number; a: number }>) {
    (memberOf.get(g.user_id) ?? memberOf.set(g.user_id, []).get(g.user_id)!).push(g.branch_id);
    if (g.a === 1) (adminOf.get(g.user_id) ?? adminOf.set(g.user_id, []).get(g.user_id)!).push(g.branch_id);
  }
  const rolesOf = new Map<number, string[]>(), permsOf = new Map<number, Set<string>>();
  try {
    for (const r of db.prepare("SELECT ur.user_id, r.name FROM rbac_user_roles ur JOIN rbac_roles r ON r.id = ur.role_id ORDER BY r.name").all() as Array<{ user_id: number; name: string }>) (rolesOf.get(r.user_id) ?? rolesOf.set(r.user_id, []).get(r.user_id)!).push(r.name);
    for (const r of db.prepare("SELECT ur.user_id, rp.permission_key AS k FROM rbac_user_roles ur JOIN rbac_role_permissions rp ON rp.role_id = ur.role_id").all() as Array<{ user_id: number; k: string }>) (permsOf.get(r.user_id) ?? permsOf.set(r.user_id, new Set()).get(r.user_id)!).add(r.k);
  } catch { /* RBAC tables missing on an old DB */ }
  const nm = (ids: number[] | undefined) => (ids ?? []).map((i) => branches.get(i) ?? `#${i}`);
  const rows = users.filter((u) => (!roleFilter || u.role === roleFilter) && (!q || `${u.title_prefix ?? ""}${u.display_name}`.toLowerCase().includes(q)));
  const TONES: Record<string, string> = {
    slate: "bg-slate-100 text-slate-800", violet: "bg-violet-100 text-violet-800", indigo: "bg-indigo-100 text-indigo-800", amber: "bg-amber-100 text-amber-800",
    sky: "bg-sky-100 text-sky-800", emerald: "bg-emerald-100 text-emerald-800", rose: "bg-rose-100 text-rose-800"
  };
  const chip = (t: string, tone = "slate") => <span key={t} className={`inline-block rounded-full px-2.5 py-0.5 text-[11px] font-medium ${TONES[tone] ?? TONES.slate}`}>{t}</span>;

  return (
    <div className="space-y-4">
      <div><Link href="/admin" className="text-sm text-slate-500 hover:text-brand">← กลับ</Link></div>
      <div>
        <h1 className="text-2xl font-bold text-slate-800">ภาพรวมสิทธิ์ผู้ใช้</h1>
        <p className="mt-1 max-w-3xl text-sm text-slate-500">
          ดูรวมว่าพนักงานแต่ละคนเข้าถึงอะไรได้บ้าง หน้านี้ใช้ดูอย่างเดียว การตั้งค่าสิทธิ์ทำที่ชื่อพนักงานแต่ละคน (PERSONA → พนักงาน → แก้ไข) ส่วนบทบาทและโมดูลที่แต่ละบทบาทเข้าได้ ตั้งที่ <Link href="/admin/roles" className="text-brand underline">บทบาทและสิทธิ์</Link>
        </p>
      </div>
      <form className="flex flex-wrap items-center gap-2" action="/admin/access-overview">
        <input name="q" defaultValue={searchParams.q ?? ""} placeholder="ค้นหาชื่อพนักงาน" className="input max-w-xs" />
        <select name="role" defaultValue={roleFilter} className="input max-w-[14rem]">
          <option value="">ทุกระดับ</option><option value="super_admin">ผู้ดูแลระบบสูงสุด</option><option value="admin">ผู้ดูแลระบบ</option><option value="staff">พนักงาน</option>
        </select>
        <button className="btn-secondary">ค้นหา</button>
        <span className="text-xs text-slate-500">{rows.length} คน</span>
      </form>
      <div className="space-y-3">
        {rows.map((u) => {
          const everything = u.role === "super_admin";
          const mods = [...(permsOf.get(u.id) ?? [])].map(permissionLabel);
          return (
            <div key={u.id} className="card !p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-semibold text-slate-800 break-words">{u.title_prefix ?? ""}{u.display_name}</div>
                  <div className="mt-0.5 flex flex-wrap gap-1.5">
                    {chip(ROLE_TH[u.role] ?? u.role, u.role === "super_admin" ? "violet" : u.role === "admin" ? "indigo" : "slate")}
                    {u.is_c_level === 1 && chip("ผู้บริหารระดับสูง", "amber")}
                  </div>
                </div>
                <Link href={`/admin/persona/employees?edit=${u.id}`} className="btn-secondary !min-h-[44px] text-sm">ตั้งค่าสิทธิ์ของคนนี้</Link>
              </div>
              <dl className="mt-3 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
                <div><dt className="text-xs text-slate-500">เป็นผู้ดูแลสาขา</dt><dd className="mt-0.5 flex flex-wrap gap-1.5">{everything ? chip("ทุกสาขา", "violet") : nm(adminOf.get(u.id)).length ? nm(adminOf.get(u.id)).map((b) => chip(b, "indigo")) : <span className="text-slate-400">ไม่มี</span>}</dd></div>
                <div><dt className="text-xs text-slate-500">สาขาที่เข้าได้</dt><dd className="mt-0.5 flex flex-wrap gap-1.5">{everything ? chip("ทุกสาขา", "violet") : nm(memberOf.get(u.id)).length ? nm(memberOf.get(u.id)).map((b) => chip(b)) : <span className="text-slate-400">ไม่มี</span>}</dd></div>
                <div><dt className="text-xs text-slate-500">บทบาทในระบบ</dt><dd className="mt-0.5 flex flex-wrap gap-1.5">{(rolesOf.get(u.id) ?? []).length ? rolesOf.get(u.id)!.map((r) => chip(r, "sky")) : <span className="text-slate-400">ไม่มี</span>}</dd></div>
                <div><dt className="text-xs text-slate-500">โมดูลที่เข้าได้</dt><dd className="mt-0.5 flex flex-wrap gap-1.5">{everything ? chip("ทุกโมดูล", "violet") : mods.length ? mods.map((m) => chip(m, "emerald")) : <span className="text-slate-400">ไม่มี</span>}</dd></div>
                <div className="sm:col-span-2"><dt className="text-xs text-slate-500">ข้อมูลอ่อนไหว</dt><dd className="mt-0.5 flex flex-wrap gap-1.5">
                  {chip(everything || u.can_view_payroll === 1 ? "ดูเงินเดือนได้" : "ดูเงินเดือนไม่ได้", everything || u.can_view_payroll === 1 ? "rose" : "slate")}
                  {u.clinical_role === "doctor" && chip("แพทย์ (ข้อมูลคลินิก)", "rose")}
                  {u.is_hr_analytics === 1 && chip("ภาพรวม HR", "rose")}
                </dd></div>
              </dl>
            </div>
          );
        })}
        {rows.length === 0 && <div className="card py-8 text-center text-sm text-slate-500">ไม่พบพนักงาน</div>}
      </div>
    </div>
  );
}
