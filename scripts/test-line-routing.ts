// LINE destinations + routing (owner 2026-12-13). Run: node --import tsx scripts/test-line-routing.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-line-routing.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const R = await import("../src/lib/line-routing");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const b1 = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('a','A')").run().lastInsertRowid);
  const b2 = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('b','B')").run().lastInsertRowid);
  const G1 = "C" + "1".repeat(32), G2 = "C" + "2".repeat(32);

  ok("no route → the old setting is used", JSON.stringify(R.routeFor("ot.request", b1, () => ["Cold", " ", null])) === JSON.stringify({ ids: ["Cold"], source: "legacy" }));
  R.noteGroupJoined(G1, "กลุ่มพนักงาน");
  R.noteGroupJoined(G2, "");
  ok("a joined group registers itself with its name", R.listDestinations().length === 2 && R.listDestinations().find((d) => d.lineId === G1)?.name === "กลุ่มพนักงาน");
  R.noteGroupJoined(G2, "ชื่อใหม่");
  ok("a name is filled in once, never overwritten", R.listDestinations().find((d) => d.lineId === G2)?.name === "ชื่อใหม่");
  R.noteGroupJoined(G1, "ชื่ออื่น");
  ok("an existing name is kept", R.listDestinations().find((d) => d.lineId === G1)?.name === "กลุ่มพนักงาน");
  const d1 = R.listDestinations().find((d) => d.lineId === G1)!.id, d2 = R.listDestinations().find((d) => d.lineId === G2)!.id;

  R.setRoute("ot.request", 0, [d1]);
  ok("company-wide route beats the old setting", R.routeFor("ot.request", b1, () => ["Cold"]).ids.join() === G1 && R.routeFor("ot.request", b1).source === "company");
  R.setRoute("ot.request", b2, [d2]);
  ok("a branch route beats the company route", R.routeFor("ot.request", b2).ids.join() === G2 && R.routeFor("ot.request", b2).source === "branch" && R.routeFor("ot.request", b1).ids.join() === G1);
  R.setRoute("ot.request", b2, [d1, d2, d2]);
  ok("several destinations, no duplicates", R.routeFor("ot.request", b2).ids.length === 2);
  R.setRoute("ot.request", b2, []);
  ok("an empty list removes the branch route", R.routeFor("ot.request", b2).source === "company");
  R.setRoute("ot.request", 0, []);
  ok("…and the company route → back to the old setting", R.routeFor("ot.request", b1, () => ["Cold"]).source === "legacy");

  R.setRoute("pr.combined", 0, [d1]);
  R.noteGroupLeft(G1);
  ok("a group the bot left is marked", R.listDestinations().find((d) => d.lineId === G1)?.botIn === false);
  db.prepare("DELETE FROM line_destinations WHERE id = ?").run(d1);
  ok("deleting a destination removes its routes", R.allRoutes().length === 0);
  ok("every event has a unique key", new Set(R.EVENTS.map((e) => e.key)).size === R.EVENTS.length);
  cleanup();
  if (failed) { console.error(`${failed} failed`); process.exit(1); }
  console.log("all passed");
})();
