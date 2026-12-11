// Supplier LINE groups (owner 2026-12-07): each supplier row may carry its own LINE group id (inventa_suppliers.line_group_id).
// The purchase order is pushed into that group from the PO page (lib/purchase-po-doc.ts sendPoToSupplier) — the old INVENTA order flow is gone (owner 2026-12-11).

/** LINE group ids are "C" + 32 hex chars. Returns the trimmed id, null for blank, or undefined when malformed. */
export function normalizeGroupId(v: string | null | undefined): string | null | undefined {
  const t = (v ?? "").trim();
  if (!t) return null;
  return /^C[0-9a-f]{32}$/i.test(t) ? t : undefined;
}
