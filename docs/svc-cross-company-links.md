# Cross-company SVC links (owner 2026-12-01)

A person who clocks at a branch of ANOTHER company (e.g. GAF-05/06 at GROGGY AND FRIENDS) can have those hours counted in a target
branch's service-charge pool (HYPOPLARAEMIA), per person, from an effective date.

- **Data**: `svc_branch_links` (+ `svc_branch_link_audit`). One source branch per link, no overlapping links per person.
- **Who sets it**: super_admin or an admin of the TARGET company, in `/admin/persona/svc-links` (picker searches by employee code;
  only code + name cross the company line). Enforced in `src/lib/svc-links.ts` and the API route — not only in the UI. (SQLite: no RLS.)
- **Engine**: linked minutes join the target branch divisor with all usual rules (8 h cap unless approved OT, drop incomplete punches,
  drop no-shift days). Absent/leave/late criteria are judged on the SOURCE roster. No group insurance / personal deductions at the target.
  The linked days leave the source branch's own pool. Payout, ACCOUNTA booking and WHT follow the target company's rows.
  Logic lives in BOTH `computeMonthlySvcSummary` and `computeBranchSvcContext` — keep them in sync.
- **Closed months**: a link edit/delete is refused if any month whose coverage changes has a finalized/paid/posted payout batch at either branch.
- **UI**: sky badge "ลงเวลาที่ <branch>" on both SVC pages; employees page strip (manage link + read-only status for the source branch);
  roster assignment warns when the same person has a work shift at another branch that day (branch/time only for linked people).
- **Not covered**: the person's home-company payslip does not show the linked SVC (it is paid by the target company's SVC payout).
- **Tests**: `npm run test:svc-links`.
