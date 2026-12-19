import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser, canModule } from "@/lib/auth";
import { getDb, logPersonaAction } from "@/lib/db";
import { listCategories, categoryScope, setCategoryForBranch, createCategory, CATEGORY_LOCKED_CODES } from "@/lib/accounta-db";

// GET  ?branch_id=N → every category the branch can see with its own name / hidden flag (owner 2026-12-19)
// POST {action:"set", branch_id, category_id, alias?, hidden?} · {action:"create", branch_id, name} · {action:"remove", branch_id, category_id} (a branch's own category only)
function guard() {
  const u = getSessionUser();
  if (!u) return { err: NextResponse.json({ error: "unauthenticated" }, { status: 401 }) };
  if (!canModule(u, "accounta.manage")) return { err: NextResponse.json({ error: "forbidden" }, { status: 403 }) };
  return { u };
}

function view(branchId: number) {
  const sc = categoryScope();
  return listCategories()
    .filter((c) => sc.only[c.name] == null || sc.only[c.name] === branchId)
    .map((c) => ({ id: c.id, code: c.code, name: c.name, alias: sc.alias[branchId]?.[c.name] ?? "", hidden: (sc.hidden[branchId] ?? []).includes(c.name), own: sc.only[c.name] === branchId, locked: !!c.code && CATEGORY_LOCKED_CODES.has(c.code) }));
}

export async function GET(req: Request) {
  const g = guard(); if (g.err) return g.err;
  const branchId = Number(new URL(req.url).searchParams.get("branch_id"));
  if (!Number.isInteger(branchId) || branchId <= 0) return NextResponse.json({ error: "invalid_branch" }, { status: 400 });
  return NextResponse.json({ ok: true, categories: view(branchId) });
}

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("set"), branch_id: z.number().int().positive(), category_id: z.number().int().positive(), alias: z.string().max(80).nullable().optional(), hidden: z.boolean().optional() }),
  z.object({ action: z.literal("create"), branch_id: z.number().int().positive(), name: z.string().trim().min(1).max(80) }),
  z.object({ action: z.literal("remove"), branch_id: z.number().int().positive(), category_id: z.number().int().positive() })
]);

export async function POST(req: Request) {
  const g = guard(); if (g.err) return g.err;
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  const d = p.data;
  const db = getDb();
  if (!db.prepare("SELECT 1 FROM branches WHERE id = ?").get(d.branch_id)) return NextResponse.json({ error: "invalid_branch" }, { status: 400 });
  try {
    if (d.action === "set") setCategoryForBranch(d.branch_id, d.category_id, { alias: d.alias, hidden: d.hidden });
    else if (d.action === "create") createCategory({ name: d.name, branchId: d.branch_id });
    else {
      const c = db.prepare("SELECT id, branch_id FROM accounta_categories WHERE id = ?").get(d.category_id) as { id: number; branch_id: number | null } | undefined;
      if (!c || c.branch_id !== d.branch_id) return NextResponse.json({ error: "not_own_category" }, { status: 400 });
      // never deleted (documents may carry the name): taken out of every picker instead
      db.prepare("UPDATE accounta_categories SET active = 0 WHERE id = ?").run(d.category_id);
    }
  } catch (e) {
    const m = e instanceof Error ? e.message : "";
    if (m === "locked") return NextResponse.json({ error: "locked", message: "หมวดนี้ระบบใช้คำนวณ ซ่อนไม่ได้ (เปลี่ยนชื่อเรียกได้)" }, { status: 400 });
    if (m === "name_taken") return NextResponse.json({ error: "name_taken", message: "มีหมวดชื่อนี้อยู่แล้ว" }, { status: 400 });
    if (m === "other_branch" || m === "not_found") return NextResponse.json({ error: m }, { status: 400 });
    throw e;
  }
  logPersonaAction(g.u.id, "accounta.category_branch", d.branch_id);
  return NextResponse.json({ ok: true, categories: view(d.branch_id) });
}
