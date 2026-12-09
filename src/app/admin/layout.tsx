import { canManageSvcLinks } from "@/lib/svc-links";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionUser, userCanViewPayroll, canModule, isAdminCapable, isAdminUnlocked } from "@/lib/auth";
import { getDb, getSystemSettings } from "@/lib/db";
import { canImportCheckup } from "@/lib/annual-checkup-import";
import { getLang } from "@/lib/lang-server";
import { t } from "@/lib/i18n";
import { autoExpireStaleBookings } from "@/lib/stale-bookings";
import { pendingExcusalCount } from "@/lib/late-excusals";
import { pendingBreakSkipCount } from "@/lib/break-skip";
import LogoutButton from "./LogoutButton";
import HeaderBrand from "../HeaderBrand";
import LangToggle from "../LangToggle";
import Footer from "../Footer";
import { type SidebarSection } from "../components/Sidebar";
import { ADMIN_MODULES } from "@/lib/admin-modules";
import ModuleTabs, { type ModuleTab } from "../components/ModuleTabs";
import ModuleSubnav from "../components/ModuleSubnav";
import { ActionBarProvider } from "../components/ActionBar";
import AdminModeToggle from "../components/AdminModeToggle";
import TodaysBranchPill from "../TodaysBranchPill";
import HookFab from "../components/HookFab";
import RefreshButton from "../components/RefreshButton";
import SidebarShell from "./SidebarShell";
import ImpersonationBanner from "../components/ImpersonationBanner";
import MaintenanceBanner from "../components/MaintenanceBanner";
import { currentImpersonationContext } from "@/lib/impersonation";
import { nameWithPrefix } from "@/lib/name";
import { awaitingMySignature } from "@/lib/memos";
import { countAwaiting as countFundingAwaiting } from "@/lib/funding";
import { viewerOf } from "@/lib/purchasing";
import { holdsApprovingPosition } from "@/lib/pr-authority";

export const dynamic = "force-dynamic";

// Admin layout — collapsible left sidebar + topbar + main + footer.
// Sidebar groups all module pages (PERSONA, RESERVA) so the admin can jump
// between modules without a sub-nav. /admin/persona/legacy uses fixed-position
// iframe and overlays this layout.
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const user = getSessionUser();
  if (!user) return <>{children}</>;

  // Admin mode is PIN-gated on every entry (owner 2026-09-21). The /admin/unlock
  // PIN page renders bare (no chrome) and is exempt; any admin-capable user who
  // hasn't unlocked this session is bounced there. Once unlocked, no redirect
  // fires while navigating admin, so staff↔admin moves never bounce.
  const rawPath = headers().get("x-pathname") ?? "";
  if (rawPath.split("?")[0] === "/admin/unlock") return <>{children}</>;
  if (isAdminCapable(user) && !isAdminUnlocked(user)) {
    redirect(`/admin/unlock?next=${encodeURIComponent(rawPath || "/admin")}`);
  }

  const lang = getLang();

  // Today's-branch pill in the topbar — same pattern staff has, so
  // admin can swap branches from any page (was a per-module dropdown
  // until 2026-05). The pill links to /admin/branch-picker?next=...
  // and the picker writes session.active_branch_id, then bounces back.
  const activeBranch = user.activeBranchId
    ? user.branches.find((b) => b.id === user.activeBranchId) ?? null
    : null;
  const hasBranchChoice = user.branches.length > 1;

  // Count of pending_review bookings on the active branch — surfaces as a
  // red badge next to the "การจอง" sidebar entry so admin notices new
  // customer requests without polling.
  let pendingCount = 0;
  // Count of pending shift_open unlock requests on the active branch —
  // similar badge next to the "เช็คลิสต์ก่อนเริ่มงาน" admin entry so
  // admin acts on staff edit-requests without polling.
  let unlockPendingCount = 0;
  // Open incident reports (new/reviewing/action) on the active branch — badge
  // on the IR sub-nav so the RM team sees pending work without polling.
  let irOpenCount = 0;
  // Clinic-only Doctor Fee (DF): the active branch has df_enabled — gates the
  // PERSONA → ค่าตอบแทนแพทย์ link so it shows only at the clinic.
  let dfBranch = false;
  // Pending late-arrival excusals a reviewer can act on (owner 2026-09-05).
  let excusalPendingCount = 0;
  let breakSkipPendingCount = 0;
  if (user.activeBranchId) {
    try {
      // Auto-expire stale rows first so the count reflects only bookings
      // that still need action (past-cutoff pending → cancelled, removed
      // from the count).
      autoExpireStaleBookings();
      const db = getDb();
      const row = db.prepare(
        `SELECT COUNT(*) AS n FROM bookings
         WHERE branch_id = ? AND status = 'pending_review'`
      ).get(user.activeBranchId) as { n: number } | undefined;
      pendingCount = row?.n ?? 0;
      const unlockRow = db.prepare(
        `SELECT COUNT(*) AS n FROM shift_unlock_requests r
         JOIN daily_reports dr ON dr.id = r.daily_report_id
         WHERE r.status = 'pending' AND dr.branch_id = ?`
      ).get(user.activeBranchId) as { n: number } | undefined;
      unlockPendingCount = unlockRow?.n ?? 0;
      if (canModule(user, "ir.manage")) {
        const irRow = db.prepare(
          `SELECT COUNT(*) AS n FROM ir_reports
           WHERE branch_id = ? AND status IN ('new','reviewing','action')`
        ).get(user.activeBranchId) as { n: number } | undefined;
        irOpenCount = irRow?.n ?? 0;
      }
      const dfRow = db.prepare("SELECT df_enabled FROM branches WHERE id = ?")
        .get(user.activeBranchId) as { df_enabled: number } | undefined;
      dfBranch = dfRow?.df_enabled === 1;
      if (user.role === "admin" || user.role === "super_admin") {
        const scope = user.role === "super_admin" ? null : user.adminBranchIds;
        excusalPendingCount = pendingExcusalCount(db, scope);
        breakSkipPendingCount = pendingBreakSkipCount(db, scope);
      }
    } catch {
      // schema not migrated yet (fresh deploy) → just show 0
      pendingCount = 0;
      unlockPendingCount = 0;
      irOpenCount = 0;
      breakSkipPendingCount = 0;
      dfBranch = false;
      excusalPendingCount = 0;
    }
  }

  // Sections are scoped to each module via pathPrefix — only the section
  // matching the current path is shown. The "Modules" section is always
  // visible so admin can switch back to the picker.
  const isSuperAdmin = user.role === "super_admin";
  // Memos waiting for this person's signature — badge on the "เบิกจ่าย" entry (owner 2026-11-26). Admins and executives only.
  let memoAwaiting = 0;
  const memoUser = user.role !== "staff" || viewerOf(user).isCLevel;
  let prDecider = false;
  try { prDecider = holdsApprovingPosition(user.id); } catch { /* a convenience */ }
  if (memoUser) { try { memoAwaiting = awaitingMySignature(user.id).length; } catch { /* the badge is a convenience */ } }
  let fundingAwaiting = 0;
  if (canModule(user, "accounta.manage")) { try { fundingAwaiting = countFundingAwaiting(); } catch { /* the badge is a convenience */ } }

  // Branch-gate (owner 2026-06-11): a module can't be opened until a branch
  // is selected. When none is set, every module link routes through the
  // branch picker first (?next=destination). The picker auto-skips when the
  // user has exactly one eligible branch, so single-branch users feel no
  // extra step — this only forces a pick for multi-branch users.
  const needBranch = !user.activeBranchId;
  const gate = (href: string) =>
    needBranch ? `/admin/branch-picker?next=${encodeURIComponent(href)}` : href;
  const sections: SidebarSection[] = [
    {
      label: t(lang, "sidebar.section.modules"),
      items: [
        { href: "/admin", label: t(lang, "sidebar.modulePicker") },
        // Module links come from the shared ADMIN_MODULES registry (owner
        // 2026-09-18) so this list, the top tab bar, and the landing cards
        // are always identical, in the same order. RBAC-gated per module.
        ...ADMIN_MODULES
          .filter((m) => m.perm == null || canModule(user, m.perm))
          .map((m) => ({ href: gate(m.href), label: m.label })),
        // Unified customer-chat inbox (owner 2026-09-26) — reachable by every
        // admin who oversees ≥1 branch; the page itself scopes to their
        // branches. Not a full module card; น้องฮูก is the primary entry point.
        { href: "/admin/inbox", label: "กล่องข้อความลูกค้า" },
        // System-wide entries — only super_admin can manage these,
        // so hide them from regular admins to keep the sidebar clean.
        // The pages still enforce requireSuperAdmin() server-side as
        // a belt-and-braces second check.
        ...(isSuperAdmin ? [
          { href: "/admin/roles", label: "บทบาทและสิทธิ์" },
          { href: "/admin/system-settings", label: t(lang, "admin.systemSettings.title") },
          { href: "/admin/companies", label: t(lang, "admin.companies.title") },
          // Notification quota is system-wide (every module shares the
          // LINE push allowance) → surfaced here in the global section
          // rather than buried under PERSONA (owner 2026-06-03).
          { href: "/admin/persona/messaging/quota", label: t(lang, "admin.persona.nav.messagingQuota") }
        ] : []),
        { href: "/help", label: t(lang, "owl.help.menu") }
      ]
    },
    {
      label: "PERSONA",
      pathPrefix: "/admin/persona",
      items: [
        { href: "/admin/persona", label: t(lang, "admin.persona.nav.dashboard") },
        { href: "/admin/persona/employees", label: t(lang, "admin.persona.nav.employees") },
        { href: "/admin/persona/approval-chain", label: "สายบังคับบัญชา" },
        { href: "/admin/persona/orgchart", label: "ผังองค์กร" },
        { href: "/admin/persona/roster", label: t(lang, "admin.persona.nav.roster") },
        { href: "/admin/persona/timesheets", label: t(lang, "admin.persona.nav.timesheets") },
        { href: "/admin/persona/timesheets/monthly", label: t(lang, "admin.persona.nav.monthlyTimesheets") },
        // PDPA: payroll entry only shown when this admin has been
        // granted access. The pages themselves still enforce
        // requirePayrollAccess server-side as a belt-and-braces check.
        ...(userCanViewPayroll(user)
          ? [
              { href: "/admin/persona/payroll", label: t(lang, "admin.persona.nav.payroll") },
              { href: "/admin/persona/payroll/company", label: t(lang, "admin.persona.nav.payrollCompany") },
              { href: "/admin/persona/special-payments", label: "รอบจ่ายกรณีพิเศษ" },
              { href: "/admin/persona/wht-certs", label: "หนังสือรับรองภาษี 50 ทวิ" },
              // ค่าตอบแทนแพทย์ (Doctor Fee) — clinic branch only (owner 2026-08).
              ...(dfBranch ? [{ href: "/admin/persona/doctor-fee", label: "ค่าตอบแทนแพทย์ (DF)" }] : [])
            ]
          : []),
        { href: "/admin/persona/service-charge", label: t(lang, "admin.persona.nav.svc") },
        { href: "/admin/persona/service-charge/check", label: "ตรวจตกหล่น Service Charge" },
        ...(user.activeBranchId && canManageSvcLinks({ id: user.id, role: user.role, adminBranchIds: user.adminBranchIds }, user.activeBranchId) ? [{ href: "/admin/persona/svc-links", label: "กำหนดผู้ร่วมรับเซอร์วิสชาร์จข้ามบริษัท" }] : []),
        { href: "/admin/persona/referrals", label: "ค่าแนะนำพนักงาน" },
        ...(canModule(user, "quality.manage") ? [{ href: "/admin/persona/quality", label: "เอกสารคุณภาพ (WI/WP)" }] : []),
        { href: "/admin/persona/mealpass", label: "MEALPASS Portal" },
        { href: "/admin/persona/ot-approvals", label: "อนุมัติการทำงานล่วงเวลา" },
        { href: "/admin/persona/shift-requests", label: "คำขอเปลี่ยนเวลางาน" },
        { href: "/admin/persona/manager-reports", label: "รายงานผู้จัดการ" },
        { href: "/admin/persona/service-eval", label: "ประเมินการบริการหน้าร้าน" },
        { href: "/admin/persona/exec-meetings", label: "ประชุมผู้บริหาร" },
        { href: "/admin/persona/special-duty", label: "ตำแหน่งงานค่าตอบแทนพิเศษ" },
        { href: "/admin/persona/policy-notices", label: "ประกาศนโยบาย" },
        { href: "/admin/persona/leave", label: t(lang, "admin.persona.nav.leave") },
        { href: "/admin/persona/resignation", label: t(lang, "admin.persona.nav.resignation") },
        { href: "/admin/persona/holidays", label: t(lang, "admin.persona.nav.holidays") },
        { href: "/admin/persona/discipline", label: t(lang, "admin.persona.nav.discipline") }
      ]
    },
    // INSIGNA — contextual section (owner 2026-09-24). Makes รีวิวลูกค้า +
    // QR reachable straight from the module submenu instead of only via a
    // card on the INSIGNA landing.
    ...(canModule(user, "insigna.view") ? [{
      label: "INSIGNA",
      pathPrefix: "/admin/insigna",
      items: [
        { href: "/admin/insigna", label: "ภาพรวม INSIGNA" },
        { href: "/admin/insigna/reviews", label: "รีวิวลูกค้า" },
        { href: "/admin/insigna/reviews/qr", label: "QR รีวิว (ติดโต๊ะ)" },
        { href: "/admin/insigna/members", label: "สมาชิก · การมาใช้บริการ" },
        { href: "/admin/insigna/members/qr", label: "QR สมัครสมาชิก" }
      ]
    }] : []),
    // ANALYTICA — contextual section (owner 2026-09-21). Shown inside
    // /admin/reporta. The company roll-up + LINE-group settings live here.
    ...(canModule(user, "reporta.manage") ? [{
      label: "ANALYTICA",
      pathPrefix: "/admin/reporta",
      items: [
        { href: "/admin/reporta", label: "วิเคราะห์รายสาขา" },
        { href: "/admin/reporta/company", label: "ภาพรวมบริษัท (รวมสาขา)" },
        { href: "/admin/reporta/compare", label: "เทียบสองสาขา (ถอดบทเรียน)" },
        { href: "/admin/reporta/purchase", label: "ซื้อเทียบยอดขาย" },
        { href: "/admin/reporta/reconcile", label: "ตรวจยอดขายสองระบบ" },
        { href: "/admin/reporta/joint", label: "ยอดขายเทียบต้นทุน" },
        ...(user.role === "super_admin" ? [{ href: "/admin/reporta/goal", label: "เป้าหมายองค์กร 2027" }] : []),
        // The clinic HIS import moved inline into วิเคราะห์รายสาขา (APSX box shown
        // on a clinic branch), so the standalone nav link is gone (owner 2026-09-26).
        { href: "/admin/reporta/settings", label: "ตั้งค่ากลุ่ม LINE" }
      ]
    }] : []),
    // เบิกจ่าย — Memo → ลงลายมือชื่อ → PR → PO. Open to admins and executives (a signer may have no ACCOUNTA access).
    ...(memoUser || prDecider ? [{
      label: "เบิกจ่าย",
      pathPrefix: ["/admin/memos", "/admin/purchase-flow", "/admin/accounta/purchasing", "/admin/accounta/funding"],
      items: [
        // in the order the work happens (owner 2026-12-08): memo → PR / PO → goods into stock → follow it all
        ...(memoUser ? [{ href: "/admin/memos", label: "บันทึกข้อความ · ลงนาม", badge: memoAwaiting > 0 ? memoAwaiting : undefined, step: 1 }] : []),
        ...(canModule(user, "accounta.manage") || viewerOf(user).isCLevel ? [{ href: "/admin/accounta/purchasing", label: "ใบขอซื้อ (PR) · ใบสั่งซื้อ (PO)", step: memoUser ? 2 : undefined }] : prDecider ? [{ href: "/admin/accounta/purchasing", label: "ใบขอซื้อ (PR) ที่รอท่านอนุมัติ" }] : []),
        ...(memoUser ? [{ href: "/staff/inventa", label: "คลังสินค้า (INVENTA)", step: 3 }] : []),
        ...(memoUser ? [{ href: "/admin/purchase-flow", label: "ติดตามการจัดซื้อ (Flow)", step: 4 }] : [])
      ]
    }] : []),
    // ACCOUNTA — contextual section (owner 2026-06-25). Shown when inside
    // /admin/accounta. The เอกสารรอลงบัญชี inbox + สิทธิ์ matrix live here.
    ...(canModule(user, "accounta.manage") ? [{
      label: "ACCOUNTA",
      pathPrefix: "/admin/accounta",
      items: [
        { href: "/admin/accounta", label: "ภาพรวม ACCOUNTA" },
        { href: "/admin/accounta/company", label: "ภาพรวมบริษัท (รวมสาขา)" },
        { href: "/admin/accounta/daybook", label: "บัญชีรายรับรายจ่าย" },
        { href: "/admin/accounta/rule-months", label: "กฎ 100% รายเดือน (1–12)" },
        { href: "/admin/accounta/budget-plan", label: "แผนงบประมาณตามกฎ 100%" },
        ...(canModule(user, "reporta.manage") ? [{ href: "/admin/reporta/reconcile", label: "ตรวจยอดขายสองระบบ" }, { href: "/admin/reporta/joint", label: "ยอดขายเทียบต้นทุน" }] : []),
        { href: "/admin/accounta/inbox", label: "เอกสารรอลงบัญชี" },
        { href: "/admin/accounta/expenses", label: "รายจ่าย" },
        { href: "/admin/accounta/recurring", label: "รายจ่ายประจำ (อัตโนมัติ)" },
        { href: "/admin/accounta/income", label: "รายรับ" },
        { href: "/admin/accounta/receivables", label: "ลูกหนี้ค้างชำระ" },
        { href: "/admin/accounta/vendors", label: "ผู้จำหน่าย / คู่ค้า" },
        { href: "/admin/accounta/vendors/register", label: "ลงทะเบียนคู่ค้า" },
        { href: "/admin/accounta/purchasing", label: "งบประมาณ · ใบขอซื้อ (PR) · ใบสั่งซื้อ (PO)" },
        { href: "/admin/accounta/funding", label: "เงินโอนระหว่างบัญชี (ขอเบิกเงิน)", badge: fundingAwaiting > 0 ? fundingAwaiting : undefined },
        { href: "/admin/accounta/cash-accounts", label: "ช่องทางการเงิน / บัญชี" },
        { href: "/admin/accounta/reconcile", label: "กระทบยอดบัญชีธนาคาร" },
        { href: "/admin/accounta/credit-cards", label: "บัตรเครดิตกรรมการ" },
        ...(isSuperAdmin ? [{ href: "/admin/accounta/access", label: "สิทธิ์เข้าถึงตามสาขา" }] : [])
      ]
    }] : []),
    // DELIVERA — contextual section (owner 2026-07). Grows with the module
    // (riders, menu, zones, settings) as later commits land.
    ...(canModule(user, "delivera.manage") ? [{
      label: "DELIVERA",
      pathPrefix: "/admin/delivera",
      items: [
        { href: "/admin/delivera/kitchen", label: "กระดานครัว" },
        { href: "/admin/delivera/settings", label: "ตั้งค่า / เมนู" },
        { href: "/admin/delivera/qr", label: "QR สั่งหน้าร้าน" },
        // Global LINE creds — admin-only (the page enforces requireAdmin too).
        ...((user.role === "admin" || user.role === "super_admin") ? [{ href: "/admin/delivera/connection", label: "เชื่อมต่อ LINE" }] : []),
        { href: "/admin/delivera/report", label: "ยอดขายเดลิเวอรี่" }
      ]
    }] : []),
    // IR — incident report / risk management (owner 2026-08). Contextual
    // section shown inside /admin/ir. The open-reports badge sits on the list.
    ...(canModule(user, "ir.manage") ? [{
      label: "IR / ความเสี่ยง",
      pathPrefix: "/admin/ir",
      items: [
        { href: "/admin/ir", label: "แดชบอร์ด / เทรนด์" },
        {
          href: "/admin/ir/reports",
          label: "รายการเหตุการณ์",
          badge: irOpenCount > 0 ? irOpenCount : undefined
        },
        { href: "/admin/ir/reports?new=1", label: "+ แจ้งเหตุการณ์" },
        { href: "/admin/ir/guide", label: "คู่มือการเขียนรายงาน" }
      ]
    }] : []),
    // สุขภาพพนักงาน — รวม "ผลตรวจสุขภาพ" (ย้ายมาจาก PERSONA) + โครงการ Mounjaro.
    // Mounjaro (คลินิก) เห็นเฉพาะแพทย์ · ภาพรวม (HR) เห็นเฉพาะผู้มีสิทธิ์ aggregate.
    {
      label: "สุขภาพพนักงาน",
      items: [
        { href: "/admin/persona/health", label: t(lang, "admin.persona.nav.health") },
        // annual check-up: set up the round, import, queue, stations, permissions, settings (all health menus live in this one group)
        ...(canImportCheckup(user) ? [{ href: "/admin/persona/annual-checkup", label: "ตรวจสุขภาพประจำปี (จัดรอบ / นำเข้า / ตั้งค่า)" }] : []),
        ...(user.clinical_role === "doctor" || isSuperAdmin ? [{ href: "/admin/persona/food-certs", label: "ใบรับรองแพทย์ผู้สัมผัสอาหาร (สณ.๑๑)" }] : []),
        ...(user.clinical_role === "doctor"
          ? [{ href: "/admin/mounjaro", label: "โครงการควบคุมน้ำหนัก (แพทย์)" }] : []),
        ...(user.is_hr_analytics === 1
          ? [{ href: "/admin/mounjaro-hr", label: "ภาพรวมสุขภาพพนักงาน (HR)" }] : []),
        ...(user.role === "super_admin" || user.role === "admin" || user.is_hr_analytics === 1
          ? [{ href: "/admin/annual-checkup-status", label: "ความคืบหน้าตรวจสุขภาพประจำปี" }] : []),
        // System-level health config — super_admin only (the pages also
        // enforce requireSuperAdmin server-side). Moved here from the
        // global section so all health settings live under one menu.
        ...(isSuperAdmin ? [
          { href: "/admin/mounjaro-consent", label: "PDPA ข้อมูลสุขภาพ" },
          { href: "/admin/health/facilities", label: "สถานพยาบาลที่ปรึกษาสุขภาพ" }
        ] : [])
      ]
    },
    // Pre-shift items — admin configures the checklist for each
    // report type. Same /admin/persona/checklist editor handles all
    // four; the page reads `?type=` to know which list to show/edit.
    {
      label: t(lang, "admin.persona.nav.section.preShift"),
      pathPrefix: "/admin/persona",
      items: [
        {
          href: "/admin/persona/checklist?type=shift_open",
          label: t(lang, "admin.persona.nav.preShiftChecklist")
        },
        {
          href: "/admin/persona/checklist?type=readiness_1130",
          label: t(lang, "admin.persona.nav.readiness1130")
        },
        {
          href: "/admin/persona/checklist?type=readiness_1600",
          label: t(lang, "admin.persona.nav.readiness1600")
        }
      ]
    },
    // Post-shift items.
    {
      label: t(lang, "admin.persona.nav.section.postShift"),
      pathPrefix: "/admin/persona",
      items: [
        {
          href: "/admin/persona/checklist?type=shift_close",
          label: t(lang, "admin.persona.nav.postShiftChecklist")
        }
      ]
    },
    // Edit-request inbox — admin reviews staff requests to redo a
    // submitted checklist. Badge mirrors what shift-reports page
    // queries so the count is accurate without polling.
    {
      label: t(lang, "admin.persona.nav.section.requests"),
      pathPrefix: "/admin/persona",
      items: [
        {
          href: "/admin/persona/shift-reports",
          label: t(lang, "admin.persona.nav.shiftReports"),
          badge: unlockPendingCount > 0 ? unlockPendingCount : undefined
        },
        {
          href: "/admin/persona/time-certifications",
          label: t(lang, "admin.persona.nav.timeCert")
        },
        {
          href: "/admin/persona/late-excusals",
          label: "อนุโลมการมาสาย",
          badge: excusalPendingCount > 0 ? excusalPendingCount : undefined
        },
        {
          href: "/admin/persona/break-skip",
          label: "อนุมัติทำงานช่วงพัก",
          badge: breakSkipPendingCount > 0 ? breakSkipPendingCount : undefined
        }
      ]
    },
    // Tail items kept under "PERSONA" header again so they sit at
    // the bottom of the persona section.
    {
      label: "",  // empty label = no header
      pathPrefix: "/admin/persona",
      items: [
        { href: "/admin/persona/reports", label: t(lang, "admin.persona.nav.reports") },
        { href: "/admin/persona/messaging", label: t(lang, "admin.persona.nav.messaging") },
        // Notification quota moved to the global section (top of sidebar)
        // — it's shared across all modules (owner 2026-06-03).
        { href: "/admin/persona/notifications", label: "ปรับแต่งการ์ดแจ้งเตือน" },
        { href: "/admin/persona/test-notifications", label: "ทดสอบการแจ้งเตือน" },
        { href: "/admin/persona/settings", label: t(lang, "admin.persona.nav.settings") }
        // Legacy iframe link removed 2026-05-13 — all features are
        // now native PERSONA pages. /admin/persona/legacy still
        // resolves by URL for ~2 weeks during transition, can be
        // deleted afterwards.
      ]
    },
    {
      label: "RECRUITA",
      pathPrefix: "/admin/recruita",
      items: [
        { href: "/admin/recruita", label: t(lang, "admin.recruita.nav.landing") },
        { href: "/admin/recruita/positions", label: t(lang, "admin.recruita.nav.positions") },
        { href: "/admin/recruita/pipeline", label: t(lang, "admin.recruita.nav.pipeline") },
        { href: "/admin/recruita/applications", label: t(lang, "admin.recruita.nav.applications") },
        { href: "/admin/recruita/interview-slots", label: t(lang, "admin.recruita.nav.interviewSlots") },
        { href: "/admin/recruita/dashboard", label: t(lang, "admin.recruita.nav.dashboard") },
        { href: "/admin/recruita/form-template", label: t(lang, "admin.recruita.nav.formTemplate") }
        // "ตั้งค่า LINE OA" moved to /admin/system-settings (global,
        // superadmin only — RECRUITA OA is shared across all branches
        // so it belongs in the global section, not the module nav).
      ]
    },
    {
      label: "RESERVA",
      pathPrefix: "/admin/reserva",
      items: [
        { href: "/admin/reserva", label: t(lang, "admin.nav.overview") },
        {
          href: "/admin/reserva/pending",
          label: t(lang, "admin.nav.pendingReview"),
          badge: pendingCount > 0 ? pendingCount : undefined
        },
        { href: "/admin/reserva/bookings", label: t(lang, "admin.nav.bookings") },
        { href: "/admin/reserva/timetable", label: t(lang, "admin.reserva.nav.timetable") },
        { href: "/admin/reserva/scan", label: t(lang, "admin.reserva.nav.scan") },
        { href: "/admin/reserva/zones", label: t(lang, "admin.reserva.nav.zones") },
        // ผังโต๊ะ (spatial floor-plan) stays hidden — superseded by the
        // timetable + per-table management. Page kept for reversibility.
        { href: "/admin/reserva/staff", label: t(lang, "admin.nav.users") },
        { href: "/admin/reserva/messaging", label: t(lang, "admin.reserva.nav.messaging") },
        { href: "/admin/reserva/settings", label: t(lang, "admin.nav.settings") },
        { href: "/admin/reserva/export", label: t(lang, "admin.nav.export") }
      ]
    }
  ];

  // Redesign 2026-08: the module switcher moved out of the (removed) dark
  // left sidebar and into a top tab bar. moduleTabs mirrors the RBAC of the
  // old "Modules" sidebar section (same canModule gates, same branch gate),
  // but carries a clean `base` path for active detection + an icon key,
  // separate from `href` (which may be a branch-picker gate URL). The
  // remaining pathPrefix-scoped sections become the contextual sub-nav.
  const moduleTabs: ModuleTab[] = [
    { key: "home", label: t(lang, "sidebar.modulePicker"), href: "/admin", base: "/admin", exact: true },
    // Module tabs derive from the shared ADMIN_MODULES registry so this bar and
    // the landing cards stay identical (owner 2026-09-18).
    ...ADMIN_MODULES
      .filter((m) => m.perm == null || canModule(user, m.perm))
      .map((m) => ({ key: m.key, label: m.label, href: gate(m.href), base: m.base })),
    ...(isSuperAdmin ? [
      { key: "roles", label: "บทบาทและสิทธิ์", href: "/admin/roles", base: "/admin/roles" },
      { key: "settings", label: t(lang, "admin.systemSettings.title"), href: "/admin/system-settings", base: "/admin/system-settings" },
      { key: "companies", label: t(lang, "admin.companies.title"), href: "/admin/companies", base: "/admin/companies" },
      { key: "quota", label: t(lang, "admin.persona.nav.messagingQuota"), href: "/admin/persona/messaging/quota", base: "/admin/persona/messaging/quota", exact: true }
    ] : []),
    { key: "help", label: t(lang, "owl.help.menu"), href: "/help", base: "/help", exact: true }
  ];
  // Contextual sub-nav = every section except the first (the module
  // switcher, now the tab bar). Always-visible sections (no pathPrefix,
  // e.g. employee health) keep showing on every page exactly as before —
  // nothing is hidden by the restructure.
  const subSections = sections.slice(1);

  // Impersonation banner — only renders when super_admin/admin has
  // started a "log in as" session for debugging. Sticky orange
  // banner at the top reminds them they're viewing another user's
  // view + provides a one-click way back to their own session.
  const impCtx = currentImpersonationContext();

  // Maintenance banner — renders ONLY when both fields are set:
  //   • maintenance_active = 1 (toggle ON)
  //   • maintenance_message non-empty (template text exists)
  // Same logic mirrored in staff layout — see there for full notes.
  let maintenanceMsg: string | null = null;
  try {
    const ss = getSystemSettings();
    if (ss.maintenance_active === 1 && ss.maintenance_message?.trim()) {
      maintenanceMsg = ss.maintenance_message.trim();
    }
  } catch {
    maintenanceMsg = null;
  }

  // Privileged users (super_admin, branch-admins, RBAC-granted staff) get
  // the STAFF/ADMIN view switch. Plain staff never see it.
  const canSwitchView = isAdminCapable(user);

  return (
    <div className="min-h-screen flex flex-col bg-[color:var(--page-bg)]">
      {/* Maintenance banner above impersonation banner — see staff
          layout for the same ordering rationale. */}
      {maintenanceMsg && <MaintenanceBanner message={maintenanceMsg} />}
      {impCtx && (
        <ImpersonationBanner
          impersonatorName={impCtx.impersonatorName}
          targetName={impCtx.targetName}
        />
      )}

      {/* Topbar — dark espresso brand bar. Now carries every control that
          used to live in the (removed) sidebar: brand, active-branch pill,
          user chip, STAFF/ADMIN switch, refresh, language, logout. The row
          wraps on narrow viewports so nothing is unreachable on mobile. */}
      <header className="bg-coffee-gradient text-white shadow-md">
        <div className="w-full max-w-screen-2xl mx-auto px-4 py-3 flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="order-1 flex-shrink-0 min-w-0">
            <HeaderBrand role="admin" />
          </div>

          {/* Branch + view-switch — its own row on mobile (equal widths for a
              balanced look), inline on md+ */}
          <div className="order-3 md:order-2 basis-full md:basis-auto flex items-center gap-2 min-w-0">
            {activeBranch && (
              <TodaysBranchPill
                branchName={activeBranch.name}
                hasChoice={hasBranchChoice}
                pickerPath="/admin/branch-picker"
                className="flex-1 md:flex-none"
              />
            )}
            {canSwitchView && (
              <AdminModeToggle view="admin" className="flex-1 md:flex-none" />
            )}
          </div>

          {/* Primary controls — equal 40×40 buttons, pinned right */}
          <div className="order-2 md:order-3 ml-auto flex items-center gap-2 flex-shrink-0">
            <span className="hidden md:block text-xs text-white/60 truncate max-w-[180px]">
              {nameWithPrefix(user.title_prefix, user.display_name)} · {t(lang, "role.adminShort")}
            </span>
            <RefreshButton variant="dark" />
            <LangToggle variant="dark" compact />
            <LogoutButton />
          </div>
        </div>
      </header>

      {/* App body — top module tabs + contextual sub-nav (left rail on
          desktop, horizontal chips on mobile) + page content. max-w-screen-2xl
          so data-heavy tables don't wrap Thai names on common widths. */}
      <div className="w-full max-w-screen-2xl mx-auto px-4 pt-4 flex-1 flex flex-col min-w-0">
        {/* Branch switching lives in the header pill (TodaysBranchPill) — the
            duplicate BranchTabs pill-row was removed (owner 2026-09-26: "ถ้ามีปุ่ม
            เปลี่ยนสาขาข้างบนแล้ว ไม่ควรมีท้อปบาร์เรื่องสาขาอีก"). */}
        <div className="space-y-2">
          <ModuleTabs tabs={moduleTabs} />
        </div>
        {/* Sub-nav chips read as part of the nav — snug under the tabs, with a
            clear gap before the page title so they never crowd it on mobile. */}
        <div className="md:hidden mt-2">
          <ModuleSubnav sections={subSections} mode="chips" />
        </div>
        {/* Collapsible desktop rail (owner 2026-09-01) — the toggle lives inside
            the shell; overflow-x-clip guards the page from mobile spill. */}
        <SidebarShell
          sidebar={<ModuleSubnav sections={subSections} mode="list" />}
          hideLabel={t(lang, "admin.sidebar.hide")}
          showLabel={t(lang, "admin.sidebar.show")}
        >
          <ActionBarProvider maxWidth="max-w-screen-2xl">{children}</ActionBarProvider>
        </SidebarShell>
      </div>

      <div className="hidden md:block mt-auto">
        <Footer />
      </div>
      <HookFab
        audience="admin"
        aiEnabled={!!getSystemSettings().owl_ai_enabled && !!process.env.ANTHROPIC_API_KEY}
        helpEnabled={!!getSystemSettings().owl_help_enabled && !!process.env.ANTHROPIC_API_KEY}
      />
    </div>
  );
}
