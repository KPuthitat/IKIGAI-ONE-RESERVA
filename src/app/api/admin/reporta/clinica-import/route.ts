import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { filenameWindow, parseClinicaFile, type ClinicaFileParse } from "@/lib/clinica-parse";
import { importInvoice, importOpd, importOutstanding, importReceipt, type ClinicaImportResult } from "@/lib/clinica-db";
import { autopostClinicaIfEnabled } from "@/lib/clinica-accounta";
import { unwrapUpload } from "@/lib/upload-gz";

// CLINICA import — a reporta.manage user uploads the AT HOME CLINIC HIS exports
// (Invoice, Receipt, OPD reports, plus the outstanding-only Invoice snapshot).
// Each file carries its own date range; importing REPLACES that range for the
// active branch, so any window (a day, a month, a re-export) overwrites cleanly.
// The outstanding snapshot is the exception: it never deletes (see importOutstanding).
// Owner 2026-09-26; receipts + outstanding snapshot 2026-10-04.

export const dynamic = "force-dynamic";

// The size of the spreadsheet itself. The upload may be gzipped by the browser (a whole-year receipt report is 35 MB stored, ~3.6 MB gzipped, nginx takes 12 MB).
const MAX_FILE_BYTES = 80 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;

export async function POST(req: Request) {
  const user = requirePermission("reporta.manage");
  const branchId = user.activeBranchId ?? null;
  if (branchId == null) return NextResponse.json({ error: "no_branch" }, { status: 403 });

  let form: FormData;
  try { form = await req.formData(); }
  catch { return NextResponse.json({ error: "bad_form" }, { status: 400 }); }

  const files = form.getAll("file").filter((f): f is File => f instanceof File);
  if (!files.length) return NextResponse.json({ error: "no_file" }, { status: 400 });

  // Parse + validate everything before writing anything.
  const parsed: Array<{ name: string; p: ClinicaFileParse }> = [];
  for (const file of files) {
    if (file.size > MAX_UPLOAD_BYTES && !/\.gz$/i.test(file.name)) {
      return NextResponse.json({ error: "file_too_large", message: `ไฟล์ใหญ่เกิน ${MAX_UPLOAD_BYTES / 1024 / 1024}MB: ${file.name}` }, { status: 413 });
    }
    let name = file.name, data: Buffer;
    try { ({ name, data } = unwrapUpload(file.name, Buffer.from(await file.arrayBuffer()), MAX_FILE_BYTES)); }
    catch (e) {
      const tooBig = (e as Error).message === "too_large";
      return NextResponse.json({ error: tooBig ? "file_too_large" : "bad_gzip", message: tooBig ? `ไฟล์ใหญ่เกิน ${MAX_FILE_BYTES / 1024 / 1024}MB: ${file.name}` : `${file.name}: ไฟล์บีบอัดไม่ถูกต้อง ลองนำเข้าใหม่` }, { status: tooBig ? 413 : 422 });
    }
    if (data.length > MAX_FILE_BYTES) return NextResponse.json({ error: "file_too_large", message: `ไฟล์ใหญ่เกิน ${MAX_FILE_BYTES / 1024 / 1024}MB: ${name}` }, { status: 413 });
    try {
      parsed.push({ name, p: parseClinicaFile(data) });
    } catch (e) {
      return NextResponse.json({ error: "parse_failed", message: `${name}: ${(e as Error).message}` }, { status: 422 });
    }
  }

  // One file per kind per upload: two invoice files with overlapping ranges would
  // let the second's range-replace wipe bills the first just inserted. Normal use
  // is one of each kind; import different periods one upload at a time.
  const KIND_LABEL = { invoice: "Invoice Report", outstanding: "รายงานใบแจ้งหนี้ค้างชำระ", receipt: "Receipt Report", opd: "OPD Report" } as const;
  for (const kind of ["invoice", "outstanding", "receipt", "opd"] as const) {
    if (parsed.filter((f) => f.p.kind === kind).length > 1) {
      return NextResponse.json({ error: "duplicate_kind", message: `อัปโหลด ${KIND_LABEL[kind]} ได้ทีละ 1 ไฟล์ (คนละช่วงให้ทยอยนำเข้า)` }, { status: 422 });
    }
  }
  // Invoice before the outstanding snapshot, so the snapshot compares against fresh bills.
  const ORDER = { invoice: 0, outstanding: 1, receipt: 2, opd: 3 } as const;
  parsed.sort((a, b) => ORDER[a.p.kind] - ORDER[b.p.kind]);

  // All files in ONE transaction — if any file fails, nothing is committed, so
  // the owner never ends up with the invoice replaced but the OPD half-missing.
  const results: Array<ClinicaImportResult & { filename: string }> = [];
  try {
    getDb().transaction(() => {
      for (const { name, p } of parsed) {
        const r = p.kind === "invoice" ? importInvoice(branchId, p, { autoConfirm: true })
          : p.kind === "outstanding" ? importOutstanding(branchId, p, { window: filenameWindow(name), autoConfirm: true })
          : p.kind === "receipt" ? importReceipt(branchId, p)
          : importOpd(branchId, p);
        results.push({ filename: name, ...r });
      }
    })();
  } catch (e) {
    return NextResponse.json({ error: "save_failed", message: `บันทึกไม่สำเร็จ: ${(e as Error).message}` }, { status: 422 });
  }

  // Branch switched to "post to ACCOUNTA from the files": rebuild the branch's rows.
  // The whole history, not just the file's span — a receipt or outstanding snapshot
  // also changes bills dated before its own range (it is cheap: a few thousand rows).
  // A failure here is reported (the import UI shows it) but never undoes the import.
  const accounta = results.some((r) => r.kind !== "opd")
    ? autopostClinicaIfEnabled(branchId, user.id)
    : { posted: null };

  return NextResponse.json({ ok: true, imported: results, accounta });
}
