// Files attached to a memo / PR quotation comparison — Run: node --import tsx scripts/test-purchase-files.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-purchase-files.db");
const ROOT = path.join(process.cwd(), "data", "test-purchase-files-root");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } fs.rmSync(ROOT, { recursive: true, force: true }); }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP; process.env.PURCHASING_DATA_ROOT = ROOT;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const Q = await import("../src/lib/quotes");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const thr = (f: () => unknown) => { try { f(); return null; } catch (e) { return (e as { code?: string }).code ?? "err"; } };

  const b = Number(db.prepare("INSERT INTO branches (slug,name) VALUES ('nama','NAMA')").run().lastInsertRowid);
  const u = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('a','x','a','super_admin','active')").run().lastInsertRowid);
  const v = { userId: u, role: "super_admin", isCLevel: false, adminBranchIds: [b] } as never;
  const memo = Number(db.prepare("INSERT INTO memos (memo_no, branch_id, author_id, status, subject) VALUES ('M-1', ?, ?, 'draft', 's')").run(b, u).lastInsertRowid);
  const qid = Q.saveQuote("memo", memo, { vendorName: "A Co", amount: 100, priceScore: 50, benefitScore: 50 }, v);

  const png = Buffer.from("89504e470d0a1a0a", "hex");
  const fq = Q.addFile("memo", memo, qid, png, "image/png", "A Co", v);
  const fg = Q.addFile("memo", memo, null, Buffer.from("%PDF-1.4"), "application/pdf", "spec", v);
  const files = Q.getCompare("memo", memo).files;
  ok("both files are listed, one on the quote and one general", files.length === 2 && files.find((f) => f.id === fq)?.quoteId === qid && files.find((f) => f.id === fg)?.quoteId === null);
  ok("the file is stored on disk", fs.existsSync(Q.getFile(fq)!.path));
  ok("an unsupported type is refused", thr(() => Q.addFile("memo", memo, null, Buffer.from("x"), "application/zip", "", v)) === "invalid");
  ok("an empty / oversized file is refused", thr(() => Q.addFile("memo", memo, null, Buffer.alloc(0), "image/png", "", v)) === "invalid" && thr(() => Q.addFile("memo", memo, null, Buffer.alloc(Q.FILE_MAX_BYTES + 1), "image/png", "", v)) === "invalid");
  ok("a quote of another request is refused", thr(() => Q.addFile("memo", memo, 99999, png, "image/png", "", v)) === "not_found");

  // converting the memo into a PR copies the files and remaps the quote
  const pr = Number(db.prepare("INSERT INTO purchase_requests (pr_no, branch_id, kind, category, title, requested_by, status, total) VALUES ('P-1', ?, 'opex', 'x', 't', ?, 'draft', 100)").run(b, u).lastInsertRowid);
  Q.copyCompare(memo, pr);
  const pf = Q.getCompare("pr", pr);
  const newQ = pf.quotes[0]?.id;
  ok("the PR carries both files", pf.files.length === 2 && pf.files.some((f) => f.quoteId === newQ) && pf.files.some((f) => f.quoteId === null));
  ok("…as separate copies on disk", Q.getFile(pf.files[0].id)!.path !== Q.getFile(fq)!.path && fs.existsSync(Q.getFile(pf.files[0].id)!.path));

  // removing
  const p1 = Q.getFile(fg)!.path;
  Q.deleteFile(fg, v);
  ok("deleting removes the row and the file", Q.getCompare("memo", memo).files.length === 1 && !fs.existsSync(p1));
  const p2 = Q.getFile(fq)!.path;
  Q.deleteQuote("memo", memo, qid, v);
  ok("deleting a quote deletes its files", Q.getCompare("memo", memo).files.length === 0 && !fs.existsSync(p2));
  ok("the PR's copies are untouched", Q.getCompare("pr", pr).files.length === 2);

  // once sent, nobody edits the files
  db.prepare("UPDATE memos SET status = 'pending' WHERE id = ?").run(memo);
  ok("a sent memo cannot take new files", thr(() => Q.addFile("memo", memo, null, png, "image/png", "", v)) !== null);

  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall checks passed");
})();
