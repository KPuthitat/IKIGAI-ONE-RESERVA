// Big spreadsheet uploads (owner 2026-12-12): the APSX receipt report for a whole year is a 35 MB .xlsx whose zip is *stored* (not compressed), far above
// nginx's 12 MB request limit. The browser gzips the file before sending (CompressionStream), the server inflates it here. A gzip magic-number check, not just
// the ".gz" suffix, decides, and the inflated size is capped so a crafted upload cannot blow up memory.
import zlib from "node:zlib";

export const GZ_SUFFIX = /\.gz$/i;
const isGzip = (b: Buffer) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;

/** The file's real name and bytes: a ".gz" upload is inflated (at most `maxBytes` out), anything else is returned as it is. Throws "too_large" / "bad_gzip". */
export function unwrapUpload(name: string, raw: Buffer, maxBytes: number): { name: string; data: Buffer } {
  if (!GZ_SUFFIX.test(name)) return { name, data: raw };
  if (!isGzip(raw)) throw new Error("bad_gzip");
  try { return { name: name.replace(GZ_SUFFIX, ""), data: zlib.gunzipSync(raw, { maxOutputLength: maxBytes }) }; }
  catch (e) { throw new Error(/maxOutputLength|larger than|ERR_BUFFER_TOO_LARGE/i.test(String((e as Error).message) + String((e as { code?: string }).code)) ? "too_large" : "bad_gzip"); }
}
