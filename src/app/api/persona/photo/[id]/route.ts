import { getSessionUser } from "@/lib/auth";
import { readStaffPhoto } from "@/lib/staff-photo";

// GET /api/persona/photo/<userId>?v=<version> — a staff profile photo, for signed-in people only (the org chart). 404 when there is none.
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  if (!getSessionUser()) return new Response("unauthenticated", { status: 401 });
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return new Response("bad id", { status: 400 });
  const p = await readStaffPhoto(id);
  if (!p) return new Response("not found", { status: 404 });
  return new Response(new Uint8Array(p.data), { headers: { "Content-Type": p.mime, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" } });
}
