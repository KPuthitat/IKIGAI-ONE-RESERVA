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
  ok("an empty wish is refused", err(() => W.saveWish(a, "   ")) === "empty");
  ok("a wish over 300 characters is refused", err(() => W.saveWish(a, "ก".repeat(301))) === "too_long");
  W.saveWish(a, "สวัสดีปีใหม่  ขอให้มีความสุข", 2027); W.saveWish(b, "ขอบคุณทุกคน", 2027); W.saveWish(gone, "ลาก่อน", 2027);
  ok("everyone's wishes are on the board (spaces tidied); people who left are not listed", W.listWishes(2027).map((w) => w.message).sort().join("|") === "ขอบคุณทุกคน|สวัสดีปีใหม่ ขอให้มีความสุข");
  W.saveWish(a, "ข้อความใหม่", 2027);
  ok("saving again replaces the person's own wish (one per year)", W.listWishes(2027).filter((w) => w.userId === a).length === 1 && W.myWish(a, 2027) === "ข้อความใหม่");
  const id = W.listWishes(2027).find((w) => w.userId === b)!.id;
  W.hideWish(id, a);
  ok("an admin can hide a wish; it leaves the board", !W.listWishes(2027).some((w) => w.id === id) && W.myWish(b, 2027) === null);
  W.removeOwnWish(a, 2027);
  ok("a person can take their own wish back", W.myWish(a, 2027) === null);
  ok("the board is per year", W.listWishes(2028).length === 0);
  cleanup();
  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
})();
