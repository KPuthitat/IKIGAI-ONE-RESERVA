// Survey LINE card (owner 2026-12-16): signed answer buttons, quick answers, reminders.
// Run: node --import tsx scripts/test-survey-line.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-survey-line.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const S = await import("../src/lib/surveys");
  const L = await import("../src/lib/survey-line");
  const { eventByKey } = await import("../src/lib/line-routing");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const SECRET = "test-secret";
  const done = (sid: number, uid: number) => !!S.listForUser(uid).find((x) => x.id === sid)?.answered;

  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('บริษัท ทดสอบ')").run().lastInsertRowid);
  const b1 = Number(db.prepare("INSERT INTO branches (slug,name,company_id) VALUES ('t1','สาขาหนึ่ง',?)").run(co).lastInsertRowid);
  const mk = (n: string, line: string | null) => {
    const id = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,line_user_id) VALUES (?,?,?,'staff','active',?)").run(n, "x", n, line).lastInsertRowid);
    db.prepare("INSERT INTO user_branches (user_id, branch_id) VALUES (?, ?)").run(id, b1);
    return id;
  };
  const admin = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('adm','x','adm','admin','active')").run().lastInsertRowid);
  const a = mk("somchai", "Uaaaa"), b = mk("somsri", null);

  ok("the routing table knows the survey event", eventByKey("survey.new")?.module === "PERSONA");

  const id = S.createSurvey({ title: "งานเลี้ยงปีใหม่", description: "เตรียมสถานที่", questions: [
    { kind: "single", label: "ไปหรือไม่", options: ["ไป", "ไม่ไป"] }, { kind: "count", label: "กี่คน", maxCount: 4, required: true }] }, admin);
  const q = S.questionsOf(id);

  console.log("card");
  const card = L.surveyFlex(S.getSurvey(id)!, q, SECRET, "https://x.test") as unknown as { altText: string; contents: { footer: { contents: Array<{ action: { type: string; label: string; data?: string } }> } } };
  const btns = card.contents.footer.contents.map((x) => x.action);
  ok("one postback button per option plus a web link", btns.length === 3 && btns[0].type === "postback" && btns[0].label === "ไป" && btns[2].type === "uri");
  ok("postback data is under LINE's 300-character limit", btns.every((x) => !x.data || x.data.length < 300));
  const textQ = S.createSurvey({ title: "t", questions: [{ kind: "text", label: "ว่าไง" }] }, admin);
  const card2 = L.surveyFlex(S.getSurvey(textQ)!, S.questionsOf(textQ), SECRET, "https://x.test") as unknown as { contents: { footer: { contents: unknown[] } } };
  ok("a survey whose first question is not single-choice gets only the web button", card2.contents.footer.contents.length === 1);
  const rem = L.surveyFlex(S.getSurvey(id)!, q, SECRET, "https://x.test", { reminder: { responded: 1, audience: 4 } }) as unknown as { altText: string };
  ok("the reminder card says so", rem.altText.startsWith("เตือน"));

  console.log("button taps");
  const data = btns[0].data as string;
  ok("a forged button is ignored (null)", L.handleSurveyPostback({ data: data.slice(0, -2) + "00", lineUserId: "Uaaaa", secret: SECRET }) === null);
  ok("a wrong secret is ignored", L.handleSurveyPostback({ data, lineUserId: "Uaaaa", secret: "other" }) === null);
  ok("an unlinked LINE account is told to sign in", (L.handleSurveyPostback({ data, lineUserId: "Unobody", secret: SECRET }) ?? "").includes("ไม่พบบัญชี"));
  const reply = L.handleSurveyPostback({ data, lineUserId: "Uaaaa", secret: SECRET }) ?? "";
  ok("a linked employee's tap is saved and acknowledged by name", reply.includes("somchai") && reply.includes("“ไป”") && reply.includes("ยังมีคำถามที่เหลือ"));
  ok("…the answer is stored, but they are not 'responded' until the required rest is done", S.myAnswers(id, a)[q[0].id] === "ไป" && !done(id, a));
  S.submitAnswers(id, a, { [q[0].id]: "ไป", [q[1].id]: 2 });
  ok("finishing on the web completes the response", done(id, a));
  const one = S.createSurvey({ title: "one", questions: [{ kind: "single", label: "x", options: ["a", "b"] }] }, admin);
  const oq = S.questionsOf(one)[0];
  const d1 = L.surveyData(one, oq.id, 1, SECRET);
  ok("a one-question survey is complete after the tap", !(L.handleSurveyPostback({ data: d1, lineUserId: "Uaaaa", secret: SECRET }) ?? "").includes("ยังมี") && done(one, a));
  const anon = S.createSurvey({ title: "anon", anonymous: true, questions: [{ kind: "single", label: "x", options: ["a", "b"] }] }, admin);
  const aq = S.questionsOf(anon)[0];
  const ar = L.handleSurveyPostback({ data: L.surveyData(anon, aq.id, 0, SECRET), lineUserId: "Uaaaa", secret: SECRET }) ?? "";
  ok("anonymous: the group reply names nobody and shows no answer", !ar.includes("somchai") && !ar.includes("“a”") && ar.includes("บันทึกคำตอบแล้ว"));
  ok("an expired button says so", (L.handleSurveyPostback({ data: L.surveyData(one, oq.id, 0, SECRET, 1), lineUserId: "Uaaaa", secret: SECRET, nowSec: 4_000_000_000 }) ?? "").includes("หมดอายุ"));
  S.closeSurvey(one);
  ok("a closed survey replies that it is closed", (L.handleSurveyPostback({ data: d1, lineUserId: "Uaaaa", secret: SECRET }) ?? "").includes("ปิดรับ"));

  S.deleteSurvey(one);
  ok("a tap on the card of a deleted survey says it is gone", (L.handleSurveyPostback({ data: d1, lineUserId: "Uaaaa", secret: SECRET }) ?? "").includes("ถูกลบ"));

  console.log("reminders");
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  db.prepare("UPDATE surveys SET closes_on = ? WHERE id = ?").run(today, id);
  ok("a survey ending today with people still to answer is due", S.dueSoon(today).some((x) => x.survey.id === id && x.responded < x.audience));
  const before = (db.prepare("SELECT COUNT(*) n FROM payment_reminders WHERE kind = 'survey_due'").get() as { n: number }).n;
  ok("without a LINE group the cron sends nothing and keeps the day free to retry", (await L.runSurveyReminders(today)) === 0 && (db.prepare("SELECT COUNT(*) n FROM payment_reminders WHERE kind = 'survey_due'").get() as { n: number }).n === before);
  ok("a survey ending in 3 days is not due yet", !S.dueSoon(new Date(Date.now() - 3 * 86400_000).toISOString().slice(0, 10)).some((x) => x.survey.id === id));

  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nALL PASS");
})();
