import { canFileOtBatch } from "@/lib/ot-batch";
import { getMyQueue, getMyRounds, isRecorderEligible } from "@/lib/annual-checkup-db";
import { getSessionUser, canModule, isAdminUnlocked, isAdminCapable } from "@/lib/auth";
import { ADMIN_MODULES } from "@/lib/admin-modules";
import { getDb, getSystemSettings } from "@/lib/db";
import { isApprover, viewerOf } from "@/lib/purchasing";
import { holdsApprovingPosition } from "@/lib/pr-authority";
import { purchaseBadges, moduleBadges } from "@/lib/menu-badges";
import { awaitingMySignature } from "@/lib/memos";
import { getLang } from "@/lib/lang-server";
import { t } from "@/lib/i18n";
import LogoutButton from "../admin/LogoutButton";
import HeaderBrand from "../HeaderBrand";
import LangToggle from "../LangToggle";
import Footer from "../Footer";
import AdminModeToggle from "../components/AdminModeToggle";
import { type SidebarSection } from "../components/Sidebar";
import ModuleTabs, { type ModuleTab } from "../components/ModuleTabs";
import ModuleSubnav from "../components/ModuleSubnav";
import { ActionBarProvider } from "../components/ActionBar";
import TodaysBranchPill from "../TodaysBranchPill";
import HookFab from "../components/HookFab";
import RefreshButton from "../components/RefreshButton";
import ImpersonationBanner from "../components/ImpersonationBanner";
import MaintenanceBanner from "../components/MaintenanceBanner";
import ReleaseNotesPopup from "../components/ReleaseNotesPopup";
import ModuleVisitTracker from "../components/ModuleVisitTracker";
import { currentImpersonationContext } from "@/lib/impersonation";
import { nameWithPrefix } from "@/lib/name";
import { pendingAckCount } from "@/lib/policy-notices";
import { pendingCount as pendingSurveys } from "@/lib/surveys";
import Link from "next/link";
import Mascot from "../components/Mascot";
import { getMyEnrollment, type MjActor } from "@/lib/mounjaro-db";

export const dynamic = "force-dynamic";

export default function StaffLayout({ children }: { children: React.ReactNode }) {
  const user = getSessionUser();
  if (!user) return <>{children}</>;
  const lang = getLang();

  // "Today's branch" — read from session activeBranchId, look up name.
  // Pill renders in the topbar so staff always sees which branch their
  // forms will write to. Click "เปลี่ยน" to swap branches mid-day.
  const activeBranch = user.activeBranchId
    ? user.branches.find((b) => b.id === user.activeBranchId) ?? null
    : null;
  const hasBranchChoice = user.branches.length > 1;

  // Badge: # of this user's edit requests with status='pending' or
  // recently rejected (so staff sees a count indicator on their
  // "คำขอแก้ไขรายการ" entry — mirror of admin's pending badge).
  // Wrapped in try/catch in case schema isn't migrated yet on a
  // first-deploy boot.
  let myPendingEditCount = 0;
  try {
    const row = getDb().prepare(
      `SELECT COUNT(*) AS n FROM shift_unlock_requests
       WHERE requested_by = ? AND status = 'pending'`
    ).get(user.id) as { n: number } | undefined;
    myPendingEditCount = row?.n ?? 0;
  } catch {
    myPendingEditCount = 0;
  }

  // Mounjaro Wellness — the health menu appears ONLY for staff who have an
  // enrollment record (privacy: non-enrolled employees never see it; an
  // erased enrollment returns null → hidden). Wrapped in try/catch in case
  // the table isn't migrated yet on a first-deploy boot.
  let mjEnrolled = false;
  try { mjEnrolled = !!getMyEnrollment(user as MjActor); } catch { mjEnrolled = false; }

  // Annual check-up (clinic): the entry shows only for clinic staff who can record results right now (checked live, like the pages).
  let clinicalCheckup = false;
  try { clinicalCheckup = isRecorderEligible(user.id); } catch { clinicalCheckup = false; }
  // Annual check-up (employee): the entry shows only once something has been released to this person.
  let myQueue = false;
  try { myQueue = getMyQueue(user).length > 0; } catch { myQueue = false; }
  // …and the queue entry itself shows for everyone while a round is open, so nobody has to hunt for it (the page explains if they are not on the list).
  let openCheckupRound = false;
  try { openCheckupRound = !!getDb().prepare("SELECT 1 FROM annual_checkup_rounds WHERE status = 'open' LIMIT 1").get(); } catch { openCheckupRound = false; }
  let myCheckup = false;
  try { myCheckup = getMyRounds(user).length > 0; } catch { myCheckup = false; }

  const isAdminUser = isAdminCapable(user);
  // Purchasing lives next to the stock it feeds (owner 2026-11-26): memo → PR → PO are reachable from INVENTA by the people who can open them.
  let purchaseMemo = false, purchasePrPo = false, prDecider = false, memoAwaiting = 0;
  try { const v = viewerOf(user); purchaseMemo = user.role !== "staff" || v.isCLevel; purchasePrPo = canModule(user, "accounta.manage") || isApprover(v); prDecider = holdsApprovingPosition(user.id); if (purchaseMemo) memoAwaiting = awaitingMySignature(user.id).length; } catch { /* the entries are a convenience */ }
  const pb = (purchasePrPo || prDecider) ? purchaseBadges(user.id, purchasePrPo) : { pr: 0, po: 0, receipt: 0 };
  // Admin mode is driven ONLY by the httpOnly PIN-unlock (owner 2026-09-22:
  // "เข้าระบบแล้วต้องเป็นสิทธิ์พนักงานเท่านั้น"). Everyone is a staff view until they
  // tap "มุมมองผู้ดูแลระบบ" and enter their PIN; the unlock is an httpOnly SESSION
  // cookie (dies when the app closes) also cleared on login/logout/switch, so
  // every fresh app open comes back as staff. A stale view cookie can no longer
  // force admin mode. When unlocked, top-level module links point at /admin so the
  // admin can jump across console pages; INVENTA stays under /staff (its home).
  const adminView = isAdminUser && isAdminUnlocked(user);
  const pendingPolicy = pendingAckCount(user.id);
  const pendingSurvey = pendingSurveys(user.id);
  const modBase = adminView ? "/admin" : "/staff";

  // Branch-gate (owner 2026-06-11): block opening a module until a branch is
  // selected — when none is set, module links route through the branch picker
  // (?next=destination). The picker auto-skips for single-branch users.
  const needBranch = !user.activeBranchId;
  const gate = (href: string) =>
    needBranch ? `${modBase}/branch-picker?next=${encodeURIComponent(href)}` : href;
  // Sections scoped to each module via pathPrefix.
  const sections: SidebarSection[] = [
    {
      label: t(lang, "sidebar.section.modules"),
      items: [
        { href: adminView ? "/admin" : "/staff", label: t(lang, "sidebar.modulePicker") },
        { href: gate(`${modBase}/persona`), label: "PERSONA" },
        { href: gate(`${modBase}/reserva`), label: "RESERVA" },
        { href: gate("/staff/inventa"), label: "INVENTA" }
      ]
    },
    {
      label: "INVENTA",
      pathPrefix: "/staff/inventa",
      // Ordered to match the real workflow: คลังสินค้า / สร้างคิวอาร์โค้ด
      // → เช็คสต๊อกรายสัปดาห์ (the purchase flow has its own group below).
      items: [
        { href: "/staff/inventa", label: t(lang, "inv.nav.stock") },
        { href: "/staff/inventa/labels", label: t(lang, "inv.nav.qr") },
        { href: "/staff/inventa/count", label: t(lang, "inv.nav.count") },
        { href: "/staff/inventa/waste", label: t(lang, "inv.nav.waste") },
        ...(isAdminUser ? [{ href: "/staff/inventa/forecast", label: t(lang, "inv.nav.forecast") }] : []),
        // Vendors moved here from ACCOUNTA (owner 2026-12-17); the pages still require accounta.manage.
        ...(canModule(user, "accounta.manage") ? [{ href: "/staff/inventa/vendors", label: "ผู้จำหน่าย / คู่ค้า" }, { href: "/staff/inventa/vendors/register", label: "ลงทะเบียนคู่ค้า" }] : []),
        // Waste report + settings are admin/super_admin only (each page also
        // enforces access server-side).
        ...(isAdminUser ? [{ href: "/staff/inventa/waste/report", label: t(lang, "inv.nav.wasteReport") }] : []),
        ...(user.role === "super_admin"
          ? [{ href: "/staff/inventa/settings", label: t(lang, "inv.nav.settings") }]
          : [])
      ]
    },
    // Every employee reaches the purchase request page (keying follows the supervisor-acknowledgement rule there) and sees the POs of their own PRs (owner 2027-01-02).
    ...(!(purchaseMemo || prDecider || user.role === "super_admin" || purchasePrPo) ? [{
      label: "จัดซื้อ · เบิกจ่าย",
      pathPrefix: "/staff/inventa",
      items: [
        { href: "/staff/purchasing", label: "สั่งซื้อวัตถุดิบ (ใบขอซื้อ)" },
        { href: "/staff/purchasing/orders", label: "ใบสั่งซื้อ (PO) ของฉัน" }
      ]
    }] : []),
    ...(purchaseMemo || prDecider || user.role === "super_admin" ? [{
      label: "จัดซื้อ · เบิกจ่าย",
      pathPrefix: "/staff/inventa",
      items: [
        // in the order the work happens (owner 2026-12-08): memo → PR / PO → follow it all. Everything of the purchase flow lives here (owner 2026-12-10).
        ...(purchaseMemo ? [{ href: "/staff/inventa/purchasing/memos", label: "บันทึกข้อความ · ลงนาม", badge: memoAwaiting > 0 ? memoAwaiting : undefined, step: 1 }] : []),
        ...(purchasePrPo || prDecider ? [{ href: "/staff/inventa/purchasing/requests", label: purchasePrPo ? "ใบขอซื้อ (PR)" : "ใบขอซื้อ (PR) ที่รอท่านอนุมัติ", badge: pb.pr > 0 ? pb.pr : undefined, step: purchaseMemo ? 2 : 1 }] : []),
        ...(purchasePrPo ? [{ href: "/staff/inventa/purchasing/orders", label: "ใบสั่งซื้อ (PO)", badge: pb.po > 0 ? pb.po : undefined, step: (purchaseMemo ? 2 : 1) + 1 }] : []),
        ...(!purchasePrPo ? [{ href: "/staff/purchasing", label: "สั่งซื้อวัตถุดิบ (ใบขอซื้อ)" }, { href: "/staff/purchasing/orders", label: "ใบสั่งซื้อ (PO) ของฉัน" }] : []),
        ...(purchasePrPo ? [{ href: "/staff/inventa/purchasing/receipts", label: "บันทึกรับสินค้า", badge: pb.receipt > 0 ? pb.receipt : undefined, step: (purchaseMemo ? 2 : 1) + 2 }] : []),
        ...(purchaseMemo ? [{ href: "/staff/inventa/purchasing/flow", label: "ติดตามการจัดซื้อ (Flow)", step: 1 + (purchasePrPo ? 3 : 0) + 1 }] : []),
        ...(user.role === "super_admin" ? [{ href: "/staff/inventa/purchasing/authority", label: "อำนาจอนุมัติใบขอซื้อ" }] : [])
      ]
    }] : []),
    {
      label: "PERSONA",
      pathPrefix: "/staff/persona",
      items: [
        { href: "/staff/persona", label: t(lang, "staff.nav.timeClock") },
        { href: "/staff/persona/calendar", label: t(lang, "staff.persona.nav.calendar") },
        { href: "/staff/persona/mealpass", label: "MEALPASS · อาหาร/เครื่องดื่ม" },
        { href: "/staff/persona/profile", label: t(lang, "staff.persona.nav.profile") },
        { href: "/staff/persona/orgchart", label: "ผังองค์กร" },
        { href: "/staff/persona/policy-notices", label: "ประกาศนโยบาย" },
        { href: "/staff/persona/surveys", label: "แบบสำรวจ" },
        { href: "/staff/newyear", label: "กระดานคำอวยพรปีใหม่" },
        { href: "/staff/persona/payslip", label: "สลิปเงินเดือน" },
        { href: "/staff/persona/food-cert", label: "ใบรับรองแพทย์ผู้สัมผัสอาหาร (สณ.11)" },
        { href: "/staff/persona/discipline", label: t(lang, "staff.persona.nav.discipline") },
        { href: "/staff/persona/leave", label: t(lang, "staff.nav.leave") },
        { href: "/staff/persona/leave-yearend", label: "สิทธิ์วันลาคงเหลือปีที่ผ่านมา" },
        { href: "/staff/persona/shift-request", label: "คำขอเปลี่ยนเวลางาน" },
        { href: "/staff/persona/shift-swap", label: "สลับกะ" },
        { href: "/staff/persona/time-certification", label: t(lang, "staff.persona.nav.timeCert") },
        { href: "/staff/persona/late-excusal", label: "ขออนุโลมการมาสาย" },
        { href: "/staff/persona/ot-request", label: "ขอทำงานล่วงเวลา" },
        // supervisors file overtime for the whole team (owner 2026-12-13)
        ...(canFileOtBatch(user, user.activeBranchId ?? null) ? [{ href: "/staff/persona/ot-batch", label: "ขอทำงานล่วงเวลาให้ทีม" }] : []),
        {
          href: "/staff/persona/shift/edit-requests",
          label: t(lang, "staff.nav.editRequests"),
          badge: myPendingEditCount > 0 ? myPendingEditCount : undefined
        },
        { href: "/staff/persona/resignation", label: t(lang, "staff.nav.resignation") }
      ]
    },
    // Pre-shift items mirror the admin sidebar grouping. Each entry
    // is a separate route (not query-param) on the staff side because
    // each form has its own page-level lock + edit-request flow.
    {
      label: t(lang, "staff.nav.section.preShift"),
      pathPrefix: "/staff/persona",
      items: [
        { href: "/staff/persona/shift/open", label: t(lang, "staff.nav.preShiftChecklist") },
        { href: "/staff/persona/shift/readiness-1130", label: t(lang, "staff.nav.readiness1130") },
        { href: "/staff/persona/shift/readiness-1600", label: t(lang, "staff.nav.readiness1600") }
      ]
    },
    {
      label: t(lang, "staff.nav.section.postShift"),
      pathPrefix: "/staff/persona",
      items: [
        { href: "/staff/persona/shift/close", label: t(lang, "staff.nav.postShiftChecklist") }
      ]
    },
    {
      label: "RESERVA",
      pathPrefix: "/staff/reserva",
      items: [
        { href: "/staff/reserva", label: t(lang, "staff.nav.bookings") },
        { href: "/staff/walk-in", label: t(lang, "staff.walkIn.title") }
      ]
    },
    // INSIGNA สมาชิก — every employee (owner 2026-10-03): scan the member QR at
    // checkout to tie the bill to the member. Staff see only the member code.
    {
      label: "สมาชิก",
      items: [
        { href: gate("/staff/insigna/scan"), label: "สแกนบัตรสมาชิก (ตอนชำระเงิน)" }
      ]
    },
    // ความเสี่ยง / IR — every employee (owner 2026-10-01): file an incident
    // yourself, read the branch's reports, and the writing guide.
    {
      label: "ความเสี่ยง / IR",
      items: [
        { href: gate("/staff/ir/new"), label: "แจ้งเหตุการณ์ / ความเสี่ยง" },
        { href: gate("/staff/ir"), label: "รายงาน IR ของสาขา" },
        { href: "/staff/ir/guide", label: "คู่มือการเขียนรายงาน" }
      ]
    },
    // สุขภาพพนักงาน — "ผลตรวจสุขภาพ" เห็นได้ทุกคน (ผลตรวจของตัวเอง);
    // "โครงการควบคุมน้ำหนัก" เห็นเฉพาะคนที่อยู่ในโครงการ (privacy).
    {
      label: "สุขภาพพนักงาน",
      items: [
        { href: "/staff/health/exams", label: "ผลตรวจสุขภาพ" },
        ...(myCheckup ? [{ href: "/staff/health/annual", label: "ผลตรวจสุขภาพประจำปี" }] : []),
        ...(myQueue || openCheckupRound ? [{ href: "/staff/persona/checkup-queue", label: "ลำดับตรวจสุขภาพประจำปี" }] : []),
        // clinic staff / doctor: scan + result screens — every health menu lives in this one group
        ...(clinicalCheckup ? [
          { href: "/staff/health/annual-checkup/queue", label: "สแกน QR ตรวจสุขภาพประจำปี" },
          { href: "/staff/health/annual-checkup", label: "ลงผลตรวจประจำปี (คลินิก)" }
        ] : []),
        ...(mjEnrolled
          ? [{ href: "/staff/health/mounjaro", label: "โครงการควบคุมน้ำหนัก" }]
          : [])
      ]
    },
    {
      label: "",
      items: [
        { href: "/help", label: t(lang, "owl.help.menu") }
      ]
    }
  ];

  // Redesign 2026-08: module switcher → top tab bar; the remaining
  // pathPrefix-scoped sections (+ always-visible health / help) become the
  // contextual sub-nav. `base` is the clean module path for active
  // detection; `href` may be a branch-picker gate URL. In admin-view the
  // module links point at /admin (modBase) so an admin is never stranded.
  const homeBase = adminView ? "/admin" : "/staff";
  // The full admin module set (each linking to its /admin page) shows ONLY in
  // admin mode — i.e. after the user PIN-unlocked this session (owner 2026-09-22:
  // staff mode must stay staff-rights; entering admin needs the PIN). In staff
  // mode everyone, admins included, sees the staff self-service tabs. Driven by
  // adminView (isAdminCapable && isAdminUnlocked), so it can never route a
  // staff-mode admin to /admin and trap them at the PIN gate.
  const showFullModuleBar = adminView;
  const mb = moduleBadges(user, adminView);
  const moduleTabs: ModuleTab[] = [
    { key: "home", label: t(lang, "sidebar.modulePicker"), href: homeBase, base: homeBase, exact: true },
    ...(showFullModuleBar
      ? ADMIN_MODULES
          .filter((m) => m.perm == null || canModule(user, m.perm))
          .map((m) => ({ key: m.key, label: m.label, href: gate(m.href), base: m.base, badge: mb[m.key] || undefined }))
      : [
          { key: "persona", label: "PERSONA", href: gate(`${modBase}/persona`), base: `${modBase}/persona` },
          { key: "reserva", label: "RESERVA", href: gate(`${modBase}/reserva`), base: `${modBase}/reserva` },
          { key: "inventa", label: "INVENTA", href: gate("/staff/inventa"), base: "/staff/inventa", badge: mb.inventa || undefined }
        ])
  ];
  const subSections = sections.slice(1);

  const canSwitchView = isAdminUser;

  const impCtx = currentImpersonationContext();
  // Maintenance banner — renders ONLY when both fields are set:
  //   • maintenance_active = 1 (owner flipped the toggle ON)
  //   • maintenance_message non-empty (template text exists)
  // The two-field split lets the owner author the message ONCE then
  // just toggle on/off before/after each deploy. Wrapped in
  // try/catch in case the columns haven't migrated yet on first boot.
  let maintenanceMsg: string | null = null;
  try {
    const ss = getSystemSettings();
    if (ss.maintenance_active === 1 && ss.maintenance_message?.trim()) {
      maintenanceMsg = ss.maintenance_message.trim();
    }
  } catch {
    maintenanceMsg = null;
  }

  return (
    <div className="min-h-screen flex flex-col bg-[color:var(--page-bg)]">
      <ReleaseNotesPopup disabled={!!impCtx} />
      <ModuleVisitTracker />
      {/* Maintenance banner rendered ABOVE the impersonation banner so
          the more urgent "system updating" message wins eye-catch when
          both are active simultaneously. */}
      {maintenanceMsg && <MaintenanceBanner message={maintenanceMsg} />}
      {impCtx && (
        <ImpersonationBanner
          impersonatorName={impCtx.impersonatorName}
          targetName={impCtx.targetName}
        />
      )}
      {/* Policy letters waiting for this employee's "รับทราบ" (owner 2026-10-12). */}
      {pendingPolicy > 0 && (
        <Link href="/staff/persona/policy-notices" className="flex items-center gap-2 bg-amber-50 border-b border-amber-200 px-4 py-1.5 text-sm text-amber-900">
          <Mascot pose="notes" size={36} className="flex-shrink-0" />
          <span className="flex-1 min-w-0 truncate">มีประกาศนโยบาย {pendingPolicy} เรื่องรอท่านกดรับทราบ</span>
          <span className="font-bold underline flex-shrink-0">อ่านและรับทราบ</span>
        </Link>
      )}

      {/* Surveys นกฮูก is asking this employee (owner 2026-12-16). */}
      {pendingSurvey > 0 && (
        <Link href="/staff/persona/surveys" className="flex items-center gap-2 bg-sky-50 border-b border-sky-200 px-4 py-1.5 text-sm text-sky-900">
          <Mascot pose="notes" size={36} className="flex-shrink-0" />
          <span className="flex-1 min-w-0 truncate">มีแบบสำรวจ {pendingSurvey} เรื่องรอท่านตอบ</span>
          <span className="font-bold underline flex-shrink-0">ตอบแบบสำรวจ</span>
        </Link>
      )}

      {/* Topbar (mobile-tidy redesign 2026-08). Two clean rows on phones —
          brand + primary controls on row 1, branch + view-switch on row 2 —
          collapsing to a single row on md+ via CSS order + a full-basis break
          (no duplicated controls). */}
      <header className="bg-coffee-gradient text-white shadow-md">
        <div className="w-full max-w-screen-2xl mx-auto px-4 py-2 md:py-3 flex flex-wrap items-center gap-x-2 md:gap-x-3 gap-y-1.5 md:gap-y-2">
          <div className="order-1 flex-shrink-0 min-w-0">
            <HeaderBrand role="staff" />
          </div>

          {/* Branch + view-switch — its own row on mobile (equal widths for a
              balanced look), inline on md+ */}
          <div className="order-3 md:order-2 basis-full md:basis-auto flex items-center gap-2 min-w-0">
            {activeBranch && (
              <TodaysBranchPill
                branchName={activeBranch.name}
                hasChoice={hasBranchChoice}
                pickerPath="/staff/branch-picker"
                className="flex-[3] md:flex-none"
              />
            )}
            {canSwitchView && (
              <AdminModeToggle view={adminView ? "admin" : "staff"} className="flex-[2] md:flex-none" />
            )}
          </div>

          {/* Primary controls — equal 40×40 buttons, pinned right */}
          <div className="order-2 md:order-3 ml-auto flex items-center gap-2 flex-shrink-0">
            <span className="hidden md:block text-xs text-white/60 truncate max-w-[180px]">
              {nameWithPrefix(user.title_prefix, user.display_name)}
            </span>
            <RefreshButton variant="dark" />
            <LangToggle variant="dark" compact />
            <LogoutButton />
          </div>
        </div>
      </header>

      <div className="w-full max-w-screen-2xl mx-auto px-4 pt-4 flex-1 flex flex-col min-w-0">
        <ModuleTabs tabs={moduleTabs} />
        {/* Sub-nav chips read as part of the nav — snug under the tabs, with a
            clear gap before the page title so they never crowd it on mobile. */}
        <div className="md:hidden mt-2">
          <ModuleSubnav sections={subSections} mode="chips" />
        </div>
        <div className="mt-5 md:mt-4 md:flex md:gap-5 flex-1 min-w-0">
          <div className="hidden md:block md:w-[236px] md:flex-shrink-0">
            <div className="sticky top-4">
              <ModuleSubnav sections={subSections} mode="list" />
            </div>
          </div>
          {/* overflow-x-clip — page-level guard so nothing spills past the
              viewport on mobile. Wide tables keep their own overflow-x-auto. */}
          <main className="flex-1 min-w-0 overflow-x-clip pb-8">
            <ActionBarProvider maxWidth="max-w-screen-2xl">{children}</ActionBarProvider>
          </main>
        </div>
      </div>

      <div className="hidden md:block mt-auto">
        <Footer />
      </div>
      <HookFab
        audience="staff"
        helpEnabled={!!getSystemSettings().owl_help_enabled && !!process.env.ANTHROPIC_API_KEY}
      />
    </div>
  );
}
