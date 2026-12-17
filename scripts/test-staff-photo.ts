// Staff profile photos (owner 2026-12-17): type sniffing, save / replace / read / remove, and the org chart carrying the version stamp.
// Run: node --import tsx scripts/test-staff-photo.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-staff-photo.db");
const DIR = path.join(os.tmpdir(), `staff-photo-test-${process.pid}`);
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } fs.rmSync(DIR, { recursive: true, force: true }); }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP; process.env.STAFF_PHOTO_DIR = DIR;

const ls = () => (fs.existsSync(DIR) ? fs.readdirSync(DIR) : []);

(async () => {
  const { getDb } = await import("../src/lib/db");
  const P = await import("../src/lib/staff-photo");
  const O = await import("../src/lib/org-chart");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('c')").run().lastInsertRowid);
  const br = Number(db.prepare("INSERT INTO branches (slug, name, company_id) VALUES ('b','B',?)").run(co).lastInsertRowid);
  const u = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('a','x','สมชาย','staff','active')").run().lastInsertRowid);
  db.prepare("INSERT INTO user_branches (user_id, branch_id) VALUES (?, ?)").run(u, br);
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 2)]);

  ok("a JPEG and a PNG are recognised by content", P.sniffImage(jpeg) === "image/jpeg" && P.sniffImage(png) === "image/png");
  ok("a text file named like an image is refused", P.sniffImage(Buffer.from("<html>not an image at all</html>")) === null);
  const bad = await P.saveStaffPhoto(u, Buffer.from("hello world, not an image"));
  ok("saving a non-image is refused and stores nothing", !bad.ok && bad.error === "bad_type" && ls().length === 0);
  const big = await P.saveStaffPhoto(u, Buffer.concat([jpeg, Buffer.alloc(2 * 1024 * 1024)]));
  ok("an oversized file is refused", !big.ok && big.error === "too_large");
  const r1 = await P.saveStaffPhoto(u, jpeg);
  ok("a photo is saved and readable", r1.ok && (await P.readStaffPhoto(u))?.mime === "image/jpeg" && ls().length === 1);
  const r2 = await P.saveStaffPhoto(u, png);
  ok("replacing removes the old file and changes the version", r2.ok && r1.ok && r2.version !== r1.version && ls().length === 1 && (await P.readStaffPhoto(u))?.mime === "image/png");
  const node = O.addOrgPlacement(br, u, null);
  const placed = O.listBranchOrgPlacements(br).find((p) => p.nodeId === node);
  ok("the org chart carries the version stamp, never the path", !!placed && placed.photo === (r2.ok ? r2.version : "") && !String(placed.photo).includes("/"));
  await P.removeStaffPhoto(u);
  ok("removing deletes the file and the stamp", (await P.readStaffPhoto(u)) === null && ls().length === 0 && O.listBranchOrgPlacements(br)[0].photo === null);
  db.prepare("UPDATE users SET photo_path = '../../etc/passwd' WHERE id = ?").run(u);
  ok("a tampered stored path cannot leave the photo folder", (await P.readStaffPhoto(u)) === null);

  cleanup();
  if (failed) { console.error(`${failed} failed`); process.exit(1); }
  console.log("all passed");
})();
