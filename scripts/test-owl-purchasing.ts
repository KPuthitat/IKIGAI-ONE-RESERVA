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
  ok("owner binds the group to NAMA", String(await S.handleGroupMessage({ groupId: G, lineUserId: "Uowner", text: "ตั้งกลุ่มจัดซื้อ NAMA", mentionedSelf: true, secret: SECRET })).includes("NAMA PASTA") && O.purchasingGroupBranch(G) === B1);

  console.log("\nvendor matching:");
  ok("exact", (O.matchVendor(B1, "freshket") as { name: string }).name === "Freshket");
  ok("company words ignored (partial)", (O.matchVendor(B1, "ศรีราชาโชคสำราญ") as { name: string }).name.includes("ศรีราชา"));
  ok("another branch's vendor is not matched", O.matchVendor(B1, "Jagota") === "none");
  ok("order-like text is detected, chatter is not", O.looksLikeOrder(TEXT) && !O.looksLikeOrder("สวัสดีครับ\nวันนี้ฝนตก"));

  console.log("\norder:");
  const call = (line: string, p: Parameters<typeof O.handleOrderMessage>[0]["parse"] = parsed()) => O.handleOrderMessage({ groupId: G, lineUserId: line, text: TEXT, secret: SECRET, today: "2026-12-07", parse: p });
  ok("a staff member without the right is refused", String(await call("Ustaff")).includes("มีสิทธิ์คีย์ PR"));
  ok("a stranger is refused", String(await call("Unknown")).includes("มีสิทธิ์คีย์ PR"));
  ok("an admin of ANOTHER branch is refused", String(await call("Uother")).includes("มีสิทธิ์คีย์ PR"));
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

  console.log(`\n${passed} passed, ${failed} failed`);
  cleanup();
  process.exit(failed ? 1 : 0);
})();
