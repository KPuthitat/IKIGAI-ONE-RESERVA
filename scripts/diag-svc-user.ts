// Read-only: why does someone have (no) service charge in a month?
// Run on the server:  cd /var/www/reserva && node --import tsx scripts/diag-svc-user.ts <branchId> <YYYY-MM> <name fragment>
(async () => {
  const [branchArg, ym, frag] = process.argv.slice(2);
  if (!branchArg || !/^\d{4}-\d{2}$/.test(ym ?? "") || !frag) { console.error("usage: diag-svc-user.ts <branchId> <YYYY-MM> <name fragment>"); process.exit(2); }
  const branchId = Number(branchArg);
  const { getDb } = await import("../src/lib/db");
  const SC = await import("../src/lib/service-charge");
  const { svcLeakCheck } = await import("../src/lib/svc-leak-check");
  const db = getDb();
  const [y, m] = ym.split("-").map(Number);
  const last = `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
  const users = db.prepare("SELECT id, display_name, employee_code, role, status, receives_service_charge AS rsc, is_test_account AS test, hire_date, track_attendance FROM users WHERE display_name LIKE ? OR nickname_th LIKE ?").all(`%${frag}%`, `%${frag}%`) as Array<Record<string, unknown> & { id: number; display_name: string }>;
  if (users.length === 0) { console.log("no user matches"); return; }
  const sum = SC.computeMonthlySvcSummary(branchId, ym);
  const leak = svcLeakCheck(branchId, ym);
  const amounts = db.prepare("SELECT date, amount_baht FROM daily_service_charge WHERE branch_id = ? AND date BETWEEN ? AND ? ORDER BY date").all(branchId, `${ym}-01`, last) as Array<{ date: string; amount_baht: number }>;
  console.log(`branch ${branchId} ${ym}: SVC entered on ${amounts.length} day(s), total ${amounts.reduce((s, a) => s + a.amount_baht, 0)}`);
  for (const u of users) {
    console.log(`\n=== ${u.display_name} (id ${u.id}) ===`);
    console.log("profile:", JSON.stringify({ code: u.employee_code, role: u.role, status: u.status, receives_service_charge: u.rsc, test: u.test, hire_date: u.hire_date }));
    console.log("branches:", JSON.stringify(db.prepare("SELECT b.id, b.name FROM user_branches ub JOIN branches b ON b.id = ub.branch_id WHERE ub.user_id = ?").all(u.id)));
    const row = sum.rows.find((r) => r.userId === u.id);
    console.log("in this branch's SVC table:", row ? `yes — gross ${row.grossAllocation}, days ${row.daysWorked}, minutes ${row.totalMinutesWorked}` : "NO (not eligible here — check profile/branch above)");
    const roster = db.prepare("SELECT ra.assignment_date d, sc.code, sc.kind, ra.branch_id FROM roster_assignments ra JOIN shift_codes sc ON sc.id = ra.shift_code_id WHERE ra.user_id = ? AND ra.assignment_date BETWEEN ? AND ? ORDER BY d").all(u.id, `${ym}-01`, last) as Array<{ d: string; code: string; kind: string; branch_id: number }>;
    const punches = db.prepare("SELECT substr(datetime(ts, '+7 hours'), 1, 10) d, type, substr(datetime(ts, '+7 hours'), 12, 5) t, branch_id FROM time_entries WHERE user_id = ? AND ts >= ? AND ts <= ? ORDER BY ts").all(u.id, `${ym}-01T00:00:00Z`, `${last}T23:59:59Z`) as Array<{ d: string; type: string; t: string; branch_id: number }>;
    const days = new Set([...roster.map((r) => r.d), ...punches.map((p) => p.d)]);
    for (const d of [...days].sort()) {
      const r = roster.filter((x) => x.d === d).map((x) => `${x.code}${x.kind !== "work" ? `(${x.kind})` : ""}@b${x.branch_id}`).join(",") || "— no roster";
      const p = punches.filter((x) => x.d === d).map((x) => `${x.type} ${x.t}@b${x.branch_id}`).join(", ") || "— no punches";
      const amt = amounts.find((a) => a.date === d)?.amount_baht;
      const share = row?.dailyBreakdown.find((b) => b.date === d)?.share;
      console.log(`  ${d}  roster: ${r} | ${p} | day SVC ${amt ?? "none"} | share ${share != null ? share.toFixed(2) : "—"}`);
    }
    const flags = [...leak.unrostered.filter((x) => x.userId === u.id).map((x) => `unrostered ${x.date}`), ...leak.missingPunch.filter((x) => x.userId === u.id).map((x) => `${x.kind} ${x.date}`)];
    console.log("leak-check flags:", flags.length ? flags.join("; ") : "none");
  }
})().catch((e) => { console.error(e); process.exit(1); });
