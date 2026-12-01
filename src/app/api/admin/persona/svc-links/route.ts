import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser, userHasBranch } from "@/lib/auth";
import {
  canManageSvcLinks, createLink, deleteLink, getLink, listLinksForTarget, searchLinkablePeople,
  SvcLinkError, SVC_LINK_ERROR_TH, updateLink
} from "@/lib/svc-links";

// Cross-company SVC links for the ACTIVE branch as target (owner 2026-12-01).
//   GET            → links into this branch
//   GET ?q=GAF-05  → picker search (employee code / name; only code + name leave the other company)
//   POST / PATCH / DELETE → manage (target-company admins and super_admin only, enforced here AND in svc-links.ts)

const YMD = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

function gate() {
  const user = getSessionUser();
  if (!user) return { error: NextResponse.json({ error: "unauthenticated" }, { status: 401 }) } as const;
  const branchId = user.activeBranchId;
  if (!branchId || !userHasBranch(user, branchId)) return { error: NextResponse.json({ error: "no_active_branch" }, { status: 400 }) } as const;
  const actor = { id: user.id, role: user.role, adminBranchIds: user.adminBranchIds };
  if (!canManageSvcLinks(actor, branchId)) return { error: NextResponse.json({ error: "forbidden", message: SVC_LINK_ERROR_TH.forbidden }, { status: 403 }) } as const;
  return { user, branchId, actor } as const;
}

function fail(e: unknown) {
  if (e instanceof SvcLinkError) {
    const status = e.code === "forbidden" ? 403 : e.code === "not_found" ? 404 : 400;
    return NextResponse.json({ error: e.code, message: SVC_LINK_ERROR_TH[e.code] + (e.detail ? ` (${e.detail})` : "") }, { status });
  }
  throw e;
}

export async function GET(req: Request) {
  const g = gate(); if ("error" in g) return g.error;
  const q = new URL(req.url).searchParams.get("q");
  if (q != null) return NextResponse.json({ people: searchLinkablePeople(g.branchId, q) });
  return NextResponse.json({ links: listLinksForTarget(g.branchId) });
}

const Create = z.object({ userId: z.number().int().positive(), sourceBranchId: z.number().int().positive(), effectiveFrom: YMD, effectiveTo: YMD.nullable().optional(), note: z.string().max(300).nullable().optional() });
export async function POST(req: Request) {
  const g = gate(); if ("error" in g) return g.error;
  const p = Create.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid", message: SVC_LINK_ERROR_TH.invalid }, { status: 400 });
  try { const id = createLink({ ...p.data, targetBranchId: g.branchId }, g.actor); return NextResponse.json({ ok: true, id }); } catch (e) { return fail(e); }
}

const Patch = z.object({ id: z.number().int().positive(), effectiveFrom: YMD.optional(), effectiveTo: YMD.nullable().optional(), note: z.string().max(300).nullable().optional() });
export async function PATCH(req: Request) {
  const g = gate(); if ("error" in g) return g.error;
  const p = Patch.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid", message: SVC_LINK_ERROR_TH.invalid }, { status: 400 });
  const cur = getLink(p.data.id);
  if (!cur || cur.targetBranchId !== g.branchId) return NextResponse.json({ error: "not_found", message: SVC_LINK_ERROR_TH.not_found }, { status: 404 });
  try { const { id, ...patch } = p.data; updateLink(id, patch, g.actor); return NextResponse.json({ ok: true }); } catch (e) { return fail(e); }
}

export async function DELETE(req: Request) {
  const g = gate(); if ("error" in g) return g.error;
  const id = Number(new URL(req.url).searchParams.get("id"));
  const cur = Number.isInteger(id) ? getLink(id) : null;
  if (!cur || cur.targetBranchId !== g.branchId) return NextResponse.json({ error: "not_found", message: SVC_LINK_ERROR_TH.not_found }, { status: 404 });
  try { deleteLink(id, g.actor); return NextResponse.json({ ok: true }); } catch (e) { return fail(e); }
}
