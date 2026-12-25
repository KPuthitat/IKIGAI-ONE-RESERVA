import { NextResponse } from "next/server";
import fs from "node:fs";
import { getSessionUser } from "@/lib/auth";
import { addFile, deleteFile, getCompare, getFile, permsFor, QUOTE_ERROR_TH, QuoteError, FILE_MAX_BYTES } from "@/lib/quotes";
import { viewerOf } from "@/lib/purchasing";

// Files attached to a memo / PR comparison (owner 2026-12-25): a quotation scan or photo, or another supporting document.
// GET ?id=<file> streams it · POST multipart {scope, id, quote_id?, label?, file} adds one · DELETE ?id=<file> removes it.
// Same gate as the comparison itself; adding / removing needs edit rights on it (lib/quotes → must()).
export const dynamic = "force-dynamic";

function gate() {
  const user = getSessionUser();
  if (!user) return { error: NextResponse.json({ error: "unauthenticated" }, { status: 401 }) };
  const viewer = viewerOf(user);
  if (user.role === "staff" && !viewer.isCLevel) return { error: NextResponse.json({ error: "forbidden" }, { status: 403 }) };
  return { user, viewer };
}
const fail = (e: unknown) => {
  if (e instanceof QuoteError) return NextResponse.json({ error: e.code, message: e.message && e.message !== e.code ? e.message : QUOTE_ERROR_TH[e.code] }, { status: e.code === "not_found" ? 404 : e.code === "forbidden" ? 403 : e.code === "bad_status" ? 409 : 400 });
  throw e;
};

export async function GET(req: Request) {
  const g = gate(); if ("error" in g) return g.error;
  const f = getFile(Number(new URL(req.url).searchParams.get("id")));
  if (!f) return NextResponse.json({ error: "not_found" }, { status: 404 });
  let buf: Buffer;
  try { buf = fs.readFileSync(f.path); } catch { return NextResponse.json({ error: "file_missing" }, { status: 404 }); }
  const ab = new ArrayBuffer(buf.byteLength); new Uint8Array(ab).set(buf);
  return new Response(ab, { status: 200, headers: { "Content-Type": f.mime, "Content-Disposition": 'inline; filename="attachment"', "Cache-Control": "private, max-age=300" } });
}

export async function POST(req: Request) {
  const g = gate(); if ("error" in g) return g.error;
  let form: FormData;
  try { form = await req.formData(); } catch { return NextResponse.json({ error: "bad_form" }, { status: 400 }); }
  const scope = String(form.get("scope")), id = Number(form.get("id")), q = form.get("quote_id");
  const file = form.get("file");
  if ((scope !== "memo" && scope !== "pr") || !id || !(file instanceof File) || file.size === 0) return NextResponse.json({ error: "invalid_body", message: "ไม่พบไฟล์" }, { status: 400 });
  if (file.size > FILE_MAX_BYTES) return NextResponse.json({ error: "too_large", message: "ไฟล์เกิน 8 MB" }, { status: 400 });
  const mime = file.type === "image/jpg" ? "image/jpeg" : file.type;
  try {
    addFile(scope, id, q ? Number(q) : null, Buffer.from(await file.arrayBuffer()), mime, String(form.get("label") ?? ""), g.viewer);
    return NextResponse.json({ ok: true, compare: getCompare(scope, id), perms: permsFor(scope, id, g.viewer) });
  } catch (e) { return fail(e); }
}

export async function DELETE(req: Request) {
  const g = gate(); if ("error" in g) return g.error;
  const fid = Number(new URL(req.url).searchParams.get("id"));
  const f = getFile(fid);
  if (!f) return NextResponse.json({ error: "not_found" }, { status: 404 });
  try {
    deleteFile(fid, g.viewer);
    return NextResponse.json({ ok: true, compare: getCompare(f.scope, f.refId), perms: permsFor(f.scope, f.refId, g.viewer) });
  } catch (e) { return fail(e); }
}
