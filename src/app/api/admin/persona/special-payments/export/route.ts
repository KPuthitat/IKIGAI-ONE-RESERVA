import { NextResponse } from "next/server";
import { getSessionUser, userCanViewPayroll } from "@/lib/auth";
import { contentDisposition, monthTok } from "@/lib/download-name";
import { thDateBE } from "@/lib/th-month";
import { canPayUser } from "@/lib/special-payments-access";
import { buildSpecialPaymentsExport, renderSpecialPaymentsCsv, renderSpecialPaymentsXlsx } from "@/lib/special-payments-export";

export const dynamic = "force-dynamic";

// GET ?month=YYYY-MM&format=xlsx|csv — the month's special payments for the accountant (payroll-access admins; only people they may pay).
export async function GET(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (!userCanViewPayroll(user)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const q = new URL(req.url).searchParams;
  const month = q.get("month") ?? "", format = (q.get("format") ?? "xlsx").toLowerCase();
  if (!/^\d{4}-\d{2}$/.test(month) || !["xlsx", "csv"].includes(format)) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  const d = buildSpecialPaymentsExport(month, (uid) => canPayUser(user, uid));
  const base = ["SpecialPayments", monthTok(month)].join("_");
  if (format === "csv") return new NextResponse(renderSpecialPaymentsCsv(d), { headers: { "Content-Type": "text/csv;charset=utf-8", "Content-Disposition": contentDisposition("attachment", base, "csv") } });
  const buf = renderSpecialPaymentsXlsx(d, thDateBE(new Date(), { bangkok: true, time: true }));
  return new NextResponse(buf as unknown as BodyInit, { headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": contentDisposition("attachment", base, "xlsx") } });
}
