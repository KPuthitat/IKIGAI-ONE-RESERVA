// SVC leak: put an approved request's shift on the roster + the daily LINE alert. Run: node --import tsx scripts/test-svc-leak-alert.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-svc-leak-alert.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const L = await import("../src/lib/svc-leak-check");
  const A = await import("../src/lib/svc-leak-alert");
  const SR = await import("../src/lib/shift-requests");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };

  const hypo = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('hy','HYPO')").run().lastInsertRowid);
  const nama = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('na','NAMA')").run().lastInsertRowid);
  const mk = (u: string, code: string, role = "staff") => { const id = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,employee_code,receives_service_charge,is_test_account) VALUES (?,?,?,?, 'active',?,1,0)").run(u, "x", u, role, code).lastInsertRowid); db.prepare("INSERT INTO user_branches (user_id, branch_id) VALUES (?,?)").run(id, hypo); return id; };
  const admin = mk("boss", "A0", "admin"), a = mk("alice", "E1"), b = mk("bob", "E2"), c = mk("cara", "E3");
  const work = Number(db.prepare("INSERT INTO shift_codes (branch_id, code, name, start_time, end_time, kind) VALUES (?, 'M', 'เช้า', '09:00', '18:00', 'work')").run(hypo).lastInsertRowid);
  const off = Number(db.prepare("INSERT INTO shift_codes (branch_id, code, name, start_time, end_time, kind) VALUES (?, 'OFF', 'หยุด', '00:00', '00:00', 'day_off')").run(hypo).lastInsertRowid);
  const pos = Number(db.prepare("INSERT INTO roster_positions (branch_id, title) VALUES (?, 'หน้าร้าน')").run(hypo).lastInsertRowid);
  const pos2 = Number(db.prepare("INSERT INTO roster_positions (branch_id, title) VALUES (?, 'ครัว')").run(hypo).lastInsertRowid);
  const roster = (uid: number, date: string, p = pos, sc = work) => db.prepare("INSERT INTO roster_assignments (branch_id, position_id, user_id, assignment_date, shift_code_id) VALUES (?,?,?,?,?)").run(hypo, p, uid, date, sc);
  const clock = (uid: number, date: string, i: string, o: string | null) => { const ts = (t: string) => new Date(`${date}T${t}:00+07:00`).toISOString(); db.prepare("INSERT INTO time_entries (user_id, branch_id, ts, type) VALUES (?,?,?,'in')").run(uid, hypo, ts(i)); if (o) db.prepare("INSERT INTO time_entries (user_id, branch_id, ts, type) VALUES (?,?,?,'out')").run(uid, hypo, ts(o)); };
  const req = (uid: number, date: string, status = "approved", p: number | null = null, sc: number | null = null, branch = hypo) =>
    Number(db.prepare("INSERT INTO shift_change_requests (user_id, branch_id, kind, work_date, status, position_id, shift_code_id) VALUES (?,?,'extra_shift',?,?,?,?)").run(uid, branch, date, status, p, sc).lastInsertRowid);

  // ── roster fix ──
  const r1 = req(a, "2026-11-05", "approved", pos, work);   // carries its slot
  const r2 = req(b, "2026-11-06");                          // carries nothing
  const r3 = req(c, "2026-11-07", "pending", pos, work);
  clock(a, "2026-11-05", "09:00", "18:00"); clock(b, "2026-11-06", "09:00", "18:00");
  let chk = L.svcLeakCheck(hypo, "2026-11", "2026-11-30");
  ok("the leak check hands over the approved request with its slot", chk.unrostered.find((u) => u.userId === a)?.request?.id === r1 && chk.unrostered.find((u) => u.userId === a)?.request?.positionId === pos && chk.unrostered.find((u) => u.userId === b)?.request?.positionId === null);
  const fix = (o: Partial<Parameters<typeof SR.rosterFromApprovedRequest>[0]> & { requestId: number }) => SR.rosterFromApprovedRequest({ branchId: hypo, adminId: admin, ...o });
  ok("a request without a position/shift needs the admin to choose", (fix({ requestId: r2 }) as { error?: string }).error === "need_slot");
  ok("a pending request cannot be put on the roster", (fix({ requestId: r3 }) as { error?: string }).error === "not_approved");
  ok("another branch's admin cannot", (SR.rosterFromApprovedRequest({ branchId: nama, adminId: admin, requestId: r1 }) as { error?: string }).error === "not_found");
  ok("an unknown position is refused", (fix({ requestId: r2, positionId: 9999, shiftCodeId: work }) as { error?: string }).error === "invalid_slot");
  ok("a day-off shift code is not accepted as a work shift", (fix({ requestId: r2, positionId: pos, shiftCodeId: off }) as { error?: string }).error === "invalid_slot");
  ok("the request's own slot is used", fix({ requestId: r1 }).ok === true && !!db.prepare("SELECT 1 FROM roster_assignments WHERE user_id = ? AND assignment_date = '2026-11-05' AND position_id = ? AND shift_code_id = ?").get(a, pos, work));
  ok("the day now counts: it is off the leak list", !L.svcLeakCheck(hypo, "2026-11", "2026-11-30").unrostered.some((u) => u.userId === a));
  ok("doing it twice is refused", (fix({ requestId: r1 }) as { error?: string }).error === "already_rostered");
  roster(c, "2026-11-06", pos);   // someone else already holds the front desk that day
  ok("a taken position is refused", (fix({ requestId: r2, positionId: pos, shiftCodeId: work }) as { error?: string }).error === "slot_taken");
  ok("the admin's own choice works", fix({ requestId: r2, positionId: pos2, shiftCodeId: work }).ok === true);
  const rOff = req(c, "2026-11-08"); roster(c, "2026-11-08", pos2, off);
  ok("a day-off row of the person that day is left to the roster screen", (fix({ requestId: rOff, positionId: pos, shiftCodeId: work }) as { error?: string }).error === "user_has_assignment");
  ok("the roster publish log shows the edit", !!db.prepare("SELECT 1 FROM roster_publish_log WHERE branch_id = ? AND year_month = '2026-11' AND kind = 'edit'").get(hypo));

  // ── daily alert ──
  clock(c, "2026-11-12", "09:00", "18:00");   // c has roster days, but not on the 12th → a leak
  const noPush: string[] = [];
  const stub = async (f: { altText: string }) => { noPush.push(f.altText); };
  ok("nothing is sent for a branch without a digest time", (await A.runSvcLeakAlertDaily({ today: "2026-11-30", hhmm: "10:00", push: stub })).checked === 0);
  db.prepare("UPDATE branches SET pending_digest_time = '09:00' WHERE id = ?").run(hypo);
  ok("not before the branch's time", (await A.runSvcLeakAlertDaily({ today: "2026-11-30", hhmm: "08:30", push: stub })).sent === 0 && noPush.length === 0);
  const s = A.alertSummary(hypo, "2026-11-30");
  ok("the summary counts this month's unrostered clock-ins, and next month's empty roster from the 20th", s.parts.length === 1 && s.parts[0].unrostered === 1 && s.parts[0].nextNoRoster === 4 && s.total >= 5);
  ok("early in the month 'no shift at all' and next month are not raised yet", (() => { const e = A.alertSummary(hypo, "2026-12-03"); return e.parts.length === 2 && e.parts[1].noRoster === 0 && e.parts[1].nextNoRoster === 0; })());
  const run1 = await A.runSvcLeakAlertDaily({ today: "2026-11-30", hhmm: "09:00", push: stub });
  ok("sent once at the time", run1.sent === 1 && noPush.length === 1 && /HYPO/.test(noPush[0]));
  const run2 = await A.runSvcLeakAlertDaily({ today: "2026-11-30", hhmm: "09:05", push: stub });
  ok("not again the same day", run2.sent === 0 && noPush.length === 1);
  ok("the flex card names the people and links to the check page", (() => { const f = A.svcLeakAlertFlex({ branchName: "HYPO", today: "2026-11-30", summary: s }); const j = JSON.stringify(f); return j.includes("cara") && j.includes("/admin/persona/service-charge/check?month=2026-11") && j.includes("ลงเวลาวันที่ไม่มีกะ"); })());
  // an empty day: fix everything, next day nothing is sent but the day is stamped
  db.prepare("DELETE FROM time_entries").run();
  [admin, a, b, c].forEach((u, i) => roster(u, `2026-12-0${i + 1}`));
  roster(a, "2026-11-20"); roster(b, "2026-11-21"); roster(c, "2026-11-22"); roster(admin, "2026-11-23");
  const run3 = await A.runSvcLeakAlertDaily({ today: "2026-12-01", hhmm: "09:00", push: stub });
  ok("with nothing wrong nothing is sent, yet the day is stamped", run3.sent === 0 && run3.checked === 1 && noPush.length === 1 && (db.prepare("SELECT total FROM svc_leak_alert_log WHERE branch_id = ? AND sent_date = '2026-12-01'").get(hypo) as { total: number }).total === 0);

  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall SVC leak alert checks passed");
})();
