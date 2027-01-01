import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser, userCanViewPayroll } from "@/lib/auth";
import { logPersonaAction } from "@/lib/db";
import { addManualSalaryChange, applySalaryChange, deleteSalaryChange, listSalaryHistory, SalaryHistoryError, SALARY_HISTORY_ERROR_TH } from "@/lib/salary-history";

// ประวัติการปรับเงินเดือน — payroll-access admins only (PDPA, same gate as the salary field itself).
//   GET             → the history, newest first
//   POST {…}        → add a PAST adjustment by hand (history only; the current salary is not changed)
//   DELETE ?row=<id>→ remove a hand-typed row (rows made by editing the salary stay as the audit trail)

function gate(idRaw: string) {
  const user = getSessionUser();
  if (!user) return { error: NextResponse.json({ error: "unauthenticated" }, { status: 401 }) } as const;
  if (!userCanViewPayroll(user)) return { error: NextResponse.json({ error: "forbidden" }, { status: 403 }) } as const;
  const id = Number(idRaw);
  if (!Number.isInteger(id) || id <= 0) return { error: NextResponse.json({ error: "invalid_id" }, { status: 400 }) } as const;
  return { user, id } as const;
}

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const g = gate(params.id); if ("error" in g) return g.error;
  return NextResponse.json({ ok: true, history: listSalaryHistory(g.id) });
}

const Post = z.object({
  kind: z.enum(["monthly", "hourly"]),
  old_amount: z.number().min(0).max(10_000_000).nullable().optional(),
  new_amount: z.number().positive().max(10_000_000),
  effective_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reason: z.string().max(300).nullable().optional()
});

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const g = gate(params.id); if ("error" in g) return g.error;
  const p = Post.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ ok: false, error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  try {
    const rid = addManualSalaryChange({ userId: g.id, kind: p.data.kind, oldAmount: p.data.old_amount ?? null, newAmount: p.data.new_amount, effectiveDate: p.data.effective_date, reason: p.data.reason, byUserId: g.user.id });
    logPersonaAction(g.user.id, "salary_history.add", rid);
    return NextResponse.json({ ok: true, history: listSalaryHistory(g.id) });
  } catch (e) {
    if (e instanceof SalaryHistoryError) return NextResponse.json({ ok: false, error: e.code, message: SALARY_HISTORY_ERROR_TH[e.code] }, { status: e.code === "not_found" ? 404 : 400 });
    throw e;
  }
}

const Apply = z.object({ row: z.number().int().positive() });

/** PUT {row} → make that (newest) recorded adjustment the current pay rate and refresh the draft pay lines it touches. */
export async function PUT(req: Request, { params }: { params: { id: string } }) {
  const g = gate(params.id); if ("error" in g) return g.error;
  const p = Apply.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ ok: false, error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  try {
    const r = applySalaryChange(p.data.row, g.id);
    logPersonaAction(g.user.id, "salary_history.apply", p.data.row);
    return NextResponse.json({ ok: true, ...r, history: listSalaryHistory(g.id) });
  } catch (e) {
    if (e instanceof SalaryHistoryError) return NextResponse.json({ ok: false, error: e.code, message: SALARY_HISTORY_ERROR_TH[e.code] }, { status: e.code === "not_found" ? 404 : 400 });
    throw e;
  }
}

export async function DELETE(req: Request, { params }: { params: { id: string } }) {
  const g = gate(params.id); if ("error" in g) return g.error;
  const row = Number(new URL(req.url).searchParams.get("row"));
  if (!Number.isInteger(row) || row <= 0 || !deleteSalaryChange(row, g.id)) return NextResponse.json({ ok: false, error: "not_found", message: "ลบได้เฉพาะรายการที่บันทึกย้อนหลังด้วยมือ" }, { status: 404 });
  logPersonaAction(g.user.id, "salary_history.delete", row);
  return NextResponse.json({ ok: true, history: listSalaryHistory(g.id) });
}
