// นกฮูกจัดซื้อ: tagged order list in a purchasing group → confirm card → DRAFT PRs per vendor (owner 2026-12-07).
// Run:  node --import tsx scripts/test-owl-purchasing.ts
import fs from "node:fs";
import path from "node:path";

const TMP = path.join(process.cwd(), "data", "test-owl-purchasing.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup();
fs.mkdirSync(path.dirname(TMP), { recursive: true });
process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const O = await import("../src/lib/owl-purchasing");
  const S = await import("../src/lib/owl-secretary");
  const db = getDb();
  let passed = 0, failed = 0;
  const ok = (n: string, c: boolean) => { if (c) { passed++; console.log(`  ✓ ${n}`); } else { failed++; console.error(`  ✗ FAIL: ${n}`); } };

  const B1 = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('nama','NAMA PASTA')").run().lastInsertRowid);
  const B2 = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('hypo','HYPO')").run().lastInsertRowid);
  const mk = (name: string, role: string, line: string, b: number, admin: number) => {
    const id = Number(db.prepare("INSERT INTO users (username, password_hash, display_name, role, status, line_user_id) VALUES (?, 'x', ?, ?, 'active', ?)").run(name, name, role, line).lastInsertRowid);
    db.prepare("INSERT INTO user_branches (user_id, branch_id, is_admin) VALUES (?,?,?)").run(id, b, admin); return id;
  };
  mk("owner", "super_admin", "Uowner", B1, 1);
  mk("boss", "admin", "Uboss", B1, 1);
  mk("staff", "staff", "Ustaff", B1, 0);
  mk("otherboss", "admin", "Uother", B2, 1);
  db.prepare("INSERT OR IGNORE INTO accounta_categories (code, name) VALUES ('GD', 'ต้นทุนสินค้า/วัตถุดิบ')").run();
  const sup = (b: number, n: string) => Number(db.prepare("INSERT INTO inventa_suppliers (branch_id, name) VALUES (?,?)").run(b, n).lastInsertRowid);
  sup(B1, "Freshket"); sup(B1, "Freshvalue"); sup(B1, "หมูพารวย"); sup(B1, "บริษัท ศรีราชาโชคสำราญ จำกัด"); sup(B2, "Jagota");

  const G = "C" + "c".repeat(32), SECRET = "secret";
  const TEXT = "สั่งของ7/12/26\n-Freshket =1,870บาท\n-มะนาว200=700บาท\n  Freshvalue\n-คอหมู 5โล=1,350\n  หมูพารวย\n-ทิชชู่4 ลัง=3,840\n ศรีราชาโชคสำราญ จำกัด\nทั้งหมด=7,760";
  const parsed = (extra: Array<{ vendor: string; item: string; qty: number; unit: string; total: number }> = []) => async () => ({
    date: "2026-12-07", statedTotal: 7760 + extra.reduce((s, l) => s + l.total, 0),
    lines: [
      { vendor: "Freshket", item: "ตามบิล", qty: 1, unit: "รายการ", total: 1870 },
      { vendor: "Freshvalue", item: "มะนาว", qty: 1, unit: "", total: 700 },
      { vendor: "หมูพารวย", item: "คอหมู", qty: 5, unit: "กก.", total: 1350 },
      { vendor: "ศรีราชาโชคสำราญ", item: "ทิชชู่", qty: 4, unit: "ลัง", total: 3840 }, ...extra ]
  });
  const flexData = (r: unknown, label: string) => {
    const f = (r as { flex: { contents: { footer: { contents: Array<{ action: { label: string; data: string } }> } } } }).flex;
    return f.contents.footer.contents.find((b) => b.action.label === label)!.action.data;
  };

  console.log("\nsetup:");
  ok("a non-owner cannot set a purchasing group", (await S.handleGroupMessage({ groupId: G, lineUserId: "Uboss", text: `ตั้งกลุ่มจัดซื้อ NAMA`, mentionedSelf: true, secret: SECRET }))?.toString().includes("เฉพาะเจ้าของ") === true);
  ok("unknown branch → asked", String(await S.handleGroupMessage({ groupId: G, lineUserId: "Uowner", text: "ตั้งกลุ่มจัดซื้อ", mentionedSelf: true, secret: SECRET })).includes("ระบุชื่อสาขา"));
  ok("owner binds the group to NAMA", String(await S.handleGroupMessage({ groupId: G, lineUserId: "Uowner", text: "ตั้งกลุ่มจัดซื้อ NAMA", mentionedSelf: true, secret: SECRET })).includes("NAMA PASTA") && O.purchasingGroupBranches(G).map((b) => b.id).join() === String(B1));

  console.log("\nvendor matching:");
  ok("exact", (O.matchVendor(B1, "freshket") as { name: string }).name === "Freshket");
  ok("company words ignored (partial)", (O.matchVendor(B1, "ศรีราชาโชคสำราญ") as { name: string }).name.includes("ศรีราชา"));
  ok("another branch's vendor is not matched", O.matchVendor(B1, "Jagota") === "none");
  ok("order-like text is detected, chatter is not", O.looksLikeOrder(TEXT) && !O.looksLikeOrder("สวัสดีครับ\nวันนี้ฝนตก"));

  console.log("\norder:");
  const call = (line: string, p: Parameters<typeof O.handleOrderMessage>[0]["parse"] = parsed()) => O.handleOrderMessage({ groupId: G, lineUserId: line, text: TEXT, secret: SECRET, today: "2026-12-07", parse: p });
  ok("a staff member without the right is refused", String(await call("Ustaff")).includes("มีสิทธิ์คีย์ใบขอซื้อ"));
  ok("a stranger is refused", String(await call("Unknown")).includes("มีสิทธิ์คีย์ใบขอซื้อ"));
  ok("an admin of ANOTHER branch is refused", String(await call("Uother")).includes("มีสิทธิ์คีย์ใบขอซื้อ"));
  const unk = await call("Uboss", parsed([{ vendor: "เฮงอนันต์", item: "กุ้ง", qty: 10, unit: "กก.", total: 3150 }]));
  ok("unknown vendor → ask back, nothing created", typeof unk === "string" && unk.includes("เฮงอนันต์") && (db.prepare("SELECT COUNT(*) n FROM purchase_requests").get() as { n: number }).n === 0);
  ok("a group that is not a purchasing group is ignored", (await O.handleOrderMessage({ groupId: "Cother", lineUserId: "Uboss", text: TEXT, secret: SECRET, parse: parsed() })) === undefined);
  ok("a bad number → ask back", String(await call("Uboss", async () => ({ date: null, statedTotal: null, lines: [{ vendor: "Freshket", item: "x", qty: 0, unit: "", total: 5 }] }))).includes("อ่านบางรายการไม่ได้"));

  const card = await call("Uboss");
  ok("a confirm card is returned", typeof card === "object" && card !== null);
  ok("preparing a card creates no PR", (db.prepare("SELECT COUNT(*) n FROM purchase_requests").get() as { n: number }).n === 0);
  const yes = flexData(card, "สร้าง PR ร่าง"), no = flexData(card, "ยกเลิก");

  console.log("\nconfirm:");
  ok("another person pressing → silent", O.handlePrPostback({ data: yes, groupId: G, lineUserId: "Uowner", secret: SECRET }) === null);
  ok("forged signature → silent", O.handlePrPostback({ data: yes.slice(0, -2) + "00", groupId: G, lineUserId: "Uboss", secret: SECRET }) === null);
  ok("expired", String(O.handlePrPostback({ data: yes, groupId: G, lineUserId: "Uboss", secret: SECRET, nowSec: Math.floor(Date.now() / 1000) + 400 })).includes("หมดอายุ"));
  const done = O.handlePrPostback({ data: yes, groupId: G, lineUserId: "Uboss", secret: SECRET });
  ok("confirm creates one draft PR per vendor (4)", String(done).includes("4 ใบ") && (db.prepare("SELECT COUNT(*) n FROM purchase_requests WHERE status = 'draft'").get() as { n: number }).n === 4);
  const pr = db.prepare("SELECT total, vendor_name, needed_date, requested_by FROM purchase_requests WHERE vendor_name = 'หมูพารวย'").get() as { total: number; needed_date: string };
  ok("amount and date carried (1,350, 2026-12-07)", pr.total === 1350 && pr.needed_date === "2026-12-07");
  ok("unit price = total / qty (270)", (db.prepare("SELECT unit_price FROM purchase_request_items i JOIN purchase_requests p ON p.id = i.pr_id WHERE p.vendor_name = 'หมูพารวย'").get() as { unit_price: number }).unit_price === 270);
  ok("pressing twice never creates twins", String(O.handlePrPostback({ data: yes, groupId: G, lineUserId: "Uboss", secret: SECRET })).includes("ดำเนินการไปแล้ว") && (db.prepare("SELECT COUNT(*) n FROM purchase_requests").get() as { n: number }).n === 4);
  const card2 = await call("Uboss");
  const reply = O.handlePrPostback({ data: flexData(card2, "ยกเลิก"), groupId: G, lineUserId: "Uboss", secret: SECRET });
  ok("cancel button creates nothing", String(reply).includes("ยกเลิกแล้ว") && (db.prepare("SELECT COUNT(*) n FROM purchase_requests").get() as { n: number }).n === 4);
  ok("a cancelled card cannot be confirmed afterwards", String(O.handlePrPostback({ data: flexData(card2, "สร้าง PR ร่าง"), groupId: G, lineUserId: "Uboss", secret: SECRET })).includes("ดำเนินการไปแล้ว"));

  console.log("\none central group for two branches:");
  const G2 = "C" + "d".repeat(32);
  const setMsg = String(await S.handleGroupMessage({ groupId: G2, lineUserId: "Uowner", text: "ตั้งกลุ่มจัดซื้อ นามะ ไฮโป", mentionedSelf: true, secret: SECRET }));
  ok("owner binds NAMA and HYPO with Thai nicknames", O.purchasingGroupBranches(G2).map((b) => b.id).join() === `${B1},${B2}` && setMsg.includes("สาขาในกลุ่มนี้"));
  ok("an unknown branch word is refused", String(await S.handleGroupMessage({ groupId: G2, lineUserId: "Uowner", text: "ตั้งกลุ่มจัดซื้อ ภูเก็ต", mentionedSelf: true, secret: SECRET })).includes("ไม่แน่ใจ"));
  const c2 = (line: string, text = TEXT, p: Parameters<typeof O.handleOrderMessage>[0]["parse"] = parsed()) => O.handleOrderMessage({ groupId: G2, lineUserId: line, text, secret: SECRET, today: "2026-12-07", parse: p });
  const hdr = (r: unknown) => JSON.stringify(r);
  ok("NAMA's admin, no branch written → NAMA card", hdr(await c2("Uboss")).includes("NAMA PASTA"));
  const hy = await c2("Uother");
  ok("HYPO's admin, no branch written → HYPO (its vendors only: NAMA's vendors are unknown there)", typeof hy === "string" && hy.includes("ไม่พบในรายชื่อ"));
  ok("owner (all branches) without a branch → asked which", String(await c2("Uowner")).includes("สั่งของสาขาไหน"));
  ok("owner naming นามะ → NAMA card", hdr(await c2("Uowner", "สั่งของ นามะ\n" + TEXT)).includes("NAMA PASTA"));
  ok("NAMA's admin naming ไฮโป → refused (no right there)", String(await c2("Uboss", "สั่งของ ไฮโป\n" + TEXT)).includes("ไม่มีสิทธิ์คีย์ใบขอซื้อของสาขา HYPO"));
  ok("two branches in one message → asked to split", String(await c2("Uowner", "นามะ ไฮโป\n" + TEXT)).includes("แยกส่งทีละสาขา"));
  ok("a stranger is refused in the shared group", String(await c2("Unknown")).includes("มีสิทธิ์คีย์ใบขอซื้อ"));
  const cc = await c2("Uowner", "สั่งของ นามะ\n" + TEXT);
  O.handlePrPostback({ data: flexData(cc, "สร้าง PR ร่าง"), groupId: G2, lineUserId: "Uowner", secret: SECRET });
  ok("a PR made from the shared group belongs to the named branch", (db.prepare("SELECT COUNT(*) n FROM purchase_requests WHERE branch_id = ? AND requested_by = (SELECT id FROM users WHERE line_user_id = 'Uowner')").get(B1) as { n: number }).n === 4);
  await S.handleGroupMessage({ groupId: G2, lineUserId: "Uowner", text: "เลิกกลุ่มจัดซื้อ ไฮโป", mentionedSelf: true, secret: SECRET });
  ok("a branch can be taken out of the group", O.purchasingGroupBranches(G2).map((b) => b.id).join() === String(B1));

  console.log("\nPO issued → central group + supplier group:");
  const N = await import("../src/lib/purchase-notify");
  const P = await import("../src/lib/purchasing");
  const G3 = "C" + "e".repeat(32);
  db.prepare("UPDATE inventa_suppliers SET line_group_id = ? WHERE branch_id = ? AND name = 'Freshket'").run(G3, B1);
  const prId = (db.prepare("SELECT id FROM purchase_requests WHERE vendor_name = 'Freshket' AND branch_id = ? ORDER BY id LIMIT 1").get(B1) as { id: number }).id;
  const prRow = P.getPr(prId)!;
  ok("the central groups of the branch are found", N.purchasingGroupsOfBranch(B1).includes(G) && N.purchasingGroupsOfBranch(B1).includes(G2) && N.purchasingGroupsOfBranch(B2).length === 0);
  ok("the supplier's group is found", N.supplierGroupForPo(prRow, "Freshket")?.groupId === G3);
  ok("a PO issued to a different vendor name never goes to the old vendor's group", N.supplierGroupForPo(prRow, "ร้านอื่น") === null);
  db.prepare("UPDATE inventa_suppliers SET line_group_id = NULL WHERE name = 'Freshket'").run();
  ok("no group set → quiet skip", N.supplierGroupForPo(prRow, "Freshket") === null);
  const flex = JSON.stringify(N.supplierPoFlex({ poNo: "PO-2026-0001", branchName: "NAMA PASTA", vendorName: "Freshket", items: P.listItems(prId), expectedDate: "2026-12-08", note: "ส่งก่อน 10:00" }));
  ok("the supplier card lists items, date and note", flex.includes("ตามบิล") && flex.includes("2026-12-08") && flex.includes("ส่งก่อน 10:00") && flex.includes("PO-2026-0001"));
  ok("the supplier card has no price, total or internal link", !flex.includes("1870") && !flex.includes("฿") && !flex.includes("/admin/") && !flex.includes("uri"));

  console.log("\nask the vendor, then a link to that vendor's item list:");
  const say = (line: string, text: string, g = G2) => O.handleOrderMessage({ groupId: g, lineUserId: line, text, secret: SECRET, today: "2026-12-07", parse: parsed() });
  const asks = () => (db.prepare("SELECT COUNT(*) n FROM owl_pr_asks").get() as { n: number }).n;
  const fk = (db.prepare("SELECT id FROM inventa_suppliers WHERE branch_id = ? AND name = 'Freshket'").get(B1) as { id: number }).id;
  ok("free wording like 'นกฮูก สั่งแก๊สหน่อย' also opens the vendor question", String(await say("Uboss", "นกฮูก สั่งแก๊สหน่อย")).includes("เจ้าไหน") && asks() === 1);
  db.prepare("DELETE FROM owl_pr_asks").run();
  ok("a question about past orders is not an order request", O.isOrderIntent("สั่งซื้อเดือนนี้ไปเท่าไร") === false && O.isOrderIntent("สั่งของ") && O.isOrderIntent("จะสั่งกุ้ง"));
  ok("a plain chat is not touched", (await say("Uboss", "สวัสดีครับ วันนี้ฝนตก")) === undefined);
  ok("someone who may not key PRs is refused and no question is opened", String(await say("Ustaff", "สั่งของ")).includes("มีสิทธิ์คีย์ใบขอซื้อ") && asks() === 0);
  const q = await say("Uboss", "แจ้งสั่งของ");
  ok("'สั่งของ' → the bot asks which vendor", typeof q === "string" && q.includes("เจ้าไหน") && asks() === 1);
  ok("another person's tag is not taken as the answer", (await say("Uowner", "Freshket")) === undefined);
  ok("an unknown vendor → asked again, the question stays open", String(await say("Uboss", "ร้านลึกลับ")).includes("ไม่พบ vendor") && asks() === 1);
  const link = await say("Uboss", "Freshket");
  const lj = JSON.stringify(link);
  ok("the answer → a card with the link to that vendor's items", lj.includes(`/staff/purchasing?branch=${B1}&vendor=${fk}`) && lj.includes("เลือกสินค้า") && asks() === 0);
  ok("naming the vendor at once skips the question", JSON.stringify(await say("Uboss", "สั่งของ Freshket")).includes(`vendor=${fk}`) && asks() === 0);
  await say("Uboss", "สั่งของ");
  // branch question first (the owner may key both branches of the shared group)
  db.prepare("DELETE FROM owl_pr_asks").run();
  const G5 = "C" + "f".repeat(32);
  await S.handleGroupMessage({ groupId: G5, lineUserId: "Uowner", text: "ตั้งกลุ่มจัดซื้อ นามะ ไฮโป", mentionedSelf: true, secret: SECRET });
  const qb = await say("Uowner", "นกฮูก สั่งแก๊สหน่อย", G5);
  ok("a person who may key both branches is asked the branch first", typeof qb === "string" && qb.includes("สาขาไหน") && asks() === 1);
  ok("an unclear branch answer → asked again", String(await say("Uowner", "อะไรก็ได้", G5)).includes("ไม่แน่ใจว่าสาขาไหน"));
  const qv = await say("Uowner", "นามะ", G5);
  ok("a short tagged branch answer → the vendor question follows", typeof qv === "string" && qv.includes("NAMA PASTA") && qv.includes("เจ้าไหน"));
  ok("then the vendor answer → the card for that branch", JSON.stringify(await say("Uowner", "Freshket", G5)).includes(`branch=${B1}&vendor=${fk}`) && asks() === 0);
  await say("Uowner", "สั่งของ", G5);
  ok("branch and vendor in one reply → the card at once", JSON.stringify(await say("Uowner", "นามะ Freshket", G5)).includes(`branch=${B1}&vendor=${fk}`) && asks() === 0);
  await say("Uowner", "สั่งของ", G5);
  ok("'ยกเลิก' also closes the branch question", String(await say("Uowner", "ยกเลิก", G5)).includes("ยกเลิกแล้ว") && asks() === 0);
  await say("Uboss", "สั่งของ");
  ok("'ยกเลิก' closes the question", String(await say("Uboss", "ยกเลิก")).includes("ยกเลิกแล้ว") && asks() === 0);
  await say("Uboss", "สั่งของ");
  db.prepare("UPDATE owl_pr_asks SET created_at = datetime('now', '-30 minutes')").run();
  ok("an old question (10+ minutes) is no longer answered", (await say("Uboss", "Freshket")) === undefined);
  ok("a pasted order list still works beside the link flow", typeof (await say("Uboss", TEXT)) === "object");
  const inv = Number(db.prepare("INSERT INTO inventa_items (branch_id, name, unit, unit_cost, supplier_id, last_purchase_price) VALUES (?, 'มะนาว', 'กก.', 20, ?, 35)").run(B1, fk).lastInsertRowid);
  const cat = db.prepare(`SELECT i.id, i.name, COALESCE(i.unit, '') AS unit, COALESCE(NULLIF(i.last_purchase_price, 0), i.unit_cost, 0) AS price
        FROM inventa_items i JOIN inventa_suppliers s ON s.id = i.supplier_id AND s.branch_id = i.branch_id
        WHERE i.active = 1 AND i.branch_id = ? AND i.supplier_id = ? ORDER BY i.name COLLATE NOCASE`).all(B1, fk) as Array<{ id: number; price: number }>;
  ok("the item list query returns the vendor's items with the last purchase price", cat.length === 1 && cat[0].id === inv && cat[0].price === 35);

  console.log("\nanswers without the tag:");
  db.prepare("DELETE FROM owl_pr_asks").run();
  const quiet = (line: string, text: string, g = G5) => S.handleGroupMessage({ groupId: g, lineUserId: line, text, mentionedSelf: false, secret: SECRET });
  ok("no open question → untagged chatter is ignored", (await quiet("Uowner", "นามะ")) === null && (await quiet("Uowner", "สั่งของ")) === null);
  await say("Uowner", "สั่งแก๊สหน่อย", G5);
  ok("the bot asked the branch → the sender's untagged short answer is read", String(await quiet("Uowner", "ไฮโป")).includes("HYPO") && asks() === 1);
  ok("someone else's untagged message is not taken as the answer", (await quiet("Uboss", "Freshket")) === null);
  ok("untagged chatter that matches nothing → silent, the question stays open", (await quiet("Uowner", "ขอบคุณค่ะ")) === null && asks() === 1);
  ok("a long untagged message is ignored", (await quiet("Uowner", "Freshket " + "ก".repeat(90))) === null);
  ok("a vendor the branch does not have → silent", (await quiet("Uowner", "Freshket")) === null);
  db.prepare("INSERT INTO inventa_suppliers (branch_id, name) VALUES (?, 'แก๊สไทย')").run(B2);
  const gas = (db.prepare("SELECT id FROM inventa_suppliers WHERE name = 'แก๊สไทย'").get() as { id: number }).id;
  ok("untagged 'แก๊ส' → the card for HYPO's vendor", JSON.stringify(await quiet("Uowner", "แก๊ส")).includes(`branch=${B2}&vendor=${gas}`) && asks() === 0);
  await say("Uowner", "สั่งของ", G5);
  ok("untagged 'ยกเลิก' closes the question", String(await quiet("Uowner", "ยกเลิก")).includes("ยกเลิกแล้ว") && asks() === 0);
  await say("Uowner", "สั่งของ", G5);
  db.prepare("UPDATE owl_pr_asks SET created_at = datetime('now', '-30 minutes')").run();
  ok("an expired question no longer reads untagged messages", (await quiet("Uowner", "นามะ")) === null && O.hasOpenAsk(G5, "Uowner") === false);

  console.log(`\n${passed} passed, ${failed} failed`);
  cleanup();
  process.exit(failed ? 1 : 0);
})();
