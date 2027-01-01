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
  ok("a new wish is NOT on the board until an admin publishes it; the sender sees it as pending", W.listWishes(2027).length === 0 && W.myWish(a, 2027)?.state === "pending" && W.pendingWishes(2027).length === 2);
  const idOf = (u: number) => (W.pendingWishes(2027).find((w) => w.userId === u) ?? W.listWishes(2027).find((w) => w.userId === u))!.id;
  W.reviewWish(idOf(a), true, admin); W.reviewWish(idOf(b), true, admin);
  ok("published wishes are on the board (spaces tidied); people who left are not listed", W.listWishes(2027).map((w) => w.message).sort().join("|") === "ขอบคุณทุกคน|สวัสดีปีใหม่ ขอให้มีความสุข" && W.myWish(a, 2027)?.state === "published");
  W.saveWish(a, "ข้อความใหม่", 2027);
  ok("changing a published wish takes it off the board until it is checked again (one per year)", !W.listWishes(2027).some((w) => w.userId === a) && W.myWish(a, 2027)?.state === "pending" && W.pendingWishes(2027).filter((w) => w.userId === a).length === 1);
  W.reviewWish(idOf(a), false, admin);
  ok("a declined wish stays hidden and the sender sees it as not published", W.myWish(a, 2027)?.state === "rejected" && !W.listWishes(2027).some((w) => w.userId === a) && W.pendingWishes(2027).every((w) => w.userId !== a));
  const st = W.sendStatus(2027);
  ok("the admin sees who sent (with state) and who did not, among current staff only", st.total === 3 && st.sent.length === 2 && st.notSent.join() === "ผู้ดูแล" && st.sent.find((x) => x.name === "แอน")?.state === "rejected" && st.sent.find((x) => x.name === "บอย")?.state === "published");
  W.removeOwnWish(a, 2027);
  ok("a person can take their own wish back", W.myWish(a, 2027) === null && W.sendStatus(2027).notSent.includes("แอน"));
  ok("the board is per year", W.listWishes(2028).length === 0);
  cleanup();
  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
})();
