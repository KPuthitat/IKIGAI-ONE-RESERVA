import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth";
import { logPersonaAction } from "@/lib/db";
import { CERT_ERROR_TH, FoodCertError, certStatus, isDoctorIssuer, issueCerts, listAllCerts, listCertsOf, pickableStaff, validUntil, voidCert, bkkToday, DEFAULT_OPINION, type Cert } from "@/lib/food-cert";

// Medical certificates for food handlers, form สณ.๑๑ (owner 2026-12-09).
//   GET              → my certificates; for an issuing doctor / the system owner also everyone's, and (doctor) the staff to pick from
//   POST {action:"issue", userIds, examDate, opinion?, otherDisease?, pin}   → a doctor issues one certificate per person (doctor's saved signature + PIN)
//   POST {action:"void", id, reason}                                          → a doctor cancels one
export const dynamic = "force-dynamic";

const view = (c: Cert) => ({ id: c.id, userId: c.user_id, personName: c.person_name, examDate: c.exam_date, validUntil: validUntil(c.exam_date), status: certStatus(c), doctorName: c.doctor_name, voidReason: c.void_reason, issuedOn: c.issued_on });
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("issue"), userIds: z.array(z.number().int().positive()).min(1).max(200), examDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), opinion: z.string().max(600).optional(), otherDisease: z.string().max(120).optional(), pin: z.string() }),
  z.object({ action: z.literal("void"), id: z.number().int().positive(), reason: z.string().max(200) })
]);

export function GET() {
  const u = getSessionUser();
  if (!u) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  const issuer = isDoctorIssuer(u.id), manager = issuer || u.role === "super_admin";
  return NextResponse.json({
    ok: true, today: bkkToday(), issuer, manager, defaultOpinion: DEFAULT_OPINION,
    mine: listCertsOf(u.id).map(view),
    ...(manager ? { all: listAllCerts().map((c) => ({ ...view(c), branches: c.branch_names })) } : {}),
    ...(issuer ? { staff: pickableStaff() } : {})
  });
}

export async function POST(req: Request) {
  const u = getSessionUser();
  if (!u) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  try {
    const d = p.data;
    if (d.action === "issue") {
      const ids = issueCerts({ doctorId: u.id, pin: d.pin, userIds: d.userIds, examDate: d.examDate, opinion: d.opinion, otherDisease: d.otherDisease });
      logPersonaAction(u.id, "food_cert.issue", ids[0] ?? 0);
      return NextResponse.json({ ok: true, ids });
    }
    voidCert(d.id, u.id, d.reason);
    logPersonaAction(u.id, "food_cert.void", d.id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof FoodCertError) return NextResponse.json({ error: e.code, message: e.detail ?? CERT_ERROR_TH[e.code] }, { status: e.code === "wrong_pin" || e.code === "no_pin" ? 401 : e.code === "not_doctor" ? 403 : 422 });
    throw e;
  }
}
