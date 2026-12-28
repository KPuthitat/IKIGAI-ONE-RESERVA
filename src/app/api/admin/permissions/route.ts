import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { PERMISSIONS } from "@/lib/permissions-catalog";
import { addOverride, effectiveFor, holdersOf, listOverrides, PermError, policyConfigured, policyOf, revokeOverride, savePolicy } from "@/lib/permissions";
import { checkPin } from "@/lib/pr-authority-admin";

// Permissions by position (owner only, owner 2026-12-27). GET → the catalog, every saved policy, the exceptions, and the staff list.
// GET ?holders=<key> → who holds that permission · GET ?person=<id> → what that person can do.
// POST {action: save_policy | add_override | revoke_override | verify_pin} — every change needs the owner's PIN.
export const dynamic = "force-dynamic";
const Pos = z.object({ allowed: z.boolean().optional(), limit: z.union([z.number(), z.string(), z.null()]).optional(), scope: z.string().optional(), roundBound: z.boolean().optional() });
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("save_policy"), key: z.string().max(60), pin: z.string().max(10), rows: z.record(z.string(), Pos) }),
  z.object({ action: z.literal("add_override"), pin: z.string().max(10), userId: z.number().int().positive(), key: z.string().max(60), effect: z.enum(["grant", "deny"]), limit: z.number().min(0).nullable().optional(),
    scope: z.enum(["own_branch", "all"]).optional(), roundBound: z.boolean().optional(), reason: z.string().max(300), expiresAt: z.string().nullable().optional() }),
  z.object({ action: z.literal("revoke_override"), pin: z.string().max(10), id: z.number().int().positive() }),
  z.object({ action: z.literal("verify_pin"), pin: z.string().max(10) })
]);

function owner() {
  const u = getSessionUser();
  if (!u) return { error: NextResponse.json({ error: "unauthenticated" }, { status: 401 }) };
  if (u.role !== "super_admin") return { error: NextResponse.json({ error: "forbidden", message: "เฉพาะเจ้าของระบบ" }, { status: 403 }) };
  return { u };
}
const fail = (e: unknown) => { if (e instanceof PermError) return NextResponse.json({ error: e.code, message: e.message }, { status: e.code === "not_found" ? 404 : e.code === "forbidden" ? 403 : 400 }); throw e; };

export async function GET(req: Request) {
  const g = owner(); if ("error" in g) return g.error;
  const q = new URL(req.url).searchParams;
  try {
    if (q.get("holders")) return NextResponse.json({ ok: true, holders: holdersOf(q.get("holders") ?? "") });
    if (q.get("person")) return NextResponse.json({ ok: true, effective: effectiveFor(Number(q.get("person"))) });
    const policies = Object.fromEntries(PERMISSIONS.map((p) => [p.key, { configured: policyConfigured(p.key), rows: policyOf(p.key) }]));
    const staff = (getDb().prepare("SELECT id, display_name, title_prefix FROM users WHERE status NOT IN ('disabled','resigned','terminated') AND role IN ('staff','admin','super_admin') AND COALESCE(is_test_account, 0) = 0 ORDER BY display_name").all() as Array<{ id: number; display_name: string; title_prefix: string | null }>)
      .map((s) => ({ id: s.id, name: `${s.title_prefix ?? ""}${s.display_name}` }));
    return NextResponse.json({ ok: true, permissions: PERMISSIONS, policies, overrides: listOverrides(), staff });
  } catch (e) { return fail(e); }
}

export async function POST(req: Request) {
  const g = owner(); if ("error" in g) return g.error;
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  const d = p.data;
  try {
    if (d.action === "verify_pin") { try { checkPin(g.u.id, d.pin); } catch (e) { throw new PermError("invalid", e instanceof Error ? e.message : "PIN ไม่ถูกต้อง"); } }
    else if (d.action === "save_policy") savePolicy(d.key, d.rows as never, g.u.id, d.pin);
    else if (d.action === "add_override") addOverride({ userId: d.userId, key: d.key, effect: d.effect, limit: d.limit, scope: d.scope, roundBound: d.roundBound, reason: d.reason, expiresAt: d.expiresAt }, g.u.id, d.pin);
    else revokeOverride(d.id, g.u.id, d.pin);
    return NextResponse.json({ ok: true });
  } catch (e) { return fail(e); }
}
