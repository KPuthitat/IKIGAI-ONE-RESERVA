// นกฮูกสำรวจ (owner 2026-12-16): create, answer, change, close, tally, anonymity, audience.
// Run: node --import tsx scripts/test-surveys.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-surveys.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const S = await import("../src/lib/surveys");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const throwsCode = (f: () => void) => { try { f(); return ""; } catch (e) { return e instanceof S.SurveyError ? e.code : "other"; } };

  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('บริษัท ทดสอบ')").run().lastInsertRowid);
  const b1 = Number(db.prepare("INSERT INTO branches (slug,name,company_id) VALUES ('t1','สาขาหนึ่ง',?)").run(co).lastInsertRowid);
  const b2 = Number(db.prepare("INSERT INTO branches (slug,name,company_id) VALUES ('t2','สาขาสอง',?)").run(co).lastInsertRowid);
  const mk = (n: string, role: string, status: string, branch: number | null, test = 0) => {
    const id = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,is_test_account) VALUES (?,?,?,?,?,?)").run(n, "x", n, role, status, test).lastInsertRowid);
    if (branch) db.prepare("INSERT INTO user_branches (user_id, branch_id) VALUES (?, ?)").run(id, branch);
    return id;
  };
  const admin = mk("admin1", "admin", "active", b1), a = mk("somchai", "staff", "active", b1), b = mk("somsri", "staff", "active", b1), c = mk("nid", "staff", "active", b2);
  mk("gone", "staff", "resigned", b1); mk("tester", "staff", "active", b1, 1); mk("boss", "super_admin", "active", b1);

  const party = () => S.createSurvey({
    title: "งานเลี้ยงปีใหม่", questions: [
      { kind: "single", label: "ไปหรือไม่", options: ["ไป", "ไม่ไป", "ยังไม่แน่ใจ"] },
      { kind: "count", label: "จำนวนผู้ร่วมงาน", maxCount: 4, required: false },
      { kind: "multi", label: "อาหารที่ชอบ", options: ["ปิ้งย่าง", "สุกี้", "บุฟเฟต์"], required: false },
      { kind: "text", label: "ความเห็น", required: false }
    ]
  }, admin);

  console.log("create");
  ok("a title is required", throwsCode(() => S.createSurvey({ title: " ", questions: [{ kind: "text", label: "x" }] }, admin)) === "invalid_title");
  ok("at least one question", throwsCode(() => S.createSurvey({ title: "t", questions: [] }, admin)) === "no_questions");
  ok("a choice question needs 2+ distinct options", throwsCode(() => S.createSurvey({ title: "t", questions: [{ kind: "single", label: "x", options: ["a"] }] }, admin)) === "invalid_options"
    && throwsCode(() => S.createSurvey({ title: "t", questions: [{ kind: "single", label: "x", options: ["a", "a"] }] }, admin)) === "invalid_options");
  ok("a last day in the past is refused", throwsCode(() => S.createSurvey({ title: "t", closesOn: "2020-01-01", questions: [{ kind: "text", label: "x" }] }, admin)) === "invalid_date");
  const id = party();
  ok("audience = active staff/admin only (not resigned, test or super_admin)", S.audienceIds(null).length === 4);
  ok("branch audience", S.audienceIds(b1).length === 3 && S.audienceIds(b2).length === 1);

  console.log("answer");
  ok("pending count is 1 before answering", S.pendingCount(a) === 1);
  ok("a required question must be answered", throwsCode(() => S.submitAnswers(id, a, { })) === "missing_answer");
  const q = S.questionsOf(id);
  ok("an unknown option is refused", throwsCode(() => S.submitAnswers(id, a, { [q[0].id]: "ไม่มีข้อนี้" })) === "invalid_answer");
  ok("a head-count above the maximum is refused", throwsCode(() => S.submitAnswers(id, a, { [q[0].id]: "ไป", [q[1].id]: 9 })) === "invalid_answer");
  S.submitAnswers(id, a, { [q[0].id]: "ไป", [q[1].id]: 3, [q[2].id]: ["สุกี้", "ปิ้งย่าง"], [q[3].id]: "ขอร้านใกล้ ๆ" });
  S.submitAnswers(id, b, { [q[0].id]: "ไป", [q[1].id]: 1 });
  S.submitAnswers(id, c, { [q[0].id]: "ไม่ไป" });
  ok("pending drops to 0 after answering", S.pendingCount(a) === 0);
  ok("a multi answer is stored in the order of the choices", JSON.stringify(S.myAnswers(id, a)[q[2].id]) === JSON.stringify(["ปิ้งย่าง", "สุกี้"]));
  S.submitAnswers(id, c, { [q[0].id]: "ยังไม่แน่ใจ" });
  ok("an answer can be changed while open (one response row per person)", S.myAnswers(id, c)[q[0].id] === "ยังไม่แน่ใจ" && (db.prepare("SELECT COUNT(*) n FROM survey_responses WHERE survey_id = ?").get(id) as { n: number }).n === 3);
  ok("a resigned person cannot answer", throwsCode(() => S.submitAnswers(id, Number((db.prepare("SELECT id FROM users WHERE username='gone'").get() as { id: number }).id), { [q[0].id]: "ไป" })) === "not_audience");

  console.log("results");
  const r = S.resultsOf(id);
  ok("3 of 4 responded; the one left is named", r.audience === 4 && r.responded === 3 && r.notResponded.length === 1 && r.notResponded[0].includes("admin1"));
  const single = r.questions[0];
  ok("single tally: ไป 2, ไม่ไป 0, ยังไม่แน่ใจ 1 — with names", single.kind === "single" && single.options[0].count === 2 && single.options[1].count === 0 && single.options[2].count === 1 && single.options[0].names.length === 2);
  const count = r.questions[1];
  ok("head-count total = 3 + 1 = 4", count.kind === "count" && count.totalPeople === 4 && count.answered === 2);
  ok("text answers listed", r.questions[3].kind === "text" && r.questions[3].items.length === 1 && r.questions[3].items[0].text === "ขอร้านใกล้ ๆ");
  ok("plain-text digest mentions the title and the counts", S.resultsText(r).includes("งานเลี้ยงปีใหม่") && S.resultsText(r).includes("ไป: 2 คน"));

  console.log("anonymous");
  const aid = S.createSurvey({ title: "ความพึงพอใจ", anonymous: true, questions: [{ kind: "single", label: "พอใจไหม", options: ["พอใจ", "ไม่พอใจ"] }, { kind: "text", label: "ว่าไง", required: false }] }, admin);
  const aq = S.questionsOf(aid);
  S.submitAnswers(aid, a, { [aq[0].id]: "พอใจ", [aq[1].id]: "ดีมาก" });
  const ar = S.resultsOf(aid);
  const t0 = ar.questions[0], t1 = ar.questions[1];
  ok("anonymous: counts only, no names anywhere", t0.kind === "single" && t0.options[0].count === 1 && t0.options[0].names.length === 0 && ar.notResponded.length === 0 && t1.kind === "text" && t1.items[0].name === null);

  console.log("branch survey & closing");
  const bid = S.createSurvey({ title: "เฉพาะสาขาสอง", branchId: b2, questions: [{ kind: "text", label: "x" }] }, admin);
  ok("a person of another branch cannot answer", throwsCode(() => S.submitAnswers(bid, a, { [S.questionsOf(bid)[0].id]: "x" })) === "not_audience");
  ok("…and does not see it in their list", !S.listForUser(a).some((s) => s.id === bid) && S.listForUser(c).some((s) => s.id === bid));
  S.closeSurvey(id);
  ok("closed → no more answers", throwsCode(() => S.submitAnswers(id, a, { [q[0].id]: "ไม่ไป" })) === "closed" && S.pendingCount(b) === 1 /* only the anonymous survey is left */);
  S.reopenSurvey(id);
  ok("reopened → answers accepted again", throwsCode(() => S.submitAnswers(id, a, { [q[0].id]: "ไม่ไป" })) === "");
  db.prepare("UPDATE surveys SET closes_on = '2020-01-01' WHERE id = ?").run(id);
  ok("a survey past its last day is closed by itself", throwsCode(() => S.submitAnswers(id, a, { [q[0].id]: "ไป" })) === "closed");

  console.log("delete");
  const del = S.createSurvey({ title: "ทดสอบลบ", closesOn: new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10), questions: [{ kind: "single", label: "x", options: ["a", "b"] }] }, admin);
  S.submitAnswers(del, a, { [S.questionsOf(del)[0].id]: "a" });
  db.prepare("INSERT INTO payment_reminders (kind, ref_id, day) VALUES ('survey_due', ?, '2026-12-16')").run(del);
  S.deleteSurvey(del);
  const left = (t: string, w: string) => (db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE ${w}`).get(del) as { n: number }).n;
  ok("deleting removes the survey, questions, answers, responses and reminder marks", !S.getSurvey(del) && left("survey_questions", "survey_id = ?") === 0 && left("survey_responses", "survey_id = ?") === 0 && left("payment_reminders", "kind = 'survey_due' AND ref_id = ?") === 0 && (db.prepare("SELECT COUNT(*) n FROM survey_answers").get() as { n: number }).n > 0);
  ok("other surveys are untouched", !!S.getSurvey(id) && S.questionsOf(id).length === 4);
  ok("deleting a missing survey is a not_found", throwsCode(() => S.deleteSurvey(del)) === "not_found");

  // making a named survey secret afterwards: names vanish from results, one way
  const sec = S.createSurvey({ title: "ลับภายหลัง", questions: [{ kind: "single", label: "ไปไหม", options: ["ไป", "ไม่ไป"] }] }, admin);
  S.submitAnswers(sec, a, { [S.questionsOf(sec)[0].id]: "ไป" });
  const before = S.resultsOf(sec);
  ok("named survey shows who answered", before.questions[0].kind === "single" && before.questions[0].options[0].names.length === 1);
  S.makeSurveyAnonymous(sec);
  const after = S.resultsOf(sec);
  ok("after making it secret: counts stay, names and the not-answered list are gone", after.survey.anonymous && after.questions[0].kind === "single" && after.questions[0].options[0].count === 1 && after.questions[0].options[0].names.length === 0 && after.notResponded.length === 0);
  ok("making a missing survey secret is a not_found", throwsCode(() => S.makeSurveyAnonymous(999999)) === "not_found");

  // details can be filled in / changed afterwards
  S.updateSurveyDetails(sec, { description: "  วันที่ 20 ธ.ค. เวลา 18:00 น.  ", closesOn: "2099-01-01" });
  const upd = S.getSurvey(sec)!;
  ok("update details: description trimmed, closing date set", upd.description === "วันที่ 20 ธ.ค. เวลา 18:00 น." && upd.closesOn === "2099-01-01");
  S.updateSurveyDetails(sec, { closesOn: null });
  ok("update details: clearing the date keeps the description", S.getSurvey(sec)!.closesOn === null && S.getSurvey(sec)!.description.length > 0);
  ok("update details: past date refused, missing survey not_found", throwsCode(() => S.updateSurveyDetails(sec, { closesOn: "2020-01-01" })) === "invalid_date" && throwsCode(() => S.updateSurveyDetails(999999, { description: "x" })) === "not_found");

  // hand-picked audience
  const pick = S.createSurvey({ title: "เฉพาะบางคน", userIds: [a], questions: [{ kind: "single", label: "ไปไหม", options: ["ไป", "ไม่ไป"] }] }, admin);
  ok("picked audience: audience is exactly the invitees", S.audienceOf(pick, null).length === 1 && S.audienceOf(pick, null)[0] === a && S.getSurvey(pick)!.custom);
  ok("picked audience: invitee sees it, others do not", S.listForUser(a).some((x) => x.id === pick) && !S.listForUser(b).some((x) => x.id === pick));
  ok("picked audience: a non-invitee cannot answer", throwsCode(() => S.submitAnswers(pick, b, { [S.questionsOf(pick)[0].id]: "ไป" })) === "not_audience");
  S.submitAnswers(pick, a, { [S.questionsOf(pick)[0].id]: "ไป" });
  ok("picked audience: results count only the invitees", S.resultsOf(pick).audience === 1 && S.resultsOf(pick).responded === 1);
  ok("picked audience: no active invitee found is refused", throwsCode(() => S.createSurvey({ title: "ว่าง", userIds: [999999], questions: [{ kind: "text", label: "x" }] }, admin)) === "no_audience");

  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nALL PASS");
})();
