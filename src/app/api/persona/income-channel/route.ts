import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser, userHasBranch } from "@/lib/auth";
import { getDb, logPersonaAction } from "@/lib/db";
import { createIncomeChannel } from "@/lib/accounta-db";

// POST /api/persona/income-channel  body { name }
// Staff closing the shift can add a payment channel the branch is missing (e.g. a new card network). It is the
// same branch channel the ACCOUNTA รายรับ ledger reads, so the day's amount posts there by channel name
// automatically (owner 2026-12-19). An existing name is reused (reactivated), never duplicated.

const Body = z.object({ name: z.string().trim().min(2).max(40) });

export async function POST(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (!user.activeBranchId || !userHasBranch(user, user.activeBranchId)) return NextResponse.json({ error: "branch_forbidden" }, { status: 403 });
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "invalid_name" }, { status: 400 });
  const name = parsed.data.name.replace(/\s+/g, " ");
  const id = createIncomeChannel({ name, branchId: user.activeBranchId, showOnClose: true });
  // a channel that existed but was hidden from the close comes back onto it
  const row = getDb().prepare(
    "UPDATE accounta_income_channels SET active = 1, show_on_close = 1 WHERE id = ? RETURNING id, name, is_credit"
  ).get(id) as { id: number; name: string; is_credit: number };
  logPersonaAction(user.id, "income_channel.add", id);
  return NextResponse.json({ ok: true, channel: row });
}
