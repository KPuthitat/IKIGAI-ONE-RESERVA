// Staff profile photos (owner 2026-12-17). One small JPEG/PNG/WebP per person, kept on disk under data/staff-photos (outside the www-root, so it
// survives a deploy like the database does) and served through /api/persona/photo/<userId> to signed-in people only.
import path from "node:path";
import { promises as fs } from "node:fs";
import { randomBytes } from "node:crypto";
import { getDb } from "./db";

export const PHOTO_DIR = process.env.STAFF_PHOTO_DIR ?? path.join(process.cwd(), "data", "staff-photos");
export const PHOTO_MAX_BYTES = 1.5 * 1024 * 1024;
export const PHOTO_MIME: Record<string, string> = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp" };
const MIME_BY_EXT: Record<string, string> = { ".jpg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };

/** The stored file name doubles as the cache-busting version; the full path never leaves the server. */
export function photoVersion(storedPath: string | null | undefined): string | null {
  return storedPath ? path.basename(storedPath) : null;
}

/** Magic-number check — the browser-reported type is not trusted. */
export function sniffImage(buf: Buffer): string | null {
  if (buf.length > 12 && buf[0] === 0xff && buf[1] === 0xd8) return "image/jpeg";
  if (buf.length > 12 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.length > 12 && buf.subarray(0, 4).toString() === "RIFF" && buf.subarray(8, 12).toString() === "WEBP") return "image/webp";
  return null;
}

export async function saveStaffPhoto(userId: number, buf: Buffer): Promise<{ ok: true; version: string } | { ok: false; error: "too_large" | "bad_type" }> {
  if (buf.length > PHOTO_MAX_BYTES) return { ok: false, error: "too_large" };
  const mime = sniffImage(buf);
  if (!mime) return { ok: false, error: "bad_type" };
  await fs.mkdir(PHOTO_DIR, { recursive: true });
  const name = `u${userId}-${randomBytes(6).toString("hex")}${PHOTO_MIME[mime]}`;
  await fs.writeFile(path.join(PHOTO_DIR, name), buf);
  const db = getDb();
  const prev = (db.prepare("SELECT photo_path FROM users WHERE id = ?").get(userId) as { photo_path: string | null } | undefined)?.photo_path;
  db.prepare("UPDATE users SET photo_path = ? WHERE id = ?").run(name, userId);
  if (prev) await fs.unlink(path.join(PHOTO_DIR, path.basename(prev))).catch(() => undefined);
  return { ok: true, version: name };
}

export async function removeStaffPhoto(userId: number): Promise<void> {
  const db = getDb();
  const prev = (db.prepare("SELECT photo_path FROM users WHERE id = ?").get(userId) as { photo_path: string | null } | undefined)?.photo_path;
  db.prepare("UPDATE users SET photo_path = NULL WHERE id = ?").run(userId);
  if (prev) await fs.unlink(path.join(PHOTO_DIR, path.basename(prev))).catch(() => undefined);
}

export async function readStaffPhoto(userId: number): Promise<{ data: Buffer; mime: string } | null> {
  const stored = (getDb().prepare("SELECT photo_path FROM users WHERE id = ?").get(userId) as { photo_path: string | null } | undefined)?.photo_path;
  if (!stored) return null;
  const name = path.basename(stored);   // never trust a stored path to stay inside the folder
  try { return { data: await fs.readFile(path.join(PHOTO_DIR, name)), mime: MIME_BY_EXT[path.extname(name)] ?? "image/jpeg" }; } catch { return null; }
}
