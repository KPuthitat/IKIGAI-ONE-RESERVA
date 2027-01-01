// New-year wishes board. Run: node --import tsx scripts/test-newyear-wishes.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-newyear-wishes.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const W = await import("../src/lib/newyear-wishes");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const err = (fn: () => unknown) => { try { fn(); return ""; } catch (e) { return e instanceof W.WishError ? e.code : String(e); } };
  const mk = (u: string, status = "active") => Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES (?,'x',?,'staff',?)").run(u, u, status).lastInsertRowid);
  const a = mk("แอน"), b = mk("บอย"), gone = mk("ลาออก", "resigned");
  const admin = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('ผู้ดูแล','x','ผู้ดูแล','admin','active')").run().lastInsertRowid);
  ok("an empty wish is refused", err(() => W.saveWish(a, "   ")) === "empty");
  ok("a wish over 300 characters is refused", err(() => W.saveWish(a, "ก".repeat(301))) === "too_long");
  W.saveWish(a, "สวัสดีปีใหม่  ขอให้มีความสุข", 2027); W.saveWish(b, "ขอบคุณทุกคน", 2027); W.saveWish(gone, "ลาก่อน", 2027);
  ok("a wish is on the board at once (spaces tidied); people who left are not listed", W.listWishes(2027).map((w) => w.message).sort().join("|") === "ขอบคุณทุกคน|สวัสดีปีใหม่ ขอให้มีความสุข" && W.myWish(a, 2027)?.state === "published");
  W.saveWish(a, "ข้อความใหม่", 2027);
  ok("saving again replaces the person's own wish (one per year), still on the board", W.listWishes(2027).filter((w) => w.userId === a).length === 1 && W.myWish(a, 2027)?.message === "ข้อความใหม่");
  const id = W.listWishes(2027).find((w) => w.userId === a)!.id;
  W.reviewWish(id, false, admin);
  ok("an admin can take a wish off the board; the sender sees it as removed", !W.listWishes(2027).some((w) => w.userId === a) && W.myWish(a, 2027)?.state === "rejected");
  W.saveWish(a, "แก้แล้ว", 2027);
  ok("the sender can edit and send again — back on the board", W.listWishes(2027).some((w) => w.userId === a) && W.myWish(a, 2027)?.state === "published");
  W.reviewWish(id, false, admin);
  const st = W.sendStatus(2027);
  ok("the admin sees who sent (with state), current staff only — nobody is listed as not sent", st.sent.length === 2 && st.sent.find((x) => x.name === "แอน")?.state === "rejected" && st.sent.find((x) => x.name === "บอย")?.state === "published" && !("notSent" in st));
  W.removeOwnWish(a, 2027);
  ok("a person can take their own wish back", W.myWish(a, 2027) === null && !W.sendStatus(2027).sent.some((x) => x.name === "แอน"));
  ok("the board is per year", W.listWishes(2028).length === 0);
  {
    const who = mk("เตือน"), ins = db.prepare("INSERT INTO time_entries (user_id, type, ts) VALUES (?, 'in', ?)");
    ok("reminder: due on the first working day", W.wishReminderDue(who, "2027-01-04"));
    ins.run(who, "2027-01-04 01:00:00"); ins.run(who, "2027-01-05 01:00:00");
    ok("reminder: still due on the 3rd working day (2 worked before today)", W.wishReminderDue(who, "2027-01-06"));
    ok("reminder: and on a day already clocked in (it is one of the 3)", W.wishReminderDue(who, "2027-01-05"));
    ins.run(who, "2027-01-06 01:00:00");
    ok("reminder: not due on the 4th working day", !W.wishReminderDue(who, "2027-01-07"));
    ok("reminder: not outside January", !W.wishReminderDue(mk("เตือน2"), "2027-02-03"));
    const w2 = mk("เตือน3"); W.saveWish(w2, "สวัสดีปีใหม่", 2027);
    ok("reminder: not due once the person has written a wish", !W.wishReminderDue(w2, "2027-01-04"));
    ok("a clock-in at 17:30 UTC counts for the next Bangkok day", (() => { const x = mk("เตือน4"); ins.run(x, "2026-12-31 18:00:00"); ins.run(x, "2027-01-01 18:00:00"); ins.run(x, "2027-01-02 18:00:00"); return !W.wishReminderDue(x, "2027-01-05") && W.wishReminderDue(x, "2027-01-03"); })());
  }
  cleanup();
  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
})();
