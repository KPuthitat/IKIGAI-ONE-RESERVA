// ASCENDA learning credit (owner 2026-12-11). Run: node --import tsx scripts/test-learning.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-learning.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const L = await import("../src/lib/learning");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const code = (f: () => unknown): string => { try { f(); return "none"; } catch (e) { return e instanceof L.LearningError ? e.code : "other"; } };
  const mk = (n: string, status = "active") => Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES (?,?,?,?,?)").run(n, "x", n, "staff", status).lastInsertRowid);
  const owner = mk("owner"), a = mk("a"), b = mk("b"), gone = mk("gone", "resigned");
  const Q = [{ question: "q1", choices: ["x", "y", "z"], correct: 1 }, { question: "q2", choices: ["p", "q"], correct: 0 }];

  ok("only http(s) links are accepted", code(() => L.cleanUrl("javascript:alert(1)")) === "bad_url" && code(() => L.cleanUrl("ftp://x.com")) === "bad_url");
  ok("a resigned person cannot be a recipient", code(() => L.createItem({ title: "t", url: "https://e.com/x", minutes: 5, questions: [], recipientIds: [a, gone] }, owner)) === "invalid_recipient");
  ok("no recipients refused", code(() => L.createItem({ title: "t", url: "https://e.com/x", minutes: 5, questions: [], recipientIds: [] }, owner)) === "no_recipients");
  ok("a question needs 2–4 choices and a valid right answer", code(() => L.cleanQuestions([{ question: "q", choices: ["only"], correct: 0 }])) === "invalid_question" && code(() => L.cleanQuestions([{ question: "q", choices: ["a", "b"], correct: 2 }])) === "invalid_question");
  ok("at most 3 questions", code(() => L.cleanQuestions([...Q, ...Q])) === "invalid_question");

  const id = L.createItem({ title: "HEAT model", url: "https://e.com/heat", minutes: 5, questions: Q, recipientIds: [a, b] }, owner);
  ok("minimum wait = 60% of reading time (5 min → 180 s), never below 30 s", L.minSeconds(5) === 180 && L.minSeconds(1) === 36 && L.minSeconds(0) === 30);
  ok("the reader never sees the right answers", (() => { const v = L.viewFor(id, a); return v.questions.length === 2 && !JSON.stringify(v).includes("correct"); })());
  ok("someone who was not sent it cannot open it", code(() => L.openItem(id, owner)) === "not_assigned");
  ok("cannot claim before opening", code(() => L.completeItem(id, a, [1, 0], true)) === "not_opened");

  const t0 = "2026-12-11T03:00:00.000Z";
  L.openItem(id, a, t0);
  ok("opening twice keeps the first start time", L.openItem(id, a, "2026-12-11T04:00:00.000Z").openedAt === t0);
  ok("too early (60 s of 180 s) is refused", code(() => L.completeItem(id, a, [1, 0], true, "2026-12-11T03:01:00.000Z")) === "too_early");
  const t1 = "2026-12-11T03:04:00.000Z";
  ok("must tick the confirmation", code(() => L.completeItem(id, a, [1, 0], false, t1)) === "not_confirmed");
  ok("wrong answers are refused and counted as an attempt", code(() => L.completeItem(id, a, [0, 0], true, t1)) === "wrong_answers" && L.progressOf(id).find((r) => r.userId === a)!.attempts === 1);
  ok("wrong number of answers is refused", code(() => L.completeItem(id, a, [1], true, t1)) === "wrong_answers");
  ok("right answers after the wait give credit", L.completeItem(id, a, [1, 0], true, t1).completedAt === t1);
  ok("credit cannot be claimed twice", code(() => L.completeItem(id, a, [1, 0], true, t1)) === "already_done");

  const credits = L.creditsForMonth("2026-12");
  ok("monthly credit: one item, 5 minutes for the finisher only", credits.length === 1 && credits[0].userId === a && credits[0].items === 1 && credits[0].minutes === 5);
  ok("another month has no credit; Bangkok month rolls at 17:00 UTC", L.creditsForMonth("2026-11").length === 0 && L.bangkokMonth("2026-11-30T17:30:00.000Z") === "2026-12");
  ok("pending list holds only who has not finished", L.recipientsOf(id, "pending").map((r) => r.userId).join() === String(b));
  ok("admin list counts done / total", (() => { const r = L.listForAdmin().find((x) => x.id === id)!; return r.total === 2 && r.done === 1; })());

  const noQ = L.createItem({ title: "no quiz", url: "https://e.com/n", minutes: 2, questions: [], recipientIds: [b] }, owner);
  L.openItem(noQ, b, t0);
  ok("an item without questions only needs time + confirmation", L.completeItem(noQ, b, [], true, "2026-12-11T03:02:00.000Z").completedAt.length > 0);
  L.archiveItem(id);
  ok("an archived item cannot be claimed by someone who has not finished, finished ones keep their credit", code(() => L.completeItem(id, b, [1, 0], true, t1)) === "archived" && L.creditsForMonth("2026-12").find((c) => c.userId === a)!.minutes === 5);
  ok("my list: archived hides unless I finished it", L.itemsForUser(a).some((i) => i.id === id) && !L.itemsForUser(b).some((i) => i.id === id));

  cleanup();
  if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
  console.log("\nall passed");
})();
