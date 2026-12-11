// What-is-new popup: which notes a person still has to acknowledge. Run: node --import tsx scripts/test-release-notes.ts
import { pendingNotes, newestId, RELEASE_NOTES, type ReleaseNote } from "../src/lib/release-notes";
let failed = 0;
const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
const N = (id: string, date: string, audience: "all" | "admin" = "all"): ReleaseNote => ({ id, date, title: id, audience, items: ["x"] });
const notes = [N("2026-12-01-01", "2026-12-01"), N("2026-12-05-01", "2026-12-05", "admin"), N("2026-12-10-01", "2026-12-10"), N("2026-12-10-02", "2026-12-10")];
const T = "2026-12-11";
ok("never acknowledged: everything recent that fits the audience, oldest first", pendingNotes(null, false, T, notes).map((n) => n.id).join() === "2026-12-01-01,2026-12-10-01,2026-12-10-02");
ok("admin-capable accounts also get the admin notes", pendingNotes(null, true, T, notes).length === 4);
ok("only notes newer than the acknowledged one", pendingNotes("2026-12-10-01", true, T, notes).map((n) => n.id).join() === "2026-12-10-02");
ok("everything acknowledged → nothing to show", pendingNotes("2026-12-10-02", true, T, notes).length === 0);
ok("an acknowledged id of an admin-only note still hides the older ones", pendingNotes("2026-12-05-01", false, T, notes).map((n) => n.id).join() === "2026-12-10-01,2026-12-10-02");
ok("old news (over 21 days) is not shown to someone who never acknowledged", pendingNotes(null, true, "2027-01-20", notes).length === 0 && pendingNotes(null, true, "2026-12-25", notes).length === 3);
ok("at most 6 are shown (the newest ones)", (() => { const many = Array.from({ length: 9 }, (_, i) => N(`2026-12-10-0${i}`, "2026-12-10")); const r = pendingNotes(null, true, T, many); return r.length === 6 && r[5].id === "2026-12-10-08"; })());
ok("newestId is the last one shown; nothing → null", newestId(notes) === "2026-12-10-02" && newestId([]) === null);
ok("the real list is ordered by id and every note has items, a date and a unique id", RELEASE_NOTES.every((n, i) => n.items.length > 0 && /^\d{4}-\d{2}-\d{2}$/.test(n.date) && (i === 0 || n.id > RELEASE_NOTES[i - 1].id)) && new Set(RELEASE_NOTES.map((n) => n.id)).size === RELEASE_NOTES.length);
if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
console.log("\nall passed");
