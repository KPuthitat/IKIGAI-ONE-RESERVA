import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { encryptSecret, decryptSecret, isEncrypted } from "./secret-vault";
import { assignMissingItemCodes } from "./inventa-item-code";
import { ensureAnnualCheckupSchema } from "./annual-checkup-schema";
import { ensureHealthReportSchema } from "./health-report/schema";

const DB_PATH = process.env.DATABASE_PATH || "./data/reserva.db";

let _db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (_db) return _db;
  const dir = path.dirname(path.resolve(DB_PATH));
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  // Wait (don't fail) up to 8s if another write holds the lock — concurrent
  // saves on the 1-vCPU droplet (OCR ingest + staff edits) otherwise risk an
  // intermittent SQLITE_BUSY (owner 2026-06-28). WAL keeps reads non-blocking.
  db.pragma("busy_timeout = 8000");
  // bootstrap schema if needed
  const schemaPath = path.join(process.cwd(), "src/lib/schema.sql");
  if (fs.existsSync(schemaPath)) {
    const schema = fs.readFileSync(schemaPath, "utf8");
    db.exec(schema);
  }
  runMigrations(db);
  _db = db;
  return db;
}

// migrations เผื่อ schema เปลี่ยนทีหลัง — ทำงานทุกครั้งแบบ idempotent
// Fresh-DB bootstrap guards (owner 2026-07-31): runMigrations interleaves schema
// creation with data-repair/backfill statements written for an already-prod-shaped
// DB. On a brand-new DB those repairs reference tables/columns that don't exist
// yet and abort the whole migration. These helpers let a repair skip itself when
// its target isn't there yet — a no-op on prod (where it exists), a safe skip on
// a fresh DB (where there's no legacy data to repair anyway).
function tableExists(db: Database.Database, name: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}
function columnExists(db: Database.Database, table: string, column: string): boolean {
  if (!tableExists(db, table)) return false;
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some((c) => c.name === column);
}

function runMigrations(db: Database.Database): void {
  // bookings columns
  const bcols = db.prepare("PRAGMA table_info(bookings)").all() as Array<{ name: string }>;
  const bnames = new Set(bcols.map((c) => c.name));
  if (!bnames.has("customer_origin")) {
    db.exec("ALTER TABLE bookings ADD COLUMN customer_origin TEXT");
  }
  if (!bnames.has("is_member")) {
    db.exec("ALTER TABLE bookings ADD COLUMN is_member INTEGER");
  }
  // Customer's selected UI language at booking time — used to localize the
  // LINE Flex confirmation/reminder cards. NULL = legacy or unknown → default
  // to Thai when rendering.
  if (!bnames.has("lang")) {
    db.exec("ALTER TABLE bookings ADD COLUMN lang TEXT");
  }
  // Booking channel — distinct from the marketing 'source' column. Tells us
  // how the booking *came in* so we can split monthly stats:
  //   'online' = customer self-served via the booking form (default)
  //   'phone'  = staff entered a future booking from a phone call
  //   'walkin' = staff entered a customer who walked in just now
  //   'line'   = staff entered a booking from a direct LINE chat (not
  //              through the public form). Customer may have a line_user_id
  //              attached so the confirm Flex card can be pushed back.
  //   NULL     = legacy row from before this column existed (treat as online)
  if (!bnames.has("booking_channel")) {
    db.exec("ALTER TABLE bookings ADD COLUMN booking_channel TEXT");
  }

  // Cancellation reason — admin-supplied note shown to customer in the
  // cancel Flex card. Free text (one of the preset reasons or a custom
  // message). NULL when admin cancels without picking a reason (e.g. on
  // the customer-side edit page).
  if (!bnames.has("cancel_reason")) {
    db.exec("ALTER TABLE bookings ADD COLUMN cancel_reason TEXT");
  }

  // Food allergies / dietary restrictions — free text from the
  // customer booking form. Surfaced to staff in the admin pending +
  // detail views and in the LINE Flex card so the table survey doesn't
  // re-ask. Empty/NULL = customer didn't mention any.
  if (!bnames.has("food_allergy")) {
    db.exec("ALTER TABLE bookings ADD COLUMN food_allergy TEXT");
  }

  // Special occasion (added 2026-05-22) — drives the personalised
  // LINE reply customer gets after submitting (and the staff Flex
  // card shows it so the team can prepare e.g. a birthday plate).
  // One of a fixed enum (see OCCASION_KINDS) or NULL = customer
  // didn't specify. Free-text 'notes' still exists for everything
  // that doesn't fit one of the buckets.
  if (!bnames.has("occasion")) {
    db.exec("ALTER TABLE bookings ADD COLUMN occasion TEXT");
  }

  // Verification + redemption (added 2026-05-24) — the QR shown on
  // the LINE confirm card. Staff scans on arrival; the code is the
  // single identifier behind the QR + the human-readable fallback
  // ("X4F2K9" prints under the QR so the customer can read it aloud
  // if scanning fails).
  //   verification_code     — 6-char A-Z0-9 (no 0/O/1/I to avoid
  //                            misread). NULL on legacy rows.
  //   redemption_status     — eligible | claimed | expired | not_eligible
  //                            "not_eligible" = returning customer
  //                            (matched on phone). "expired" set by
  //                            cron 6 hours after booking_time.
  //   redeemed_at / by      — set when staff clicks "เคลมไอติม".
  if (!bnames.has("verification_code")) {
    db.exec("ALTER TABLE bookings ADD COLUMN verification_code TEXT");
  }
  if (!bnames.has("redemption_status")) {
    db.exec("ALTER TABLE bookings ADD COLUMN redemption_status TEXT");
  }
  if (!bnames.has("redeemed_at")) {
    db.exec("ALTER TABLE bookings ADD COLUMN redeemed_at TEXT");
  }
  if (!bnames.has("redeemed_by_user_id")) {
    db.exec("ALTER TABLE bookings ADD COLUMN redeemed_by_user_id INTEGER REFERENCES users(id)");
  }
  // Code lookup index — staff scans → ID by code. Sparse since most
  // legacy rows are NULL.
  db.exec("CREATE INDEX IF NOT EXISTS idx_bookings_verification_code ON bookings(verification_code) WHERE verification_code IS NOT NULL");

  // Two-step booking workflow (added 2026-05-09):
  // Customer submits without picking a table → status='pending_review'.
  // Admin assigns a table + clicks "Confirm and notify" → status='confirmed'
  // and the customer Flex card is pushed at that moment. The original
  // CHECK constraint did not include 'pending_review', so we rebuild the
  // table to extend it. This is idempotent — only fires when the existing
  // CHECK is missing 'pending_review'.
  const ddl = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='bookings'"
  ).get() as { sql: string } | undefined;
  if (ddl && !/'pending_review'/.test(ddl.sql)) {
    const colInfos = db.prepare("PRAGMA table_info(bookings)").all() as Array<{ name: string }>;
    const colList = colInfos.map((c) => `"${c.name}"`).join(", ");

    // Replace the status CHECK clause with one that includes pending_review,
    // then rename the CREATE TABLE target so we can copy data into it.
    const newDdl = ddl.sql
      .replace(
        /CHECK\s*\(\s*status\s+IN\s*\([^)]+\)\s*\)/,
        "CHECK (status IN ('pending_review','confirmed','seated','no_show','cancelled','completed'))"
      )
      .replace(
        /CREATE TABLE\s+(?:IF NOT EXISTS\s+)?["`]?bookings["`]?\b/i,
        "CREATE TABLE bookings_new"
      );

    db.exec("BEGIN");
    try {
      db.exec(newDdl);
      db.exec(`INSERT INTO bookings_new (${colList}) SELECT ${colList} FROM bookings`);
      db.exec("DROP TABLE bookings");
      db.exec("ALTER TABLE bookings_new RENAME TO bookings");
      // Indexes are dropped along with the original table — recreate them.
      db.exec("CREATE INDEX IF NOT EXISTS idx_bookings_branch_date ON bookings(branch_id, booking_date)");
      db.exec("CREATE INDEX IF NOT EXISTS idx_bookings_status ON bookings(status)");
      db.exec("CREATE INDEX IF NOT EXISTS idx_bookings_table ON bookings(table_id)");
      db.exec("CREATE INDEX IF NOT EXISTS idx_bookings_ref_no ON bookings(ref_no)");
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }

  // Phone format backfill (added 2026-05) — strip dashes / spaces /
  // parens from existing customer_phone values so the column stores
  // a single canonical format (digits + leading "+" only). New rows
  // go in pre-normalised via the API routes. Idempotent: the WHERE
  // clause skips already-clean values so this is essentially free
  // after the first run.
  db.exec(`
    UPDATE bookings
    SET customer_phone = REPLACE(REPLACE(REPLACE(REPLACE(customer_phone, ' ', ''), '-', ''), '(', ''), ')', '')
    WHERE customer_phone IS NOT NULL
      AND (customer_phone LIKE '% %'
        OR customer_phone LIKE '%-%'
        OR customer_phone LIKE '%(%'
        OR customer_phone LIKE '%)%')
  `);

  // Public-facing booking reference: 'R' + YYYYMM + 4-digit sequence per
  // calendar month. Customers see it on the LINE Flex card; staff scan
  // the QR (which encodes this ref) to find the booking instantly.
  // Examples: R2026050001, R2026050234.
  if (!bnames.has("ref_no")) {
    db.exec("ALTER TABLE bookings ADD COLUMN ref_no TEXT");
    db.exec("CREATE INDEX IF NOT EXISTS idx_bookings_ref_no ON bookings(ref_no)");
    // Backfill existing rows. Sequence is deterministic via row id ordered
    // ascending within each YYYY-MM bucket — preserves history.
    db.exec(`
      WITH numbered AS (
        SELECT id, booking_date,
          ROW_NUMBER() OVER (
            PARTITION BY substr(booking_date, 1, 7)
            ORDER BY id
          ) AS seq
        FROM bookings
        WHERE ref_no IS NULL
      )
      UPDATE bookings
      SET ref_no = 'R' || substr(booking_date, 1, 4) || substr(booking_date, 6, 2)
                  || printf('%04d', (SELECT seq FROM numbered WHERE numbered.id = bookings.id))
      WHERE ref_no IS NULL;
    `);
  }

  // Zones — group tables by physical area (floor 1 / floor 2 / outdoor / VIP).
  // Per-branch. Used for grouping in the timetable view, restricting
  // availability by time-of-day (Sprint 3), and customer photo galleries
  // (Sprint 4). Tables without a zone (zone_id NULL) appear in a "ไม่ระบุโซน"
  // bucket — useful during migration of existing branches.
  db.exec(`
    CREATE TABLE IF NOT EXISTS zones (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      name TEXT NOT NULL,                      -- 'ชั้น 1' / 'Outdoor' / 'VIP'
      description TEXT,                        -- shown to customers later
      display_order INTEGER NOT NULL DEFAULT 100,
      active INTEGER NOT NULL DEFAULT 1,
      availability_rules TEXT,                 -- JSON, populated in Sprint 3
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (branch_id, name)
    );
    CREATE INDEX IF NOT EXISTS idx_zones_branch ON zones(branch_id);
  `);

  // tables.zone_id — links each table to a zone (nullable for legacy rows)
  const tcols = db.prepare("PRAGMA table_info(tables)").all() as Array<{ name: string }>;
  if (!tcols.some((c) => c.name === "zone_id")) {
    db.exec("ALTER TABLE tables ADD COLUMN zone_id INTEGER REFERENCES zones(id) ON DELETE SET NULL");
  }
  // tables.sort_order — sequence within a zone (owner 2026-07-26). Two tables
  // are "adjacent" (combinable) only when their sort_order is consecutive in the
  // same zone, so C1+C2 can merge but C1+C3 (skipping C2) cannot. Seeded from
  // the current natural label order so the visible C1→C2→C3 becomes the default
  // sequence; editable later.
  if (!tcols.some((c) => c.name === "sort_order")) {
    db.exec("ALTER TABLE tables ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0");
    const rows = db.prepare("SELECT id, branch_id, zone_id, label FROM tables").all() as Array<{ id: number; branch_id: number; zone_id: number | null; label: string }>;
    const groups = new Map<string, Array<{ id: number; label: string }>>();
    for (const r of rows) {
      const k = `${r.branch_id}::${r.zone_id ?? "none"}`;
      (groups.get(k) ?? groups.set(k, []).get(k)!).push({ id: r.id, label: r.label });
    }
    const upd = db.prepare("UPDATE tables SET sort_order = ? WHERE id = ?");
    for (const arr of groups.values()) {
      arr.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: "base" }));
      arr.forEach((t, i) => upd.run((i + 1) * 10, t.id));
    }
  }
  // tables.mergeable — whether this table may be pushed together with adjacent
  // tables in the same zone to seat a larger party (owner 2026-08-11). Default
  // ON. Turn OFF for fixed furniture that can't move — a wall booth, a bar
  // counter. A non-mergeable table can still be booked on its OWN; it just never
  // joins a merge and breaks a zone's adjacency run (same effect as an occupied
  // table), so tables on either side of it never merge across it.
  if (!tcols.some((c) => c.name === "mergeable")) {
    db.exec("ALTER TABLE tables ADD COLUMN mergeable INTEGER NOT NULL DEFAULT 1");
  }
  // booking_tables — a booking can occupy several merged tables (owner
  // 2026-07-26). bookings.table_id stays the PRIMARY/anchor table (unchanged for
  // every single-label display); the extra tables live here. The anchor is also
  // mirrored as a row so "all tables of a booking" = one query.
  db.exec(`
    CREATE TABLE IF NOT EXISTS booking_tables (
      booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
      table_id   INTEGER NOT NULL REFERENCES tables(id) ON DELETE CASCADE,
      PRIMARY KEY (booking_id, table_id)
    );
  `);
  db.exec("CREATE INDEX IF NOT EXISTS idx_booking_tables_table ON booking_tables(table_id)");
  // แปลง source string เก่า → JSON array (idempotent)
  db.exec(`
    UPDATE bookings
    SET source = json_array(source)
    WHERE source IS NOT NULL
      AND source != ''
      AND substr(source, 1, 1) != '['
  `);

  // users.pin_hash — สำหรับ time clock 4-digit PIN
  const ucols = db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>;
  if (!ucols.some((c) => c.name === "pin_hash")) {
    db.exec("ALTER TABLE users ADD COLUMN pin_hash TEXT");
  }

  // shift_checklist_items — admin-configurable list of checklist items
  // shown on the shift open / close handover forms. Per-branch so each
  // restaurant manages its own list (e.g. NAMA has "เครื่องชง pasta",
  // HYPOPLARAEMIA does not). Soft-deletable via active=0 so historical
  // reports keep their references readable.
  //
  // The table was originally created without branch_id. The migration
  // below adds the column, clones any pre-existing global rows once per
  // branch (so nothing is lost), and the per-branch seed below fills
  // any branch that ends up without items.
  db.exec(`
    CREATE TABLE IF NOT EXISTS shift_checklist_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL CHECK (type IN ('shift_open','shift_close','readiness_1130','readiness_1600')),
      label TEXT NOT NULL,
      display_order INTEGER NOT NULL DEFAULT 100,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // 2026-05: extend CHECK on `type` to include 'readiness_1130' and
  // 'readiness_1600' so admin can configure those checklists too.
  // Tables created before this commit have the old narrow CHECK and
  // would reject INSERTs of the new types. Idempotent — only rebuilds
  // when the existing DDL doesn't already mention the new types.
  const checklistDdl = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='shift_checklist_items'"
  ).get() as { sql: string } | undefined;
  if (checklistDdl && !/readiness_1130/.test(checklistDdl.sql)) {
    const colInfos = db.prepare("PRAGMA table_info(shift_checklist_items)").all() as Array<{ name: string }>;
    const colList = colInfos.map((c) => `"${c.name}"`).join(", ");
    const newDdl = checklistDdl.sql
      .replace(
        /CHECK\s*\(\s*type\s+IN\s*\([^)]+\)\s*\)/,
        "CHECK (type IN ('shift_open','shift_close','readiness_1130','readiness_1600'))"
      )
      .replace(
        /CREATE TABLE\s+(?:IF NOT EXISTS\s+)?["`]?shift_checklist_items["`]?\b/i,
        "CREATE TABLE shift_checklist_items_new"
      );
    db.exec("BEGIN");
    try {
      db.exec(newDdl);
      db.exec(`INSERT INTO shift_checklist_items_new (${colList}) SELECT ${colList} FROM shift_checklist_items`);
      db.exec("DROP TABLE shift_checklist_items");
      db.exec("ALTER TABLE shift_checklist_items_new RENAME TO shift_checklist_items");
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }

  const sccols = db.prepare("PRAGMA table_info(shift_checklist_items)").all() as Array<{ name: string }>;
  const sccolNames = new Set(sccols.map((c) => c.name));
  // 2026-05-21: per-item `kind` so admin can mark an entry as a
  // free-text box (kind='text') instead of the default check-yes/no
  // (kind='checkbox'). Staff forms branch on this. Legacy rows default
  // to 'checkbox' so the system behaves identically pre-migration.
  if (!sccolNames.has("kind")) {
    db.exec("ALTER TABLE shift_checklist_items ADD COLUMN kind TEXT NOT NULL DEFAULT 'checkbox'");
  }
  // 2026-05-21: kind='choice' adds a multi-option radio. Admin types
  // the options in the editor; staff sees pill buttons (one selected
  // at a time). Stored as a JSON array of strings, null when kind ≠
  // 'choice'. Default NULL so legacy text/checkbox rows stay unchanged.
  if (!sccolNames.has("options_json")) {
    db.exec("ALTER TABLE shift_checklist_items ADD COLUMN options_json TEXT");
  }
  // 2026-05-21: parent_id enables 2-level nesting — a parent row (e.g.
  // "ยอดรวม POS") + child rows (e.g. "Cash", "PromptPay", ...). Only
  // 2 levels deep: a row whose parent_id IS NOT NULL cannot itself be
  // a parent. Enforced at the API + UI layers. NULL = top-level row
  // (matches legacy data).
  //
  // ON DELETE CASCADE so deleting a parent cleans up its children
  // automatically. Same self-referential pattern as several other
  // tables in the schema.
  if (!sccolNames.has("parent_id")) {
    db.exec("ALTER TABLE shift_checklist_items ADD COLUMN parent_id INTEGER REFERENCES shift_checklist_items(id) ON DELETE CASCADE");
  }
  // 2026-05-21: is_headline_amount flags an amount-kind item to be
  // featured prominently above the checklist body on the LINE Flex
  // card. Originally one-per-(branch,type) but admin wanted multiple
  // (e.g. ยอดขายวันนี้ + ยอดเงินปิดกะ both featured); the constraint
  // was dropped 2026-05-21 evening — flagged rows now stack ordered
  // by display_order, with the first one rendering biggest. The flag
  // is meaningful only when kind='amount'.
  if (!sccolNames.has("is_headline_amount")) {
    db.exec("ALTER TABLE shift_checklist_items ADD COLUMN is_headline_amount INTEGER NOT NULL DEFAULT 0");
  }
  // 2026-05-21: description is optional small-text help shown under
  // the label on the staff form + LINE Flex card. Admin uses it for
  // examples / clarifications (e.g. "ค่าเหล้า เลม่อน ผงกาแฟ...") so
  // long-form context doesn't have to live in the label text.
  if (!sccolNames.has("description")) {
    db.exec("ALTER TABLE shift_checklist_items ADD COLUMN description TEXT");
  }
  // 2026-06-21: income_breakdown flags a SECTION/group row whose
  // amount-kind children are payment channels (Cash, PromptPay, VISA…).
  // When 1, the shift-close submit mirrors each child's amount into the
  // ACCOUNTA รายรับ ledger as a per-channel row (channel = child label),
  // so the channels staff already fill in every day double as the income
  // breakdown — one source of truth, no re-keying. Meaningful only on
  // section rows that have amount children.
  if (!sccolNames.has("income_breakdown")) {
    db.exec("ALTER TABLE shift_checklist_items ADD COLUMN income_breakdown INTEGER NOT NULL DEFAULT 0");
  }
  if (!sccolNames.has("branch_id")) {
    db.exec("ALTER TABLE shift_checklist_items ADD COLUMN branch_id INTEGER REFERENCES branches(id)");
    // Clone any orphan (NULL branch_id) rows once per existing branch so
    // pre-migration items show up in every branch's list. Then drop the
    // originals. Safe even if there are zero orphan rows.
    type Orphan = {
      id: number; type: "shift_open" | "shift_close"; label: string;
      display_order: number; active: number;
    };
    const orphans = db.prepare(
      "SELECT id, type, label, display_order, active FROM shift_checklist_items WHERE branch_id IS NULL"
    ).all() as Orphan[];
    if (orphans.length > 0) {
      const branchIds = (db.prepare("SELECT id FROM branches").all() as Array<{ id: number }>).map((r) => r.id);
      const insClone = db.prepare(
        "INSERT INTO shift_checklist_items (type, label, display_order, active, branch_id) VALUES (?, ?, ?, ?, ?)"
      );
      for (const bid of branchIds) {
        for (const o of orphans) {
          insClone.run(o.type, o.label, o.display_order, o.active, bid);
        }
      }
      db.exec("DELETE FROM shift_checklist_items WHERE branch_id IS NULL");
    }
  }

  // Old (global) index is replaced by a branch-scoped one. DROP IF EXISTS
  // is idempotent on the upgraded shape too, so we always converge on
  // the new index.
  db.exec("DROP INDEX IF EXISTS idx_shift_checklist_type_active");
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_shift_checklist_branch_type
      ON shift_checklist_items(branch_id, type, active, display_order);
  `);

  // Seed default shift_open items per branch — only fills branches that
  // currently have zero rows of this type. Idempotent across restarts;
  // also covers a freshly-added branch (gets its own copy of the list).
  const checklistDefaults = [
    "Empeo work-in",
    "ตั้งป้ายหน้าร้าน",
    "นับเงินในลิ้นชัก",
    "ตรวจสอบความสะอาดห้องน้ำ (เติมสบู่/ทิชชู่/เปลี่ยนถุงขยะ)",
    "ตรวจสอบ Battery",
    "ตรวจสอบ Booking ประจำวัน"
  ];
  const allBranches = db.prepare("SELECT id FROM branches").all() as Array<{ id: number }>;
  const seedIns = db.prepare(
    "INSERT INTO shift_checklist_items (type, label, display_order, branch_id) VALUES (?, ?, ?, ?)"
  );
  for (const b of allBranches) {
    const cnt = db.prepare(
      "SELECT COUNT(*) AS n FROM shift_checklist_items WHERE type = 'shift_open' AND branch_id = ?"
    ).get(b.id) as { n: number };
    if (cnt.n === 0) {
      for (let i = 0; i < checklistDefaults.length; i++) {
        seedIns.run("shift_open", checklistDefaults[i], (i + 1) * 10, b.id);
      }
    }
  }

  // 2026-05-21: readiness_1130 + readiness_1600 used to be 3 hardcoded
  // textareas + 1 alcohol radio. Refactored to be fully admin-driven —
  // seed the equivalent items per branch so existing behaviour is
  // preserved out-of-the-box. Branches whose admins have already added
  // any readiness items are left alone (cnt > 0 means they've already
  // customized; don't overwrite). The alcohol item uses kind='choice'
  // with 2 options to keep the same UX as the old radio.
  const seedInsRich = db.prepare(
    "INSERT INTO shift_checklist_items (type, label, display_order, branch_id, kind, options_json) VALUES (?, ?, ?, ?, ?, ?)"
  );
  const READINESS_DEFAULTS: Array<{
    label: string; kind: "text" | "choice"; options?: string[];
  }> = [
    { label: "เรื่องที่อยากสื่อสารในทีม", kind: "text" },
    { label: "เมนูที่ไม่พร้อมขาย", kind: "text" },
    { label: "เมนูที่ขายได้ แต่มีการปรับบางอย่าง", kind: "text" },
    { label: "สถานะการขายแอลกอฮอล์ในวันนี้", kind: "choice", options: ["ขายได้ปกติ", "ห้ามขาย"] }
  ];
  for (const b of allBranches) {
    for (const readinessType of ["readiness_1130", "readiness_1600"] as const) {
      const cnt = db.prepare(
        "SELECT COUNT(*) AS n FROM shift_checklist_items WHERE type = ? AND branch_id = ?"
      ).get(readinessType, b.id) as { n: number };
      if (cnt.n === 0) {
        for (let i = 0; i < READINESS_DEFAULTS.length; i++) {
          const d = READINESS_DEFAULTS[i];
          seedInsRich.run(
            readinessType, d.label, (i + 1) * 10, b.id,
            d.kind, d.options ? JSON.stringify(d.options) : null
          );
        }
      }
    }
  }

  // Phase 2 (2026-05) — time_entries.branch_id + leave_requests.branch_id
  //
  // Capturing branch on every clock-in / leave-request lets admin filter
  // PERSONA pages per-branch (employees/timesheets/leave/payroll). Without
  // it, a person who works at NAMA in the morning and HYPOPLARAEMIA in
  // the afternoon would have their entire day lumped together — wrong
  // for payroll and unhelpful for the per-branch admin views.
  //
  // Migration is two-step: ADD nullable, BACKFILL from user's first
  // assigned branch (best guess for legacy rows since we don't know
  // where they actually worked). Going forward, every new write picks
  // up branch_id explicitly from the session activeBranchId.
  function ensureBranchIdColumn(table: string) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (cols.some((c) => c.name === "branch_id")) return; // already migrated
    db.exec(`ALTER TABLE ${table} ADD COLUMN branch_id INTEGER REFERENCES branches(id)`);
    // Backfill orphan rows with the user's first-assigned branch (by
    // user_branches insert order). When a user has zero branches, leave
    // branch_id NULL — those rows surface as "untagged" in admin views.
    db.exec(`
      UPDATE ${table}
      SET branch_id = (
        SELECT ub.branch_id FROM user_branches ub
        WHERE ub.user_id = ${table}.user_id
        ORDER BY ub.branch_id LIMIT 1
      )
      WHERE branch_id IS NULL
    `);
  }
  ensureBranchIdColumn("time_entries");
  ensureBranchIdColumn("leave_requests");

  // time_entries.selfie_path — filename of the selfie captured at clock-in
  // (owner 2026-07-14, "own-device" anti-cheat). NULL for legacy rows and for
  // the 5-min self-correction / certification paths that don't create a new
  // punch. Bytes live on disk under data/uploads/selfie (see lib/clock-selfie).
  {
    const teCols = db.prepare("PRAGMA table_info(time_entries)").all() as Array<{ name: string }>;
    if (!teCols.some((c) => c.name === "selfie_path")) {
      db.exec("ALTER TABLE time_entries ADD COLUMN selfie_path TEXT");
    }
  }

  // Index for the most common admin query: "show all entries at this
  // branch in this date range" → composite (branch_id, ts/date_from).
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_time_entries_branch_ts
      ON time_entries(branch_id, ts);
    CREATE INDEX IF NOT EXISTS idx_leave_branch_status
      ON leave_requests(branch_id, status, created_at);
  `);

  // daily_reports — PERSONA shift handover + readiness reports.
  // One row per submission; `data` is a JSON blob of the form fields
  // for that report type so we can evolve the form without ALTER
  // TABLE every time. Indexed on (branch_id, report_date) so admin
  // can pull a day's reports cheaply, and on type for filtering.
  db.exec(`
    CREATE TABLE IF NOT EXISTS daily_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL CHECK (type IN ('shift_open','shift_close','readiness_1130','readiness_1600')),
      branch_id INTEGER NOT NULL REFERENCES branches(id),
      user_id INTEGER NOT NULL REFERENCES users(id),
      report_date TEXT NOT NULL,
      data TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_daily_reports_branch_date ON daily_reports(branch_id, report_date);
    CREATE INDEX IF NOT EXISTS idx_daily_reports_type ON daily_reports(type);
  `);

  // Unique guard for shift_open: one report per (branch, date). Without
  // it, two staff could each open the same branch's shift and the LINE
  // group would receive two cards. Enforced with a partial index — only
  // shift_open rows participate; shift_close/readiness reuse the same
  // table without conflict.
  //
  // Pre-cleanup: prior to this migration, the API didn't dedupe so
  // databases that have been running a while may carry duplicate rows
  // (same branch + type + date). Creating the unique index against
  // those rows would throw SQLITE_CONSTRAINT and brick the whole
  // getDb() call (every request fails — login included). We collapse
  // dupes first by keeping only the highest-id (latest) row per
  // (branch, type, date) group and dropping the older ones, then
  // create the index. The DELETE is a no-op on clean databases.
  //
  // 2026-05: index broadened from `WHERE type = 'shift_open'` to all
  // 4 daily-report types so close + readiness reports also enforce
  // one-per-day-per-branch. The narrow shift_open index is dropped
  // first so it doesn't conflict with the broader replacement.
  // 2026-05 (later): add `superseded_at` + `replaces_id` so admin can
  // "approve edit" instead of hard-deleting the original report.
  // Granting an unlock marks the original superseded; the staff's
  // re-submit creates a new row that references the original via
  // replaces_id. Audit-trail preserved, and the unique-per-day
  // partial index switches to filter superseded_at IS NULL so only
  // the live (non-superseded) row counts toward uniqueness.
  const drCols = db.prepare("PRAGMA table_info(daily_reports)").all() as Array<{ name: string }>;
  const drColNames = new Set(drCols.map((c) => c.name));
  if (!drColNames.has("superseded_at")) {
    db.exec("ALTER TABLE daily_reports ADD COLUMN superseded_at TEXT");
  }
  if (!drColNames.has("replaces_id")) {
    db.exec("ALTER TABLE daily_reports ADD COLUMN replaces_id INTEGER REFERENCES daily_reports(id)");
  }

  // The DELETE below is a ONE-TIME dedupe cleanup that's only needed
  // before the unique index exists. Skip it once the index is in
  // place — subsequent migration runs would otherwise risk FK
  // failures: daily_reports.replaces_id self-references the same
  // table, so deleting an "older" row that has a newer revision
  // pointing at it via replaces_id throws SQLITE_CONSTRAINT_FOREIGNKEY
  // and bricks the whole getDb() (every request 500s — login too).
  //
  // The try/catch around the DELETE is the second line of defense
  // for edge cases: a corrupted database where the index is missing
  // but a revision chain exists. We log and continue; the unique
  // index creation below may still fail on dupes, but its own
  // try/catch keeps the app alive.
  const liveIndexExists = !!db.prepare(
    "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_daily_reports_live_unique'"
  ).get();
  if (!liveIndexExists) {
    try {
      db.exec(`
        DELETE FROM daily_reports
        WHERE id NOT IN (
          SELECT MAX(id) FROM daily_reports
          GROUP BY branch_id, type, report_date
        );
      `);
    } catch (e) {
      // FK chain (replaces_id) most likely cause — old rows are
      // referenced by newer revisions and can't be deleted. App-level
      // dedupe in the daily-report route still prevents new dupes;
      // operator can clean up manually if needed.
      console.warn("daily_reports dedupe DELETE skipped:", e);
    }
  }
  db.exec("DROP INDEX IF EXISTS idx_daily_reports_shift_open_unique");
  // Replace the prior broad unique index with one that filters out
  // superseded rows, so a revision can be inserted alongside the
  // original without violating uniqueness. Idempotent: DROP/CREATE
  // is safe to re-run.
  db.exec("DROP INDEX IF EXISTS idx_daily_reports_unique_per_day");
  try {
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_daily_reports_live_unique
        ON daily_reports(branch_id, type, report_date)
        WHERE superseded_at IS NULL;
    `);
  } catch (e) {
    // Defense-in-depth: if cleanup somehow missed a dupe (concurrent
    // write between DELETE and CREATE INDEX, etc.), don't take the
    // whole app down — log and continue. The app-level dedupe in
    // the route handler still prevents new dupes; admin can clean
    // the residue manually and a future restart will pick up the
    // index.
    console.warn("daily_reports live unique index creation skipped:", e);
  }

  // shift_unlock_requests — staff asks admin to let them re-submit a
  // shift_open they already filed (e.g. typo on the morning drawer
  // amount). Notification to the LINE staff group is sent at create
  // time; admin grants by deleting the daily_reports row (Phase 1)
  // or via a future admin UI (Phase 2). Status flips to 'granted'
  // when admin acts, 'pending' otherwise.
  db.exec(`
    CREATE TABLE IF NOT EXISTS shift_unlock_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      daily_report_id INTEGER NOT NULL REFERENCES daily_reports(id) ON DELETE CASCADE,
      requested_by INTEGER NOT NULL REFERENCES users(id),
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','granted','rejected')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      decided_by INTEGER REFERENCES users(id),
      decided_at TEXT,
      decision_note TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_shift_unlock_status ON shift_unlock_requests(status, created_at);
  `);

  // persona_activity_log — lightweight audit trail of who did what
  // (no details). Keeps the table small + cheap: just user_id +
  // action string + optional ref_id pointing at the affected row +
  // timestamp. Reads stay rare (admin opens an audit screen), so we
  // don't over-index.
  db.exec(`
    CREATE TABLE IF NOT EXISTS persona_activity_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      action TEXT NOT NULL,
      ref_id INTEGER,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_persona_activity_user_created
      ON persona_activity_log(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_persona_activity_action_created
      ON persona_activity_log(action, created_at);
  `);

  // 2026-05: decision_note added so admin can explain a rejection
  // (the staff sees this on the locked view + LINE notification).
  // Idempotent — only adds the column if missing.
  const surcols = db.prepare("PRAGMA table_info(shift_unlock_requests)").all() as Array<{ name: string }>;
  if (!surcols.some((c) => c.name === "decision_note")) {
    db.exec("ALTER TABLE shift_unlock_requests ADD COLUMN decision_note TEXT");
  }

  // time_entries_audit — เผื่อกรณี schema.sql ยังไม่ถูกรันบน server เก่า
  db.exec(`
    CREATE TABLE IF NOT EXISTS time_entries_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_id INTEGER,
      entry_user_id INTEGER NOT NULL,
      entry_type TEXT NOT NULL,
      entry_ts TEXT NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('delete','edit','create','cert-approve','cert-reject')),
      admin_id INTEGER NOT NULL REFERENCES users(id),
      reason TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_time_audit_created ON time_entries_audit(created_at);
  `);

  // Normalize timestamps → ISO with milliseconds (matches new Date().toISOString())
  // SQLite CURRENT_TIMESTAMP returns "YYYY-MM-DD HH:MM:SS" (UTC, no marker)
  // → JS Date parses as LOCAL time = off by N hours if server TZ != UTC
  // Fix once: convert all existing rows to ISO. New inserts use new Date().toISOString().
  // Format: "2026-05-05T17:09:00.000Z" (24 chars) — string-comparable with new inserts
  db.exec(`
    UPDATE time_entries
    SET ts = REPLACE(ts, ' ', 'T') || '.000Z'
    WHERE ts NOT LIKE '%T%' AND length(ts) = 19;
  `);
  db.exec(`
    UPDATE time_entries_audit
    SET entry_ts = REPLACE(entry_ts, ' ', 'T') || '.000Z'
    WHERE entry_ts NOT LIKE '%T%' AND length(entry_ts) = 19;
  `);
  db.exec(`
    UPDATE time_entries_audit
    SET created_at = REPLACE(created_at, ' ', 'T') || '.000Z'
    WHERE created_at NOT LIKE '%T%' AND length(created_at) = 19;
  `);

  // leave_requests — เผื่อกรณี schema.sql ยังไม่ถูกรันบน server เก่า
  db.exec(`
    CREATE TABLE IF NOT EXISTS leave_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      date_from TEXT NOT NULL,
      date_to TEXT NOT NULL,
      days REAL NOT NULL,
      reason TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN
        ('pending','approved','rejected','cancelled')),
      decided_by INTEGER REFERENCES users(id),
      decided_at TEXT,
      decision_note TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_leave_user_status ON leave_requests(user_id, status);
    CREATE INDEX IF NOT EXISTS idx_leave_status_created ON leave_requests(status, created_at);
    CREATE INDEX IF NOT EXISTS idx_leave_dates ON leave_requests(date_from, date_to);
  `);

  // ot_requests — overtime requests (owner 2026-06-03). When a PT staff
  // clocks out AFTER their scheduled shift end, น้องฮูก asks whether they
  // had pre-approved OT; if yes they enter the time they requested to
  // work until. A supervisor/admin must APPROVE before it counts toward
  // pay. The pay engine then credits OT = min(actual clock-out,
  // requested_until) − scheduled end (only when approved). One request
  // per (user, day) — re-submitting updates it.
  db.exec(`
    CREATE TABLE IF NOT EXISTS ot_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      branch_id INTEGER REFERENCES branches(id),
      work_date TEXT NOT NULL,          -- YYYY-MM-DD (BKK)
      requested_until TEXT NOT NULL,    -- 'HH:MM' (BKK local)
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','approved','rejected')),
      decided_by INTEGER REFERENCES users(id),
      decided_at TEXT,
      note TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (user_id, work_date)
    );
    CREATE INDEX IF NOT EXISTS idx_ot_requests_status ON ot_requests(status, work_date);
    CREATE INDEX IF NOT EXISTS idx_ot_requests_user_date ON ot_requests(user_id, work_date);
  `);
  // requested_from (owner 2026-07-28): symmetric early-start OT — the HH:MM the
  // staff clocked in BEFORE their scheduled start. When approved, the payroll
  // engine lets those pre-shift minutes count so the day's over-8h becomes OT.
  // Nullable; a plain late-OT-only row leaves it NULL.
  //
  // early_status (owner 2026-08-04): the early-start segment now has its OWN
  // approval status, decoupled from `status` (which governs the late-end
  // requested_until). Before this, both segments shared one `status`, so
  // filing/deciding one silently un-approved the other (e.g. an approved
  // early-in was reset to pending the moment a late-OT request was filed for
  // the same day). Now: `status` → requested_until, `early_status` →
  // requested_from; the engine gates each independently. NULL when there is no
  // early request. Backfill inherits the row's current `status` so existing
  // approved early-ins stay approved across the migration.
  {
    const cols = db.prepare("PRAGMA table_info(ot_requests)").all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === "requested_from")) {
      db.exec("ALTER TABLE ot_requests ADD COLUMN requested_from TEXT");
    }
    if (!cols.some((c) => c.name === "early_status")) {
      db.exec("ALTER TABLE ot_requests ADD COLUMN early_status TEXT");
      // Existing early requests inherit their old (shared) decision so nobody
      // loses an already-granted early-in when this column appears.
      db.exec(
        "UPDATE ot_requests SET early_status = status WHERE requested_from IS NOT NULL AND early_status IS NULL"
      );
    }
    // OT against the labour budget (owner 2026-12-09): the estimated cost when the request was made, and whether it went beyond the OT headroom (with the reason).
    if (!cols.some((c) => c.name === "est_cost")) db.exec("ALTER TABLE ot_requests ADD COLUMN est_cost REAL");
    if (!cols.some((c) => c.name === "over_budget")) db.exec("ALTER TABLE ot_requests ADD COLUMN over_budget INTEGER NOT NULL DEFAULT 0");
    if (!cols.some((c) => c.name === "over_budget_reason")) db.exec("ALTER TABLE ot_requests ADD COLUMN over_budget_reason TEXT");
    // One OT form (owner 2026-12-09): a request filed after the work started/for a past day is flagged backdated and carries its reason.
    if (!cols.some((c) => c.name === "is_backdated")) db.exec("ALTER TABLE ot_requests ADD COLUMN is_backdated INTEGER NOT NULL DEFAULT 0");
    if (!cols.some((c) => c.name === "backdate_reason")) db.exec("ALTER TABLE ot_requests ADD COLUMN backdate_reason TEXT");
    // Daily OT quota (owner 2026-12-10): a request beyond the day's quota (or the month's OT envelope) needs an EXECUTIVE to approve; over_quota_kind = day | month.
    if (!cols.some((c) => c.name === "over_quota")) db.exec("ALTER TABLE ot_requests ADD COLUMN over_quota INTEGER NOT NULL DEFAULT 0");
    if (!cols.some((c) => c.name === "over_quota_kind")) db.exec("ALTER TABLE ot_requests ADD COLUMN over_quota_kind TEXT");
    // Supervisor-filed requests (owner 2026-12-13): a request = one day + one area + groups of people ("1 hour" / "30 minutes"); batch_id ties the rows to it.
    // source: lead = filed by the supervisor in advance · self = the staffer asked at clock-out (not on the list) · retro = asked afterwards.
    if (!cols.some((c) => c.name === "batch_id")) db.exec("ALTER TABLE ot_requests ADD COLUMN batch_id INTEGER");
    if (!cols.some((c) => c.name === "req_minutes")) db.exec("ALTER TABLE ot_requests ADD COLUMN req_minutes INTEGER");
    if (!cols.some((c) => c.name === "source")) db.exec("ALTER TABLE ot_requests ADD COLUMN source TEXT");
    // The person's own answer at clock-out when a request already covers the day ("did you work overtime?") — yes | no (owner 2026-12-13)
    if (!cols.some((c) => c.name === "staff_answer")) db.exec("ALTER TABLE ot_requests ADD COLUMN staff_answer TEXT");
    if (!cols.some((c) => c.name === "staff_answer_at")) db.exec("ALTER TABLE ot_requests ADD COLUMN staff_answer_at TEXT");
    if (!cols.some((c) => c.name === "area")) db.exec("ALTER TABLE ot_requests ADD COLUMN area TEXT");   // the person's roster position that day (ครัว, หน้าร้าน …)
    if (!cols.some((c) => c.name === "self_reason")) db.exec("ALTER TABLE ot_requests ADD COLUMN self_reason TEXT");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS ot_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER NOT NULL REFERENCES branches(id),
      work_date TEXT NOT NULL,
      area TEXT NOT NULL DEFAULT '',
      filed_by INTEGER NOT NULL REFERENCES users(id),
      reason TEXT,                       -- why, when the request goes over the month's budget
      over_budget INTEGER NOT NULL DEFAULT 0,
      over_amount REAL NOT NULL DEFAULT 0,
      est_total REAL NOT NULL DEFAULT 0,
      line_sent_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_ot_batches_branch_date ON ot_batches(branch_id, work_date);
  `);

  // Deputies who may file team overtime requests when the supervisor is off (owner 2026-12-14): per branch, optionally for a date range.
  db.exec(`
    CREATE TABLE IF NOT EXISTS ot_filers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      from_date TEXT NOT NULL,
      to_date TEXT,                              -- NULL = until removed
      added_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_ot_filers_user ON ot_filers(user_id, branch_id);
  `);
  // LINE destinations + routing (owner 2026-12-13): ONE place that keeps every LINE group / person the system may message, and a table saying
  // which notification goes to which destination (company-wide default, or per branch). A new feature only names its event; nobody pastes IDs again.
  db.exec(`
    CREATE TABLE IF NOT EXISTS line_destinations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL CHECK (kind IN ('group','user')),
      line_id TEXT NOT NULL UNIQUE,            -- Cxxxx group id or Uxxxx user id
      name TEXT NOT NULL DEFAULT '',
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      bot_in INTEGER NOT NULL DEFAULT 1,       -- groups: 1 while the bot is a member, 0 after it left
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_seen_at TEXT
    );
    CREATE TABLE IF NOT EXISTS line_routes (
      event_key TEXT NOT NULL,
      branch_id INTEGER NOT NULL DEFAULT 0,    -- 0 = company-wide default
      destination_id INTEGER NOT NULL REFERENCES line_destinations(id) ON DELETE CASCADE,
      PRIMARY KEY (event_key, branch_id, destination_id)
    );
    -- one row per reminder already sent (owner 2026-12-16): the daily/pre-due payment reminders fire once per (kind, item, day)
    CREATE TABLE IF NOT EXISTS payment_reminders (
      kind TEXT NOT NULL,
      ref_id INTEGER NOT NULL DEFAULT 0,
      day TEXT NOT NULL,
      sent_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (kind, ref_id, day)
    );
    -- นกฮูกสำรวจ (owner 2026-12-16): an admin asks the staff a few questions (e.g. who joins the New Year party); everyone answers once and may change until it closes
    CREATE TABLE IF NOT EXISTS surveys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
      anonymous INTEGER NOT NULL DEFAULT 0,
      branch_id INTEGER REFERENCES branches(id),      -- NULL = every branch
      closes_on TEXT,                                 -- 'YYYY-MM-DD' (BKK), last day to answer; NULL = until closed by hand
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL,
      closed_at TEXT
    );
    -- Hand-picked audience (owner 2026-12-17): when a survey has rows here it is for exactly these people; none = the old rule (branch_id / everyone).
    CREATE TABLE IF NOT EXISTS survey_invitees (
      survey_id INTEGER NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id),
      PRIMARY KEY (survey_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS survey_questions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      survey_id INTEGER NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('single','multi','count','text')),
      label TEXT NOT NULL,
      options TEXT NOT NULL DEFAULT '[]',             -- JSON array of choices (single / multi)
      max_count INTEGER NOT NULL DEFAULT 5,           -- count: the most people one answer may bring
      required INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_survey_questions_survey ON survey_questions(survey_id, position);
    CREATE TABLE IF NOT EXISTS survey_answers (
      question_id INTEGER NOT NULL REFERENCES survey_questions(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id),
      value TEXT NOT NULL,                            -- JSON: string | string[] | number
      answered_at TEXT NOT NULL,
      PRIMARY KEY (question_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS survey_responses (
      survey_id INTEGER NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id),
      answered_at TEXT NOT NULL,
      PRIMARY KEY (survey_id, user_id)
    );
  `);

  // break_skip_requests (owner 2026-09-13) — a staffer who does NOT want to take
  // their scheduled break asks to work through it. They file BEFORE the break
  // starts (enforced at submit); a branch supervisor/admin approves (retroactive
  // OK). An approved row makes the payroll engine NOT deduct that day's break, so
  // the freed time flows into worked minutes and — being past 8h — pays as OT
  // (see payroll-compute breakSkipDates). Both ประจำ and พาร์ทไทม์. Mirrors
  // ot_requests: one row per (user, day), re-submitting resets to pending.
  // break_label snapshots the skipped window (e.g. '14:00–16:00') for display.
  db.exec(`
    CREATE TABLE IF NOT EXISTS break_skip_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      branch_id INTEGER REFERENCES branches(id),
      work_date TEXT NOT NULL,          -- YYYY-MM-DD (BKK)
      break_label TEXT,                 -- 'HH:MM–HH:MM' snapshot of the skipped break
      reason TEXT,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','approved','rejected')),
      decided_by INTEGER REFERENCES users(id),
      decided_at TEXT,
      decision_note TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (user_id, work_date)
    );
    CREATE INDEX IF NOT EXISTS idx_break_skip_status ON break_skip_requests(status, work_date);
    CREATE INDEX IF NOT EXISTS idx_break_skip_user_date ON break_skip_requests(user_id, work_date);
  `);
  // Backdated break-skip (owner 2026-12-09): filed after the break started, or for
  // yesterday, within 24h of the clock-out. Needs a reason; the approver sees a flag.
  {
    const bsCols = db.prepare("PRAGMA table_info(break_skip_requests)").all() as Array<{ name: string }>;
    if (!bsCols.some((c) => c.name === "is_backdated")) {
      db.exec("ALTER TABLE break_skip_requests ADD COLUMN is_backdated INTEGER NOT NULL DEFAULT 0");
    }
    // Part of the break actually worked (owner 2026-12-10): NULL/NULL = the whole break (every older request); otherwise only these minutes of the break are given back as worked time.
    if (!bsCols.some((c) => c.name === "from_time")) db.exec("ALTER TABLE break_skip_requests ADD COLUMN from_time TEXT");
    if (!bsCols.some((c) => c.name === "until_time")) db.exec("ALTER TABLE break_skip_requests ADD COLUMN until_time TEXT");
  }

  // early_leave_requests (owner 2026-07-30) — a staffer who redeemed the free
  // lunch coupon but needs to leave the ≥8h shift early asks permission FIRST.
  // A supervisor/admin APPROVES; an approved row for the day exempts them from
  // the food-credit SVC clawback (an unapproved early departure forfeits the
  // credit). Mirrors ot_requests: one row per (user, day), re-submitting resets
  // to pending. No pay-engine effect — this only gates the clawback.
  db.exec(`
    CREATE TABLE IF NOT EXISTS early_leave_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      branch_id INTEGER REFERENCES branches(id),
      work_date TEXT NOT NULL,          -- YYYY-MM-DD (BKK)
      reason TEXT,                      -- staff-entered note
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','approved','rejected')),
      decided_by INTEGER REFERENCES users(id),
      decided_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (user_id, work_date)
    );
    CREATE INDEX IF NOT EXISTS idx_early_leave_status ON early_leave_requests(status, work_date);
    CREATE INDEX IF NOT EXISTS idx_early_leave_user_date ON early_leave_requests(user_id, work_date);
  `);

  // shift_change_requests — staff ask to ADD a working day (PT wanting an
  // extra shift) or SWAP a day off for another (FT taking a day off
  // without spending leave, by working a different day). v1 (owner
  // 2026-06-05): record + notify only — approval does NOT touch the
  // roster or the pay engine; an admin reflects it in the roster
  // manually. kind='extra_shift' → only work_date; kind='swap' →
  // work_date (the day worked instead) + off_date (the day taken off).
  db.exec(`
    CREATE TABLE IF NOT EXISTS shift_change_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      branch_id INTEGER REFERENCES branches(id),
      kind TEXT NOT NULL CHECK (kind IN ('extra_shift','swap')),
      work_date TEXT NOT NULL,          -- YYYY-MM-DD (BKK) — day to ADD work
      off_date TEXT,                    -- swap only — day taken off in exchange
      note TEXT,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','approved','rejected','cancelled')),
      ref_no TEXT,
      decided_by INTEGER REFERENCES users(id),
      decided_at TEXT,
      decision_note TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_shiftreq_user_status ON shift_change_requests(user_id, status);
    CREATE INDEX IF NOT EXISTS idx_shiftreq_branch_status ON shift_change_requests(branch_id, status, work_date);
  `);
  // Staff-chosen slot on an extra-shift request (owner 2026-07-31): the staff
  // now picks ตำแหน่ง (roster_positions) + เวลา (shift_codes) at request time, so
  // the admin just approves. Nullable — legacy rows + swaps may leave them NULL;
  // approve-assign falls back to admin-picked values when absent.
  {
    const scrCols = db.prepare("PRAGMA table_info(shift_change_requests)").all() as Array<{ name: string }>;
    if (!scrCols.some((c) => c.name === "position_id")) {
      db.exec("ALTER TABLE shift_change_requests ADD COLUMN position_id INTEGER REFERENCES roster_positions(id)");
    }
    if (!scrCols.some((c) => c.name === "shift_code_id")) {
      db.exec("ALTER TABLE shift_change_requests ADD COLUMN shift_code_id INTEGER REFERENCES shift_codes(id)");
    }
  }
  // A third kind (owner 2026-12-25): 'change_shift' — the same working day, but a different shift (e.g. 11:00 → 16:00). Widening the CHECK needs a
  // table rebuild; from_shift_code_id keeps the shift the person was rostered on when asking. Runs once (guarded by the stored DDL).
  {
    const ddl = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'shift_change_requests'").get() as { sql: string } | undefined)?.sql ?? "";
    if (ddl && !ddl.includes("change_shift")) {
      db.exec("PRAGMA foreign_keys = OFF");
      try {
        db.transaction(() => {
          db.exec(`
            CREATE TABLE shift_change_requests_new (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
              branch_id INTEGER REFERENCES branches(id),
              kind TEXT NOT NULL CHECK (kind IN ('extra_shift','swap','change_shift')),
              work_date TEXT NOT NULL,
              off_date TEXT,
              note TEXT,
              status TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending','approved','rejected','cancelled')),
              ref_no TEXT,
              decided_by INTEGER REFERENCES users(id),
              decided_at TEXT,
              decision_note TEXT,
              created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
              position_id INTEGER REFERENCES roster_positions(id),
              shift_code_id INTEGER REFERENCES shift_codes(id),
              from_shift_code_id INTEGER REFERENCES shift_codes(id)
            );
            INSERT INTO shift_change_requests_new
              (id, user_id, branch_id, kind, work_date, off_date, note, status, ref_no, decided_by, decided_at, decision_note, created_at, position_id, shift_code_id)
              SELECT id, user_id, branch_id, kind, work_date, off_date, note, status, ref_no, decided_by, decided_at, decision_note, created_at, position_id, shift_code_id
              FROM shift_change_requests;
            DROP TABLE shift_change_requests;
            ALTER TABLE shift_change_requests_new RENAME TO shift_change_requests;
            CREATE INDEX IF NOT EXISTS idx_shiftreq_user_status ON shift_change_requests(user_id, status);
            CREATE INDEX IF NOT EXISTS idx_shiftreq_branch_status ON shift_change_requests(branch_id, status, work_date);
          `);
        })();
      } finally { db.exec("PRAGMA foreign_keys = ON"); }
    }
  }

  // Same-day peer shift swap (owner 2026-06-23) — A trades their shift with
  // B on the SAME day; B taps accept and the two roster_assignments rows swap
  // user_id atomically. No admin approval (unlike shift_change_requests above).
  db.exec(`
    CREATE TABLE IF NOT EXISTS shift_swap_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      swap_date TEXT NOT NULL,                 -- YYYY-MM-DD (BKK) — the day both work
      initiator_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      target_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      initiator_shift TEXT,                    -- snapshot label e.g. "11:00–20:00 (A)"
      target_shift TEXT,                       -- snapshot label
      note TEXT,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','accepted','declined','cancelled')),
      ref_no TEXT,
      decided_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_shiftswap_target ON shift_swap_requests(target_user_id, status);
    CREATE INDEX IF NOT EXISTS idx_shiftswap_initiator ON shift_swap_requests(initiator_user_id, status);
  `);

  // Phase 1C v2 migrations — extend users + leave_requests
  const ucols2 = db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>;
  const unames = new Set(ucols2.map((c) => c.name));
  if (!unames.has("gender")) db.exec("ALTER TABLE users ADD COLUMN gender TEXT"); // 'male'|'female'|null
  if (!unames.has("employment_type")) db.exec("ALTER TABLE users ADD COLUMN employment_type TEXT"); // 'pt'|'ft'|null

  // Chain-of-command for approvals (added 2026-05). Owner direction:
  // staff requests (leave / resignation / future approvals) route to
  // a direct manager first; if they don't decide within
  // escalation_hours, the request escalates up the chain to the
  // manager's manager, eventually super_admin.
  //   reports_to_user_id  — direct manager. NULL = top of chain
  //                          (super_admin is the implicit ceiling).
  //   escalation_hours    — how long this user's queue may sit
  //                          before the request escalates. NULL =
  //                          use SYSTEM default (24h).
  if (!unames.has("reports_to_user_id")) {
    db.exec("ALTER TABLE users ADD COLUMN reports_to_user_id INTEGER REFERENCES users(id)");
  }
  if (!unames.has("escalation_hours")) {
    db.exec("ALTER TABLE users ADD COLUMN escalation_hours INTEGER");
  }

  const lrcols = db.prepare("PRAGMA table_info(leave_requests)").all() as Array<{ name: string }>;
  const lnames = new Set(lrcols.map((c) => c.name));
  if (!lnames.has("hours")) db.exec("ALTER TABLE leave_requests ADD COLUMN hours REAL"); // null = full day(s)
  if (!lnames.has("evidence_filename")) db.exec("ALTER TABLE leave_requests ADD COLUMN evidence_filename TEXT");
  if (!lnames.has("created_by")) db.exec("ALTER TABLE leave_requests ADD COLUMN created_by INTEGER REFERENCES users(id)");
  // Phase 1C v4: special-track flag (ต้องอนุมัติพิเศษโดยผู้บริหาร)
  if (!lnames.has("is_special_request")) db.exec("ALTER TABLE leave_requests ADD COLUMN is_special_request INTEGER NOT NULL DEFAULT 0");
  // Phase 1C v9: replaces_id — ลิงก์คำขอใหม่ที่แก้แล้วกลับไปยังคำขอเดิม
  if (!lnames.has("replaces_id")) db.exec("ALTER TABLE leave_requests ADD COLUMN replaces_id INTEGER");

  // Chain-of-command tracking (added 2026-05). The leave request is
  // assigned to a specific approver at creation time (the requester's
  // reports_to_user_id, falling back to super_admin). When that
  // approver doesn't decide within their escalation_hours, the cron
  // sweeper reassigns to THEIR manager and bumps escalated_to_level.
  // history_json keeps the full audit trail of who saw it when.
  //   current_approver_user_id  — who needs to action this NOW.
  //                                Null = nobody assigned yet (legacy).
  //   escalated_to_level         — 0 = first assignee, 1 = first
  //                                 escalation up the chain, etc.
  //   last_escalated_at          — ISO ts of the most recent
  //                                 reassignment (used by the cron
  //                                 sweep + LINE timer display).
  //   approval_history           — JSON array of
  //                                 [{user_id, assigned_at, level}].
  if (!lnames.has("current_approver_user_id")) {
    db.exec("ALTER TABLE leave_requests ADD COLUMN current_approver_user_id INTEGER REFERENCES users(id)");
  }
  if (!lnames.has("escalated_to_level")) {
    db.exec("ALTER TABLE leave_requests ADD COLUMN escalated_to_level INTEGER NOT NULL DEFAULT 0");
  }
  if (!lnames.has("last_escalated_at")) {
    db.exec("ALTER TABLE leave_requests ADD COLUMN last_escalated_at TEXT");
  }
  if (!lnames.has("approval_history")) {
    db.exec("ALTER TABLE leave_requests ADD COLUMN approval_history TEXT");
  }
  db.exec("CREATE INDEX IF NOT EXISTS idx_leave_approver_pending ON leave_requests(current_approver_user_id, status)");

  // leave_types catalog (กฎเกณฑ์การลา)
  db.exec(`
    CREATE TABLE IF NOT EXISTS leave_types (
      code TEXT PRIMARY KEY,
      default_quota_days REAL,
      gender_eligibility TEXT NOT NULL DEFAULT 'all' CHECK (gender_eligibility IN ('all','male','female')),
      employment_eligibility TEXT NOT NULL DEFAULT 'all' CHECK (employment_eligibility IN ('all','pt','ft')),
      requires_pre_approval INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0
    );
  `);
  // Phase 1C v4: เพิ่มคอลัมน์ requires_evidence (DEFAULT 1 — ต้องแนบหลักฐาน)
  const ltcols = db.prepare("PRAGMA table_info(leave_types)").all() as Array<{ name: string }>;
  if (!ltcols.some((c) => c.name === "requires_evidence")) {
    db.exec("ALTER TABLE leave_types ADD COLUMN requires_evidence INTEGER NOT NULL DEFAULT 1");
  }

  // seed/update — idempotent (รวมการลบ pilgrimage)
  db.prepare("DELETE FROM leave_types WHERE code = 'pilgrimage'").run();
  const seedLeaveType = db.prepare(`
    INSERT INTO leave_types (code, default_quota_days, gender_eligibility, employment_eligibility, requires_pre_approval, requires_evidence, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(code) DO UPDATE SET
      default_quota_days = excluded.default_quota_days,
      gender_eligibility = excluded.gender_eligibility,
      employment_eligibility = excluded.employment_eligibility,
      requires_pre_approval = excluded.requires_pre_approval,
      requires_evidence = excluded.requires_evidence,
      sort_order = excluded.sort_order
  `);
  // [code, quota_days, gender, employment, pre_approval, requires_evidence, sort]
  const types: Array<[string, number | null, string, string, number, number, number]> = [
    ["sick",          30,   "all",    "all", 0, 1, 1],   // ต้องแนบหลักฐานเสมอ
    ["personal",      3,    "all",    "all", 0, 0, 2],   // ไม่บังคับแนบ
    ["annual",        6,    "all",    "all", 0, 0, 3],   // ไม่บังคับแนบ
    ["pt_emergency",  null, "all",    "pt",  0, 1, 4],
    ["maternity",     98,   "female", "all", 1, 1, 5],
    ["sterilization", null, "all",    "all", 1, 1, 6],
    ["ordination",    90,   "male",   "all", 0, 1, 7],
    ["military",      60,   "male",   "all", 0, 1, 8],
    // ลาไม่รับค่าจ้าง (owner 2026-06-17): no quota; the day is deducted at
    // salary/30 even for FT. Label lives in line.ts; payroll deduction in
    // payroll-compute.ts (unpaidLeaveDays). No evidence/pre-approval gate.
    ["unpaid",        null, "all",    "all", 0, 0, 9],
    // วันหยุดประเพณีสะสม (owner 2026-08-03): 13/ปี แต่โควตาคิดแบบ accrual ตามอายุงาน
    // ใน leave.ts (getEffectiveQuotaDays) — 13 นี้เป็นค่าอ้างอิง/เพดานต่อปีเท่านั้น.
    ["holiday",       13,   "all",    "all", 0, 0, 10]
  ];
  for (const t of types) seedLeaveType.run(...t);

  // user_leave_quotas — admin override quota รายคน (Phase 1C v4)
  // ถ้าไม่มี row → ใช้ default จาก leave_types
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_leave_quotas (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      quota_days REAL NOT NULL,
      updated_by INTEGER REFERENCES users(id),
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, type)
    );
  `);

  // leave_unlocks — admin pre-approves ก่อนพนักงานขอลาประเภทพิเศษ (maternity, sterilization)
  db.exec(`
    CREATE TABLE IF NOT EXISTS leave_unlocks (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      unlocked_by INTEGER NOT NULL REFERENCES users(id),
      unlocked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      evidence_filename TEXT,
      expected_date TEXT,
      notes TEXT,
      PRIMARY KEY (user_id, type)
    );
  `);

  // Phase 1C v3: hire_date + public_holidays
  if (!unames.has("hire_date")) db.exec("ALTER TABLE users ADD COLUMN hire_date TEXT");
  // Phase 1C v5: weekly_off_day (0=Sun, 1=Mon, ..., 6=Sat, NULL=ยังไม่ตั้ง)
  // (deprecated — kept for backward compat; readers should use weekly_off_days)
  if (!unames.has("weekly_off_day")) db.exec("ALTER TABLE users ADD COLUMN weekly_off_day INTEGER");
  // Phase C v6: weekly_off_days (CSV of digits, e.g. "1,2" = Mon+Tue) — supports multi-day
  if (!unames.has("weekly_off_days")) {
    db.exec("ALTER TABLE users ADD COLUMN weekly_off_days TEXT");
    // Migrate legacy single-day value into the new CSV column
    db.exec(`
      UPDATE users
      SET weekly_off_days = CAST(weekly_off_day AS TEXT)
      WHERE weekly_off_day IS NOT NULL AND weekly_off_days IS NULL
    `);
  }
  // Phase C v7: per-staff LINE userId (for sending Flex messages on clock-in etc.)
  // Bound manually by admin in the employees edit modal — admin gets the userId
  // from LINE OA dashboard or from the webhook log when staff messages the OA.
  if (!unames.has("line_user_id")) db.exec("ALTER TABLE users ADD COLUMN line_user_id TEXT");
  // Phase 1C v6: resignation unlock (admin เปิดสิทธิ์ให้ staff ส่งคำขอลาออก)
  if (!unames.has("resignation_unlocked_at")) db.exec("ALTER TABLE users ADD COLUMN resignation_unlocked_at TEXT");
  if (!unames.has("resignation_unlocked_by")) db.exec("ALTER TABLE users ADD COLUMN resignation_unlocked_by INTEGER REFERENCES users(id)");
  // TC-5: expected shift start time per user (HH:MM, Bangkok local).
  // Used by the late-detection helper — clock-in time later than this
  // (+ grace period) flags the entry as late. NULL means we can't
  // compute lateness for this staff member; the monthly view shows
  // their entries without a late count.
  if (!unames.has("shift_start_time")) {
    db.exec("ALTER TABLE users ADD COLUMN shift_start_time TEXT");
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS public_holidays (
      date TEXT PRIMARY KEY,
      name_th TEXT NOT NULL,
      name_en TEXT NOT NULL
    );
  `);
  // Phase 1C v7: is_workday flag — สำหรับวันหยุดที่ธุรกิจถือเป็นวันทำงานปกติ
  // (เช่น วันแรงงาน — ร้านอาหารยังเปิด ให้พนักงานหยุดวันอื่นทดแทน)
  const phcols = db.prepare("PRAGMA table_info(public_holidays)").all() as Array<{ name: string }>;
  if (!phcols.some((c) => c.name === "is_workday")) {
    db.exec("ALTER TABLE public_holidays ADD COLUMN is_workday INTEGER NOT NULL DEFAULT 0");
  }
  // 2026-06-03: pt_special — owner rule. PT staff don't get traditional
  // public holidays; instead the company designates ~13 "วันพิเศษ" a
  // year that pay PT at the 1.5× special rate. These are SEPARATE from
  // public holidays (which are now info-only: "วันลูกค้าเยอะ"). The PT
  // premium reads ONLY pt_special=1; a date can be a public holiday,
  // a pt_special day, both, or neither.
  if (!phcols.some((c) => c.name === "pt_special")) {
    db.exec("ALTER TABLE public_holidays ADD COLUMN pt_special INTEGER NOT NULL DEFAULT 0");
  }
  // double_pay (owner 2026-07-21): a designated วันจ่ายสองเท่า — EVERY employee who
  // works that day earns 2× on both ค่าตอบแทนฐาน and ค่าล่วงเวลา (FT + PT alike).
  // Separate from pt_special (1.5× PT-only); when a date is double_pay=1 the 2×
  // wins for PT. Only the designated dates are affected.
  if (!phcols.some((c) => c.name === "double_pay")) {
    db.exec("ALTER TABLE public_holidays ADD COLUMN double_pay INTEGER NOT NULL DEFAULT 0");
  }
  // Per-branch scope for holiday premiums (owner 2026-09-05): a วันจ่ายสองเท่า
  // (double_pay) หรือ วันพิเศษ PT (pt_special) can be limited to specific branches
  // — clinic vs restaurant don't share the same 2×/1.5× days. A date with NO rows
  // here applies to EVERY branch (backward compatible with all existing data); a
  // date WITH rows applies only to the listed branches. Governs both flags for the
  // date (one scope per date keeps the picker simple).
  db.exec(`
    CREATE TABLE IF NOT EXISTS holiday_branch_scope (
      date TEXT NOT NULL,
      branch_id INTEGER NOT NULL,
      PRIMARY KEY (date, branch_id)
    );
  `);
  // Seed Thai public holidays — ON CONFLICT DO NOTHING เพื่อไม่ทับค่าที่แอดมินแก้
  // วันลูนาร์เป็นค่าประมาณ — แอดมินปรับผ่าน /admin/persona/holidays ได้
  const seedHoliday = db.prepare(`
    INSERT INTO public_holidays (date, name_th, name_en) VALUES (?, ?, ?)
    ON CONFLICT(date) DO NOTHING
  `);

  // วันหยุดตามวันที่คงที่ (ไม่ใช้ลูนาร์)
  const FIXED: Array<[number, number, string, string]> = [
    [1, 1,  "วันขึ้นปีใหม่", "New Year's Day"],
    [4, 6,  "วันจักรี", "Chakri Memorial Day"],
    [4, 13, "วันสงกรานต์", "Songkran Day"],
    [4, 14, "วันสงกรานต์", "Songkran Day"],
    [4, 15, "วันสงกรานต์", "Songkran Day"],
    [5, 1,  "วันแรงงานแห่งชาติ", "National Labour Day"],
    [5, 4,  "วันฉัตรมงคล", "Coronation Day"],
    [6, 3,  "วันเฉลิมพระชนมพรรษาสมเด็จพระบรมราชินี", "Queen's Birthday"],
    [7, 28, "วันเฉลิมพระชนมพรรษา ร.10", "King's Birthday"],
    [8, 12, "วันเฉลิมพระชนมพรรษาสมเด็จพระบรมราชชนนีพันปีหลวง / วันแม่", "Mother's Day"],
    [10, 13, "วันคล้ายวันสวรรคต ร.9", "King Bhumibol Memorial Day"],
    [10, 23, "วันปิยมหาราช", "Chulalongkorn Day"],
    [12, 5,  "วันคล้ายวันพระบรมราชสมภพ ร.9 / วันชาติ", "King Bhumibol's Birthday / National Day"],
    [12, 10, "วันรัฐธรรมนูญ", "Constitution Day"],
    [12, 31, "วันสิ้นปี", "New Year's Eve"]
  ];

  // วันลูนาร์ — ระบุปีต่อปี (ค่าประมาณตามปฏิทินจันทรคติ — แอดมินแก้ได้)
  // วันมาฆบูชา / วิสาขบูชา / อาสาฬหบูชา + เข้าพรรษา (อาสาฬหบูชา + 1)
  const LUNAR: Record<string, Array<[string, string, string]>> = {
    "2026": [
      ["2026-03-03", "วันมาฆบูชา", "Makha Bucha Day"],
      ["2026-05-31", "วันวิสาขบูชา", "Visakha Bucha Day"],
      ["2026-07-30", "วันอาสาฬหบูชา", "Asalha Bucha Day"],
      ["2026-07-31", "วันเข้าพรรษา", "Buddhist Lent Day"]
    ],
    "2027": [
      ["2027-02-21", "วันมาฆบูชา", "Makha Bucha Day"],
      ["2027-05-20", "วันวิสาขบูชา", "Visakha Bucha Day"],
      ["2027-07-18", "วันอาสาฬหบูชา", "Asalha Bucha Day"],
      ["2027-07-19", "วันเข้าพรรษา", "Buddhist Lent Day"]
    ],
    "2028": [
      ["2028-02-10", "วันมาฆบูชา", "Makha Bucha Day"],
      ["2028-05-08", "วันวิสาขบูชา", "Visakha Bucha Day"],
      ["2028-07-06", "วันอาสาฬหบูชา", "Asalha Bucha Day"],
      ["2028-07-07", "วันเข้าพรรษา", "Buddhist Lent Day"]
    ],
    "2029": [
      ["2029-02-28", "วันมาฆบูชา", "Makha Bucha Day"],
      ["2029-05-27", "วันวิสาขบูชา", "Visakha Bucha Day"],
      ["2029-07-25", "วันอาสาฬหบูชา", "Asalha Bucha Day"],
      ["2029-07-26", "วันเข้าพรรษา", "Buddhist Lent Day"]
    ],
    "2030": [
      ["2030-02-17", "วันมาฆบูชา", "Makha Bucha Day"],
      ["2030-05-16", "วันวิสาขบูชา", "Visakha Bucha Day"],
      ["2030-07-14", "วันอาสาฬหบูชา", "Asalha Bucha Day"],
      ["2030-07-15", "วันเข้าพรรษา", "Buddhist Lent Day"]
    ]
  };

  // Seed 5 years (2026-2030)
  for (let year = 2026; year <= 2030; year++) {
    const yStr = String(year);
    for (const [mm, dd, th, en] of FIXED) {
      const date = `${yStr}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
      seedHoliday.run(date, th, en);
    }
    for (const [date, th, en] of LUNAR[yStr] || []) {
      seedHoliday.run(date, th, en);
    }
  }

  // Phase 1C v7: migrate CHECK constraints to include 'revision_requested'
  // SQLite ไม่อนุญาต ALTER CHECK → ต้อง recreate table
  const lrSql = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='leave_requests'"
  ).get() as { sql: string } | undefined;
  if (lrSql && !lrSql.sql.includes("'revision_requested'")) {
    db.exec(`
      BEGIN;
      CREATE TABLE leave_requests_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        date_from TEXT NOT NULL,
        date_to TEXT NOT NULL,
        days REAL NOT NULL,
        hours REAL,
        reason TEXT,
        evidence_filename TEXT,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN
          ('pending','approved','rejected','cancelled','revision_requested')),
        decided_by INTEGER REFERENCES users(id),
        decided_at TEXT,
        decision_note TEXT,
        created_by INTEGER REFERENCES users(id),
        is_special_request INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      INSERT INTO leave_requests_new
        (id, user_id, type, date_from, date_to, days, hours, reason,
         evidence_filename, status, decided_by, decided_at, decision_note,
         created_by, is_special_request, created_at)
      SELECT id, user_id, type, date_from, date_to, days, hours, reason,
             evidence_filename, status, decided_by, decided_at, decision_note,
             created_by, COALESCE(is_special_request, 0), created_at
      FROM leave_requests;
      DROP TABLE leave_requests;
      ALTER TABLE leave_requests_new RENAME TO leave_requests;
      CREATE INDEX IF NOT EXISTS idx_leave_user_status ON leave_requests(user_id, status);
      CREATE INDEX IF NOT EXISTS idx_leave_status_created ON leave_requests(status, created_at);
      CREATE INDEX IF NOT EXISTS idx_leave_dates ON leave_requests(date_from, date_to);
      COMMIT;
    `);
    // The rebuild above recreates leave_requests WITHOUT branch_id (it predates
    // that column). ensureBranchIdColumn already ran earlier this pass, so on a
    // brand-new DB the column would be silently lost until the next process
    // restart — which makes computeMonthlyAttendanceStats (WHERE branch_id = ?)
    // throw. Re-assert it here so a single migration pass leaves it present.
    ensureBranchIdColumn("leave_requests");
    db.exec(`CREATE INDEX IF NOT EXISTS idx_leave_branch_status
      ON leave_requests(branch_id, status, created_at);`);
  }

  // Phase 1C v5: resignation_requests
  db.exec(`
    CREATE TABLE IF NOT EXISTS resignation_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      proposed_last_day TEXT NOT NULL,
      computed_min_last_day TEXT NOT NULL,
      reason TEXT NOT NULL,
      evidence_filename TEXT,
      is_special_request INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','approved','rejected','cancelled','revision_requested')),
      decided_by INTEGER REFERENCES users(id),
      decided_at TEXT,
      decision_note TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_resignation_user ON resignation_requests(user_id);
    CREATE INDEX IF NOT EXISTS idx_resignation_status ON resignation_requests(status, created_at);
  `);

  // RESERVA: branch status / opening date / weekly closed days
  const bcols2 = db.prepare("PRAGMA table_info(branches)").all() as Array<{ name: string }>;
  const bnames2 = new Set(bcols2.map((c) => c.name));
  if (!bnames2.has("status")) {
    db.exec("ALTER TABLE branches ADD COLUMN status TEXT NOT NULL DEFAULT 'open'");
  }
  // Document-number code of a branch (owner 2027-01-02): PR/PO numbers of a branch read PR-NAMA-2027-0001 and run separately per branch.
  if (!bnames2.has("doc_code")) {
    db.exec("ALTER TABLE branches ADD COLUMN doc_code TEXT");
  }
  db.prepare("UPDATE branches SET doc_code = 'NAMA' WHERE doc_code IS NULL AND name LIKE 'NAMA%'").run();
  db.prepare("UPDATE branches SET doc_code = 'HYPO' WHERE doc_code IS NULL AND name = 'HYPOPLARAEMIA'").run();
  if (!bnames2.has("opens_on")) {
    db.exec("ALTER TABLE branches ADD COLUMN opens_on TEXT");
  }
  // One-time fix (owner 2026-09-28): a Thai Buddhist-calendar date picker (Safari)
  // committed opens_on with the Buddhist year — e.g. "2569-07-25" for 25 Jul 2026 —
  // which left a mid-year branch judged against a full-year target. Fold any
  // clearly-Buddhist year (>= 2400, no real Gregorian opening date reaches it)
  // back to CE, so every reader (analytics + customer pages) agrees. Idempotent:
  // once folded the year is < 2400 and never matches again.
  db.exec(`
    UPDATE branches
    SET opens_on = printf('%04d', CAST(substr(opens_on, 1, 4) AS INTEGER) - 543) || substr(opens_on, 5)
    WHERE opens_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
      AND CAST(substr(opens_on, 1, 4) AS INTEGER) >= 2400
  `);
  if (!bnames2.has("closed_weekdays")) {
    db.exec("ALTER TABLE branches ADD COLUMN closed_weekdays TEXT"); // JSON array '[1,2]'
  }
  // RESERVA: lunch break (พักกลางวัน) — applies on lunch_break_weekdays
  if (!bnames2.has("lunch_break_start")) {
    db.exec("ALTER TABLE branches ADD COLUMN lunch_break_start TEXT"); // 'HH:MM'
  }
  if (!bnames2.has("lunch_break_end")) {
    db.exec("ALTER TABLE branches ADD COLUMN lunch_break_end TEXT");
  }
  if (!bnames2.has("lunch_break_weekdays")) {
    db.exec("ALTER TABLE branches ADD COLUMN lunch_break_weekdays TEXT"); // '[1,2,3,4,5]' = Mon-Fri
  }
  // วันพิเศษที่เปิดเต็มวัน (override lunch break) เช่น วันธรรมดาที่จัดงานพิเศษ
  if (!bnames2.has("no_lunch_break_dates")) {
    db.exec("ALTER TABLE branches ADD COLUMN no_lunch_break_dates TEXT"); // '["2026-12-31"]'
  }
  // INSIGNA review funnel (owner 2026-09-23): each branch has its own
  // Google Business Profile, so the "write a review" deep link is
  // per-branch. Prefer the writereview?placeid=… form so the customer
  // lands straight on the star dialog. NULL = branch not wired yet.
  if (!bnames2.has("google_review_url")) {
    db.exec("ALTER TABLE branches ADD COLUMN google_review_url TEXT");
  }
  // Display order — lower number = appears first in lists. NAMA is the
  // company flagship and should always come first; everything else falls
  // back to alphabetical via the secondary ORDER BY name.
  if (!bnames2.has("display_order")) {
    db.exec("ALTER TABLE branches ADD COLUMN display_order INTEGER NOT NULL DEFAULT 100");
    db.exec("UPDATE branches SET display_order = 1 WHERE slug = 'nama-sriracha'");
  }
  // Optional second CTA on the customer LINE Flex card. Branch admin can
  // set a label + URL for things like 'เมนูอาหาร' (Google Drive PDF) or
  // 'ทาง Google Maps'. Both must be set for the button to render.
  if (!bnames2.has("extra_button_label")) {
    db.exec("ALTER TABLE branches ADD COLUMN extra_button_label TEXT");
  }
  if (!bnames2.has("extra_button_url")) {
    db.exec("ALTER TABLE branches ADD COLUMN extra_button_url TEXT");
  }
  // Per-branch base PT hourly rate (owner 2026-09-19) — overrides the company
  // payroll_settings.pt_default_hourly_rate for this branch only. NULL = use the
  // company default. Applied as the fallback when an employee has no own rate.
  if (!bnames2.has("pt_default_hourly_rate")) {
    db.exec("ALTER TABLE branches ADD COLUMN pt_default_hourly_rate REAL");
  }
  // 2026-05-30 — shift_close default-field highlight toggles. Three
  // money fields (closing drawer, service charge, daily revenue) are
  // baked into the post-shift summary card. Until now they were ALL
  // forced into the red headline box regardless, which made the card
  // look cluttered and gave admin no way to emphasise the one number
  // that actually matters for their branch ("ยอดขาย is the KPI for
  // NAMA; ยอดเงินปิดงาน for HYPOPLARAEMIA").
  //
  // Each column: 1 = include in the red headline box; 0 = fall
  // through to the normal checklist body where the row renders bold
  // (kind='amount') but without the dramatic background.
  //
  // Default 1 across the board preserves existing behaviour for any
  // branch that hasn't touched the new settings yet.
  if (!bnames2.has("sc_show_drawer_primary")) {
    db.exec("ALTER TABLE branches ADD COLUMN sc_show_drawer_primary INTEGER NOT NULL DEFAULT 1");
  }
  if (!bnames2.has("sc_show_svc_primary")) {
    db.exec("ALTER TABLE branches ADD COLUMN sc_show_svc_primary INTEGER NOT NULL DEFAULT 1");
  }
  if (!bnames2.has("sc_show_revenue_primary")) {
    db.exec("ALTER TABLE branches ADD COLUMN sc_show_revenue_primary INTEGER NOT NULL DEFAULT 1");
  }
  // 2026-05-30 — extend the 3 default fields with custom label +
  // display order. NULL label = fall back to the hardcoded default
  // ("ยอดเงินปิดงาน" / "เซอร์วิสชาร์จวันนี้" / "ยอดขายวันนี้").
  // Display order is a small positive int: lower = renders first.
  // Defaults preserve the legacy 1 → 2 → 3 sequence so existing
  // branches see no visible change until they reorder.
  if (!bnames2.has("sc_drawer_label")) {
    db.exec("ALTER TABLE branches ADD COLUMN sc_drawer_label TEXT");
  }
  if (!bnames2.has("sc_svc_label")) {
    db.exec("ALTER TABLE branches ADD COLUMN sc_svc_label TEXT");
  }
  if (!bnames2.has("sc_revenue_label")) {
    db.exec("ALTER TABLE branches ADD COLUMN sc_revenue_label TEXT");
  }
  if (!bnames2.has("sc_drawer_order")) {
    db.exec("ALTER TABLE branches ADD COLUMN sc_drawer_order INTEGER NOT NULL DEFAULT 1");
  }
  if (!bnames2.has("sc_svc_order")) {
    db.exec("ALTER TABLE branches ADD COLUMN sc_svc_order INTEGER NOT NULL DEFAULT 2");
  }
  if (!bnames2.has("sc_revenue_order")) {
    db.exec("ALTER TABLE branches ADD COLUMN sc_revenue_order INTEGER NOT NULL DEFAULT 3");
  }
  // Fallback contact phone — shown to the customer in the "request received,
  // awaiting confirmation" LINE message so they have a way to follow up if
  // admin doesn't get to their pending booking. Optional; if unset the
  // pending message just omits the phone line.
  if (!bnames2.has("contact_phone")) {
    db.exec("ALTER TABLE branches ADD COLUMN contact_phone TEXT");
  }
  // Customer LINE OA URL (added 2026-05) — admin pastes the branch's
  // public LINE "add friend" URL (https://line.me/R/ti/p/@xxx). The
  // customer branch picker (/reserva) opens this URL instead of
  // /reserva/<slug> when set, so customers always reach the OA
  // BEFORE the booking form. The OA's rich menu then deep-links
  // back into the booking form. NULL = fall back to the direct
  // booking link (legacy behaviour).
  if (!bnames2.has("customer_line_oa_url")) {
    db.exec("ALTER TABLE branches ADD COLUMN customer_line_oa_url TEXT");
  }
  // Cross-branch promotion matrix (added 2026-05). When a customer
  // visits /reserva?from=<thisBranchSlug>, the picker only shows the
  // OTHER branches the admin of <thisBranch> has enabled here, using
  // the URLs the admin has typed. Stored as JSON because the matrix
  // is tiny (4 branches × 4 entries = 16 rows max company-wide) and
  // we never query it relationally.
  //
  // Shape: Array<{ target_slug: string; url: string | null; enabled: boolean }>
  // NULL or empty array = no cross-promotions; the picker without
  // ?from still shows every branch with its own customer_line_oa_url
  // (legacy behaviour preserved).
  if (!bnames2.has("cross_promotions")) {
    db.exec("ALTER TABLE branches ADD COLUMN cross_promotions TEXT");
  }
  // LINE group ID for staff notifications — when set, notifyStaff()
  // pushes to this single group instead of looping over staff_line_user_ids.
  // Format: 'C' followed by ~32 hex chars (LINE's group ID format).
  // Captured by the webhook on a `join` event when admin invites the OA
  // into the group; the bot replies with the ID so admin can copy it
  // into /admin/reserva/settings. Cheaper too — 1 push reaches all
  // group members instead of N pushes for N staff.
  if (!bnames2.has("staff_group_id")) {
    db.exec("ALTER TABLE branches ADD COLUMN staff_group_id TEXT");
  }
  // Per-branch notification audience toggles — admin can mute any
  // (event × audience) combo from the messaging settings card. Defaults
  // mirror the prior hardcoded behaviour, EXCEPT staff_reminder which
  // defaults OFF: the "ใกล้ถึงเวลาจอง" reminder in the staff group is
  // pure noise (customers already get reminded directly), and it was
  // the first toggle admin asked for.
  if (!bnames2.has("notify_customer_pending")) {
    db.exec("ALTER TABLE branches ADD COLUMN notify_customer_pending INTEGER NOT NULL DEFAULT 1");
  }
  if (!bnames2.has("notify_customer_created")) {
    db.exec("ALTER TABLE branches ADD COLUMN notify_customer_created INTEGER NOT NULL DEFAULT 1");
  }
  if (!bnames2.has("notify_customer_reminder")) {
    db.exec("ALTER TABLE branches ADD COLUMN notify_customer_reminder INTEGER NOT NULL DEFAULT 1");
  }
  if (!bnames2.has("notify_staff_pending")) {
    db.exec("ALTER TABLE branches ADD COLUMN notify_staff_pending INTEGER NOT NULL DEFAULT 1");
  }
  if (!bnames2.has("notify_staff_created")) {
    db.exec("ALTER TABLE branches ADD COLUMN notify_staff_created INTEGER NOT NULL DEFAULT 1");
  }
  if (!bnames2.has("notify_staff_reminder")) {
    db.exec("ALTER TABLE branches ADD COLUMN notify_staff_reminder INTEGER NOT NULL DEFAULT 0");
  }
  // PERSONA readiness round times — per-branch HH:MM. Used in the
  // readiness LINE Flex card title and (eventually) for scheduling
  // reminders. Default 11:30 / 16:00 mirrors the original hardcoded
  // round names so a fresh upgrade keeps the same display. Admin can
  // edit per branch at /admin/persona/settings.
  if (!bnames2.has("readiness_morning_time")) {
    db.exec("ALTER TABLE branches ADD COLUMN readiness_morning_time TEXT NOT NULL DEFAULT '11:30'");
  }
  if (!bnames2.has("readiness_afternoon_time")) {
    db.exec("ALTER TABLE branches ADD COLUMN readiness_afternoon_time TEXT NOT NULL DEFAULT '16:00'");
  }
  // Per-branch brand colour — hex string (e.g. '#e94560') used as the
  // Flex card header background. NULL = use the default IKIGAI ink colour.
  // Lets each branch reflect their own CI in the LINE notifications.
  if (!bnames2.has("brand_color")) {
    db.exec("ALTER TABLE branches ADD COLUMN brand_color TEXT");
  }

  // RECRUITA per-branch interview venue (owner 2026-07-06): a HYPO applicant
  // interviews at HYPO, a NAMA applicant at NAMA. interview_address is the
  // human-readable venue shown to the candidate; interview_map_url is the
  // "นำทางมาสถานที่นัดสัมภาษณ์" nav link on the LINE card. Both per-branch,
  // superseding the single global system_settings.recruita_interview_map_url.
  if (!bnames2.has("interview_address")) {
    db.exec("ALTER TABLE branches ADD COLUMN interview_address TEXT");
  }
  if (!bnames2.has("interview_map_url")) {
    db.exec("ALTER TABLE branches ADD COLUMN interview_map_url TEXT");
  }

  // PERSONA Time Clock anti-cheat: GPS geofence + QR code verification.
  // Both are independently toggleable so admin can phase them in
  // without breaking clock-in for staff before the staff UI ships
  // location/QR capture. When both disabled the clock-in API skips
  // the corresponding validation entirely (current legacy behaviour).
  //
  //   - latitude/longitude:        centre of allowed clock-in area
  //   - geofence_radius_meters:    max distance from centre (default 100m)
  //   - geofence_enabled:          0/1, gates the lat/lng check
  //   - clock_qr_token:            opaque random string admin generates,
  //                                printed as a QR poster in the shop
  //   - clock_qr_enabled:          0/1, gates the QR check
  if (!bnames2.has("latitude")) {
    db.exec("ALTER TABLE branches ADD COLUMN latitude REAL");
  }
  if (!bnames2.has("longitude")) {
    db.exec("ALTER TABLE branches ADD COLUMN longitude REAL");
  }
  if (!bnames2.has("geofence_radius_meters")) {
    db.exec("ALTER TABLE branches ADD COLUMN geofence_radius_meters INTEGER NOT NULL DEFAULT 100");
  }
  if (!bnames2.has("geofence_enabled")) {
    db.exec("ALTER TABLE branches ADD COLUMN geofence_enabled INTEGER NOT NULL DEFAULT 0");
  }
  if (!bnames2.has("clock_qr_token")) {
    db.exec("ALTER TABLE branches ADD COLUMN clock_qr_token TEXT");
  }
  if (!bnames2.has("clock_qr_enabled")) {
    db.exec("ALTER TABLE branches ADD COLUMN clock_qr_enabled INTEGER NOT NULL DEFAULT 0");
  }
  //   - clock_totp_secret:         per-branch HMAC secret for the ROTATING QR
  //     (owner 2026-07-14). When set, the door display shows a code that
  //     changes every 30s and the clock route validates it via HMAC instead of
  //     the static clock_qr_token — a photographed poster expires in ≤60s so it
  //     can't be shared. NULL = rotating QR off (static/legacy behaviour).
  if (!bnames2.has("clock_totp_secret")) {
    db.exec("ALTER TABLE branches ADD COLUMN clock_totp_secret TEXT");
  }
  //   - clock_selfie_enabled:      0/1 (owner 2026-07-14). When 1, clock-in
  //     requires a selfie from the staff's own phone (deters buddy-punching +
  //     gives dispute evidence). Forces GPS too. No central device needed.
  if (!bnames2.has("clock_selfie_enabled")) {
    db.exec("ALTER TABLE branches ADD COLUMN clock_selfie_enabled INTEGER NOT NULL DEFAULT 0");
  }

  // Service-charge required-on-close-shift flag (added 2026-05-23).
  // When ON, the shift_close form shows a mandatory "ยอดเซอร์วิสชาร์จ
  // วันนี้" field that feeds the staff-share calculator at
  // /admin/persona/service-charge. When OFF (default), the field is
  // hidden and admin fills the value back-office at month-end.
  // Replaces the old always-shown closing_drawer + service_charge
  // fields — closing-drawer is now an admin-configurable checklist
  // item (admin owns the schema), and service-charge stays top-level
  // because it has a hard downstream consumer (the calculator).
  if (!bnames2.has("require_service_charge")) {
    db.exec("ALTER TABLE branches ADD COLUMN require_service_charge INTEGER NOT NULL DEFAULT 0");
  }

  // Required-financial-checklist toggles (added 2026-05). Owner direction:
  // bring the 4 amount fields back to the top of every shift report
  // as mandatory per-branch checklists, with an admin toggle to turn
  // each off when not relevant. Other free-form checklist items go
  // below these.
  //   require_yesterday_closing — shift_open: "ยอดเงินปิดกะเมื่อวาน"
  //   require_morning_opening   — shift_open: "ยอดเงินเปิดกะเช้านี้"
  //   require_today_closing     — shift_close: "ยอดเงินปิดกะวันนี้"
  // DEFAULT 1 so every existing branch picks them up immediately;
  // admin can flip off per branch.
  if (!bnames2.has("require_yesterday_closing")) {
    db.exec("ALTER TABLE branches ADD COLUMN require_yesterday_closing INTEGER NOT NULL DEFAULT 1");
  }
  if (!bnames2.has("require_morning_opening")) {
    db.exec("ALTER TABLE branches ADD COLUMN require_morning_opening INTEGER NOT NULL DEFAULT 1");
  }
  if (!bnames2.has("require_today_closing")) {
    db.exec("ALTER TABLE branches ADD COLUMN require_today_closing INTEGER NOT NULL DEFAULT 1");
  }
  // require_daily_revenue (2026-05-28) — toggles the "ยอดขายวันนี้"
  // field on the shift_close form. DEFAULT 1 so every branch picks it
  // up immediately. Feeds branch_daily_revenue (ASCENDA COL %, sales
  // growth) AND now appears as a headline figure at the top of the
  // shift-close report flex card so admins reading the LINE group see
  // the headline numbers (closing/SVC/revenue) at a glance.
  if (!bnames2.has("require_daily_revenue")) {
    db.exec("ALTER TABLE branches ADD COLUMN require_daily_revenue INTEGER NOT NULL DEFAULT 1");
  }

  // Material-purchase quota (owner 2026-06-21). The monthly raw-material
  // budget = target sales (X) × max-material-% (Y). Buying is allowed once
  // a week on a chosen weekday; today's quota redistributes the leftover
  // budget (budget − GD spent this month) over the remaining purchase days.
  // Surfaced on the shift-close report so a closer sees if today's order
  // is within quota. OFF by default (only restaurants opt in).
  //   material_quota_enabled    0/1
  //   material_target_sales     X — monthly sales target (baht)
  //   material_budget_pct       Y — max material cost as % of target sales
  //   material_purchase_weekday 0=Sun … 6=Sat — the one buying day
  if (!bnames2.has("material_quota_enabled")) {
    db.exec("ALTER TABLE branches ADD COLUMN material_quota_enabled INTEGER NOT NULL DEFAULT 0");
  }
  if (!bnames2.has("material_target_sales")) {
    db.exec("ALTER TABLE branches ADD COLUMN material_target_sales REAL NOT NULL DEFAULT 0");
  }
  if (!bnames2.has("material_budget_pct")) {
    db.exec("ALTER TABLE branches ADD COLUMN material_budget_pct REAL NOT NULL DEFAULT 40");
  }
  if (!bnames2.has("material_purchase_weekday")) {
    db.exec("ALTER TABLE branches ADD COLUMN material_purchase_weekday INTEGER NOT NULL DEFAULT 1");
  }
  // Second (tighter/goal) %COG target for the quota range (owner 2026-07-10):
  // material_budget_pct is the ceiling (e.g. 40%), this is the goal (e.g. 35%).
  // NULL = no range, single-figure quota. The quota card then shows a ฿low–฿high
  // band + the sales/day needed from today to hold COG within [goal, ceiling].
  if (!bnames2.has("material_budget_pct2")) {
    db.exec("ALTER TABLE branches ADD COLUMN material_budget_pct2 REAL");
  }

  // material_reserve_pct (owner 2026-12-05) — reserve added to the monthly purchase quota as a % of the
  // forecast sales (quota = forecast × (COG% + reserve%)). 0 = no reserve.
  if (!bnames2.has("material_reserve_pct")) {
    db.exec("ALTER TABLE branches ADD COLUMN material_reserve_pct REAL NOT NULL DEFAULT 0");
  }
  // branch_closed_dates (owner 2026-12-05) — days the shop is closed in a given month (on top of the weekly
  // closed_weekdays). They are not selling days, so they drop out of the monthly sales forecast / purchase quota.
  db.exec(`
    CREATE TABLE IF NOT EXISTS branch_closed_dates (
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      date      TEXT NOT NULL,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (branch_id, date)
    );
  `);

  // Meal coupons (owner 2026-07-12) — staff who clock in to the 11:00/12:00
  // lunch shift get a lunch + a drink coupon (pop-up on clock-in), redeemable
  // from the branch's Delivera menu before a cutoff (default 15:00). All
  // per-branch configurable; OFF by default.
  //   meal_coupon_enabled          0/1 — feature on for this branch
  //   meal_coupon_eligible_starts  CSV of shift start "HH:MM" that qualify
  //   meal_coupon_redeem_cutoff    "HH:MM" — coupon expires at this time same day
  //   meal_coupon_late_grace_min   how many minutes late a clock-in still counts
  if (!bnames2.has("meal_coupon_enabled")) {
    db.exec("ALTER TABLE branches ADD COLUMN meal_coupon_enabled INTEGER NOT NULL DEFAULT 0");
  }
  if (!bnames2.has("meal_coupon_eligible_starts")) {
    db.exec("ALTER TABLE branches ADD COLUMN meal_coupon_eligible_starts TEXT NOT NULL DEFAULT '11:00,12:00'");
  }
  if (!bnames2.has("meal_coupon_redeem_cutoff")) {
    db.exec("ALTER TABLE branches ADD COLUMN meal_coupon_redeem_cutoff TEXT NOT NULL DEFAULT '15:00'");
  }
  if (!bnames2.has("meal_coupon_late_grace_min")) {
    db.exec("ALTER TABLE branches ADD COLUMN meal_coupon_late_grace_min INTEGER NOT NULL DEFAULT 15");
  }

  // MEALPASS 2.0 retired the meal-coupon module (owner 2026-08-09) — replaced by
  // the mealpass_* ledger. The old tables are ARCHIVED to *_legacy (renamed, NOT
  // dropped) so historical data stays recoverable; they are no longer created or
  // written. Guarded rename runs once. SQLite auto-updates the
  // partner_drink_orders.coupon_id FK reference to the new name. The inert
  // branches.meal_coupon_* config columns are left as-is (harmless; dropping
  // columns needs a table rebuild).
  {
    const hasTable = (n: string) =>
      !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(n);
    if (hasTable("meal_coupons") && !hasTable("meal_coupons_legacy")) {
      db.exec("ALTER TABLE meal_coupons RENAME TO meal_coupons_legacy");
    }
    if (hasTable("meal_coupon_menu") && !hasTable("meal_coupon_menu_legacy")) {
      db.exec("ALTER TABLE meal_coupon_menu RENAME TO meal_coupon_menu_legacy");
    }
  }

  // Revenue-Share GP (owner 2026-06-22) — opt-in per branch, OFF everywhere by
  // default. The whole feature (menu, routes, data) is gated on this flag so it
  // only appears for the branch(es) that run a revenue-share partner. Seeded ON
  // once for HYPOPLARAEMIA by name (prod branch id may differ from dev — never
  // hardcode the id). Toggle later from the branch settings to extend it.
  if (!bnames2.has("revshare_enabled")) {
    db.exec("ALTER TABLE branches ADD COLUMN revshare_enabled INTEGER NOT NULL DEFAULT 0");
    db.prepare("UPDATE branches SET revshare_enabled = 1 WHERE name = 'HYPOPLARAEMIA'").run();
  }
  // Doctor Fee (DF) — clinic-only (owner 2026-08). A doctor's pay = a % of the
  // clinic's HSC/HSC-GRP service revenue on the days they're on the roster.
  // Gated per branch, seeded ON for the clinic (AT HOME CLINIC) by name — same
  // pattern as revshare_enabled (never hardcode the prod branch id). NOTE: the
  // first release wrongly seeded HYPOPLARAEMIA (a restaurant); the one-time
  // df_migrations fix below corrects existing DBs (owner 2026-09-01).
  if (!bnames2.has("df_enabled")) {
    db.exec("ALTER TABLE branches ADD COLUMN df_enabled INTEGER NOT NULL DEFAULT 0");
    db.prepare("UPDATE branches SET df_enabled = 1 WHERE name = 'AT HOME CLINIC'").run();
  }

  // Revenue-Share GP tables. Money = REAL (round2 at the boundaries, matching
  // the rest of ACCOUNTA); dates are ISO (ค.ศ.) rendered พ.ศ. at the UI. Every
  // child inherits branch scope through partner_id → revshare_partners.branch_id.
  db.exec(`
    CREATE TABLE IF NOT EXISTS revshare_partners (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id     INTEGER NOT NULL REFERENCES branches(id),
      name          TEXT NOT NULL,
      venue         TEXT,
      start_date    TEXT NOT NULL,                          -- YYYY-MM-DD (สัญญาเริ่ม)
      sales_base    TEXT NOT NULL DEFAULT 'gross'
        CHECK (sales_base IN ('gross','after_discount','nett')),
      pos_categories TEXT NOT NULL DEFAULT '[]',            -- JSON array of POS category names
      vat_enabled   INTEGER NOT NULL DEFAULT 1,
      vat_rate      REAL NOT NULL DEFAULT 0.07,
      wht_rate      REAL NOT NULL DEFAULT 0.03,
      active        INTEGER NOT NULL DEFAULT 1,
      note          TEXT,
      created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_revshare_partners_branch ON revshare_partners(branch_id, active);

    CREATE TABLE IF NOT EXISTS revshare_tiers (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      partner_id  INTEGER NOT NULL REFERENCES revshare_partners(id) ON DELETE CASCADE,
      lower_bound REAL NOT NULL,                            -- ขอบล่างของชั้น (marginal)
      upper_bound REAL,                                     -- NULL = ไม่จำกัด (∞)
      rate        REAL NOT NULL,                            -- 0.18 = 18%
      sort_order  INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_revshare_tiers_partner ON revshare_tiers(partner_id, sort_order);

    CREATE TABLE IF NOT EXISTS revshare_floors (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      partner_id   INTEGER NOT NULL REFERENCES revshare_partners(id) ON DELETE CASCADE,
      month_from   INTEGER NOT NULL,                        -- เดือนที่ของสัญญา (1-indexed)
      month_to     INTEGER NOT NULL,
      floor_amount REAL NOT NULL                            -- ยอดเรียกเก็บขั้นต่ำ
    );
    CREATE INDEX IF NOT EXISTS idx_revshare_floors_partner ON revshare_floors(partner_id);

    CREATE TABLE IF NOT EXISTS revshare_rounds (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      partner_id      INTEGER NOT NULL REFERENCES revshare_partners(id) ON DELETE CASCADE,
      period_year     INTEGER NOT NULL,
      period_month    INTEGER NOT NULL,
      period_start    TEXT NOT NULL,                        -- YYYY-MM-DD
      period_end      TEXT NOT NULL,
      label           TEXT,                                 -- "15–21 มิ.ย."
      sales_amount    REAL NOT NULL DEFAULT 0,
      source          TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','pos_import')),
      source_filename TEXT,
      created_by      INTEGER REFERENCES users(id),
      created_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_revshare_rounds_partner
      ON revshare_rounds(partner_id, period_year, period_month);

    -- ยอดตกสำรวจ (owner 2026-10-17): sales found AFTER their day/round was already imported, sent, paid or
    -- settled. Kept apart from revshare_rounds so past rounds are never touched; it counts in the period it is
    -- RECORDED (counted_date) — the weekly transfer, the monthly share/tier calculation and the transfer round.
    CREATE TABLE IF NOT EXISTS revshare_catchups (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      partner_id      INTEGER NOT NULL REFERENCES revshare_partners(id) ON DELETE CASCADE,
      sales_from      TEXT,                                 -- real sales day(s) the amount belongs to; NULL = unknown
      sales_to        TEXT,
      counted_date    TEXT NOT NULL,                        -- YYYY-MM-DD (Bangkok) it was recorded = the period it counts in
      period_year     INTEGER NOT NULL,
      period_month    INTEGER NOT NULL,
      sales_amount    REAL NOT NULL,
      source          TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','pos_import')),
      source_filename TEXT,
      bill_count      INTEGER,
      note            TEXT,
      created_by      INTEGER REFERENCES users(id),
      created_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      sent_at         TEXT,
      sent_by         INTEGER REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_revshare_catchups_partner ON revshare_catchups(partner_id, counted_date);

    CREATE TABLE IF NOT EXISTS revshare_settlements (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      partner_id    INTEGER NOT NULL REFERENCES revshare_partners(id) ON DELETE CASCADE,
      settle_year   INTEGER NOT NULL,
      settle_month  INTEGER NOT NULL,
      op_month      INTEGER NOT NULL,                       -- เดือนที่ของสัญญา ตอน settle
      total_sales   REAL NOT NULL DEFAULT 0,
      tier_gp       REAL NOT NULL DEFAULT 0,
      floor_applied REAL NOT NULL DEFAULT 0,
      topup         REAL NOT NULL DEFAULT 0,
      billed_gp     REAL NOT NULL DEFAULT 0,
      avg_gp_pct    REAL NOT NULL DEFAULT 0,
      vat_amount    REAL NOT NULL DEFAULT 0,
      wht_amount    REAL NOT NULL DEFAULT 0,
      net_amount    REAL NOT NULL DEFAULT 0,
      status        TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','issued','paid')),
      invoice_no    TEXT,
      issued_at     TEXT,
      paid_at       TEXT,
      created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (partner_id, settle_year, settle_month)
    );
  `);

  // revshare_catchups.breakdown — JSON {dates, categories:[{name,sales,share,allocated}]}: which days/categories the
  // missing amount of a whole-span POS file came from (owner 2026-10-17).
  const cuCols = db.prepare("PRAGMA table_info(revshare_catchups)").all() as Array<{ name: string }>;
  if (!cuCols.some((c) => c.name === "breakdown")) db.exec("ALTER TABLE revshare_catchups ADD COLUMN breakdown TEXT");
  // reported_at — when its own report card was pushed to the partner's LINE group (owner 2026-10-17); NOT the same as sent_at (= transferred).
  if (!cuCols.some((c) => c.name === "reported_at")) db.exec("ALTER TABLE revshare_catchups ADD COLUMN reported_at TEXT");

  // ── IR — Incident Report / Risk Management ───────────────────────
  // Owner 2026-08: staff file an อุบัติการณ์/near-miss report (แนว รพ. IR),
  // the RM team reviews it weekly, records root cause + a corrective
  // action (PDCA), and tracks it to closure. Non-punitive (HA): the
  // reporter may stay anonymous, so reporter_user_id is NULLABLE and
  // is_anonymous flags a deliberate withhold vs. a system row.
  //   severity 1..5 (1 near-miss … 5 critical), owner-adaptable labels.
  //   category is a free key from a code-defined list (clinic/restaurant/
  //   general) — stored as TEXT so we can extend without a migration.
  //   status flows new → reviewing → action → closed (+ dismissed).
  db.exec(`
    CREATE TABLE IF NOT EXISTS ir_reports (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      code           TEXT,                                   -- IR-2026-0001 (assigned on insert)
      branch_id      INTEGER NOT NULL REFERENCES branches(id),
      reporter_user_id INTEGER REFERENCES users(id),         -- NULL when reported anonymously
      is_anonymous   INTEGER NOT NULL DEFAULT 0,             -- staff chose to withhold identity
      occurred_at    TEXT NOT NULL,                          -- when the incident happened (ISO)
      location_detail TEXT,                                  -- where in the shop/clinic
      category       TEXT NOT NULL DEFAULT 'general.other',  -- category key (see ir-db.ts)
      incident_type  TEXT NOT NULL DEFAULT 'actual'
        CHECK (incident_type IN ('near_miss','actual','complaint')),
      severity       INTEGER NOT NULL DEFAULT 2
        CHECK (severity BETWEEN 1 AND 5),
      description    TEXT NOT NULL,                           -- what happened
      immediate_action TEXT,                                 -- what was done on the spot
      status         TEXT NOT NULL DEFAULT 'new'
        CHECK (status IN ('new','reviewing','action','closed','dismissed')),
      -- review / PDCA (filled by the RM team)
      root_cause     TEXT,
      corrective_action TEXT,
      assigned_to    INTEGER REFERENCES users(id),
      due_date       TEXT,                                   -- YYYY-MM-DD
      discussed_at   TEXT,                                   -- weekly-meeting date it was reviewed
      reviewed_by    INTEGER REFERENCES users(id),
      reviewed_at    TEXT,
      resolved_by    INTEGER REFERENCES users(id),
      resolved_at    TEXT,
      created_at     TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at     TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_ir_reports_branch_status
      ON ir_reports(branch_id, status, occurred_at);
    CREATE INDEX IF NOT EXISTS idx_ir_reports_occurred
      ON ir_reports(occurred_at);
  `);
  // Detailed self-report + RCA by the person involved (owner 2026-10-01: "ให้ผู้
  // ที่ทำให้เกิด incident เป็นผู้ล็อกอินเข้าไปกรอกเอง" + root cause analysis +
  // ข้อเสนอแนะ). The RM's own root_cause / corrective_action stay the review
  // verdict; these columns are the REPORTER's structured account. Idempotent
  // ALTERs for existing installs.
  {
    const irCols = db.prepare("PRAGMA table_info(ir_reports)").all() as Array<{ name: string }>;
    const add = (col: string, ddl: string) => { if (!irCols.some((c) => c.name === col)) db.exec(`ALTER TABLE ir_reports ADD COLUMN ${col} ${ddl}`); };
    add("timeline", "TEXT");                       // ลำดับเหตุการณ์ (what happened, step by step)
    add("impact", "TEXT");                         // ผลกระทบ (to customer / staff / property)
    add("why_chain_json", "TEXT");                 // JSON string[] — 5 Whys, in order
    add("contributing_json", "TEXT");              // JSON string[] — contributing-factor keys (ir-vocab)
    add("reporter_root_cause", "TEXT");            // reporter's own root-cause summary
    add("recommendations_json", "TEXT");           // JSON string[] — reporter's suggestions
    add("self_involved", "INTEGER NOT NULL DEFAULT 0");   // the reporter was directly involved
    add("reporter_updated_at", "TEXT");            // last edit of the reporter sections
    add("line_sent_at", "TEXT");                   // when the report was last pushed to the RM LINE group
    // Staff-accident reports (owner 2026-12-05): was an insurance claim made, and for how much. Admin-only.
    add("insurance_claimed", "INTEGER NOT NULL DEFAULT 0");
    add("insurance_amount", "REAL");
    // Lost-time accident (อุบัติเหตุถึงขั้นหยุดงาน, owner 2026-12-05): days the person stayed off work. >= 1 = lost-time.
    add("lost_days", "INTEGER NOT NULL DEFAULT 0");
  }
  // Other people named in a report (colleagues involved / witnesses / affected).
  // user_id is NULL for a non-employee (e.g. a customer) typed in by name.
  db.exec(`
    CREATE TABLE IF NOT EXISTS ir_report_people (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      report_id   INTEGER NOT NULL REFERENCES ir_reports(id) ON DELETE CASCADE,
      user_id     INTEGER REFERENCES users(id),
      name        TEXT NOT NULL,
      role        TEXT NOT NULL DEFAULT 'involved'
        CHECK (role IN ('involved','witness','affected')),
      note        TEXT,
      created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_ir_report_people_report ON ir_report_people(report_id);
  `);
  // IR per-branch settings (owner 2026-10-02): the RM team's LINE group that a
  // new report is pushed to (platform OA must be a member). Mirrors salesa_settings.
  db.exec(`
    CREATE TABLE IF NOT EXISTS ir_settings (
      branch_id      INTEGER PRIMARY KEY REFERENCES branches(id) ON DELETE CASCADE,
      line_group_id  TEXT,
      updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  // ANALYTICA per-month sales targets (owner 2026-10-02): a month's own target
  // overrides salesa_settings.monthly_target (the default), so the target can
  // grow month by month instead of one flat figure.
  db.exec(`
    CREATE TABLE IF NOT EXISTS salesa_monthly_targets (
      branch_id   INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      ym          TEXT NOT NULL,              -- YYYY-MM
      target      REAL NOT NULL,
      updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (branch_id, ym)
    );
  `);

  // ── DF — Doctor Fee (clinic only) ────────────────────────────────
  // Owner 2026-08: a doctor's pay = rate% of the clinic's service revenue on
  // the days they're rostered. A "rule" bundles the service item-code tags that
  // earn the fee at one rate — HSC + HSC-GRP together for consultations now;
  // procedure groups (ฉีดยา/เย็บแผล) can be added later as more rules, no code
  // change. item_tags is a JSON array of the leading [TAG]s in the POS export.
  db.exec(`
    CREATE TABLE IF NOT EXISTS df_fee_rules (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id   INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      name        TEXT NOT NULL,                        -- "ค่าตรวจ (HSC)"
      item_tags   TEXT NOT NULL DEFAULT '[]',           -- JSON: ["HSC","HSC-GRP"]
      rate        REAL NOT NULL DEFAULT 0.30,           -- 0.30 = 30%
      active      INTEGER NOT NULL DEFAULT 1,
      sort_order  INTEGER NOT NULL DEFAULT 0,
      created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_df_fee_rules_branch ON df_fee_rules(branch_id, active);

    -- Imported clinic invoice lines that earn a doctor fee. One row per matched
    -- service line; net is the fee base (ราคาสุทธิ). Re-importing the same file
    -- is idempotent: UNIQUE(branch_id, invoice_no, item_tag) + upsert (a bill
    -- carries at most one HSC and one HSC-GRP line).
    CREATE TABLE IF NOT EXISTS df_invoice_lines (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id    INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      invoice_no   TEXT NOT NULL,
      line_date    TEXT NOT NULL,                       -- YYYY-MM-DD (ค.ศ.)
      item_code    TEXT,                                -- GEN001 …
      item_tag     TEXT NOT NULL,                       -- HSC / HSC-GRP
      description  TEXT,
      qty          REAL NOT NULL DEFAULT 0,
      gross        REAL NOT NULL DEFAULT 0,
      discount     REAL NOT NULL DEFAULT 0,
      net          REAL NOT NULL DEFAULT 0,
      source_file  TEXT,
      imported_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (branch_id, invoice_no, item_tag)
    );
    CREATE INDEX IF NOT EXISTS idx_df_invoice_lines_branch_date
      ON df_invoice_lines(branch_id, line_date);

    -- Weekly DF payout rounds (owner 2026-09-11). The clinic now pays doctors a
    -- WEEKLY transfer instead of through the monthly payroll: revenue is imported
    -- daily (df_invoice_lines), the round is cut every Monday for the previous
    -- Mon–Sun week, each doctor's fee (rate% of that week's HSC revenue, split
    -- across the doctors on each day's roster) is snapshotted, WHT is withheld
    -- per doctor, the net is transferred, and the whole thing posts to accounta.
    -- Once paid the snapshot is frozen so a later revenue re-import never silently
    -- changes a settled round. One round per branch-week.
    CREATE TABLE IF NOT EXISTS df_rounds (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id     INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      week_start    TEXT NOT NULL,                       -- Monday YYYY-MM-DD
      week_end      TEXT NOT NULL,                       -- Sunday  YYYY-MM-DD
      status        TEXT NOT NULL DEFAULT 'draft'
                      CHECK (status IN ('draft','paid')),
      total_revenue REAL NOT NULL DEFAULT 0,             -- HSC net pool for the week
      total_fee     REAL NOT NULL DEFAULT 0,             -- gross DF pool (pre-WHT)
      total_wht     REAL NOT NULL DEFAULT 0,             -- withheld across doctors
      total_net     REAL NOT NULL DEFAULT 0,             -- transferred to doctors
      note          TEXT,
      created_by    INTEGER REFERENCES users(id),
      created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      paid_by       INTEGER REFERENCES users(id),
      paid_at       TEXT,
      UNIQUE (branch_id, week_start)
    );
    CREATE INDEX IF NOT EXISTS idx_df_rounds_branch_week
      ON df_rounds(branch_id, week_start);

    -- Per-doctor snapshot of a round: the frozen fee/WHT/net at cut time. Rebuilt
    -- on every save while draft; frozen once the round is paid.
    CREATE TABLE IF NOT EXISTS df_round_lines (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      round_id     INTEGER NOT NULL REFERENCES df_rounds(id) ON DELETE CASCADE,
      user_id      INTEGER NOT NULL REFERENCES users(id),
      display_name TEXT NOT NULL,
      worked_days  INTEGER NOT NULL DEFAULT 0,
      gross_fee    REAL NOT NULL DEFAULT 0,              -- what is actually paid (DF, or the guarantee-adjusted amount)
      wht_rate     REAL NOT NULL DEFAULT 0,              -- 0.03 = 3%
      wht_amount   REAL NOT NULL DEFAULT 0,
      net_fee      REAL NOT NULL DEFAULT 0,              -- gross_fee − wht_amount
      -- Guarantee (การันตี) snapshot columns (owner 2026-09-13). For a guarantee
      -- doctor, gross_fee is the guarantee-adjusted payout = MAX(guarantee, DF −
      -- deficit carried in). These record how it was derived so the ledger is
      -- auditable and the carried-forward deficit chains across rounds.
      is_guarantee    INTEGER NOT NULL DEFAULT 0,        -- 1 = paid under the guarantee scheme
      guarantee_hours REAL NOT NULL DEFAULT 0,           -- rostered hours used for the guarantee
      guarantee_amount REAL NOT NULL DEFAULT 0,          -- G = df_guarantee_rate × guarantee_hours
      df_earned       REAL NOT NULL DEFAULT 0,           -- D = the raw DF the doctor earned this week
      deficit_before  REAL NOT NULL DEFAULT 0,           -- clinic's carried-forward shortfall entering this round
      deficit_after   REAL NOT NULL DEFAULT 0,           -- shortfall carried out of this round to the next
      UNIQUE (round_id, user_id)
    );
  `);
  // df_round_lines guarantee columns — ALTER for DBs created before the guarantee
  // scheme (owner 2026-09-13). Idempotent; existing rows default to non-guarantee.
  {
    const rlCols = new Set((db.prepare("PRAGMA table_info(df_round_lines)").all() as Array<{ name: string }>).map((c) => c.name));
    if (!rlCols.has("is_guarantee")) db.exec("ALTER TABLE df_round_lines ADD COLUMN is_guarantee INTEGER NOT NULL DEFAULT 0");
    if (!rlCols.has("guarantee_hours")) db.exec("ALTER TABLE df_round_lines ADD COLUMN guarantee_hours REAL NOT NULL DEFAULT 0");
    if (!rlCols.has("guarantee_amount")) db.exec("ALTER TABLE df_round_lines ADD COLUMN guarantee_amount REAL NOT NULL DEFAULT 0");
    if (!rlCols.has("df_earned")) db.exec("ALTER TABLE df_round_lines ADD COLUMN df_earned REAL NOT NULL DEFAULT 0");
    if (!rlCols.has("deficit_before")) db.exec("ALTER TABLE df_round_lines ADD COLUMN deficit_before REAL NOT NULL DEFAULT 0");
    if (!rlCols.has("deficit_after")) db.exec("ALTER TABLE df_round_lines ADD COLUMN deficit_after REAL NOT NULL DEFAULT 0");
  }
  // One-time DF branch correction (owner 2026-09-01): the first release seeded
  // df_enabled onto HYPOPLARAEMIA, which is a RESTAURANT — the clinic is AT HOME
  // CLINIC. Move it once and wipe the DF rules/lines that landed on the wrong
  // branch. Guarded by a marker so it never re-runs (a later manual toggle of
  // any branch is respected). Runs BEFORE the rule-seed so AT HOME CLINIC gets
  // its default HSC rule below.
  db.exec(`
    CREATE TABLE IF NOT EXISTS df_migrations (
      key        TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  {
    const key = "df_branch_move_hypo_to_athome_20260901";
    if (!db.prepare("SELECT 1 FROM df_migrations WHERE key = ?").get(key)) {
      db.prepare("UPDATE branches SET df_enabled = 1 WHERE name = 'AT HOME CLINIC'").run();
      db.prepare("UPDATE branches SET df_enabled = 0 WHERE name = 'HYPOPLARAEMIA'").run();
      db.prepare("DELETE FROM df_invoice_lines WHERE branch_id IN (SELECT id FROM branches WHERE name = 'HYPOPLARAEMIA')").run();
      db.prepare("DELETE FROM df_fee_rules WHERE branch_id IN (SELECT id FROM branches WHERE name = 'HYPOPLARAEMIA')").run();
      db.prepare("INSERT OR IGNORE INTO df_migrations (key) VALUES (?)").run(key);
    }
  }
  // Seed the default HSC consultation rule for each DF branch (clinic), once.
  {
    const dfBranches = db.prepare("SELECT id FROM branches WHERE df_enabled = 1").all() as Array<{ id: number }>;
    const hasRule = db.prepare("SELECT 1 FROM df_fee_rules WHERE branch_id = ? LIMIT 1");
    const insRule = db.prepare(
      `INSERT INTO df_fee_rules (branch_id, name, item_tags, rate, active, sort_order)
       VALUES (?, 'ค่าตรวจ (HSC)', '["HSC","HSC-GRP"]', 0.30, 1, 0)`
    );
    for (const b of dfBranches) {
      if (!hasRule.get(b.id)) insRule.run(b.id);
    }
  }

  // ── REPORTA — daily POS sales analytics (owner 2026-09-16) ───────────────
  // (internal code + table prefix is "salesa"; the user-facing module was
  // renamed to REPORTA on 2026-09-17 — same feature, display name only)
  // Staff import the FeedMe "Close up" (KPI) + "Overview" (menu-revenue) exports
  // every day; the system tracks daily sales, ranks best/worst-earning menus,
  // and pushes a summary card to the HOD LINE group (daily) + a weekly summary
  // every Monday. All CREATE-only (no regex ALTER) — safe migration path.
  db.exec(`
    CREATE TABLE IF NOT EXISTS salesa_daily (
      branch_id            INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      sale_date            TEXT NOT NULL,             -- YYYY-MM-DD (report day)
      merchant             TEXT,
      nett                 REAL NOT NULL DEFAULT 0,   -- Total Sales
      gross                REAL NOT NULL DEFAULT 0,
      gross_before_charges REAL NOT NULL DEFAULT 0,
      discount             REAL NOT NULL DEFAULT 0,   -- negative
      service_charge       REAL NOT NULL DEFAULT 0,
      vat                  REAL NOT NULL DEFAULT 0,
      rounding             REAL NOT NULL DEFAULT 0,
      delivery_fee         REAL NOT NULL DEFAULT 0,
      other_charge         REAL NOT NULL DEFAULT 0,
      bill_count           INTEGER NOT NULL DEFAULT 0,
      pax                  INTEGER NOT NULL DEFAULT 0,
      void_amount          REAL NOT NULL DEFAULT 0,
      void_bill_count      INTEGER NOT NULL DEFAULT 0,
      refund               REAL NOT NULL DEFAULT 0,
      avg_sales            REAL NOT NULL DEFAULT 0,   -- per bill
      avg_pax              REAL NOT NULL DEFAULT 0,   -- heads per bill
      avg_sales_pax        REAL NOT NULL DEFAULT 0,   -- per head
      payments_json        TEXT NOT NULL DEFAULT '[]',
      types_json           TEXT NOT NULL DEFAULT '[]',
      sources_json         TEXT NOT NULL DEFAULT '[]',
      has_sales            INTEGER NOT NULL DEFAULT 0,  -- close_up imported
      has_menu             INTEGER NOT NULL DEFAULT 0,  -- overview imported
      has_receipt          INTEGER NOT NULL DEFAULT 0,  -- receipt (per-bill) imported
      imported_by          INTEGER REFERENCES users(id),
      imported_at          TEXT NOT NULL DEFAULT (datetime('now')),
      daily_sent_at        TEXT,
      daily_sent_by        INTEGER REFERENCES users(id),
      PRIMARY KEY (branch_id, sale_date)
    );
    CREATE TABLE IF NOT EXISTS salesa_menu (
      branch_id  INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      sale_date  TEXT NOT NULL,
      kind       TEXT NOT NULL,   -- 'item' | 'category'
      name       TEXT NOT NULL,
      nett       REAL NOT NULL DEFAULT 0,
      rank       INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (branch_id, sale_date, kind, name)
    );
    CREATE INDEX IF NOT EXISTS idx_salesa_menu_day ON salesa_menu(branch_id, sale_date, kind, rank);
    -- Per-user module usage (owner 2026-09-20): count how often each person
    -- opens each module, so the landing page can order their cards by what they
    -- actually use most. Best-effort telemetry — never blocks a page.
    CREATE TABLE IF NOT EXISTS module_usage (
      user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      module_key  TEXT NOT NULL,
      hits        INTEGER NOT NULL DEFAULT 0,
      last_at     TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, module_key)
    );
    CREATE TABLE IF NOT EXISTS salesa_weekly_sent (
      branch_id  INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      week_start TEXT NOT NULL,   -- Monday YYYY-MM-DD
      sent_at    TEXT NOT NULL DEFAULT (datetime('now')),
      sent_by    INTEGER REFERENCES users(id),
      PRIMARY KEY (branch_id, week_start)
    );
    CREATE TABLE IF NOT EXISTS salesa_monthly_sent (
      branch_id  INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      ym         TEXT NOT NULL,   -- 'YYYY-MM'
      sent_at    TEXT NOT NULL DEFAULT (datetime('now')),
      sent_by    INTEGER REFERENCES users(id),
      PRIMARY KEY (branch_id, ym)
    );
    -- Per-bill receipts + items (owner 2026-09-18): time-of-day + basket.
    CREATE TABLE IF NOT EXISTS salesa_receipts (
      branch_id  INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      sale_date  TEXT NOT NULL,
      bill_no    TEXT NOT NULL,
      hour       INTEGER NOT NULL DEFAULT 0,   -- 0..23
      table_name TEXT,
      gross      REAL NOT NULL DEFAULT 0,
      discount   REAL NOT NULL DEFAULT 0,
      nett       REAL NOT NULL DEFAULT 0,
      payment    TEXT,
      is_staff   INTEGER NOT NULL DEFAULT 0,
      is_takeaway INTEGER NOT NULL DEFAULT 0,
      receipt_id TEXT,                              -- FeedMe's long global receipt id (for a customer-scannable QR); NULL on pre-migration rows
      PRIMARY KEY (branch_id, sale_date, bill_no)
    );
    CREATE INDEX IF NOT EXISTS idx_salesa_receipts_day ON salesa_receipts(branch_id, sale_date, hour);
    CREATE TABLE IF NOT EXISTS salesa_receipt_items (
      branch_id  INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      sale_date  TEXT NOT NULL,
      bill_no    TEXT NOT NULL,
      name       TEXT NOT NULL,
      qty        INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (branch_id, sale_date, bill_no, name)
    );
    CREATE INDEX IF NOT EXISTS idx_salesa_ritems_day ON salesa_receipt_items(branch_id, sale_date);
    CREATE TABLE IF NOT EXISTS salesa_settings (
      branch_id      INTEGER PRIMARY KEY REFERENCES branches(id) ON DELETE CASCADE,
      line_group_id  TEXT,          -- HOD LINE group (platform OA must be a member)
      monthly_target REAL,          -- monthly sales goal (owner C); NULL = unset
      merchant_name  TEXT,          -- expected POS merchant; reject mismatched files (owner 2026-09-17)
      card_color     TEXT,          -- per-branch LINE card header colour (owner 2026-09-17); NULL = default
      updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
    );
    -- Menu-name merging (owner 2026-09-20): a branch may rename a dish over time
    -- (e.g. "ตับหวาน" → "ตับหวานอัลตราสมูธ"). Once the owner confirms two spellings
    -- are the same item, every member name maps to a shared root; reports
    -- aggregate by root and display all members joined ("ตับหวาน / ตับหวานอัลตราสมูธ").
    -- Non-destructive: raw salesa_menu / salesa_receipt_items rows keep their
    -- original names; the map is applied at read time, so a merge is reversible.
    CREATE TABLE IF NOT EXISTS salesa_menu_alias (
      branch_id  INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      name       TEXT NOT NULL,   -- a spelling as it appears in the POS export
      root       TEXT NOT NULL,   -- the group key this name belongs to
      decided_by INTEGER REFERENCES users(id),
      decided_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (branch_id, name)
    );
    CREATE INDEX IF NOT EXISTS idx_salesa_alias_root ON salesa_menu_alias(branch_id, root);
    -- Pairs the owner explicitly marked as NOT the same dish, so the "possible
    -- duplicate" detector never suggests them again. pair_key is the two
    -- normalized names, smaller first, joined by a NUL (see salesa-names.ts).
    CREATE TABLE IF NOT EXISTS salesa_menu_pair_ignored (
      branch_id  INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      pair_key   TEXT NOT NULL,
      decided_by INTEGER REFERENCES users(id),
      decided_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (branch_id, pair_key)
    );
    -- Team-tagged daily event notes (owner 2026-09-27: "เพิ่มโน้ตเหตุการณ์รายวัน
    -- ให้ทีมแท็กเองด้วย"). Free-form context a branch's team pins to a specific day
    -- — local news, a nearby event, a road closure, a festival — so the ANALYTICA
    -- forward plan and the exec LINE card carry that context alongside holidays and
    -- weather. Several notes per day are allowed (different people tag different
    -- things); each row is deletable on its own.
    CREATE TABLE IF NOT EXISTS branch_event_notes (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id   INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      event_date  TEXT NOT NULL,                          -- 'YYYY-MM-DD'
      note        TEXT NOT NULL,
      -- ON DELETE SET NULL: notes are tagged by ordinary staff who later resign;
      -- the 1-year resignation-purge (resignation-sweep.ts) DELETEs users and
      -- relies on children cascading/nulling, so a plain FK here would abort it.
      -- The note text (the event context) still stands once the author is gone.
      created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_branch_event_notes_bd
      ON branch_event_notes(branch_id, event_date);
    -- Full tax invoices the shop issued (owner 2026-10-02): the POS
    -- "รายงานใบกำกับภาษีขาย" (RD format) export, one row per invoice. The
    -- customers who ask for one are almost all companies, so this is the
    -- corporate-customer view for offline marketing (who comes, how often,
    -- when in the month, which weekday, near which holiday, how much so far).
    -- A CUSTOMER view only — never added to the branch's sales totals (the
    -- invoices are a subset of the receipts already counted).
    -- Dedup: an invoice number is unique per RD branch, so re-importing a
    -- daily / weekly / monthly file that overlaps earlier files only adds the
    -- new invoice numbers (INSERT OR IGNORE on the PK).
    CREATE TABLE IF NOT EXISTS salesa_tax_invoices (
      branch_id        INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      invoice_no       TEXT NOT NULL,                 -- "RT-20260900002"
      invoice_date     TEXT NOT NULL,                 -- YYYY-MM-DD
      customer_name    TEXT NOT NULL,
      tax_id           TEXT,                          -- 13 digits
      customer_kind    TEXT NOT NULL DEFAULT 'company',   -- 'company' | 'person'
      hq_label         TEXT,                          -- "HQ (00000)"
      cust_branch_code TEXT,                          -- the customer's own RD branch
      amount           REAL NOT NULL DEFAULT 0,       -- pre-VAT
      vat              REAL NOT NULL DEFAULT 0,
      total            REAL NOT NULL DEFAULT 0,       -- what the customer paid
      note             TEXT,
      status           TEXT,                          -- 'ออกแล้ว' | 'ยกเลิก' | …
      rd_branch_code   TEXT,                          -- OUR RD branch code from the file ("00001")
      imported_by      INTEGER REFERENCES users(id) ON DELETE SET NULL,
      imported_at      TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (branch_id, invoice_no)
    );
    CREATE INDEX IF NOT EXISTS idx_salesa_taxinv_day ON salesa_tax_invoices(branch_id, invoice_date);
    CREATE INDEX IF NOT EXISTS idx_salesa_taxinv_cust ON salesa_tax_invoices(branch_id, tax_id);
  `);
  // Columns added after salesa_settings first shipped — ALTER for existing
  // installs (owner 2026-09-17). Idempotent.
  {
    const ssCols = db.prepare("PRAGMA table_info(salesa_settings)").all() as Array<{ name: string }>;
    if (!ssCols.some((c) => c.name === "monthly_target")) {
      db.exec("ALTER TABLE salesa_settings ADD COLUMN monthly_target REAL");
    }
    if (!ssCols.some((c) => c.name === "merchant_name")) {
      db.exec("ALTER TABLE salesa_settings ADD COLUMN merchant_name TEXT");
    }
    if (!ssCols.some((c) => c.name === "card_color")) {
      db.exec("ALTER TABLE salesa_settings ADD COLUMN card_color TEXT");
    }
    // ANALYTICA-only lunch break for the peak-hours chart (owner 2026-09-27). The
    // open/close hours themselves are shared with RESERVA on branches.open_time/
    // close_time — this only adds the break, which RESERVA doesn't model.
    // break_weekday_only = the break applies Mon–Fri only (weekends no break),
    // e.g. a restaurant 14:00–16:00 weekday break.
    for (const col of ["break_start", "break_end"]) {
      if (!ssCols.some((c) => c.name === col)) db.exec(`ALTER TABLE salesa_settings ADD COLUMN ${col} TEXT`);
    }
    if (!ssCols.some((c) => c.name === "break_weekday_only")) {
      db.exec("ALTER TABLE salesa_settings ADD COLUMN break_weekday_only INTEGER NOT NULL DEFAULT 1");
    }
    const sdCols = db.prepare("PRAGMA table_info(salesa_daily)").all() as Array<{ name: string }>;
    if (!sdCols.some((c) => c.name === "has_receipt")) {
      db.exec("ALTER TABLE salesa_daily ADD COLUMN has_receipt INTEGER NOT NULL DEFAULT 0");
    }
    // FeedMe's long global receipt id (owner 2026-09-24) — captured so a
    // customer can later scan their receipt QR to self-link the bill.
    // NOTE: create the lookup index only AFTER the column exists (the
    // 2026-05-28 outage was an index on a not-yet-added column).
    const srCols = db.prepare("PRAGMA table_info(salesa_receipts)").all() as Array<{ name: string }>;
    if (!srCols.some((c) => c.name === "receipt_id")) {
      db.exec("ALTER TABLE salesa_receipts ADD COLUMN receipt_id TEXT");
    }
    db.exec("CREATE INDEX IF NOT EXISTS idx_salesa_receipts_rid ON salesa_receipts(receipt_id)");
  }
  // One-time (owner 2026-09-17): the first merchant guard AUTO-LEARNED the shop
  // name from a branch's first import — which recorded the WRONG shop when a
  // mis-branch file was imported (then rejected the branch's own correct file).
  // The guard now matches the branch's display name, so clear those learned
  // values once; they default back to the branch name. Guarded by a marker so a
  // later intentional override in settings sticks.
  db.exec(`CREATE TABLE IF NOT EXISTS salesa_migrations (
      key TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')));`);
  if (!db.prepare("SELECT 1 FROM salesa_migrations WHERE key = ?").get("clear_learned_merchant_20260917")) {
    db.prepare("UPDATE salesa_settings SET merchant_name = NULL").run();
    db.prepare("INSERT OR IGNORE INTO salesa_migrations (key) VALUES (?)").run("clear_learned_merchant_20260917");
  }

  // line_group_id (owner 2026-06-23): the partner's LINE group — the NOKHOOK OS
  // platform OA is added to it so weekly-transfer / monthly-GP cards can be
  // pushed there. NULL = no group set (the send button is disabled).
  // Partner billing identity for the tax invoice (owner 2026-06-23): the buyer
  // block on the GP statement/ใบกำกับภาษี.
  {
    const rpCols = db.prepare("PRAGMA table_info(revshare_partners)").all() as Array<{ name: string }>;
    const has = (n: string) => rpCols.some((c) => c.name === n);
    if (!has("line_group_id")) db.exec("ALTER TABLE revshare_partners ADD COLUMN line_group_id TEXT");
    if (!has("tax_id")) db.exec("ALTER TABLE revshare_partners ADD COLUMN tax_id TEXT");
    if (!has("address")) db.exec("ALTER TABLE revshare_partners ADD COLUMN address TEXT");
    if (!has("branch_code")) db.exec("ALTER TABLE revshare_partners ADD COLUMN branch_code TEXT");
    // income_branch_id — which branch's ACCOUNTA รายรับ the daily sales post to
    // (owner 2026-07-26). The partner is registered under the SELLING branch
    // (e.g. HYPOPLARAEMIA rings the sale) but its sales belong in the partner's
    // own books (e.g. ศาลาชิลล์). NULL = don't auto-post.
    if (!has("income_branch_id")) db.exec("ALTER TABLE revshare_partners ADD COLUMN income_branch_id INTEGER REFERENCES branches(id)");
    // drink_welfare (owner 2026-07-30): marks THIS partner (e.g. จ้อจี้ & friends)
    // as the one that fulfils staff drink-welfare orders at its branch. Staff buy
    // a drink (50/80), pay via payroll deduction, and the amounts feed this
    // partner's payout round WITHOUT GP (it is not a POS venue sale). 0 = normal.
    if (!has("drink_welfare")) db.exec("ALTER TABLE revshare_partners ADD COLUMN drink_welfare INTEGER NOT NULL DEFAULT 0");
  }

  // ─── Staff drink welfare — จ้อจี้ & friends (owner 2026-07-30) ──────────────
  // A clocked-in staff member with an unredeemed daily drink coupon can order a
  // drink (50/80) from the branch's drink-welfare partner. The order shows a
  // one-time QR; the partner scans it to fulfil (status→redeemed), which is when
  // the amount LOCKS as a payroll deduction on the staff's period and joins the
  // partner's no-GP payout for the month. Aggregated by (user, order_date) for
  // payroll and (partner, order_date) for settlement — no period/settlement FK,
  // so it works whether the round is built before or after redemption.
  db.exec(`
    CREATE TABLE IF NOT EXISTS partner_drink_orders (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id     INTEGER NOT NULL REFERENCES users(id),
      branch_id   INTEGER NOT NULL REFERENCES branches(id),
      partner_id  INTEGER NOT NULL REFERENCES revshare_partners(id),
      coupon_id   INTEGER REFERENCES meal_coupons(id),  -- daily drink entitlement consumed
      order_date  TEXT NOT NULL,                         -- YYYY-MM-DD (BKK)
      amount      REAL NOT NULL,                         -- 50 or 80
      token       TEXT NOT NULL UNIQUE,                  -- one-time QR token
      status      TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','redeemed','expired','cancelled')),
      expires_at  TEXT NOT NULL,                         -- ISO — QR/token validity
      created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      redeemed_at TEXT,
      redeemed_by INTEGER REFERENCES users(id),          -- the partner account that scanned
      -- How the staff pays (owner 2026-07-30): 'payroll' = deducted from salary,
      -- company forwards it to จ้อจี้ (in the welfare card); 'cash' = staff paid
      -- จ้อจี้ directly, so NO payroll deduction and NOT in the company→จ้อจี้ total.
      payment_method TEXT NOT NULL DEFAULT 'payroll'
        CHECK (payment_method IN ('payroll','cash'))
    );
    CREATE INDEX IF NOT EXISTS idx_partner_drink_orders_user
      ON partner_drink_orders(user_id, order_date, status);
    CREATE INDEX IF NOT EXISTS idx_partner_drink_orders_partner
      ON partner_drink_orders(partner_id, order_date, status);
  `);
  // payment_method backfill for DBs created before the cash/payroll split
  // (owner 2026-07-30) — existing rows were all payroll deductions.
  {
    const pdoCols = db.prepare("PRAGMA table_info(partner_drink_orders)").all() as Array<{ name: string }>;
    if (!pdoCols.some((c) => c.name === "payment_method")) {
      db.exec("ALTER TABLE partner_drink_orders ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'payroll'");
    }
  }

  // ─── DELIVERA — self-delivery module (owner 2026-07-02) ─────────────────
  // Ported from a Supabase/RLS spec onto this repo's stack: SQLite + session
  // auth (branch isolation is enforced in the app layer via requirePermission
  // + WHERE branch_id = ?, NOT Postgres RLS), INTEGER PKs, TEXT-CHECK enums,
  // REAL money. Realtime → polling; Supabase Storage → local private files.
  // ASSUMPTION: menu lives in its own delivera_menu_items table (INVENTA's
  // inventa_items is stock/purchasing, not a customer menu with retail prices).
  // Rollback documented in src/lib/delivera/ROLLBACK.sql.
  db.exec(`
    CREATE TABLE IF NOT EXISTS delivera_branch_settings (
      branch_id            INTEGER PRIMARY KEY REFERENCES branches(id) ON DELETE CASCADE,
      promptpay_id         TEXT,                         -- phone or national/tax id for PromptPay QR
      default_prep_minutes INTEGER NOT NULL DEFAULT 20,
      created_at           TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at           TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS delivera_menu_items (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id       INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      name_th         TEXT NOT NULL,
      category        TEXT,
      price           REAL NOT NULL DEFAULT 0,
      is_available    INTEGER NOT NULL DEFAULT 1,
      sort_order      INTEGER NOT NULL DEFAULT 0,
      image_url       TEXT,
      -- Optional link to an INVENTA stock item so a sale can deduct stock
      -- (commit 7). NULL = no stock coupling (informational menu only).
      inventa_item_id INTEGER REFERENCES inventa_items(id),
      created_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_delivera_menu_branch ON delivera_menu_items (branch_id, is_available);

    CREATE TABLE IF NOT EXISTS delivery_zones (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id        INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      name             TEXT NOT NULL,
      max_distance_km  REAL NOT NULL,
      base_fee         REAL NOT NULL,
      per_km_fee       REAL NOT NULL DEFAULT 0,
      min_order_amount REAL NOT NULL DEFAULT 0,
      is_active        INTEGER NOT NULL DEFAULT 1,
      created_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS riders (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id    INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      line_user_id TEXT UNIQUE NOT NULL,
      display_name TEXT NOT NULL,
      phone        TEXT,
      vehicle_type TEXT,
      plate        TEXT,
      status       TEXT NOT NULL DEFAULT 'offline' CHECK (status IN ('offline','available','busy')),
      is_active    INTEGER NOT NULL DEFAULT 1,
      created_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS delivery_orders (
      id                    INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id             INTEGER NOT NULL REFERENCES branches(id),
      order_no              TEXT UNIQUE NOT NULL,
      customer_hash         TEXT NOT NULL,               -- hashLineUserId(), never the raw LINE id
      customer_display_name TEXT,
      phone_enc             TEXT,                         -- encrypted; never plaintext in logs
      fulfillment           TEXT NOT NULL DEFAULT 'delivery' CHECK (fulfillment IN ('delivery','pickup')),
      dest_address          TEXT,
      dest_lat              REAL,
      dest_lng              REAL,
      distance_km           REAL,
      zone_id               INTEGER REFERENCES delivery_zones(id),
      subtotal              REAL NOT NULL DEFAULT 0,
      delivery_fee          REAL NOT NULL DEFAULT 0,
      total                 REAL NOT NULL DEFAULT 0,
      status                TEXT NOT NULL DEFAULT 'pending_payment'
                              CHECK (status IN ('pending_payment','paid','confirmed','preparing','ready',
                                                'assigned','picked_up','delivered','completed','cancelled')),
      pay_method            TEXT CHECK (pay_method IN ('promptpay','cod')),
      pay_status            TEXT NOT NULL DEFAULT 'unpaid'
                              CHECK (pay_status IN ('unpaid','pending_verify','verified','failed','refunded')),
      time_slot             TEXT,
      note                  TEXT,
      created_at            TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at            TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_delivery_orders_branch_status ON delivery_orders (branch_id, status);

    CREATE TABLE IF NOT EXISTS delivery_order_items (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id     INTEGER NOT NULL REFERENCES delivery_orders(id) ON DELETE CASCADE,
      menu_item_id INTEGER NOT NULL,
      name_th      TEXT NOT NULL,
      qty          INTEGER NOT NULL CHECK (qty > 0),
      unit_price   REAL NOT NULL,
      options_json TEXT NOT NULL DEFAULT '{}',
      line_total   REAL NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_delivery_order_items_order ON delivery_order_items (order_id);

    CREATE TABLE IF NOT EXISTS deliveries (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id        INTEGER NOT NULL UNIQUE REFERENCES delivery_orders(id),
      rider_id        INTEGER REFERENCES riders(id),
      assigned_at     TEXT,
      accepted_at     TEXT,
      picked_up_at    TEXT,
      delivered_at    TEXT,
      cod_amount      REAL NOT NULL DEFAULT 0,
      cod_settled     INTEGER NOT NULL DEFAULT 0,
      proof_photo_url TEXT,
      created_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS delivery_payments (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id         INTEGER NOT NULL REFERENCES delivery_orders(id),
      method           TEXT NOT NULL CHECK (method IN ('promptpay','cod')),
      amount           REAL NOT NULL,
      promptpay_ref    TEXT,
      slipok_trans_ref TEXT UNIQUE,                       -- de-dupes verified slips
      slip_image_url   TEXT,
      verified_at      TEXT,
      status           TEXT NOT NULL DEFAULT 'pending_verify'
                         CHECK (status IN ('unpaid','pending_verify','verified','failed','refunded')),
      created_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_delivery_payments_order ON delivery_payments (order_id);

    -- Menu option groups (owner 2026-10-30: เหมือนแอปสั่งเครื่องดื่ม — ขนาด/ความหวาน/น้ำแข็ง/ท็อปปิ้ง): a group belongs to one menu item
    -- and holds choices with a price add-on. required = at least min_pick must be chosen; multi = more than one allowed (up to max_pick).
    CREATE TABLE IF NOT EXISTS delivera_option_groups (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id    INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      menu_item_id INTEGER NOT NULL REFERENCES delivera_menu_items(id) ON DELETE CASCADE,
      name         TEXT NOT NULL,
      min_pick     INTEGER NOT NULL DEFAULT 0,
      max_pick     INTEGER NOT NULL DEFAULT 1,
      sort_order   INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_delivera_option_groups_item ON delivera_option_groups (menu_item_id);
    CREATE TABLE IF NOT EXISTS delivera_option_choices (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      group_id     INTEGER NOT NULL REFERENCES delivera_option_groups(id) ON DELETE CASCADE,
      name         TEXT NOT NULL,
      price_delta  REAL NOT NULL DEFAULT 0,
      is_available INTEGER NOT NULL DEFAULT 1,
      sort_order   INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_delivera_option_choices_group ON delivera_option_choices (group_id);
  `);
  // Per-branch feature flag — DELIVERA ships dark; owner flips this per branch
  // once the LINE channels / SlipOK / Maps keys are provisioned. No branch is
  // enabled by default.
  {
    const bcols = db.prepare("PRAGMA table_info(branches)").all() as Array<{ name: string }>;
    if (!bcols.some((c) => c.name === "delivera_enabled")) {
      db.exec("ALTER TABLE branches ADD COLUMN delivera_enabled INTEGER NOT NULL DEFAULT 0");
    }
  }
  // Rider live-location tracking (owner 2026-07-10) — the rider LIFF heartbeats
  // its GPS so dispatch can see who's nearby + track a job in progress.
  {
    const rcols = db.prepare("PRAGMA table_info(riders)").all() as Array<{ name: string }>;
    if (!rcols.some((c) => c.name === "last_lat")) db.exec("ALTER TABLE riders ADD COLUMN last_lat REAL");
    if (!rcols.some((c) => c.name === "last_lng")) db.exec("ALTER TABLE riders ADD COLUMN last_lng REAL");
    if (!rcols.some((c) => c.name === "last_location_at")) db.exec("ALTER TABLE riders ADD COLUMN last_location_at TEXT");
    // Rider must complete registration (name + phone + vehicle) before they can
    // go online / accept jobs (owner 2026-07-10). Opening the LIFF only creates
    // the identity row; is_registered flips to 1 when they submit the form.
    if (!rcols.some((c) => c.name === "is_registered")) db.exec("ALTER TABLE riders ADD COLUMN is_registered INTEGER NOT NULL DEFAULT 0");
    // Plate province (77-province dropdown in the registration form).
    if (!rcols.some((c) => c.name === "plate_province")) db.exec("ALTER TABLE riders ADD COLUMN plate_province TEXT");
    // Engine type — combustion ('ice') vs electric ('ev').
    if (!rcols.some((c) => c.name === "engine_type")) db.exec("ALTER TABLE riders ADD COLUMN engine_type TEXT");
  }
  // Integration-hook idempotency flags (commit 7) — each cross-module side effect
  // (INVENTA stock deduct on cook, ACCOUNTA income + INSIGNA visit on completion)
  // fires at most once per order.
  {
    const ocols = db.prepare("PRAGMA table_info(delivery_orders)").all() as Array<{ name: string }>;
    if (!ocols.some((c) => c.name === "stock_deducted")) db.exec("ALTER TABLE delivery_orders ADD COLUMN stock_deducted INTEGER NOT NULL DEFAULT 0");
    // Walk-in orders placed from the table / counter QR with no LINE login (owner 2026-10-30): an unguessable token for the
    // customer's tracking page, a queue number per branch per day, the table label, and the service mode (pickup | dine_in).
    if (!ocols.some((c) => c.name === "guest_token")) db.exec("ALTER TABLE delivery_orders ADD COLUMN guest_token TEXT");
    if (!ocols.some((c) => c.name === "queue_no")) db.exec("ALTER TABLE delivery_orders ADD COLUMN queue_no INTEGER");
    if (!ocols.some((c) => c.name === "table_label")) db.exec("ALTER TABLE delivery_orders ADD COLUMN table_label TEXT");
    if (!ocols.some((c) => c.name === "service_mode")) db.exec("ALTER TABLE delivery_orders ADD COLUMN service_mode TEXT");
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_delivery_orders_guest_token ON delivery_orders (guest_token) WHERE guest_token IS NOT NULL");
    if (!ocols.some((c) => c.name === "income_posted")) db.exec("ALTER TABLE delivery_orders ADD COLUMN income_posted INTEGER NOT NULL DEFAULT 0");
    if (!ocols.some((c) => c.name === "insigna_recorded")) db.exec("ALTER TABLE delivery_orders ADD COLUMN insigna_recorded INTEGER NOT NULL DEFAULT 0");
  }
  // Cross-module hooks are OPT-IN per branch (owner 2026-07-10). Default OFF:
  // delivery sales are already in the shift-close total (posting to ACCOUNTA
  // would double-count) and stock isn't coupled yet. DELIVERA keeps its OWN sales
  // tally regardless; flip these on later to wire the integrations.
  {
    const scols = db.prepare("PRAGMA table_info(delivera_branch_settings)").all() as Array<{ name: string }>;
    if (!scols.some((c) => c.name === "hook_deduct_stock")) db.exec("ALTER TABLE delivera_branch_settings ADD COLUMN hook_deduct_stock INTEGER NOT NULL DEFAULT 0");
    if (!scols.some((c) => c.name === "hook_post_income")) db.exec("ALTER TABLE delivera_branch_settings ADD COLUMN hook_post_income INTEGER NOT NULL DEFAULT 0");
    if (!scols.some((c) => c.name === "hook_record_insigna")) db.exec("ALTER TABLE delivera_branch_settings ADD COLUMN hook_record_insigna INTEGER NOT NULL DEFAULT 0");
    // Optional uploaded PromptPay QR image (a store's own static QR). When set it
    // takes precedence over the generated dynamic QR at checkout.
    if (!scols.some((c) => c.name === "promptpay_qr_url")) db.exec("ALTER TABLE delivera_branch_settings ADD COLUMN promptpay_qr_url TEXT");
    // Accept cash-on-delivery. Owner can turn COD off (PromptPay-only) per branch.
    if (!scols.some((c) => c.name === "cod_enabled")) db.exec("ALTER TABLE delivera_branch_settings ADD COLUMN cod_enabled INTEGER NOT NULL DEFAULT 1");
  }
  // Menu item description (customer-facing blurb, owner 2026-07-10).
  {
    const mcols = db.prepare("PRAGMA table_info(delivera_menu_items)").all() as Array<{ name: string }>;
    if (!mcols.some((c) => c.name === "description")) db.exec("ALTER TABLE delivera_menu_items ADD COLUMN description TEXT");
  }

  // ── MEALPASS 2.0 (owner 2026-08-09) ──────────────────────────────────────
  // Employee meal-credit system that REPLACES the old meal-coupon module. The
  // DELIVERA menu stays the single source of truth — a food item is flagged as
  // a MEALPASS choice here (is_standard_meal) with a per-item credit price
  // (credit_cost, default 60). No duplicate menu table. Additive only — the
  // old meal_coupon_* tables are removed in a later cut-over migration once the
  // SVC food-clawback has been re-pointed at the ledger below.
  {
    const mcols = db.prepare("PRAGMA table_info(delivera_menu_items)").all() as Array<{ name: string }>;
    if (!mcols.some((c) => c.name === "is_standard_meal")) {
      db.exec("ALTER TABLE delivera_menu_items ADD COLUMN is_standard_meal INTEGER NOT NULL DEFAULT 0");
    }
    if (!mcols.some((c) => c.name === "credit_cost")) {
      db.exec("ALTER TABLE delivera_menu_items ADD COLUMN credit_cost INTEGER NOT NULL DEFAULT 60");
    }
    // In-store canned drink (owner 2026-08-09): redeemable with the free daily
    // drink coupon (1/day, any shift) — separate from food credits + จ้อจี้.
    if (!mcols.some((c) => c.name === "is_store_drink")) {
      db.exec("ALTER TABLE delivera_menu_items ADD COLUMN is_store_drink INTEGER NOT NULL DEFAULT 0");
    }
  }
  db.exec(`
    -- Append-only ledger. Balance = SUM(credits) over a person's rows in a
    -- month (ym, BKK). Never mutate a row's amount — corrections are new
    -- 'adjust' rows so every baht is auditable. earn: +credits; burn / expire /
    -- clawback: −credits; payroll_charge: money-only (baht > 0, credits 0) for
    -- cross-company purchases charged to the buyer's next payslip.
    CREATE TABLE IF NOT EXISTS mealpass_ledger (
      id                   INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id              INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      ym                   TEXT NOT NULL,                                       -- 'YYYY-MM' (BKK)
      entry_type           TEXT NOT NULL CHECK (entry_type IN
                             ('earn','burn','expire','payroll_charge','clawback','adjust')),
      credits              INTEGER NOT NULL DEFAULT 0,                          -- signed
      baht                 REAL NOT NULL DEFAULT 0,                             -- money leg
      attendance_date      TEXT,                                               -- earn: source work day (BKK)
      attendance_branch_id INTEGER REFERENCES branches(id),
      order_id             INTEGER REFERENCES mealpass_orders(id) ON DELETE SET NULL,
      menu_item_id         INTEGER REFERENCES delivera_menu_items(id),
      menu_name_snap       TEXT,                                               -- snapshot, price-edit proof
      price_snap           REAL,
      selling_company_id   INTEGER REFERENCES companies(id),
      home_company_id      INTEGER REFERENCES companies(id),
      created_at           TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      created_by           INTEGER REFERENCES users(id),
      notes                TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_mealpass_ledger_user_ym ON mealpass_ledger(user_id, ym);
    CREATE INDEX IF NOT EXISTS idx_mealpass_ledger_type_ym ON mealpass_ledger(entry_type, ym);
    -- One earn per person per work day (idempotent nightly accrual).
    CREATE UNIQUE INDEX IF NOT EXISTS idx_mealpass_earn_once
      ON mealpass_ledger(user_id, attendance_date) WHERE entry_type = 'earn';

    -- Order lifecycle (pending → confirmed) + QR token — modelled on
    -- partner_drink_orders. MP-xxxx = in-house meal, SC-xxxx = cross-company
    -- (ศาลาชิลล์). Confirming an order writes exactly one ledger row.
    CREATE TABLE IF NOT EXISTS mealpass_orders (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id            INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      code               TEXT NOT NULL UNIQUE,                                 -- MP-xxxx / SC-xxxx
      kind               TEXT NOT NULL CHECK (kind IN ('meal','cross_company')),
      order_date         TEXT NOT NULL,                                        -- BKK day
      branch_id          INTEGER REFERENCES branches(id),                      -- selling branch
      selling_company_id INTEGER REFERENCES companies(id),
      menu_item_id       INTEGER REFERENCES delivera_menu_items(id),
      menu_name_snap     TEXT,
      price_snap         REAL,
      meal_class         TEXT CHECK (meal_class IN ('standard','special','cash')),
      credits            INTEGER NOT NULL DEFAULT 0,                           -- credits burned on confirm
      baht               REAL NOT NULL DEFAULT 0,                              -- cash (−10%) or payroll charge
      status             TEXT NOT NULL DEFAULT 'pending'
                           CHECK (status IN ('pending','confirmed','expired','cancelled')),
      dine_in_ack        INTEGER NOT NULL DEFAULT 0,                           -- staff ticked "ทานที่ร้าน"
      consent_at         TEXT,                                                 -- cross-company payroll-charge consent
      consent_by         INTEGER REFERENCES users(id),
      token              TEXT UNIQUE,
      expires_at         TEXT,
      confirmed_at       TEXT,
      confirmed_by       INTEGER REFERENCES users(id),
      override_by        INTEGER REFERENCES users(id),                         -- after-cutoff manager override
      override_reason    TEXT,
      created_at         TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_mealpass_orders_user_date
      ON mealpass_orders(user_id, order_date, status);
    CREATE INDEX IF NOT EXISTS idx_mealpass_orders_token ON mealpass_orders(token);
    -- Max 1 in-house meal / person / day, enforced at DB level (spec). Only
    -- 'meal' kind + live statuses count; cross_company is unlimited-by-this-rule.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_mealpass_meal_once_per_day
      ON mealpass_orders(user_id, order_date)
      WHERE kind = 'meal' AND status IN ('pending','confirmed');

    -- Per-branch config (feature OFF by default). Rates/quotas awaiting owner
    -- numbers live here so nothing is hard-coded.
    CREATE TABLE IF NOT EXISTS mealpass_config (
      branch_id              INTEGER PRIMARY KEY REFERENCES branches(id) ON DELETE CASCADE,
      enabled                INTEGER NOT NULL DEFAULT 0,
      redeem_cutoff          TEXT NOT NULL DEFAULT '15:00',                    -- HH:MM, after = manager override
      monthly_cap            INTEGER NOT NULL DEFAULT 1500,                    -- credits / person / month
      full_day_credits       INTEGER NOT NULL DEFAULT 60,                      -- 8h shift earn
      half_day_credits       INTEGER NOT NULL DEFAULT 30,                      -- 4h shift earn
      standard_credit_cost   INTEGER NOT NULL DEFAULT 60,                      -- default per-meal burn
      special_rate           REAL NOT NULL DEFAULT 0.5,                        -- special meal = 50% of price
      cash_discount          REAL NOT NULL DEFAULT 0.10,                       -- pay −10% when credit short
      cross_company_cap_baht REAL NOT NULL DEFAULT 1500,                       -- suspended charge cap / person / month
      updated_at             TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- Written-consent capture (labour law: payroll deduction needs written
    -- consent). One row per (user, version); presence gates cross-company use.
    CREATE TABLE IF NOT EXISTS mealpass_consent (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      version   TEXT NOT NULL,
      signed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, version)
    );

    -- In-store drink coupon (owner 2026-08-09): a FREE 1-per-day entitlement
    -- granted on ANY clock-in (regardless of shift length), redeemable for one
    -- canned in-store drink. Not credits, not จ้อจี้. issued → redeemed via a
    -- QR/code the manager scans. Unique(user, date) enforces 1/day.
    CREATE TABLE IF NOT EXISTS mealpass_drink_coupons (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id            INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      coupon_date        TEXT NOT NULL,                                        -- BKK day
      branch_id          INTEGER REFERENCES branches(id),                      -- where issued
      code               TEXT NOT NULL UNIQUE,                                 -- DR-xxxx
      token              TEXT UNIQUE,                                          -- for QR
      status             TEXT NOT NULL DEFAULT 'issued'
                           CHECK (status IN ('issued','redeemed','expired')),
      menu_item_id       INTEGER REFERENCES delivera_menu_items(id),          -- chosen drink
      menu_name_snap     TEXT,
      price_snap         REAL,                                                 -- for the admin cost report
      redeemed_at        TEXT,
      redeemed_by        INTEGER REFERENCES users(id),
      redeemed_branch_id INTEGER REFERENCES branches(id),
      created_at         TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, coupon_date)
    );
    CREATE INDEX IF NOT EXISTS idx_mealpass_drink_coupons_user ON mealpass_drink_coupons(user_id, coupon_date, status);
  `);
  // Seed 2 default zones for any DELIVERA-enabled branch that has none yet
  // (idempotent; runs on boot). Deferred for disabled branches so prod stays
  // clean until the owner turns the module on.
  {
    const enabled = db.prepare("SELECT id FROM branches WHERE delivera_enabled = 1").all() as Array<{ id: number }>;
    const zoneCount = db.prepare("SELECT COUNT(*) AS n FROM delivery_zones WHERE branch_id = ?");
    const insZone = db.prepare(`
      INSERT INTO delivery_zones (branch_id, name, max_distance_km, base_fee, per_km_fee, min_order_amount)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const b of enabled) {
      if ((zoneCount.get(b.id) as { n: number }).n === 0) {
        insZone.run(b.id, "โซนใกล้ (≤3 กม.)", 3, 20, 0, 100);
        insZone.run(b.id, "โซนไกล (≤7 กม.)", 7, 30, 8, 150);
      }
    }
  }

  {
    // revshare_rounds.updated_by — who last edited a daily sales row (owner
    // 2026-06-23: PIN-gated import/edit records the operator).
    const rrCols = db.prepare("PRAGMA table_info(revshare_rounds)").all() as Array<{ name: string }>;
    if (!rrCols.some((c) => c.name === "updated_by")) db.exec("ALTER TABLE revshare_rounds ADD COLUMN updated_by INTEGER REFERENCES users(id)");
    // revshare_rounds.sent_at/sent_by — stamped when the day's card is pushed to
    // the partner group (owner 2026-07-25). A sent figure is locked: editing or
    // deleting it forces a fresh PIN (the LINE card + ACCOUNTA รายรับ already
    // went out on that number).
    if (!rrCols.some((c) => c.name === "sent_at")) db.exec("ALTER TABLE revshare_rounds ADD COLUMN sent_at TEXT");
    if (!rrCols.some((c) => c.name === "sent_by")) db.exec("ALTER TABLE revshare_rounds ADD COLUMN sent_by INTEGER REFERENCES users(id)");
    // revshare_rounds.bill_count — number of the partner's items sold that day
    // (Qty summed over the partner's POS categories), auto-captured from the
    // Product-sales import (owner 2026-07-25). NULL for pre-existing / manual
    // rows that never carried it.
    if (!rrCols.some((c) => c.name === "bill_count")) db.exec("ALTER TABLE revshare_rounds ADD COLUMN bill_count INTEGER");
  }
  // revshare_settlements.drink_passthrough (owner 2026-07-30): staff drink-welfare
  // total the company pays this partner for the month (จ้อจี้), VAT-inclusive, NO
  // GP. It nets against the GP invoice — the final settlement = net_amount −
  // drink_passthrough. Stored so the snapshot/statement is reproducible.
  {
    const rsCols = db.prepare("PRAGMA table_info(revshare_settlements)").all() as Array<{ name: string }>;
    if (!rsCols.some((c) => c.name === "drink_passthrough")) {
      db.exec("ALTER TABLE revshare_settlements ADD COLUMN drink_passthrough REAL NOT NULL DEFAULT 0");
    }
    // revshare_settlements.span_months (owner 2026-08): a settlement may cover
    // several consecutive months (e.g. ก.ค.+ส.ค.) so GP is computed on the
    // COMBINED sales (progressive tiers see the combined total) and the floor
    // is the sum of the covered op-months' floors. The row is keyed on the END
    // month; span_months (>=1) says how many months back it reaches. Default 1
    // keeps every existing settlement exactly as-is.
    if (!rsCols.some((c) => c.name === "span_months")) {
      db.exec("ALTER TABLE revshare_settlements ADD COLUMN span_months INTEGER NOT NULL DEFAULT 1");
    }
    // covered_months (owner 2026-08 redesign): the EXACT set of months this
    // settlement rolls up, as a JSON array of "YYYY-MM" (always includes the
    // anchor = settle month). Lets the owner pick specific still-unsettled
    // months to combine instead of a fixed span. NULL on old rows → derive the
    // set from settle_month + span_months.
    if (!rsCols.some((c) => c.name === "covered_months")) {
      db.exec("ALTER TABLE revshare_settlements ADD COLUMN covered_months TEXT");
    }
  }

  // Daily attendance summary (TC-6) — per-branch HH:MM time at which
  // the cron job posts a 4-category roll-call to the executive group:
  //   • มาตรงเวลา (on time, within 5-min grace)
  //   • มาสาย (late, >5 min past their personal shift_start)
  //   • ลางาน (approved leave covers today)
  //   • ขาดงาน (no clock-in, no approved leave)
  // attendance_summary_last_sent_date is the dedupe key — once the
  // cron sends today's summary, the date is recorded so subsequent
  // cron ticks the same day are no-ops.
  //   NULL summary_time = feature disabled for that branch.
  //   Recommended value = branch open_time + 1 hour.
  if (!bnames2.has("attendance_summary_time")) {
    db.exec("ALTER TABLE branches ADD COLUMN attendance_summary_time TEXT");
  }
  if (!bnames2.has("attendance_summary_last_sent_date")) {
    db.exec("ALTER TABLE branches ADD COLUMN attendance_summary_last_sent_date TEXT");
  }
  // One-time default backfill (2026-05-24): owner reported the auto
  // attendance summary never landed in the executive group. Root
  // cause was attendance_summary_time being NULL on every existing
  // branch (admin needed to set it manually but the UI for that was
  // only added later). Backfill any branch still on NULL to "11:00"
  // so the feature works out-of-the-box. Idempotent — sets only when
  // currently NULL; admin's later changes stick.
  db.exec(`
    UPDATE branches
    SET attendance_summary_time = '11:00'
    WHERE attendance_summary_time IS NULL
      AND status = 'open'
  `);

  // Per-shift personal LINE reminder: each morning at
  // shift_notify_time the cron DMs every staff member who has a
  // roster assignment that day (to their users.line_user_id) with
  // their shift time + position. shift_notify_last_sent_date is the
  // same-day dedupe key (mirrors attendance_summary_*).
  //   NULL shift_notify_time = auto-send disabled (manual button
  //   still works from the roster page).
  if (!bnames2.has("shift_notify_time")) {
    db.exec("ALTER TABLE branches ADD COLUMN shift_notify_time TEXT");
  }
  if (!bnames2.has("shift_notify_last_sent_date")) {
    db.exec("ALTER TABLE branches ADD COLUMN shift_notify_last_sent_date TEXT");
  }

  // Daily pending-requests digest (owner 2026-06-05). Once per day per
  // branch, at pending_digest_time, push a single LINE card to the
  // executive/HR group summarising staff requests that are still
  // waiting on someone: shift-change requests (คำขอเปลี่ยนเวลางาน) and
  // pending leave (คำขอลางานรออนุมัติ). Catches requests that "fell
  // through" — nobody actioned them. pending_digest_last_sent_date is
  // the same-day dedupe key (mirrors attendance_summary_*).
  //   NULL pending_digest_time = digest disabled for that branch.
  if (!bnames2.has("pending_digest_time")) {
    db.exec("ALTER TABLE branches ADD COLUMN pending_digest_time TEXT");
  }
  if (!bnames2.has("pending_digest_last_sent_date")) {
    db.exec("ALTER TABLE branches ADD COLUMN pending_digest_last_sent_date TEXT");
  }

  // Multiple daily attendance summaries (owner 2026-06-06): admin can
  // configure more than one send time per day (e.g., 08:30 and 17:00).
  // attendance_summary_times_json stores a JSON array of HH:MM strings
  // (e.g., ["08:30","17:00"]). When set, supersedes the legacy single
  // attendance_summary_time. attendance_summary_sent_log tracks which
  // times were already sent today so cron ticks don't re-send:
  //   {"date":"YYYY-MM-DD","sent":["08:30"]}
  // All attendance summary notifications route to the HR group
  // (recruita_exec_group_id) instead of the global exec group.
  if (!bnames2.has("attendance_summary_times_json")) {
    db.exec("ALTER TABLE branches ADD COLUMN attendance_summary_times_json TEXT");
  }
  if (!bnames2.has("attendance_summary_sent_log")) {
    db.exec("ALTER TABLE branches ADD COLUMN attendance_summary_sent_log TEXT");
  }

  // Per-branch INVENTA LINE group (owner 2026-06-06). Stock notifications
  // (PO approval, expiry alerts) should go to the clinic's own group, not
  // the shared cross-branch group. NULL = fall back to the global group.
  if (!bnames2.has("inventa_group_id")) {
    db.exec("ALTER TABLE branches ADD COLUMN inventa_group_id TEXT");
  }
  // Optional display label for the INVENTA group (shown in settings UI).
  if (!bnames2.has("inventa_group_name")) {
    db.exec("ALTER TABLE branches ADD COLUMN inventa_group_name TEXT");
  }
  // INVENTA label print size in mm (owner 2026-06-08). Default 80×50 mm —
  // the common thermal sticker. Configurable in INVENTA settings; the
  // labels page sizes each printed sticker + the @page to these values.
  if (!bnames2.has("inventa_label_width_mm")) {
    db.exec("ALTER TABLE branches ADD COLUMN inventa_label_width_mm INTEGER NOT NULL DEFAULT 80");
  }
  if (!bnames2.has("inventa_label_height_mm")) {
    db.exec("ALTER TABLE branches ADD COLUMN inventa_label_height_mm INTEGER NOT NULL DEFAULT 50");
  }
  // INVENTA label LAYOUT (owner 2026-06-09): per-branch drag-designed
  // element positions/sizes/visibility, stored as JSON. NULL = use the
  // built-in default layout (so existing branches print unchanged).
  if (!bnames2.has("inventa_label_layout")) {
    db.exec("ALTER TABLE branches ADD COLUMN inventa_label_layout TEXT");
  }

  // TC-4: time certification requests. Staff can't edit a clock
  // entry once the 5-min self-correction window closes — instead
  // they file a certification request here, admin reviews, on
  // approval we UPDATE the time_entries row + log to
  // time_entries_audit (so the legacy audit chain stays intact).
  db.exec(`
    CREATE TABLE IF NOT EXISTS time_certifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_id INTEGER NOT NULL REFERENCES time_entries(id) ON DELETE CASCADE,
      requested_by INTEGER NOT NULL REFERENCES users(id),
      reason TEXT NOT NULL,
      proposed_ts TEXT NOT NULL,
      original_ts TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','approved','rejected')),
      decided_by INTEGER REFERENCES users(id),
      decided_at TEXT,
      decision_note TEXT,
      created_at TEXT NOT NULL
    );
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_time_cert_pending_branch
    ON time_certifications(status, entry_id)
    WHERE status = 'pending';
  `);

  // Widen time_certifications for MISSING-PUNCH requests (owner 2026-06-08):
  // a staff who forgot to clock in/out has no time_entries row to certify,
  // so entry_id becomes nullable and new columns describe the punch to
  // CREATE on approval (kind='missing', entry_type in/out, work_date,
  // branch_id). SQLite can't drop NOT NULL via ALTER → rebuild. Safe
  // pattern: FK OFF around the swap (it has FKs out to time_entries/users/
  // branches; no incoming FK so the drop is harmless). Idempotent.
  {
    const certSql = (db.prepare(
      "SELECT sql FROM sqlite_master WHERE type='table' AND name='time_certifications'"
    ).get() as { sql: string } | undefined)?.sql ?? "";
    if (certSql && !certSql.includes("'missing'")) {
      db.exec("PRAGMA foreign_keys = OFF");
      try {
        db.transaction(() => {
          db.exec(`
            CREATE TABLE time_certifications_new (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              entry_id INTEGER REFERENCES time_entries(id) ON DELETE CASCADE,
              requested_by INTEGER NOT NULL REFERENCES users(id),
              reason TEXT NOT NULL,
              proposed_ts TEXT NOT NULL,
              original_ts TEXT,
              kind TEXT NOT NULL DEFAULT 'correction'
                CHECK (kind IN ('correction','missing')),
              entry_type TEXT CHECK (entry_type IN ('in','out')),
              work_date TEXT,
              branch_id INTEGER REFERENCES branches(id),
              status TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending','approved','rejected')),
              decided_by INTEGER REFERENCES users(id),
              decided_at TEXT,
              decision_note TEXT,
              created_at TEXT NOT NULL
            );
            INSERT INTO time_certifications_new
              (id, entry_id, requested_by, reason, proposed_ts, original_ts,
               kind, status, decided_by, decided_at, decision_note, created_at)
              SELECT id, entry_id, requested_by, reason, proposed_ts, original_ts,
                     'correction', status, decided_by, decided_at, decision_note, created_at
              FROM time_certifications;
            DROP TABLE time_certifications;
            ALTER TABLE time_certifications_new RENAME TO time_certifications;
            CREATE INDEX IF NOT EXISTS idx_time_cert_pending_branch
              ON time_certifications(status, entry_id) WHERE status = 'pending';
          `);
        })();
      } finally {
        db.exec("PRAGMA foreign_keys = ON");
      }
    }
  }

  // Late-arrival excusals (owner 2026-09-05) — a staffer who arrives late for a
  // valid reason (ติดเรียน, เลิกเรียนช้า, ประชุมด่วน, ฯลฯ) files a request; a
  // supervisor/admin อนุโลม it. An APPROVED excusal removes that day's late minutes
  // from the service-charge 20% forfeiture count, while the record stays as a
  // statistic. Keyed one-per-(user, work_date). Distinct from time_certifications,
  // which corrects a wrong/มmissing punch time — here the punch time is correct.
  db.exec(`
    CREATE TABLE IF NOT EXISTS late_excusals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      work_date TEXT NOT NULL,
      branch_id INTEGER REFERENCES branches(id),
      late_minutes INTEGER NOT NULL DEFAULT 0,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','approved','rejected')),
      decided_by INTEGER REFERENCES users(id),
      decided_at TEXT,
      decision_note TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (user_id, work_date)
    );
  `);
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_late_excusal_pending ON late_excusals(status, branch_id) WHERE status = 'pending'"
  );

  // ── REPAIR: approved missing-punch certs that never created an entry ──
  // (owner 2026-06-11, reported repeatedly: ฐิติรัตน์ + อนุธิดา 05/06 รับรอง
  // เวลาออกแล้วแต่ "ไม่มีสักที่เลย"). Earlier builds marked a missing-punch
  // cert 'approved' WITHOUT inserting the time_entries row it described —
  // so the punch shows nowhere (timesheet, payroll) and, being approved,
  // is no longer pending to re-process. Past deploys fixed the FORWARD
  // path (decide route now creates the entry) but never repaired the rows
  // already stuck in that state. This backfills them once.
  //
  // Safe + idempotent:
  //   • Only approved 'missing' certs with entry_id IS NULL (untouched rows).
  //   • Dedups against an identical existing punch (same user/type/ts) so a
  //     half-repaired row can't double-insert.
  //   • Links the cert to the entry → entry_id no longer NULL → never repeats.
  // After deploy the punch appears in the timesheet; the owner recomputes
  // the covering payroll period (one click) so ค่าตอบแทน picks it up.
  {
    const certCols = (db.prepare("PRAGMA table_info(time_certifications)").all() as Array<{ name: string }>)
      .map((c) => c.name);
    if (certCols.includes("kind") && certCols.includes("entry_type")) {
      const stuck = db.prepare(`
        SELECT id, requested_by, entry_type, proposed_ts, branch_id,
               COALESCE(decided_by, requested_by) AS actor_id
        FROM time_certifications
        WHERE kind = 'missing' AND status = 'approved' AND entry_id IS NULL
          AND entry_type IN ('in','out') AND proposed_ts IS NOT NULL
      `).all() as Array<{
        id: number; requested_by: number; entry_type: "in" | "out";
        proposed_ts: string; branch_id: number | null; actor_id: number;
      }>;
      if (stuck.length > 0) {
        const findEntry = db.prepare(
          "SELECT id FROM time_entries WHERE user_id = ? AND type = ? AND ts = ? LIMIT 1"
        );
        const insEntry = db.prepare(
          "INSERT INTO time_entries (user_id, type, ts, branch_id) VALUES (?, ?, ?, ?)"
        );
        const insAudit = db.prepare(`
          INSERT INTO time_entries_audit
            (entry_id, entry_user_id, entry_type, entry_ts, action, admin_id, reason, created_at)
          VALUES (?, ?, ?, ?, 'create', ?, ?, ?)
        `);
        const linkCert = db.prepare("UPDATE time_certifications SET entry_id = ? WHERE id = ?");
        const nowIso = new Date().toISOString();
        const repairTx = db.transaction(() => {
          for (const c of stuck) {
            const existing = findEntry.get(c.requested_by, c.entry_type, c.proposed_ts) as
              | { id: number } | undefined;
            let entryId: number;
            if (existing) {
              entryId = existing.id;
            } else {
              const r = insEntry.run(c.requested_by, c.entry_type, c.proposed_ts, c.branch_id);
              entryId = Number(r.lastInsertRowid);
              insAudit.run(
                entryId, c.requested_by, c.entry_type, c.proposed_ts, c.actor_id,
                `ซ่อมย้อนหลัง: cert#${c.id} อนุมัติแล้วแต่ยังไม่ได้สร้างรายการเวลา (2026-06-11)`,
                nowIso
              );
            }
            linkCert.run(entryId, c.id);
          }
        });
        repairTx();
        console.info(`[time-cert] repaired ${stuck.length} approved missing cert(s) with no entry`);
      }
    }
  }

  // ── attendance_flags — lightweight "irregular time-logging" history ──
  // (owner 2026-06-08). When a staff forgets to clock in/out (or, later,
  // clocks against a swapped shift), น้องฮูก records a flag here as a
  // gentle HISTORY entry — NOT a disciplinary_warnings row. The owner
  // chose: "แค่แจ้งเตือนว่ามีพฤติกรรมการลงเวลาผิดปกติ ระบบบันทึกไว้เป็นประวัติ
  // และให้ปรับปรุงให้ถูกต้อง". One flag per (user, work_date, kind) — the
  // UNIQUE lets detection INSERT OR IGNORE idempotently so a staff isn't
  // nagged twice for the same lapse.
  db.exec(`
    CREATE TABLE IF NOT EXISTS attendance_flags (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      branch_id INTEGER REFERENCES branches(id),
      work_date TEXT NOT NULL,
      kind TEXT NOT NULL
        CHECK (kind IN ('missing_in','missing_out','late','early','swap')),
      detail TEXT,
      resolved_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (user_id, work_date, kind)
    );
    CREATE INDEX IF NOT EXISTS idx_attendance_flags_user
      ON attendance_flags(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_attendance_flags_branch
      ON attendance_flags(branch_id, work_date);
  `);

  // ── missing_out_lapses — one row per forgotten clock-out (owner 2026-11-09) ──
  // A forgotten clock-out blocks the person's next clock-in until they press
  // รับทราบ on the warning letter (a disciplinary_warnings row). This table is the
  // statistics ledger: when the lapse was detected and how (at the clock-in
  // attempt, by the afternoon letter run, or via the certification form), when the
  // letter went out, when it was acknowledged, and how many clock-in attempts it
  // blocked. Additive; warning_id is the letter itself.
  db.exec(`
    CREATE TABLE IF NOT EXISTS missing_out_lapses (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      branch_id        INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      work_date        TEXT NOT NULL,
      warning_id       INTEGER REFERENCES disciplinary_warnings(id) ON DELETE SET NULL,
      detected_via     TEXT NOT NULL DEFAULT 'clock_in',
      detected_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      letter_sent_at   TEXT,
      acknowledged_at  TEXT,
      blocked_attempts INTEGER NOT NULL DEFAULT 0,
      last_blocked_at  TEXT,
      UNIQUE (user_id, work_date)
    );
    CREATE INDEX IF NOT EXISTS idx_missing_out_lapses_branch ON missing_out_lapses(branch_id, work_date);
    CREATE INDEX IF NOT EXISTS idx_missing_out_lapses_warning ON missing_out_lapses(warning_id);
  `);
  // hod_notified_at — set once the direct manager has been told that this person stays blocked
  // from clocking in on a LATER day (owner 2026-12-04: one staff was blocked 26 times over 14 days
  // and nobody knew). Additive.
  {
    const cols = db.prepare("PRAGMA table_info(missing_out_lapses)").all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === "hod_notified_at")) {
      db.exec("ALTER TABLE missing_out_lapses ADD COLUMN hod_notified_at TEXT");
    }
  }

  // ── shift_swap_overrides — informal shift swaps confirmed at clock-in ──
  // (owner 2026-06-08). When น้องฮูก detects a staff clocking in far off
  // their rostered start and they answer "สลับกะกับเพื่อน", we store the
  // friend's shift window for that day here. The payroll engine + breakdown
  // overlay this onto the roster so pay is computed against the shift
  // actually worked — without mutating roster_assignments. One row per
  // (user, day); admin per-day overrides (payroll_line_days) still win.
  db.exec(`
    CREATE TABLE IF NOT EXISTS shift_swap_overrides (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      branch_id INTEGER REFERENCES branches(id),
      work_date TEXT NOT NULL,
      sched_in TEXT NOT NULL,
      sched_out TEXT NOT NULL,
      friend_user_id INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (user_id, work_date)
    );
    CREATE INDEX IF NOT EXISTS idx_shift_swap_user
      ON shift_swap_overrides(user_id, work_date);
  `);

  // FT weekly→monthly flip moved below (owner 2026-07-12) — it now references
  // ft_started_at (added in the Phase 1D block) so a newly-converted FT can stay
  // weekly for their FIRST month, then auto-flip to monthly. See the month-aware
  // UPDATE right after the ft_started_at column is added.

  // SVC — daily service-charge pot logged per branch per day.
  //
  // Source: admin or the closing-shift staff enters today's POS-collected
  // service-charge amount. The shift_close form will surface a field
  // that POSTs into this table, so the typical entry path is the
  // closing-shift checklist (not a separate admin task).
  //
  // Distribution rules live in src/lib/service-charge.ts:
  //   • split into 5 parts → 3 to staff pool, 2 to company
  //   • staff pool divided proportionally to each staff's hours that day
  //   • monthly view applies the 20%-late forfeiture from late-detection
  //
  // UNIQUE(branch_id, date) — exactly one row per branch per day.
  // entered_by_user_id captures the original submitter (for fraud
  // accountability) while updated_by_user_id + updated_at record the
  // last admin correction. All writes also land in persona_activity_log
  // with action='svc.daily.create'/'svc.daily.update' for the audit
  // trail the user explicitly asked for.
  db.exec(`
    CREATE TABLE IF NOT EXISTS daily_service_charge (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      amount_baht REAL NOT NULL,
      entered_by_user_id INTEGER NOT NULL REFERENCES users(id),
      entered_at TEXT NOT NULL,
      updated_by_user_id INTEGER REFERENCES users(id),
      updated_at TEXT,
      daily_report_id INTEGER REFERENCES daily_reports(id) ON DELETE SET NULL,
      UNIQUE(branch_id, date)
    );
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_daily_svc_branch_date
    ON daily_service_charge(branch_id, date);
  `);

  // Monthly SVC payout batch (owner 2026-07-21): one row per (branch, month)
  // that tracks the "ทำจ่ายแล้ว" state. Finalizing posts each staff's net SVC
  // to ACCOUNTA (mirroring payroll) tagged with this batch id, so a re-post
  // replaces the rows (delete-then-insert) and un-posting removes them. The
  // per-staff amounts are recomputed live from computeMonthlySvcSummary — no
  // line snapshot table, since the inputs (daily_service_charge + time_entries
  // + roster) are historical once the month closes.
  db.exec(`
    CREATE TABLE IF NOT EXISTS svc_payout_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      year_month TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      total_net REAL NOT NULL DEFAULT 0,
      total_wht REAL NOT NULL DEFAULT 0,
      finalized_by_user_id INTEGER REFERENCES users(id),
      finalized_at TEXT,
      posted_by_user_id INTEGER REFERENCES users(id),
      posted_at TEXT,
      paid_by_user_id INTEGER REFERENCES users(id),
      paid_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(branch_id, year_month)
    );
  `);
  // Service Charge across companies (owner 2026-12-01): bar staff of GROGGY AND FRIENDS (ศาลาชิลล์) who work at HYPOPLARAEMIA clock and are rostered on the
  // GROGGY side. One row per (person, period) makes their GROGGY minutes count in the target branch's SVC pool. Additive only; the periods of one person
  // never overlap, and only months that are still open can be touched (see lib/svc-links.ts).
  db.exec(`
    CREATE TABLE IF NOT EXISTS svc_branch_links (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      source_branch_id INTEGER NOT NULL REFERENCES branches(id),
      target_branch_id INTEGER NOT NULL REFERENCES branches(id),
      effective_from   TEXT NOT NULL,
      effective_to     TEXT,
      note             TEXT,
      created_by       INTEGER REFERENCES users(id),
      created_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_by       INTEGER REFERENCES users(id),
      updated_at       TEXT,
      CHECK (source_branch_id <> target_branch_id),
      CHECK (effective_to IS NULL OR effective_to >= effective_from)
    );
    CREATE INDEX IF NOT EXISTS idx_svc_links_target ON svc_branch_links(target_branch_id, effective_from);
    CREATE INDEX IF NOT EXISTS idx_svc_links_user ON svc_branch_links(user_id);
    CREATE TABLE IF NOT EXISTS svc_branch_link_audit (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      link_id     INTEGER,
      user_id     INTEGER,
      action      TEXT NOT NULL,
      before_json TEXT,
      after_json  TEXT,
      by_user_id  INTEGER,
      at          TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  // finalize step (owner 2026-07-21): the batch now flows draft→finalized→paid→
  // posted (3 explicit steps). Add finalized_* to tables created before this
  // (PR #6 shipped only draft/posted). status has no CHECK so the new values need
  // no rebuild.
  {
    const svcCols = new Set(
      (db.prepare("PRAGMA table_info(svc_payout_batches)").all() as Array<{ name: string }>).map((c) => c.name)
    );
    if (!svcCols.has("finalized_at")) db.exec("ALTER TABLE svc_payout_batches ADD COLUMN finalized_at TEXT");
    if (!svcCols.has("finalized_by_user_id")) db.exec("ALTER TABLE svc_payout_batches ADD COLUMN finalized_by_user_id INTEGER REFERENCES users(id)");
    // Actual transfer dates (owner 2026-10-01): ACCOUNTA books on the day the
    // money really left, not on the computed 20th nor on the "ทำจ่าย" click time.
    // NULL = default (svc: 20th of next month; meeting fee: same day as svc).
    // The meeting fee gets its own date because it is often transferred later.
    if (!svcCols.has("svc_pay_date")) db.exec("ALTER TABLE svc_payout_batches ADD COLUMN svc_pay_date TEXT");         // YYYY-MM-DD
    if (!svcCols.has("meeting_pay_date")) db.exec("ALTER TABLE svc_payout_batches ADD COLUMN meeting_pay_date TEXT"); // YYYY-MM-DD
  }

  // Manual SVC allocations (owner 2026-07-21): for months BEFORE the system went
  // live (< 2026-06) there is no clock/roster data to distribute a pool over, so
  // the owner types each staff's SVC amount by hand instead. One row per
  // (branch, month, user) holding the GROSS amount (before WHT) — the monthly
  // summary reads these directly for pre-June months (skipping the time-entry
  // engine) and still withholds 3% for 'wht' staff + posts to ACCOUNTA like a
  // normal month. Audit columns capture who entered/edited.
  db.exec(`
    CREATE TABLE IF NOT EXISTS svc_manual_allocations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      year_month TEXT NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      gross_amount REAL NOT NULL DEFAULT 0,
      entered_by_user_id INTEGER REFERENCES users(id),
      entered_at TEXT,
      updated_by_user_id INTEGER REFERENCES users(id),
      updated_at TEXT,
      UNIQUE(branch_id, year_month, user_id)
    );
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_svc_manual_branch_month
    ON svc_manual_allocations(branch_id, year_month);
  `);
  // svc_shared_pool (owner 2026-08-18) — a (company, month) flagged here pools SVC
  // across ALL the company's branches for that month: every branch's daily amount
  // goes into one pool split among everyone who worked that day (any branch), so a
  // worker at a branch that hasn't entered SVC (e.g. a newly-opened HYPO) still
  // gets a share. Presence of the row = shared ON; absence = per-branch (default).
  db.exec(`
    CREATE TABLE IF NOT EXISTS svc_shared_pool (
      company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      year_month TEXT NOT NULL,
      enabled_by_user_id INTEGER REFERENCES users(id),
      enabled_at TEXT,
      PRIMARY KEY(company_id, year_month)
    );
  `);
  // ประวัติการปรับเงินเดือน (owner 2026-12-04): one row per change of the monthly salary (FT) or the hourly rate (PT), with the previous and the new amount,
  // the date it takes effect, a reason and who recorded it. RECORD ONLY — the pay engine keeps reading users.monthly_salary / hourly_rate.
  // old_amount NULL = the first pay rate that was ever set. Payroll-access admins only.
  db.exec(`
    CREATE TABLE IF NOT EXISTS salary_history (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind           TEXT NOT NULL CHECK (kind IN ('monthly','hourly')),
      old_amount     REAL,
      new_amount     REAL NOT NULL,
      effective_date TEXT NOT NULL,
      reason         TEXT,
      source         TEXT NOT NULL DEFAULT 'edit' CHECK (source IN ('edit','manual')),
      recorded_by    INTEGER REFERENCES users(id),
      recorded_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_salary_history_user ON salary_history(user_id, effective_date DESC, id DESC);
  `);
  // 50 ทวิ withholding certificates (owner 2026-12-01): the admin's per-company/year release switch — employees can download their own
  // certificate only after the accountant has checked the figures and released the year. (The address comes from the profile's house address.)
  db.exec(`
    CREATE TABLE IF NOT EXISTS wht_cert_release (
      company_id  INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      tax_year    INTEGER NOT NULL,
      released_by INTEGER REFERENCES users(id),
      released_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (company_id, tax_year)
    );
    -- accountant's rules (2026-12-02): released per MONTH, and the issuing mode is fixed when released:
    --   'monthly' = one certificate per person per month dated the last day, 'each' = one certificate per payment
    CREATE TABLE IF NOT EXISTS wht_cert_month_release (
      company_id  INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      year_month  TEXT NOT NULL,
      mode        TEXT NOT NULL DEFAULT 'monthly' CHECK (mode IN ('monthly','each')),
      released_by INTEGER REFERENCES users(id),
      released_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (company_id, year_month)
    );
  `);
  // Which branches are pooled (owner 2026-12-01): JSON array of branch ids; NULL = every branch of the company (the original behaviour).
  {
    const spCols = new Set((db.prepare("PRAGMA table_info(svc_shared_pool)").all() as Array<{ name: string }>).map((c) => c.name));
    if (!spCols.has("branch_ids")) db.exec("ALTER TABLE svc_shared_pool ADD COLUMN branch_ids TEXT");
  }
  // svc_gross_overrides (owner 2026-09-03) — a hand-entered GROSS ("ยอดก่อนโอน")
  // for one person in a company-wide month, overriding the pooled-split base when
  // the real transfer didn't match (ลืมบวก/ลืมหัก). The system re-derives WHT/net
  // from this gross per the person's tax mode, and scales their per-branch shares
  // so ACCOUNTA stays split correctly. Editable only while the month is draft.
  db.exec(`
    CREATE TABLE IF NOT EXISTS svc_gross_overrides (
      company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      year_month TEXT NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      gross_amount REAL NOT NULL,
      note TEXT,
      set_by_user_id INTEGER REFERENCES users(id),
      set_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(company_id, year_month, user_id)
    );
  `);
  // svc_forfeit_exemptions (owner 2026-08-20) — SVC forfeiture (late >20% or a
  // forfeit-flagged resignation) is automatic, but an executive can WAIVE it for
  // one person for one month ("ยกเว้นให้"). A row here = that (user, month)'s SVC is
  // paid despite the automatic forfeiture; absence = the automatic rule stands.
  // Keyed per user+month because forfeiture flips the whole month's accrual.
  db.exec(`
    CREATE TABLE IF NOT EXISTS svc_forfeit_exemptions (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      year_month TEXT NOT NULL,
      exempted_by_user_id INTEGER REFERENCES users(id),
      exempted_at TEXT,
      note TEXT,
      PRIMARY KEY(user_id, year_month)
    );
    CREATE INDEX IF NOT EXISTS idx_svc_forfeit_exempt_month
    ON svc_forfeit_exemptions(year_month);
  `);
  // svc_attendance_exemptions (owner 2026-10-07) — "ยกเว้น" one ขาด/ลา/สาย event for
  // a person so it is NOT counted toward the SVC attendance criteria (events ÷
  // scheduled days: ≤20% full, 21–50% half, >50% none). Keyed per (user, day, kind)
  // so a re-import or recompute never loses it. A whole-month waiver still lives in
  // svc_forfeit_exemptions.
  db.exec(`
    CREATE TABLE IF NOT EXISTS svc_attendance_exemptions (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      event_date TEXT NOT NULL,                       -- YYYY-MM-DD
      kind TEXT NOT NULL CHECK (kind IN ('absent', 'late', 'leave')),
      year_month TEXT NOT NULL,
      reason TEXT,
      exempted_by_user_id INTEGER REFERENCES users(id),
      exempted_at TEXT,
      PRIMARY KEY (user_id, event_date, kind)
    );
    CREATE INDEX IF NOT EXISTS idx_svc_att_exempt_month ON svc_attendance_exemptions(year_month);
  `);
  // svc_criteria_reviews (owner 2026-10-07) — before a company's SVC month can be
  // closed, the admin confirms that the eligibility criteria (ขาด/ลา/สาย) were
  // considered. One row per (company, month); written when the month is finalized,
  // removed when it is re-opened, so a re-close asks again.
  db.exec(`
    CREATE TABLE IF NOT EXISTS svc_criteria_reviews (
      company_id INTEGER NOT NULL,
      year_month TEXT NOT NULL,
      reviewed_by_user_id INTEGER REFERENCES users(id),
      reviewed_at TEXT NOT NULL,
      PRIMARY KEY (company_id, year_month)
    );
  `);
  // birthday_reminders_sent (owner 2026-10-10) — one HR-group birthday heads-up per
  // day; the row stops the cron (which pings every few minutes) from repeating it.
  db.exec(`
    CREATE TABLE IF NOT EXISTS birthday_reminders_sent (
      remind_date TEXT PRIMARY KEY,   -- YYYY-MM-DD (BKK) the reminder was sent for
      people INTEGER NOT NULL DEFAULT 0,
      sent_at TEXT NOT NULL
    );
  `);
  // ── ตำแหน่งงานค่าตอบแทนพิเศษ (owner 2026-10-11) ─────────────────────────────
  // Per-branch, per-month extra-pay duties staff book on top of their roster. Every
  // table is special_duty_* so nothing here touches the roster_positions table
  // (which means a position in the ROSTER). Rates / limits live in
  // special_duty_config, never in code; a month's positions are a snapshot so a later
  // edit cannot change a month that is already closed.
  db.exec(`
    CREATE TABLE IF NOT EXISTS special_duty_config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_by INTEGER REFERENCES users(id),
      updated_at TEXT
    );
    INSERT OR IGNORE INTO special_duty_config (key, value) VALUES
      ('max_positions_per_branch', '3'),
      ('default_daily_rate', '150'),
      ('min_days_per_position', '6'),
      ('max_positions_per_person_per_day', '2'),
      ('absence_strike_limit', '2'),
      ('booking_close_day_of_previous_month', '25'),
      ('min_booking_window_days', '3'),
      ('evidence_retention_days', '90'),
      ('swap_notice_days', '1'),
      ('owner_alert_min_bookers', '6'),
      ('owner_alert_max_days_per_person', '20'),
      ('evidence_min_photos', '1'),
      ('evidence_max_photos', '5'),
      ('evidence_deadline_days', '1');

    -- Per-branch overrides of the criteria above (owner 2026-10-18: "ตั้งค่าสาขาใครสาขามัน"). A branch without a row
    -- for a key uses the global value in special_duty_config.
    CREATE TABLE IF NOT EXISTS special_duty_branch_config (
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      updated_by INTEGER REFERENCES users(id),
      updated_at TEXT,
      PRIMARY KEY (branch_id, key)
    );

    CREATE TABLE IF NOT EXISTS special_duty_months (
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      year_month TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'off' CHECK (status IN
        ('off','awaiting_roster','booking_open','booking_closed','filling','special_published','in_progress','settled')),
      booking_close_date TEXT,                -- YYYY-MM-DD, last day a booking is accepted
      booking_opened_at TEXT,
      special_published_at TEXT,
      settled_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (branch_id, year_month)
    );

    CREATE TABLE IF NOT EXISTS special_duty_positions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      year_month TEXT NOT NULL,
      slot_no INTEGER NOT NULL CHECK (slot_no BETWEEN 1 AND 3),   -- a 4th position cannot exist
      name TEXT NOT NULL,
      description TEXT,
      daily_rate REAL NOT NULL CHECK (daily_rate >= 0),
      eligible_groups TEXT,                    -- JSON array of users.department values; NULL = every group
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (branch_id, year_month, slot_no)
    );

    CREATE TABLE IF NOT EXISTS special_duty_days (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      position_id INTEGER NOT NULL REFERENCES special_duty_positions(id) ON DELETE CASCADE,
      duty_date TEXT NOT NULL,                 -- YYYY-MM-DD (Asia/Bangkok)
      user_id INTEGER NOT NULL REFERENCES users(id),          -- who holds the slot
      source TEXT NOT NULL CHECK (source IN ('booked','assigned')),
      status TEXT NOT NULL DEFAULT 'booked' CHECK (status IN ('booked','assigned','submitted','approved','absent','covered')),
      absent_by_holder INTEGER NOT NULL DEFAULT 0,            -- 1 once the holder missed it (counts toward the strike limit)
      performer_user_id INTEGER REFERENCES users(id),         -- the substitute who did it, when the holder did not
      booked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      assigned_by INTEGER REFERENCES users(id),
      UNIQUE (position_id, duty_date)                         -- one holder per position per day, enforced by the database
    );
    CREATE INDEX IF NOT EXISTS idx_special_duty_days_user ON special_duty_days(user_id, duty_date);

    -- Who was changed to whom on a duty day, and why (owner 2026-11-01: เปลี่ยนคนทำงานเพราะลาป่วยหรือเหตุอื่น ต้องระบุสาเหตุ).
    -- Not an absence: the holder takes no strike. The current performer stays on special_duty_days.performer_user_id.
    CREATE TABLE IF NOT EXISTS special_duty_replacements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      day_id INTEGER NOT NULL REFERENCES special_duty_days(id) ON DELETE CASCADE,
      from_user_id INTEGER NOT NULL REFERENCES users(id),
      to_user_id INTEGER NOT NULL REFERENCES users(id),
      reason_type TEXT NOT NULL CHECK (reason_type IN ('sick','personal','emergency','other')),
      reason_note TEXT,
      by_user_id INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_special_duty_replacements_day ON special_duty_replacements(day_id);

    -- An employee's own request to change who does their day (owner 2026-11-01: ให้พนักงานขอเปลี่ยนเองได้).
    -- The branch manager decides; approving performs the replacement (and records it above).
    CREATE TABLE IF NOT EXISTS special_duty_change_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      day_id INTEGER NOT NULL REFERENCES special_duty_days(id) ON DELETE CASCADE,
      requested_by INTEGER NOT NULL REFERENCES users(id),
      proposed_user_id INTEGER REFERENCES users(id),
      reason_type TEXT NOT NULL CHECK (reason_type IN ('sick','personal','emergency','other')),
      reason_note TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
      decided_by INTEGER REFERENCES users(id),
      decided_at TEXT,
      decision_note TEXT,
      final_user_id INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_special_duty_change_requests_day ON special_duty_change_requests(day_id, status);

    -- Evidence photos of the finished work area (never of people), kept per branch on disk and
    -- swept after special_duty_config.evidence_retention_days (the row stays, deleted_at is set).
    CREATE TABLE IF NOT EXISTS special_duty_evidence (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      day_id INTEGER NOT NULL REFERENCES special_duty_days(id) ON DELETE CASCADE,
      branch_id INTEGER NOT NULL,
      filename TEXT NOT NULL,
      uploaded_by INTEGER NOT NULL REFERENCES users(id),
      uploaded_at TEXT NOT NULL,
      deleted_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_special_duty_evidence_day ON special_duty_evidence(day_id);

    -- Two holders trade duty days (owner 2026-10-11): proposed by A, accepted by B, approved by the
    -- manager; only then do the two rows change hands (swap_notice_days before the earlier day).
    CREATE TABLE IF NOT EXISTS special_duty_swaps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER NOT NULL,
      year_month TEXT NOT NULL,
      day_a_id INTEGER NOT NULL REFERENCES special_duty_days(id) ON DELETE CASCADE,   -- held by the proposer
      day_b_id INTEGER NOT NULL REFERENCES special_duty_days(id) ON DELETE CASCADE,   -- held by the partner
      from_user_id INTEGER NOT NULL REFERENCES users(id),
      to_user_id INTEGER NOT NULL REFERENCES users(id),
      status TEXT NOT NULL DEFAULT 'pending_peer' CHECK (status IN ('pending_peer','pending_manager','approved','declined','rejected','cancelled')),
      note TEXT,
      created_at TEXT NOT NULL,
      peer_responded_at TEXT,
      decided_by INTEGER REFERENCES users(id),
      decided_at TEXT,
      decision_note TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_special_duty_swaps_scope ON special_duty_swaps(branch_id, year_month, status);

    CREATE TABLE IF NOT EXISTS special_duty_alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER NOT NULL,
      year_month TEXT NOT NULL,
      kind TEXT NOT NULL,                      -- slot_released | coverage_gap | open_day_after_25 | ...
      dedupe_key TEXT NOT NULL,
      payload_json TEXT,
      created_at TEXT NOT NULL,
      notified_at TEXT,
      UNIQUE (branch_id, year_month, kind, dedupe_key)
    );

    CREATE TABLE IF NOT EXISTS special_duty_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      actor_user_id INTEGER REFERENCES users(id),
      branch_id INTEGER,
      year_month TEXT,
      entity TEXT NOT NULL,
      entity_id TEXT,
      action TEXT NOT NULL,
      before_json TEXT,
      after_json TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_special_duty_audit_scope ON special_duty_audit(branch_id, year_month, at);
  `);
  // A change request raised from a leave request (owner 2026-12-20): approving the leave applies the named substitute,
  // rejecting / cancelling the leave withdraws the request.
  if (!(db.prepare("PRAGMA table_info(special_duty_change_requests)").all() as Array<{ name: string }>).some((c) => c.name === "leave_id")) {
    db.exec("ALTER TABLE special_duty_change_requests ADD COLUMN leave_id INTEGER");
  }

  // Mid-month positions (owner 2026-11-21): a position added after the start-of-month booking has
  // closed carries the date it starts; NULL = a normal whole-month position.
  if (!columnExists(db, "special_duty_positions", "start_date")) db.exec("ALTER TABLE special_duty_positions ADD COLUMN start_date TEXT");
  // Front-of-house service evaluation (owner 2026-11-21): the supervisor ticks the SOP checklist per
  // person per day; the day's digest goes to the branch LINE group. One evaluation per (branch, date, person).
  db.exec(`
    CREATE TABLE IF NOT EXISTS service_eval_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      section TEXT NOT NULL CHECK (section IN ('steps','donts')),   -- steps: pass = done well; donts: pass = not seen
      title TEXT NOT NULL,
      tip TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS service_evals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      eval_date TEXT NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id),
      evaluator_id INTEGER NOT NULL REFERENCES users(id),
      note TEXT,
      score INTEGER,                         -- 0..100 = pass / (pass + fail), n/a excluded
      notified_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (branch_id, eval_date, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_service_evals_branch_date ON service_evals(branch_id, eval_date);
    CREATE TABLE IF NOT EXISTS service_eval_marks (
      eval_id INTEGER NOT NULL REFERENCES service_evals(id) ON DELETE CASCADE,
      item_id INTEGER NOT NULL REFERENCES service_eval_items(id),
      result TEXT NOT NULL CHECK (result IN ('pass','fail','na')),
      note TEXT,
      PRIMARY KEY (eval_id, item_id)
    );
  `);
  // Corporate goal monitor (owner 2026-11-22): small state for the C-level sales-vs-target digest —
  // 'weekly_enabled' and one row per digest already sent ('sent:weekly:<monday>') so a cron re-run is a no-op.
  db.exec(`
    CREATE TABLE IF NOT EXISTS corporate_goal_state (
      key        TEXT PRIMARY KEY,
      value      TEXT,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  // Owl secretary (owner 2026-11-21): LINE groups where the owner may talk to นกฮูก by tagging it.
  // Only a group the owner enabled from inside that group is listed here.
  db.exec(`
    CREATE TABLE IF NOT EXISTS owl_secretary_groups (
      group_id   TEXT PRIMARY KEY,
      set_by     INTEGER NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  // Purchasing groups (owner 2026-12-07): a group bound to a branch where tagged order lists become DRAFT PRs behind a confirm button.
  db.exec(`
    CREATE TABLE IF NOT EXISTS owl_purchasing_groups (
      group_id   TEXT PRIMARY KEY,
      branch_id  INTEGER NOT NULL REFERENCES branches(id),
      set_by     INTEGER NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS owl_pr_drafts (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      group_id    TEXT NOT NULL,
      branch_id   INTEGER NOT NULL,
      issuer_line TEXT NOT NULL,
      payload     TEXT NOT NULL,
      created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      used_at     TEXT
    );
  `);
  // "สั่งกับ vendor เจ้าไหน" (owner 2026-12-07): the bot asked a sender which vendor; the next tagged answer from the same person continues it.
  db.exec(`
    CREATE TABLE IF NOT EXISTS owl_pr_asks (
      group_id    TEXT NOT NULL,
      issuer_line TEXT NOT NULL,
      branch_id   INTEGER NOT NULL,
      created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (group_id, issuer_line)
    );
  `);
  // One purchasing group may serve several branches (owner 2026-12-07): the branch is chosen per order. Replaces the one-branch table above
  // (kept, never dropped); rows already there are carried over.
  db.exec(`
    CREATE TABLE IF NOT EXISTS owl_purchasing_branches (
      group_id   TEXT NOT NULL,
      branch_id  INTEGER NOT NULL REFERENCES branches(id),
      set_by     INTEGER NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (group_id, branch_id)
    );
    INSERT OR IGNORE INTO owl_purchasing_branches (group_id, branch_id, set_by) SELECT group_id, branch_id, set_by FROM owl_purchasing_groups;
  `);
  // Admins the owner allowed to command นกฮูก in those groups (HR questions only; finance stays with the owner).
  db.exec(`
    CREATE TABLE IF NOT EXISTS owl_secretary_users (
      user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      granted_by INTEGER NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  // ประกาศนโยบาย / หนังสือแจ้งหลังประชุม (owner 2026-10-12): an all-staff meeting is announced,
  // and after it the admin publishes a letter of topics (heading, details, suggestions raised at
  // the meeting) that every recipient only has to acknowledge. Content is locked once published.
  db.exec(`
    CREATE TABLE IF NOT EXISTS policy_notices (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      title         TEXT NOT NULL,
      purpose       TEXT NOT NULL DEFAULT '',
      meeting_at    TEXT,                       -- 'YYYY-MM-DDTHH:MM' Bangkok local
      location      TEXT NOT NULL DEFAULT '',
      branch_id     INTEGER REFERENCES branches(id),   -- NULL = every branch
      status        TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','published','closed','cancelled')),
      ack_deadline  TEXT,                       -- 'YYYY-MM-DD', informational
      created_by    INTEGER REFERENCES users(id),
      created_at    TEXT NOT NULL,
      invited_at    TEXT,
      published_at  TEXT,
      closed_at     TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_policy_notices_status ON policy_notices(status, created_at);
    CREATE TABLE IF NOT EXISTS policy_notice_items (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      notice_id   INTEGER NOT NULL REFERENCES policy_notices(id) ON DELETE CASCADE,
      sort_no     INTEGER NOT NULL,
      topic       TEXT NOT NULL,
      details     TEXT NOT NULL,
      suggestions TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_policy_notice_items_notice ON policy_notice_items(notice_id, sort_no);
    CREATE TABLE IF NOT EXISTS policy_notice_recipients (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      notice_id        INTEGER NOT NULL REFERENCES policy_notices(id) ON DELETE CASCADE,
      user_id          INTEGER NOT NULL REFERENCES users(id),
      added_at         TEXT NOT NULL,
      invite_sent_at   TEXT,
      letter_sent_at   TEXT,
      last_reminded_at TEXT,
      acked_at         TEXT,
      UNIQUE (notice_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_policy_recipients_user ON policy_notice_recipients(user_id, acked_at);
    -- Pictures attached to a letter (an infographic made elsewhere), kept on disk; locked with the text.
    CREATE TABLE IF NOT EXISTS policy_notice_images (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      notice_id  INTEGER NOT NULL REFERENCES policy_notices(id) ON DELETE CASCADE,
      sort_no    INTEGER NOT NULL,
      filename   TEXT NOT NULL,
      mime       TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_policy_notice_images_notice ON policy_notice_images(notice_id, sort_no);
  `);
  // ASCENDA learning (owner 2026-12-11): the owner sends an article link, each recipient opens it, waits the
  // minimum reading time, answers a few questions and confirms — that counts as in-house training credit.
  db.exec(`
    CREATE TABLE IF NOT EXISTS learning_items (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      title       TEXT NOT NULL,
      url         TEXT NOT NULL,
      note        TEXT NOT NULL DEFAULT '',
      minutes     INTEGER NOT NULL DEFAULT 5,        -- reading time = the credit; minimum wait is 60% of it
      due_date    TEXT,                              -- 'YYYY-MM-DD', informational
      status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
      created_by  INTEGER REFERENCES users(id),
      created_at  TEXT NOT NULL,
      sent_at     TEXT
    );
    CREATE TABLE IF NOT EXISTS learning_questions (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id  INTEGER NOT NULL REFERENCES learning_items(id) ON DELETE CASCADE,
      sort_no  INTEGER NOT NULL,
      question TEXT NOT NULL,
      choices  TEXT NOT NULL,                        -- JSON array of strings
      correct  INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_learning_questions_item ON learning_questions(item_id, sort_no);
    CREATE TABLE IF NOT EXISTS learning_assignments (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id        INTEGER NOT NULL REFERENCES learning_items(id) ON DELETE CASCADE,
      user_id        INTEGER NOT NULL REFERENCES users(id),
      added_at       TEXT NOT NULL,
      notified_at    TEXT,
      last_reminded_at TEXT,
      opened_at      TEXT,
      completed_at   TEXT,
      attempts       INTEGER NOT NULL DEFAULT 0,
      UNIQUE (item_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_learning_assign_user ON learning_assignments(user_id, completed_at);
  `);
  // Duplicate-photo checks on special-duty evidence (owner 2026-10-29): a fingerprint of the stored file, a perceptual
  // hash computed on the phone while the picture is downsized, and the file's own last-modified time.
  const sdeCols = new Set((db.prepare("PRAGMA table_info(special_duty_evidence)").all() as Array<{ name: string }>).map((c) => c.name));
  if (!sdeCols.has("sha256")) db.exec("ALTER TABLE special_duty_evidence ADD COLUMN sha256 TEXT");
  if (!sdeCols.has("phash")) db.exec("ALTER TABLE special_duty_evidence ADD COLUMN phash TEXT");
  if (!sdeCols.has("taken_at")) db.exec("ALTER TABLE special_duty_evidence ADD COLUMN taken_at TEXT");
  db.exec("CREATE INDEX IF NOT EXISTS idx_special_duty_evidence_sha ON special_duty_evidence(sha256)");
  // Who announces it (shown to staff as "ประกาศโดย"); blank = the account that created the notice.
  const pnCols = new Set((db.prepare("PRAGMA table_info(policy_notices)").all() as Array<{ name: string }>).map((c) => c.name));
  if (!pnCols.has("announcer")) db.exec("ALTER TABLE policy_notices ADD COLUMN announcer TEXT NOT NULL DEFAULT ''");
  // Follow-up letters ("ฉบับแก้ไข") point at the notice they continue; the AI digest of the anonymous suggestions is kept on the notice.
  // audience_mode: 'scope' = everyone in the notice's branch (or every branch), topped up automatically (the original behaviour);
  // 'custom' = exactly the people the admin picked (owner 2026-10-18: pick the audience like an executive meeting).
  if (!pnCols.has("audience_mode")) db.exec("ALTER TABLE policy_notices ADD COLUMN audience_mode TEXT NOT NULL DEFAULT 'scope'");
  if (!pnCols.has("parent_id")) db.exec("ALTER TABLE policy_notices ADD COLUMN parent_id INTEGER REFERENCES policy_notices(id)");
  if (!pnCols.has("ai_summary")) db.exec("ALTER TABLE policy_notices ADD COLUMN ai_summary TEXT");
  if (!pnCols.has("ai_summary_at")) db.exec("ALTER TABLE policy_notices ADD COLUMN ai_summary_at TEXT");
  // Suggestions typed while acknowledging. Deliberately NO user_id and only the day (not the time), so a
  // suggestion cannot be matched to the acknowledgement timestamp of whoever wrote it.
  db.exec(`
    CREATE TABLE IF NOT EXISTS policy_notice_suggestions (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      notice_id INTEGER NOT NULL REFERENCES policy_notices(id) ON DELETE CASCADE,
      body      TEXT NOT NULL,
      day       TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_policy_suggestions_notice ON policy_notice_suggestions(notice_id);
  `);
  // Review trail on a duty day: when the holder/substitute submitted evidence, and who approved or sent it back.
  const sddCols = new Set((db.prepare("PRAGMA table_info(special_duty_days)").all() as Array<{ name: string }>).map((c) => c.name));
  for (const [col, decl] of [["submitted_at", "TEXT"], ["reviewed_by", "INTEGER REFERENCES users(id)"], ["reviewed_at", "TEXT"], ["review_note", "TEXT"]] as const) {
    if (!sddCols.has(col)) db.exec(`ALTER TABLE special_duty_days ADD COLUMN ${col} ${decl}`);
  }
  // svc_deductions (owner 2026-08-20) — ad-hoc deductions taken from a person's
  // SVC for a month (e.g. ค่าเครื่องดื่มที่ไม่ใช่คูปอง / other staff debts). One row
  // per line item; an admin enters reason + amount. Applied in the SVC math AFTER
  // the food clawback and BEFORE withholding tax (owner's order 2026-08-20).
  db.exec(`
    CREATE TABLE IF NOT EXISTS svc_deductions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      year_month TEXT NOT NULL,
      amount REAL NOT NULL,
      reason TEXT,
      created_by_user_id INTEGER REFERENCES users(id),
      created_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_svc_deductions_month ON svc_deductions(year_month);
    CREATE INDEX IF NOT EXISTS idx_svc_deductions_user_month ON svc_deductions(user_id, year_month);
    -- Per-person SVC "ตรวจแล้ว" sign-off (owner 2026-09-20): a reviewer ticks a
    -- row once they've verified that month's calculation. Touches no money — a
    -- checklist marker only. One row per (month, user); absence = not reviewed.
    CREATE TABLE IF NOT EXISTS svc_line_reviews (
      year_month  TEXT NOT NULL,
      user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      reviewed_at TEXT NOT NULL DEFAULT (datetime('now')),
      reviewed_by INTEGER REFERENCES users(id),
      PRIMARY KEY (year_month, user_id)
    );
    -- Per-person "ทำรายการแล้ว" marker (owner 2026-12-20): ticked once the transfer
    -- has been keyed in SCB Anywhere. Checklist only — touches no money.
    CREATE TABLE IF NOT EXISTS svc_line_transfers (
      year_month     TEXT NOT NULL,
      user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      transferred_at TEXT NOT NULL DEFAULT (datetime('now')),
      transferred_by INTEGER REFERENCES users(id),
      PRIMARY KEY (year_month, user_id)
    );
    -- Manual lump-sum meeting fee (เบี้ยประชุมเหมาจ่าย, owner 2026-09-20): until
    -- meeting-time is tracked, the approver types a per-person gross amount for a
    -- month; it rides that month's service-charge payout (payslip / bank CSV /
    -- accounta) exactly like a computed meeting fee, WHT applied. One row per
    -- (user, month); amount is GROSS (pre-WHT).
    CREATE TABLE IF NOT EXISTS svc_manual_meeting_fees (
      user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      year_month  TEXT NOT NULL,
      amount      REAL NOT NULL,
      note        TEXT,
      created_by  INTEGER REFERENCES users(id),
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, year_month)
    );
    CREATE INDEX IF NOT EXISTS idx_svc_manual_meeting_fees_month ON svc_manual_meeting_fees(year_month);
    -- A month's meeting fees confirmed by the approver (owner 2026-10-20): from then on the manual rows above are
    -- the ONLY meeting fees paid for that month (the attendance-computed ones are no longer added on top).
    CREATE TABLE IF NOT EXISTS svc_meeting_fee_confirmed (
      year_month   TEXT PRIMARY KEY,
      confirmed_by INTEGER REFERENCES users(id),
      confirmed_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- ── งบประมาณ OPEX/CAPEX + ใบขอซื้อ (PR) / ใบสั่งซื้อ (PO) (owner 2026-10-27) ──
    -- One budget per (year, branch, ACCOUNTA category); kind is derived from the category (CapEx category = capex).
    CREATE TABLE IF NOT EXISTS budget_lines (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      year       INTEGER NOT NULL,
      branch_id  INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      kind       TEXT NOT NULL CHECK (kind IN ('opex','capex')),
      category   TEXT NOT NULL,
      amount     REAL NOT NULL DEFAULT 0,
      note       TEXT,
      updated_by INTEGER REFERENCES users(id),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (year, branch_id, category)
    );
    -- PR lifecycle: draft → submitted → approved | rejected; approved → ordered (PO issued) → received → closed (bills linked);
    -- cancelled any time before ordered.
    CREATE TABLE IF NOT EXISTS purchase_requests (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      pr_no              TEXT NOT NULL UNIQUE,
      branch_id          INTEGER NOT NULL REFERENCES branches(id),
      kind               TEXT NOT NULL CHECK (kind IN ('opex','capex')),
      category           TEXT NOT NULL,
      title              TEXT NOT NULL,
      reason             TEXT NOT NULL DEFAULT '',
      needed_date        TEXT,
      status             TEXT NOT NULL DEFAULT 'draft'
                         CHECK (status IN ('draft','submitted','approved','rejected','ordered','received','closed','cancelled')),
      vendor_id          INTEGER,
      vendor_name        TEXT NOT NULL DEFAULT '',
      vat_rate           REAL NOT NULL DEFAULT 0,
      subtotal           REAL NOT NULL DEFAULT 0,
      vat_amount         REAL NOT NULL DEFAULT 0,
      total              REAL NOT NULL DEFAULT 0,
      over_budget        INTEGER NOT NULL DEFAULT 0,
      over_budget_reason TEXT NOT NULL DEFAULT '',
      requested_by       INTEGER NOT NULL REFERENCES users(id),
      submitted_at       TEXT,
      decided_by         INTEGER REFERENCES users(id),
      decided_at         TEXT,
      decision_note      TEXT NOT NULL DEFAULT '',
      created_at         TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at         TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_purchase_requests_branch ON purchase_requests(branch_id, status);
    CREATE TABLE IF NOT EXISTS purchase_request_items (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      pr_id       INTEGER NOT NULL REFERENCES purchase_requests(id) ON DELETE CASCADE,
      line_no     INTEGER NOT NULL,
      description TEXT NOT NULL,
      qty         REAL NOT NULL DEFAULT 1,
      unit        TEXT NOT NULL DEFAULT '',
      unit_price  REAL NOT NULL DEFAULT 0,
      amount      REAL NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_purchase_request_items_pr ON purchase_request_items(pr_id);
    -- One PO per approved PR.
    CREATE TABLE IF NOT EXISTS purchase_orders (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      po_no         TEXT NOT NULL UNIQUE,
      pr_id         INTEGER NOT NULL UNIQUE REFERENCES purchase_requests(id),
      vendor_id     INTEGER,
      vendor_name   TEXT NOT NULL DEFAULT '',
      total         REAL NOT NULL DEFAULT 0,
      expected_date TEXT,
      note          TEXT NOT NULL DEFAULT '',
      issued_by     INTEGER REFERENCES users(id),
      issued_at     TEXT NOT NULL DEFAULT (datetime('now')),
      received_at   TEXT,
      received_by   INTEGER REFERENCES users(id),
      receive_note  TEXT NOT NULL DEFAULT ''
    );
    -- The ACCOUNTA bills that paid for a PO (one bill belongs to at most one PO).
    CREATE TABLE IF NOT EXISTS purchase_order_bills (
      po_id      INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
      expense_id INTEGER NOT NULL UNIQUE REFERENCES accounta_expenses(id) ON DELETE CASCADE,
      linked_by  INTEGER REFERENCES users(id),
      linked_at  TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (po_id, expense_id)
    );
    -- Test purchase documents erased by the system owner (owner 2027-01-02): what was removed, why, by whom. The snapshot is the only copy of the erased rows.
    CREATE TABLE IF NOT EXISTS purchase_erasures (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      pr_no      TEXT NOT NULL,
      po_no      TEXT,
      branch_id  INTEGER,
      reason     TEXT NOT NULL,
      snapshot   TEXT NOT NULL,
      erased_by  INTEGER REFERENCES users(id),
      erased_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // ── Memo → signatures → PR (owner 2026-11-26) ─────────────────────────────────────────────
  // Every purchase starts as a memo: the author picks who must agree, each person gets a notice and signs (their saved drawn signature
  // + PIN); when everyone has signed the memo is approved and the author opens the PR from it (items, vendor, amount carry over).
  // Additive only. Signature images are kept per user, and a snapshot is kept on each signing so a later change never alters a signed memo.
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_signatures (
      user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      image_png  TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS memos (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      memo_no            TEXT NOT NULL UNIQUE,
      memo_type          TEXT NOT NULL DEFAULT 'purchase' CHECK (memo_type IN ('purchase')),
      branch_id          INTEGER NOT NULL REFERENCES branches(id),
      author_id          INTEGER NOT NULL REFERENCES users(id),
      subject            TEXT NOT NULL,
      body               TEXT NOT NULL DEFAULT '',
      category           TEXT NOT NULL DEFAULT '',
      needed_date        TEXT,
      vendor_id          INTEGER,
      vendor_name        TEXT NOT NULL DEFAULT '',
      vat_rate           REAL NOT NULL DEFAULT 0,
      subtotal           REAL NOT NULL DEFAULT 0,
      vat_amount         REAL NOT NULL DEFAULT 0,
      total              REAL NOT NULL DEFAULT 0,
      status             TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending','approved','rejected','cancelled','pr_opened')),
      submitted_at       TEXT,
      approved_at        TEXT,
      pr_id              INTEGER REFERENCES purchase_requests(id),
      created_at         TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at         TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_memos_branch ON memos(branch_id, status);
    CREATE TABLE IF NOT EXISTS memo_items (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      memo_id     INTEGER NOT NULL REFERENCES memos(id) ON DELETE CASCADE,
      line_no     INTEGER NOT NULL,
      description TEXT NOT NULL,
      qty         REAL NOT NULL DEFAULT 1,
      unit        TEXT NOT NULL DEFAULT '',
      unit_price  REAL NOT NULL DEFAULT 0,
      amount      REAL NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS memo_signers (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      memo_id       INTEGER NOT NULL REFERENCES memos(id) ON DELETE CASCADE,
      user_id       INTEGER NOT NULL REFERENCES users(id),
      sort_no       INTEGER NOT NULL DEFAULT 0,
      status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','signed','rejected')),
      signed_at     TEXT,
      comment       TEXT NOT NULL DEFAULT '',
      signature_png TEXT,
      UNIQUE (memo_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS memo_events (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      memo_id    INTEGER NOT NULL REFERENCES memos(id) ON DELETE CASCADE,
      actor_id   INTEGER REFERENCES users(id),
      action     TEXT NOT NULL,
      detail     TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  {
    const prCols = (db.prepare("PRAGMA table_info(purchase_requests)").all() as Array<{ name: string }>).map((c) => c.name);
    if (!prCols.includes("memo_id")) db.exec("ALTER TABLE purchase_requests ADD COLUMN memo_id INTEGER REFERENCES memos(id)");
    // Why a PR was opened without a Memo (owner 2026-12-08): required to submit a PR that has no memo; the flow chart shows it on the skipped Memo step.
    if (!prCols.includes("memo_skip_reason")) db.exec("ALTER TABLE purchase_requests ADD COLUMN memo_skip_reason TEXT NOT NULL DEFAULT ''");
    // A lump-sum PR (owner 2026-12-11): a vendor + one amount + a typed description instead of itemised lines.
    // When this PR went to the LINE group in a combined card (owner 2026-12-13); null = not sent yet.
    if (!prCols.includes("line_sent_at")) db.exec("ALTER TABLE purchase_requests ADD COLUMN line_sent_at TEXT");
    if (!prCols.includes("lump_sum")) db.exec("ALTER TABLE purchase_requests ADD COLUMN lump_sum INTEGER NOT NULL DEFAULT 0");
    // How the purchase is paid (owner 2026-12-12): advance | cod | credit | cycle (+ credit days).
    if (!prCols.includes("pay_terms")) db.exec("ALTER TABLE purchase_requests ADD COLUMN pay_terms TEXT");
    if (!prCols.includes("credit_days")) db.exec("ALTER TABLE purchase_requests ADD COLUMN credit_days INTEGER");
    if (!prCols.includes("lump_note")) db.exec("ALTER TABLE purchase_requests ADD COLUMN lump_note TEXT NOT NULL DEFAULT ''");
  }
  // Purchasing ↔ INVENTA (owner 2026-11-26): a memo / PR line can point at a stock item; receiving the PO adds the quantity to that item's on-hand once.
  {
    const cols = (t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as Array<{ name: string }>).map((c) => c.name);
    if (!cols("memo_items").includes("inventa_item_id")) db.exec("ALTER TABLE memo_items ADD COLUMN inventa_item_id INTEGER");
    if (!cols("purchase_request_items").includes("inventa_item_id")) db.exec("ALTER TABLE purchase_request_items ADD COLUMN inventa_item_id INTEGER");
    // An ACCOUNTA category per stock item and per PR line (owner 2026-12-12): one bill can mix COL and other consumables, so receiving splits the bill by line category. NULL = the PR's own category.
    if (!cols("purchase_request_items").includes("category")) db.exec("ALTER TABLE purchase_request_items ADD COLUMN category TEXT");
    if (!cols("purchase_orders").includes("stock_applied_at")) db.exec("ALTER TABLE purchase_orders ADD COLUMN stock_applied_at TEXT");
    // Receiving with the tax invoice (owner 2026-12-09): what was actually received and the price on the invoice, per line; the invoice itself on the PO;
    // the ACCOUNTA expense created from it is linked through purchase_order_bills as usual.
    if (!cols("purchase_request_items").includes("received_qty")) db.exec("ALTER TABLE purchase_request_items ADD COLUMN received_qty REAL");
    if (!cols("purchase_request_items").includes("invoice_unit_price")) db.exec("ALTER TABLE purchase_request_items ADD COLUMN invoice_unit_price REAL");
    for (const [c, t] of [["invoice_no", "TEXT"], ["invoice_date", "TEXT"], ["invoice_total", "REAL"], ["receive_diff_reason", "TEXT"]] as const)
      if (!cols("purchase_orders").includes(c)) db.exec(`ALTER TABLE purchase_orders ADD COLUMN ${c} ${t}`);
    // VAT as typed when the goods were received (owner 2027-01-02) — null = the request's own VAT share, scaled.
    if (!cols("purchase_orders").includes("received_vat")) db.exec("ALTER TABLE purchase_orders ADD COLUMN received_vat REAL");
    // The PO is the document sent to the vendor (owner 2026-12-11): a public share token for its supplier-facing PDF (no login, no prices) and when it was sent to the vendor's LINE group.
    for (const [c, t] of [["public_token", "TEXT"], ["supplier_sent_at", "TEXT"]] as const)
      if (!cols("purchase_orders").includes(c)) db.exec(`ALTER TABLE purchase_orders ADD COLUMN ${c} ${t}`);
    // Payment status of the PO (owner 2026-12-13): a PO goes to the vendor as "รอชำระ"; once it is paid the buyer records when and how, then sends the card again.
    if (!cols("purchase_orders").includes("pay_status")) db.exec("ALTER TABLE purchase_orders ADD COLUMN pay_status TEXT NOT NULL DEFAULT 'pending'");
    if (!cols("purchase_orders").includes("paid_date")) db.exec("ALTER TABLE purchase_orders ADD COLUMN paid_date TEXT");
    if (!cols("purchase_orders").includes("pay_account_id")) db.exec("ALTER TABLE purchase_orders ADD COLUMN pay_account_id INTEGER REFERENCES accounta_cash_accounts(id)");   // the account a PO paid in advance was paid from
    if (!cols("purchase_orders").includes("pay_note")) db.exec("ALTER TABLE purchase_orders ADD COLUMN pay_note TEXT");
    // The ACCOUNTA entry booked when an advance payment is recorded (owner 2026-12-16): matched to an existing entry, or created as a paid placeholder (pay_expense_auto = 1).
    if (!cols("purchase_orders").includes("pay_expense_id")) db.exec("ALTER TABLE purchase_orders ADD COLUMN pay_expense_id INTEGER");
    if (!cols("purchase_orders").includes("pay_expense_auto")) db.exec("ALTER TABLE purchase_orders ADD COLUMN pay_expense_auto INTEGER NOT NULL DEFAULT 0");
  }
  // Daily Service Charge leak alert (owner 2026-11-30): one LINE card per branch per day at most, when something would make people fall out of SVC.
  db.exec(`CREATE TABLE IF NOT EXISTS svc_leak_alert_log (branch_id INTEGER NOT NULL, sent_date TEXT NOT NULL, total INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (branch_id, sent_date));`);
  // Quotation comparison (owner 2026-11-27): unless the thing is the only one of its kind, a purchase needs rival quotes — each scored on price and on other
  // benefits (0–100 %), weighed against each other; the team and the executives pick the winner. Quotes belong to a memo or to a PR (scope) and are copied
  // to the PR when it is opened from the memo. purchasing_settings holds the on/off switch for the rule.
  db.exec(`
    CREATE TABLE IF NOT EXISTS purchase_quotes (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      scope          TEXT NOT NULL CHECK (scope IN ('memo','pr')),
      ref_id         INTEGER NOT NULL,
      vendor_id      INTEGER,
      vendor_name    TEXT NOT NULL,
      quote_no       TEXT NOT NULL DEFAULT '',
      quote_date     TEXT,
      valid_until    TEXT,
      amount         REAL NOT NULL DEFAULT 0,
      note           TEXT NOT NULL DEFAULT '',
      price_score    INTEGER NOT NULL DEFAULT 50 CHECK (price_score BETWEEN 0 AND 100),
      price_reason   TEXT NOT NULL DEFAULT '',
      benefit_score  INTEGER NOT NULL DEFAULT 50 CHECK (benefit_score BETWEEN 0 AND 100),
      benefit_reason TEXT NOT NULL DEFAULT '',
      created_by     INTEGER REFERENCES users(id),
      created_at     TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_purchase_quotes_ref ON purchase_quotes(scope, ref_id);
    CREATE TABLE IF NOT EXISTS purchase_compare (
      scope          TEXT NOT NULL CHECK (scope IN ('memo','pr')),
      ref_id         INTEGER NOT NULL,
      sole_source    INTEGER NOT NULL DEFAULT 0,
      sole_reason    TEXT NOT NULL DEFAULT '',
      weight_price   INTEGER NOT NULL DEFAULT 60 CHECK (weight_price BETWEEN 0 AND 100),
      chosen_quote_id INTEGER,
      chosen_reason  TEXT NOT NULL DEFAULT '',
      chosen_by      INTEGER REFERENCES users(id),
      chosen_at      TEXT,
      PRIMARY KEY (scope, ref_id)
    );
    CREATE TABLE IF NOT EXISTS purchasing_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    -- Files attached to a memo / PR: a rival's quotation (quote_id) or any other supporting document (quote_id NULL) — owner 2026-12-25.
    CREATE TABLE IF NOT EXISTS purchase_files (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      scope       TEXT NOT NULL CHECK (scope IN ('memo','pr')),
      ref_id      INTEGER NOT NULL,
      quote_id    INTEGER,
      doc_path    TEXT NOT NULL,
      doc_mime    TEXT NOT NULL,
      label       TEXT NOT NULL DEFAULT '',
      created_by  INTEGER REFERENCES users(id),
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_purchase_files_ref ON purchase_files(scope, ref_id);
  `);

  // ── Permissions by position (owner 2026-12-27) ──
  // One row per (permission, position); individual exceptions (grant / deny) carry a reason and an end (a date, or "this round" only), and are revoked, never deleted.
  db.exec(`
    CREATE TABLE IF NOT EXISTS position_permissions (
      permission_key TEXT NOT NULL,
      position       TEXT NOT NULL CHECK (position IN ('top','exec','am','bh','dh','sup')),
      limit_value    REAL,
      scope          TEXT NOT NULL DEFAULT 'own_branch' CHECK (scope IN ('own_branch','all')),
      round_bound    INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (permission_key, position)
    );
    CREATE TABLE IF NOT EXISTS user_permission_overrides (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      permission_key TEXT NOT NULL,
      effect         TEXT NOT NULL CHECK (effect IN ('grant','deny')),
      limit_value    REAL,
      scope          TEXT NOT NULL DEFAULT 'own_branch' CHECK (scope IN ('own_branch','all')),
      round_bound    INTEGER NOT NULL DEFAULT 0,
      reason         TEXT NOT NULL,
      expires_at     TEXT,
      created_by     INTEGER REFERENCES users(id),
      created_at     TEXT NOT NULL DEFAULT (datetime('now')),
      revoked_at     TEXT,
      revoked_by     INTEGER REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_perm_overrides_user ON user_permission_overrides(user_id, permission_key);
  `);

  // ── Approval authority by amount + funding between company accounts (owner 2026-11-26, round 2) ──
  // A PR names the account it is paid from; how many / which executives must approve it depends on the amount (tiers per account, with a
  // company-wide fallback). KBANK-style accounts name their own approvers. Weekly funding (SCB → KBANK) is a memo of kind 'funding';
  // once approved it becomes a transfer to be made and recorded by finance. All additive.
  db.exec(`
    CREATE TABLE IF NOT EXISTS pr_approvals (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      pr_id      INTEGER NOT NULL REFERENCES purchase_requests(id) ON DELETE CASCADE,
      user_id    INTEGER NOT NULL REFERENCES users(id),
      decision   TEXT NOT NULL CHECK (decision IN ('approve','reject')),
      note       TEXT NOT NULL DEFAULT '',
      decided_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (pr_id, user_id)
    );
    -- An approver changed the lines / amount of a PR that was waiting for approval (owner 2027-01-02): what it was, what it became, and why.
    CREATE TABLE IF NOT EXISTS pr_edits (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      pr_id      INTEGER NOT NULL REFERENCES purchase_requests(id) ON DELETE CASCADE,
      edited_by  INTEGER NOT NULL REFERENCES users(id),
      note       TEXT NOT NULL DEFAULT '',
      old_total  REAL NOT NULL,
      new_total  REAL NOT NULL,
      before_json TEXT NOT NULL,
      after_json  TEXT NOT NULL,
      fields     TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_pr_edits_pr ON pr_edits(pr_id);
    CREATE TABLE IF NOT EXISTS pr_approval_tiers (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER REFERENCES accounta_cash_accounts(id) ON DELETE CASCADE,   -- NULL = every account without its own tiers
      up_to      REAL,                                                              -- tier covers totals up to this amount; NULL = no upper limit
      rule       TEXT NOT NULL CHECK (rule IN ('one_exec','two_execs_or_top','top_only')),
      sort_no    INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS pr_approver_positions (
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      position  TEXT NOT NULL CHECK (position IN ('bh','dh','sup','am')),   -- หัวหน้าสาขา / หัวหน้าแผนก / หัวหน้างาน (owner 2026-12-09) / ผู้จัดการเขต (2026-12-24)
      PRIMARY KEY (branch_id, user_id, position)
    );
    CREATE TABLE IF NOT EXISTS account_approvers (
      account_id INTEGER NOT NULL REFERENCES accounta_cash_accounts(id) ON DELETE CASCADE,
      user_id    INTEGER NOT NULL REFERENCES users(id),
      PRIMARY KEY (account_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS fund_transfers (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      memo_id          INTEGER NOT NULL UNIQUE REFERENCES memos(id),
      from_account_id  INTEGER NOT NULL REFERENCES accounta_cash_accounts(id),
      to_account_id    INTEGER NOT NULL REFERENCES accounta_cash_accounts(id),
      week_start       TEXT,
      amount           REAL NOT NULL,                     -- approved amount
      status           TEXT NOT NULL DEFAULT 'awaiting' CHECK (status IN ('awaiting','transferred','cancelled')),
      transferred_on   TEXT,
      actual_amount    REAL,
      transferred_by   INTEGER REFERENCES users(id),
      note             TEXT NOT NULL DEFAULT '',
      out_line_id      INTEGER,                           -- the bank statement lines (reconciliation), when matched
      in_line_id       INTEGER,
      created_at       TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  if (!columnExists(db, "pr_edits", "fields")) db.exec("ALTER TABLE pr_edits ADD COLUMN fields TEXT NOT NULL DEFAULT ''");   // #891 shipped the table without it
  // Medical certificates for food handlers, form สณ.11 (owner 2026-12-09): issued by a clinic doctor to the staff of the restaurants (Well Trade:
  // NAMA / HYPO …). Everything printed on the certificate is copied into the row when it is issued (doctor, licence, facility, stamp text, the
  // doctor's signature at that moment), so later edits never change a certificate already given out. Valid one month from the exam date.
  db.exec(`
    CREATE TABLE IF NOT EXISTS food_handler_certs (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      exam_date      TEXT NOT NULL,                       -- YYYY-MM-DD
      issued_on      TEXT NOT NULL,                       -- date written on the certificate (Bangkok)
      person_name    TEXT NOT NULL,                       -- with the title: นายสมชาย ใจดี
      person_age     INTEGER,
      doctor_id      INTEGER NOT NULL REFERENCES users(id),
      doctor_name    TEXT NOT NULL,                       -- with นายแพทย์ / แพทย์หญิง
      doctor_license TEXT NOT NULL,
      doctor_position TEXT NOT NULL DEFAULT '',
      facility_name  TEXT NOT NULL,
      facility_license TEXT NOT NULL DEFAULT '',
      facility_address TEXT NOT NULL DEFAULT '',
      other_disease  TEXT NOT NULL DEFAULT '',
      opinion        TEXT NOT NULL DEFAULT '',
      signature_png  TEXT,                                -- the doctor's saved signature at issue time
      issued_by      INTEGER REFERENCES users(id),
      created_at     TEXT NOT NULL DEFAULT (datetime('now')),
      voided_at      TEXT,
      void_reason    TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_food_certs_user ON food_handler_certs(user_id, exam_date);
  `);

  // Budget plan by the 100% rule (owner 2026-12-09): sales = 100% = profit target + COG + COL + every other operating cost. A cost line is a
  // PERCENT of the month's sales; scope = 'YYYY' is the default for the whole year, 'YYYY-MM' overrides one month (like the sales target).
  // key = 'COG' | 'COL' | 'cat:<category name>' | '__profit'. The baht budget is computed (percent × the month's sales base), never typed.
  db.exec(`
    CREATE TABLE IF NOT EXISTS budget_plan_pct (
      branch_id  INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      scope      TEXT NOT NULL,
      key        TEXT NOT NULL,
      pct        REAL NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (branch_id, scope, key)
    );
  `);
  // Flexible approval rules (owner 2026-12-09): the rule text ("top+exec", "exec+exec|top"…) lives in rule_spec; the old CHECK-constrained
  // `rule` column keeps the nearest legacy value so nothing has to be rebuilt.
  if (!columnExists(db, "pr_approval_tiers", "rule_spec")) db.exec("ALTER TABLE pr_approval_tiers ADD COLUMN rule_spec TEXT");
  // Per-branch approval tiers (owner 2026-12-24): a branch may keep its own amount ceilings + who may approve within each; NULL = the account / company-wide tiers as before.
  // ผู้จัดการเขต (Area Manager, owner 2026-12-24): widen the position CHECK of pr_approver_positions (a table rebuild; explicit list, no regex).
  {
    const t = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'pr_approver_positions'").get() as { sql: string } | undefined)?.sql ?? "";
    if (t && !t.includes("'am'")) {
      db.transaction(() => {
        db.exec(`ALTER TABLE pr_approver_positions RENAME TO pr_approver_positions_old;
          CREATE TABLE pr_approver_positions (
            branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
            user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            position  TEXT NOT NULL CHECK (position IN ('bh','dh','sup','am')),
            PRIMARY KEY (branch_id, user_id, position)
          );
          INSERT INTO pr_approver_positions (branch_id, user_id, position) SELECT branch_id, user_id, position FROM pr_approver_positions_old;
          DROP TABLE pr_approver_positions_old;`);
      })();
    }
  }
  // Main quota vs reserve quota (owner 2026-12-24): over_budget = beyond the main budget (reason needed); over_ceiling = beyond the reserve too (an extra C-level needed).
  if (!columnExists(db, "purchase_requests", "over_ceiling")) {
    db.exec("ALTER TABLE purchase_requests ADD COLUMN over_ceiling INTEGER NOT NULL DEFAULT 0");
    db.exec("UPDATE purchase_requests SET over_ceiling = over_budget WHERE over_budget = 1");   // what was flagged before keeps the stricter rule
  }
  if (!columnExists(db, "pr_approval_tiers", "branch_id")) db.exec("ALTER TABLE pr_approval_tiers ADD COLUMN branch_id INTEGER REFERENCES branches(id) ON DELETE CASCADE");
  // Approval capacity + per-position limits + over-quota rule (owner 2026-12-10): each signature is made IN one position (as_position); หัวหน้างาน /
  // หัวหน้าแผนก / หัวหน้าสาขา may only sign up to their limit per PR (executives: unlimited); a PR over its quota follows the over-quota rule.
  if (!columnExists(db, "pr_approvals", "as_position")) db.exec("ALTER TABLE pr_approvals ADD COLUMN as_position TEXT");
  db.exec("CREATE TABLE IF NOT EXISTS pr_authority_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  // Transfer reference codes (owner 2026-12-31): every money transfer out is first given a code (e.g. PO-2701-0042) that is pasted into the bank transfer's
  // memo; the bank statement is then matched to the booked payment by that code. Round 1 covers purchasing (prefix PO).
  db.exec(`CREATE TABLE IF NOT EXISTS transfer_refs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    code        TEXT NOT NULL UNIQUE,
    prefix      TEXT NOT NULL,
    pr_id       INTEGER REFERENCES purchase_requests(id),
    branch_id   INTEGER NOT NULL REFERENCES branches(id),
    payee       TEXT NOT NULL DEFAULT '',
    amount      REAL NOT NULL,
    status      TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','booked','cleared','void')),
    expense_id  INTEGER,
    bank_line_id INTEGER,
    note        TEXT NOT NULL DEFAULT '',
    issued_by   INTEGER REFERENCES users(id),
    issued_at   TEXT NOT NULL DEFAULT (datetime('now')),
    void_reason TEXT,
    voided_by   INTEGER REFERENCES users(id),
    voided_at   TEXT
  )`);
  db.exec("CREATE INDEX IF NOT EXISTS idx_transfer_refs_pr ON transfer_refs(pr_id)");
  // Cash flow, separate from income/expense (owner 2027-01-01): the drawer is not spent from any more, so its cash is deposited to the bank and every
  // move of real money is a cash movement (no profit/loss effect). Per-branch drawer rules, deposits declared by staff and confirmed by a manager.
  db.exec(`
    CREATE TABLE IF NOT EXISTS cash_drawer_settings (
      branch_id       INTEGER PRIMARY KEY REFERENCES branches(id),
      enabled         INTEGER NOT NULL DEFAULT 0,
      tracking_start  TEXT,
      max_amount      REAL NOT NULL DEFAULT 0,      -- 0 = no limit
      max_days        INTEGER NOT NULL DEFAULT 0,   -- 0 = no limit
      bank_account_id INTEGER REFERENCES accounta_cash_accounts(id),
      updated_by      INTEGER REFERENCES users(id),
      updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS cash_deposits (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id        INTEGER NOT NULL REFERENCES branches(id),
      covers_through   TEXT NOT NULL,              -- the cash sales up to this day are in this deposit
      expected_amount  REAL NOT NULL,              -- cash-channel income since the previous deposit, up to covers_through
      declared_amount  REAL NOT NULL,
      declared_by      INTEGER NOT NULL REFERENCES users(id),
      declared_at      TEXT NOT NULL DEFAULT (datetime('now')),
      slip_ref         TEXT NOT NULL DEFAULT '',
      note             TEXT NOT NULL DEFAULT '',
      diff_reason      TEXT NOT NULL DEFAULT '',
      bank_account_id  INTEGER REFERENCES accounta_cash_accounts(id),
      status           TEXT NOT NULL DEFAULT 'declared' CHECK (status IN ('declared','confirmed','rejected','cancelled')),
      confirmed_by     INTEGER REFERENCES users(id),
      confirmed_at     TEXT,
      confirmed_amount REAL,
      deposit_date     TEXT,
      confirm_note     TEXT NOT NULL DEFAULT '',
      reject_reason    TEXT NOT NULL DEFAULT '',
      bank_line_id     INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_cash_deposits_branch ON cash_deposits(branch_id, covers_through DESC);
    CREATE TABLE IF NOT EXISTS cash_movements (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id  INTEGER REFERENCES branches(id),
      move_date  TEXT NOT NULL,
      kind       TEXT NOT NULL,                    -- drawer_deposit (later: petty_cash_topup, transfer, ...)
      from_kind  TEXT NOT NULL,                    -- drawer | account | external
      from_id    INTEGER,
      to_kind    TEXT NOT NULL,
      to_id      INTEGER,
      amount     REAL NOT NULL,
      ref_table  TEXT, ref_id INTEGER,
      note       TEXT NOT NULL DEFAULT '',
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_cash_movements_branch ON cash_movements(branch_id, move_date DESC);
  `);
  // Petty-cash top-up requests (owner 2027-01-02, round 1): money reaches the petty-cash box only through a request that a manager approves, which issues a
  // transfer code (prefix PC); after the bank transfer is booked the top-up enters the box and a cash movement (bank → petty cash) — never income/expense.
  db.exec(`
    CREATE TABLE IF NOT EXISTS petty_topups (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      fund_id          INTEGER NOT NULL REFERENCES petty_cash_funds(id),
      amount           REAL NOT NULL,
      note             TEXT NOT NULL DEFAULT '',
      requested_by     INTEGER NOT NULL REFERENCES users(id),
      requested_at     TEXT NOT NULL DEFAULT (datetime('now')),
      status           TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','approved','rejected','cancelled','booked')),
      decided_by       INTEGER REFERENCES users(id),
      decided_at       TEXT,
      reject_reason    TEXT NOT NULL DEFAULT '',
      ref_id           INTEGER REFERENCES transfer_refs(id),
      bank_account_id  INTEGER REFERENCES accounta_cash_accounts(id),
      transfer_date    TEXT,
      booked_by        INTEGER REFERENCES users(id),
      booked_at        TEXT,
      entry_id         INTEGER,
      bank_line_id     INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_petty_topups_fund ON petty_topups(fund_id, id DESC);
  `);
  // Daily sweep rules per bank account (owner 2027-01-02): the collection account (KBank) keeps a floor of 10,000 as the petty-cash float; every day the
  // balance is brought back to the floor — the excess is swept to the main account, a shortfall beyond the tolerance is refilled from it. role 'loan' = a
  // repayment-only account (SME D Bank), left out of sweeps and warnings.
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_sweep_rules (
      account_id        INTEGER PRIMARY KEY REFERENCES accounta_cash_accounts(id),
      role              TEXT NOT NULL DEFAULT 'collection' CHECK (role IN ('collection','main','loan')),
      floor_amount      REAL NOT NULL DEFAULT 0,
      tolerance         REAL NOT NULL DEFAULT 500,
      target_account_id INTEGER REFERENCES accounta_cash_accounts(id),
      updated_by        INTEGER REFERENCES users(id),
      updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  // Sweep transfers (owner 2027-01-02): each move between two company bank accounts also carries a transfer code (prefix SW) to paste in the bank app's memo;
  // the money-out line is matched by the code and the money-in line on the other statement by amount + date. Cash movement, never income/expense.
  db.exec(`
    CREATE TABLE IF NOT EXISTS sweep_transfers (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      from_account_id INTEGER NOT NULL REFERENCES accounta_cash_accounts(id),
      to_account_id   INTEGER NOT NULL REFERENCES accounta_cash_accounts(id),
      amount          REAL NOT NULL,
      ref_id          INTEGER NOT NULL REFERENCES transfer_refs(id),
      status          TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','done','void')),
      out_line_id     INTEGER,
      in_line_id      INTEGER,
      issued_by       INTEGER REFERENCES users(id),
      issued_at       TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_sweep_transfers_status ON sweep_transfers(status, id DESC);
  `);
  // Petty cash paid through KBiz (owner 2027-01-02): no cash box — every small payment is a transfer from the collection bank account, carrying a PT transfer code.
  // The paid expense is created at once and tied to the code, so the statement line carrying the code is matched automatically.
  db.exec(`
    CREATE TABLE IF NOT EXISTS petty_bank_payments (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id   INTEGER NOT NULL REFERENCES branches(id),
      account_id  INTEGER NOT NULL REFERENCES accounta_cash_accounts(id),
      pay_date    TEXT NOT NULL,
      amount      REAL NOT NULL,
      description TEXT NOT NULL,
      vendor_name TEXT,
      category    TEXT,
      expense_id  INTEGER,
      ref_id      INTEGER NOT NULL REFERENCES transfer_refs(id),
      paid_by     INTEGER NOT NULL REFERENCES users(id),
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      voided_at   TEXT,
      voided_by   INTEGER REFERENCES users(id),
      void_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_petty_bank_payments_branch ON petty_bank_payments(branch_id, id DESC);
  `);
  // Year-end choice for unused leave (owner 2027-01-02): at the new year a person decides what to do with the days left of last year — carry them
  // over (added to this year's quota) or take them as money (paid by the admin) — the manager approves. Rules per leave type are set by the owner.
  db.exec(`
    CREATE TABLE IF NOT EXISTS leave_yearend_rules (
      leave_type    TEXT PRIMARY KEY,
      carry_enabled INTEGER NOT NULL DEFAULT 0,
      max_carry_days REAL NOT NULL DEFAULT 0,      -- 0 = no ceiling
      cash_enabled  INTEGER NOT NULL DEFAULT 0,
      max_cash_days REAL NOT NULL DEFAULT 0,       -- 0 = no ceiling
      deadline      TEXT,                          -- last day (YYYY-MM-DD) to make the choice; NULL = no deadline
      updated_by    INTEGER REFERENCES users(id),
      updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS leave_yearend_choices (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id      INTEGER NOT NULL REFERENCES users(id),
      leave_type   TEXT NOT NULL,
      from_year    INTEGER NOT NULL,               -- the year whose unused days are decided
      carry_days   REAL NOT NULL DEFAULT 0,
      cash_days    REAL NOT NULL DEFAULT 0,
      status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
      requested_at TEXT NOT NULL DEFAULT (datetime('now')),
      decided_by   INTEGER REFERENCES users(id),
      decided_at   TEXT,
      decision_note TEXT NOT NULL DEFAULT '',
      rate_per_day REAL,                           -- snapshot when approved: FT salary/30, PT hourly x 8
      cash_amount  REAL,
      paid_at      TEXT,
      paid_by      INTEGER REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_leave_yearend_live ON leave_yearend_choices(user_id, leave_type, from_year) WHERE status IN ('pending','approved');
  `);
  {
    const ins = db.prepare("INSERT OR IGNORE INTO leave_yearend_rules (leave_type) VALUES (?)");
    ins.run("annual"); ins.run("holiday");
  }
  // Branch closed for everyone on a day (owner 2027-01-02): NAMA closed 1 Jan, HYPO 1-3 Jan 2027 — stored in branch_closed_dates (shared with RESERVA).
  // A closure on a non-workday public holiday counts against each person's traditional-holiday quota, computed live (holiday-closures.ts).
  {
    const ins = db.prepare("INSERT OR IGNORE INTO branch_closed_dates (branch_id, date) SELECT id, ? FROM branches WHERE name = ? COLLATE NOCASE");
    ins.run("2027-01-01", "NAMA PASTA SRIRACHA");
    for (const d of ["2027-01-01", "2027-01-02", "2027-01-03"]) ins.run(d, "HYPOPLARAEMIA");
  }
  // New-year wishes board (owner 2027-01-01): each person may leave one short wish to colleagues and executives per year; everyone reads the board.
  db.exec(`CREATE TABLE IF NOT EXISTS newyear_wishes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    year       INTEGER NOT NULL,
    user_id    INTEGER NOT NULL REFERENCES users(id),
    message    TEXT NOT NULL,
    hidden     INTEGER NOT NULL DEFAULT 0,
    hidden_by  INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (year, user_id)
  )`);
  // An admin checks a wish before it goes on the board (owner 2027-01-01): wishes already on the board when this was added stay published.
  if (!(db.prepare("PRAGMA table_info(newyear_wishes)").all() as Array<{ name: string }>).some((c) => c.name === "approved")) {
    db.exec("ALTER TABLE newyear_wishes ADD COLUMN approved INTEGER NOT NULL DEFAULT 0");
    db.exec("UPDATE newyear_wishes SET approved = 1 WHERE hidden = 0");
  }
  // หัวหน้างาน is set by hand like every other position (owner 2026-12-24): the PERSONA chain-of-command supervisors stop counting automatically,
  // so they are copied ONCE into the explicit list (nobody loses authority at deploy) and can then be removed or changed freely.
  if (tableExists(db, "branch_approval_tiers") && !db.prepare("SELECT 1 FROM pr_authority_settings WHERE key = 'sup_chain_imported'").get()) {
    db.transaction(() => {
      db.exec(`INSERT OR IGNORE INTO pr_approver_positions (branch_id, user_id, position)
        SELECT DISTINCT t.branch_id, t.user_id, 'sup' FROM branch_approval_tiers t JOIN users u ON u.id = t.user_id
        WHERE t.tier_level = 1 AND u.status NOT IN ('disabled','resigned','terminated') AND COALESCE(u.is_test_account, 0) = 0`);
      db.exec("INSERT OR REPLACE INTO pr_authority_settings (key, value) VALUES ('sup_chain_imported', '1')");
    })();
  }
  // The kind of business of a branch, for the starting budget plan (owner 2026-12-10).
  // Month close (owner 2026-12-10): at month end the budget boxes are locked as a snapshot (what was budgeted / used / left per category and the profit box).
  db.exec(`CREATE TABLE IF NOT EXISTS budget_month_close (
    branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
    ym        TEXT NOT NULL,
    closed_by INTEGER REFERENCES users(id),
    closed_at TEXT NOT NULL DEFAULT (datetime('now')),
    snapshot  TEXT NOT NULL,
    PRIMARY KEY (branch_id, ym)
  )`);
  db.exec("CREATE TABLE IF NOT EXISTS budget_plan_profile (branch_id INTEGER PRIMARY KEY REFERENCES branches(id) ON DELETE CASCADE, business_type TEXT NOT NULL)");
  // Departments (owner 2026-12-10): the department list comes from the branch's org chart; หัวหน้าแผนก / หัวหน้างาน can be handed out PER department,
  // and a PR names its department so only that department's heads fill its slots (branch-wide holders in pr_approver_positions still count for every department).
  db.exec(`CREATE TABLE IF NOT EXISTS pr_dept_positions (
    branch_id  INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
    department TEXT NOT NULL,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    position   TEXT NOT NULL CHECK (position IN ('dh','sup')),
    PRIMARY KEY (branch_id, department, user_id, position)
  )`);
  // Executives per branch (owner 2026-12-10: "ผู้อนุมัติแต่ละสาขาไม่เหมือนกัน"): when a branch has rows here, ONLY these executives (plus the top executive and the system owner) act on its PRs.
  db.exec(`CREATE TABLE IF NOT EXISTS pr_branch_execs (
    branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
    user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (branch_id, user_id)
  )`);
  if (!columnExists(db, "purchase_requests", "department")) db.exec("ALTER TABLE purchase_requests ADD COLUMN department TEXT NOT NULL DEFAULT ''");
  {
    const mcols = (db.prepare("PRAGMA table_info(memos)").all() as Array<{ name: string }>).map((c) => c.name);
    const addM = (n: string, ddl: string) => { if (!mcols.includes(n)) db.exec(`ALTER TABLE memos ADD COLUMN ${ddl}`); };
    addM("memo_kind", "memo_kind TEXT NOT NULL DEFAULT 'purchase'");           // 'purchase' | 'funding' (memo_type is the first-round column and stays 'purchase')
    addM("pay_account_id", "pay_account_id INTEGER REFERENCES accounta_cash_accounts(id)");   // purchase: paid from this account
    addM("from_account_id", "from_account_id INTEGER REFERENCES accounta_cash_accounts(id)"); // funding: SCB …
    addM("to_account_id", "to_account_id INTEGER REFERENCES accounta_cash_accounts(id)");     // … → KBANK
    addM("week_start", "week_start TEXT");
    // The memorandum layout (owner 2026-12-18): why it is sent (ticked boxes) + the people copied. From = the author, To = the signers (all people in the system).
    addM("purposes", "purposes TEXT NOT NULL DEFAULT 'approve'");              // comma list of: approve | comment | info | other
    addM("purpose_other", "purpose_other TEXT NOT NULL DEFAULT ''");
    db.exec(`CREATE TABLE IF NOT EXISTS memo_cc (
      memo_id INTEGER NOT NULL REFERENCES memos(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id),
      sort_no INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (memo_id, user_id)
    )`);
    const pcols = (db.prepare("PRAGMA table_info(purchase_requests)").all() as Array<{ name: string }>).map((c) => c.name);
    if (!pcols.includes("pay_account_id")) db.exec("ALTER TABLE purchase_requests ADD COLUMN pay_account_id INTEGER REFERENCES accounta_cash_accounts(id)");
    // delegated_for (owner 2026-12-05): the supervisor a staff member keyed this PR on behalf of (NULL = keyed by their own right).
    if (!pcols.includes("delegated_for")) db.exec("ALTER TABLE purchase_requests ADD COLUMN delegated_for INTEGER REFERENCES users(id)");
  }

  // ── branch_compare_notes (owner 2026-12-07) ────────────────────
  // ANALYTICA branch-vs-branch comparison: the team writes the lesson learned per parameter. One note per
  // (branch pair — stored low/high id —, period, parameter); param_key '_overall' is the note for the whole comparison.
  db.exec(`
    CREATE TABLE IF NOT EXISTS branch_compare_notes (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_lo  INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      branch_hi  INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      period_kind TEXT NOT NULL CHECK (period_kind IN ('month','week')),
      period_key TEXT NOT NULL,           -- YYYY-MM or the Monday of the week
      param_key  TEXT NOT NULL,
      note       TEXT NOT NULL,
      updated_by INTEGER REFERENCES users(id),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (branch_lo, branch_hi, period_kind, period_key, param_key)
    );
  `);

  // ── pr_delegations (owner 2026-12-05) ──────────────────────────
  // When the branch admin (หัวหน้างาน) is away / busy / delegates, another staff member may key purchase
  // requests for the day — but only after a supervisor has acknowledged it (PIN). One acknowledgement is valid for
  // one Bangkok day (valid_date) and one branch. Keying / editing / submitting PRs and viewing the quota only.
  db.exec(`
    CREATE TABLE IF NOT EXISTS pr_delegations (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id          INTEGER NOT NULL REFERENCES branches(id),
      delegate_user_id   INTEGER NOT NULL REFERENCES users(id),
      supervisor_user_id INTEGER REFERENCES users(id),
      status             TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','acknowledged','declined','cancelled')),
      note               TEXT NOT NULL DEFAULT '',
      requested_at       TEXT NOT NULL DEFAULT (datetime('now')),
      decided_at         TEXT,
      valid_date         TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_pr_delegations_delegate ON pr_delegations(delegate_user_id, status, valid_date);
    CREATE INDEX IF NOT EXISTS idx_pr_delegations_branch ON pr_delegations(branch_id, status);
  `);

  // ── Roster (TC-R, 2026-05) ─────────────────────────────────────
  //
  // Three tables that together support "supervisor assigns monthly
  // shifts to each staff" — replaces the legacy Google Sheet flow.
  //
  //   shift_codes        — branch-scoped, flexible. Supervisor names
  //                        a shift ("NPF") and sets start/end + break
  //                        + a colour for the grid. Drives late-
  //                        detection (an assigned shift's start_time
  //                        overrides users.shift_start_time on that
  //                        date) and the staff calendar display.
  //
  //   roster_positions   — branch-scoped duty positions (CHECKER,
  //                        SAUTE, ...). Each has a title + free-text
  //                        description so staff can read their scope
  //                        of work in the calendar.
  //
  //   roster_assignments — the actual (date × position) cells. One
  //                        row per assigned slot. UNIQUE on
  //                        (branch, date, position) so a position
  //                        only has one occupant per day; a single
  //                        staff can occupy multiple positions in
  //                        a day (allowed per owner spec).
  //
  //   roster_publish_log — every "publish" or post-publish edit
  //                        bumps a row here. Drives LINE notifications
  //                        + supplies the "last published at" stamp
  //                        the calendar UI shows staff.
  db.exec(`
    CREATE TABLE IF NOT EXISTS shift_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      code TEXT NOT NULL,
      name TEXT,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      break_start TEXT,
      break_end TEXT,
      color TEXT,
      display_order INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_shift_codes_branch_code
      ON shift_codes(branch_id, code);
  `);
  // 2026-05: shift_codes.kind enum — 'work' (default — current behaviour)
  // or 'day_off' (admin marks an explicit weekly off day in the roster
  // so the shift-reminder Flex fires "วันหยุดของพี่" instead of going
  // silent). On_leave is computed at notify time from leave_requests,
  // not a shift kind, so we don't need a third enum value here.
  const scCols = db.prepare("PRAGMA table_info(shift_codes)")
    .all() as Array<{ name: string }>;
  if (!scCols.some((c) => c.name === "kind")) {
    db.exec("ALTER TABLE shift_codes ADD COLUMN kind TEXT NOT NULL DEFAULT 'work'");
  }
  // Seed each branch with a 'day_off' shift code if it doesn't already
  // have one — admin can rename / recolour, but a default is helpful so
  // the roster UI works out of the box.
  db.exec(`
    INSERT INTO shift_codes
      (branch_id, code, name, start_time, end_time, color, display_order, kind)
    SELECT b.id, 'OFF', 'วันหยุด', '00:00', '00:00', '#94a3b8', 999, 'day_off'
    FROM branches b
    WHERE NOT EXISTS (
      SELECT 1 FROM shift_codes sc
      WHERE sc.branch_id = b.id AND sc.kind = 'day_off'
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS roster_positions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT,
      display_order INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_roster_positions_branch
      ON roster_positions(branch_id, active, display_order);
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS roster_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      assignment_date TEXT NOT NULL,
      position_id INTEGER NOT NULL REFERENCES roster_positions(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      shift_code_id INTEGER NOT NULL REFERENCES shift_codes(id) ON DELETE RESTRICT,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_by INTEGER REFERENCES users(id),
      updated_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_roster_assign_uniq
      ON roster_assignments(branch_id, assignment_date, position_id);
    CREATE INDEX IF NOT EXISTS idx_roster_assign_user_date
      ON roster_assignments(user_id, assignment_date);
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS roster_publish_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      year_month TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('publish','edit')),
      note TEXT,
      published_by INTEGER REFERENCES users(id),
      published_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_roster_publish_branch_month
      ON roster_publish_log(branch_id, year_month, published_at);
  `);

  // Roster announce/lock state per (branch, month) — owner 2026-12-19. A month with no row is a
  // DRAFT (clock-in blocked, edits free). Publishing creates the row (locked). Editing a published month
  // needs a PIN unlock with a reason; `pending_edit` stays 1 until the edit is announced.
  // First creation grandfathers every month that already has assignments as published, so nobody is locked out at deploy.
  const hadMonthState = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='roster_month_state'").get();
  db.exec(`
    CREATE TABLE IF NOT EXISTS roster_month_state (
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      year_month TEXT NOT NULL,
      published_at TEXT NOT NULL,
      published_by INTEGER REFERENCES users(id),
      unlocked_at TEXT,
      unlocked_by INTEGER REFERENCES users(id),
      unlock_reason TEXT,
      pending_edit INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (branch_id, year_month)
    );
  `);
  // A correction of a published roster that the admin may not make alone (owner 2027-01-02): the admin files a request, a super admin approves it
  // (which performs the change and is logged) or rejects it with a note.
  db.exec(`
    CREATE TABLE IF NOT EXISTS roster_fix_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      work_date TEXT NOT NULL,
      position_id INTEGER NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('clear','replace')),
      from_user_id INTEGER,
      new_user_id INTEGER,
      new_shift_code_id INTEGER,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
      requested_by INTEGER NOT NULL REFERENCES users(id),
      requested_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      decided_by INTEGER REFERENCES users(id),
      decided_at TEXT,
      decision_note TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_roster_fix_status ON roster_fix_requests(status, branch_id);
  `);
  if (!hadMonthState) {
    db.exec(`
      INSERT OR IGNORE INTO roster_month_state (branch_id, year_month, published_at)
      SELECT DISTINCT branch_id, substr(assignment_date, 1, 7), CURRENT_TIMESTAMP FROM roster_assignments
    `);
  }

  // Seed default shift codes + positions per branch on first migration.
  // Mirrors the spreadsheet the owner currently uses (NAMA roster) so
  // there's no blank-slate phase. Idempotent — only seeds when the
  // branch has zero rows in the relevant table.
  const branchesForSeed = db.prepare("SELECT id FROM branches").all() as Array<{ id: number }>;
  for (const b of branchesForSeed) {
    const shiftCount = (db.prepare(
      "SELECT COUNT(*) AS n FROM shift_codes WHERE branch_id = ?"
    ).get(b.id) as { n: number }).n;
    if (shiftCount === 0) {
      const ins = db.prepare(`
        INSERT INTO shift_codes (branch_id, code, name, start_time, end_time, break_start, break_end, color, display_order)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      ins.run(b.id, "NPF",   null, "11:00", "21:00", "14:00", "16:00", "#fecdd3", 1);
      ins.run(b.id, "FD-11", null, "11:00", "20:00", "15:00", "16:00", "#fef9c3", 2);
      ins.run(b.id, "FD-12", null, "12:00", "21:00", "16:00", "17:00", "#fed7aa", 3);
      ins.run(b.id, "NPN",   null, "16:00", "21:00", null,    null,    "#bfdbfe", 4);
    }
    const posCount = (db.prepare(
      "SELECT COUNT(*) AS n FROM roster_positions WHERE branch_id = ?"
    ).get(b.id) as { n: number }).n;
    if (posCount === 0) {
      const ins = db.prepare(`
        INSERT INTO roster_positions (branch_id, title, description, display_order)
        VALUES (?, ?, ?, ?)
      `);
      ins.run(b.id, "CHIEF", "ดูแลภาพรวมร้านทั้งหมด เป็นกำลังเสริมในตำแหน่งที่ขาด", 1);
      ins.run(b.id, "SERVICE", "รับออเดอร์ เสิร์ฟอาหาร เสิร์ฟน้ำ ดูแลความสะอาดโต๊ะ", 2);
      ins.run(b.id, "COLD KC.", "ดูแลอาหารที่ต้องทำในครัวเย็นทั้งหมด คอยเช็คสต็อกทุก", 3);
      ins.run(b.id, "PASTA", "ดูแลและผลิตเส้นตามที่ได้รับมอบหมายรวมไปถึงดูแลความ", 4);
      ins.run(b.id, "CHECKER", "ตรวจสอบคุณภาพอาหารก่อนเสิร์ฟ", 5);
      ins.run(b.id, "SAUTE", "ผัด/ทอดเมนูตามออเดอร์", 6);
      ins.run(b.id, "FRYING", "ทอดอาหารตามออเดอร์", 7);
      ins.run(b.id, "WASHING", "ล้างจาน ดูแลความสะอาดส่วนหลัง", 8);
    }
  }

  // forfeit_svc — set when admin approves a resignation_request and
  // decides the resigning staff loses their service-charge accrual
  // for that month (e.g. "ลาออกผิดกติกา"). The monthly SVC engine
  // checks this flag to forfeit the user's whole-month allocation
  // to the company side. Default 0 (preserved → staff still gets SVC).
  const rrcolsForSvc = db.prepare("PRAGMA table_info(resignation_requests)").all() as Array<{ name: string }>;
  if (!rrcolsForSvc.some((c) => c.name === "forfeit_svc")) {
    db.exec("ALTER TABLE resignation_requests ADD COLUMN forfeit_svc INTEGER NOT NULL DEFAULT 0");
  }

  // system_settings — singleton table for global configuration that
  // isn't branch-scoped. Today this holds the NOKHOOK OS LINE OA push
  // credentials + the cross-branch staff group ID, used to route
  // PERSONA notifications (daily reports, edit requests, decisions)
  // to a single shared group where staff from every branch can see
  // them. Bookings stay on the per-branch OA (see notifyStaff).
  //
  // Singleton enforced by CHECK(id = 1). The INSERT OR IGNORE seeds
  // the row on first migration so callers can always SELECT * WHERE
  // id = 1 without a NULL row check.
  db.exec(`
    CREATE TABLE IF NOT EXISTS system_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      global_line_channel_token TEXT,
      global_staff_group_id TEXT,
      updated_at TEXT,
      updated_by INTEGER
    );
  `);
  db.exec(`INSERT OR IGNORE INTO system_settings (id) VALUES (1);`);

  // System-wide default escalation window for the chain-of-command
  // approval flow (added 2026-05). Per-user override sits on
  // users.escalation_hours; super_admin sets the global fallback
  // here via /admin/system-settings.
  const ssCols = db.prepare("PRAGMA table_info(system_settings)")
    .all() as Array<{ name: string }>;
  if (!ssCols.some((c) => c.name === "default_escalation_hours")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN default_escalation_hours INTEGER NOT NULL DEFAULT 24");
  }
  // safety_count_start (owner 2026-12-05) — first day the staff-accident statistics count from
  // (the effective date of the latest insurance policy year). Resets every 1 Jan after that year.
  if (!ssCols.some((c) => c.name === "safety_count_start")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN safety_count_start TEXT");
  }
  // safety_target_days (owner 2026-12-05) — the "เป้าหมาย" box of the safety board (default 365 = one year).
  if (!ssCols.some((c) => c.name === "safety_target_days")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN safety_target_days INTEGER");
  }
  // improper_resignation_consequences (2026-05-27) — owner-authored
  // free-text shown to staff when they file a resignation, and to
  // admin when they tick "forfeit SVC" on approval. Single canonical
  // wording so the company speaks with one voice across both
  // surfaces. NULL on first migration; admin fills via
  // /admin/system-settings. The decide endpoint persists the SVC
  // forfeit flag itself — this column is the EXPLANATION text.
  if (!ssCols.some((c) => c.name === "improper_resignation_consequences")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN improper_resignation_consequences TEXT");
  }
  // resignation_unlock_message (2026-05-27) — text body of the LINE
  // Flex card that fires when admin opens a staff's resignation gate.
  // Placeholders {ADMIN} = name of the admin who flipped the toggle.
  // Falls back to a sensible default when NULL.
  if (!ssCols.some((c) => c.name === "resignation_unlock_message")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN resignation_unlock_message TEXT");
  }
  // Shift-reminder greeting overrides (2026-05-28). Each column stores
  // newline-separated greetings for one shift kind; the {NAME}
  // placeholder is replaced with the recipient's nickname (no space
  // after "พี่"). NULL = use the built-in defaults in
  // pickShiftGreeting(). Owner edits via /admin/persona/notifications.
  if (!ssCols.some((c) => c.name === "shift_greetings_work")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN shift_greetings_work TEXT");
  }
  if (!ssCols.some((c) => c.name === "shift_greetings_day_off")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN shift_greetings_day_off TEXT");
  }
  if (!ssCols.some((c) => c.name === "shift_greetings_on_leave")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN shift_greetings_on_leave TEXT");
  }
  // Maintenance banner (2026-05-28). Two columns so the message is
  // a persistent TEMPLATE the owner authors ONCE — turning the
  // banner on/off is then a single toggle click before/after deploy,
  // not "retype the message every time".
  //   maintenance_message — template text. Stays in DB always.
  //   maintenance_active  — 0/1 toggle. Banner only renders when
  //     BOTH active=1 AND message is non-empty.
  if (!ssCols.some((c) => c.name === "maintenance_message")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN maintenance_message TEXT");
  }
  if (!ssCols.some((c) => c.name === "maintenance_active")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN maintenance_active INTEGER NOT NULL DEFAULT 0");
  }
  // ACCOUNTA bill-OCR (2026-06-16). OFF by default — the owner flips it on
  // in /admin/system-settings only when ANTHROPIC_API_KEY is configured,
  // so a missing key never breaks a deploy. model = which Claude vision
  // model to use (Haiku 4.5 by default — cheapest accurate-enough for
  // printed Thai bills; owner can switch to Sonnet for hard scans).
  if (!ssCols.some((c) => c.name === "accounta_ocr_enabled")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN accounta_ocr_enabled INTEGER NOT NULL DEFAULT 0");
  }
  if (!ssCols.some((c) => c.name === "accounta_ocr_model")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN accounta_ocr_model TEXT");
  }
  // Owner-editable OCR reading rules (owner 2026-07-11) — free text appended to
  // the bill-scan prompt so the owner can teach it how to read their bills.
  if (!ssCols.some((c) => c.name === "accounta_ocr_instructions")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN accounta_ocr_instructions TEXT");
  }
  // Smart น้องฮูก — admin-only AI Q&A over ACCOUNTA + PERSONA (owner
  // 2026-06-18). OFF by default; reuses ANTHROPIC_API_KEY. model = which
  // Claude model answers (Opus 4.8 default — best at orchestrating the safe
  // data tools). Numbers always come from the DB via those tools, never the
  // model. See lib/owl-ai.ts + lib/owl-data.ts.
  if (!ssCols.some((c) => c.name === "owl_ai_enabled")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN owl_ai_enabled INTEGER NOT NULL DEFAULT 0");
  }
  // owl_help_enabled (owner 2026-06-20): the corner owl answers "วิธีใช้งาน"
  // questions via Claude for ALL users (grounded in the FAQ). Separate toggle
  // from owl_ai_enabled (which is the admin finance/HR data Q&A).
  if (!ssCols.some((c) => c.name === "owl_help_enabled")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN owl_help_enabled INTEGER NOT NULL DEFAULT 0");
  }
  if (!ssCols.some((c) => c.name === "owl_ai_model")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN owl_ai_model TEXT");
  }
  // Cron heartbeat (2026-05-25) — stamped by every successful POST
  // /api/cron call. Lets admin diagnose "is the external cron job
  // actually pinging us?" without SSH'ing into the VPS. NULL = never
  // called since the migration ran.
  if (!ssCols.some((c) => c.name === "last_cron_run_at")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN last_cron_run_at TEXT");
  }
  // INSIGNA review funnel config (owner 2026-09-23). Global switches for
  // the customer feedback → Google review flow (per-branch Google URL
  // lives on branches.google_review_url). reviews_enabled gates the
  // public /f/[slug] page. review_reward_text is what the customer earns
  // for COMPLETING the survey (not for a positive/Google review) — shown
  // on the thank-you screen. review_high_threshold is the star cutoff
  // (>= this = "high" tier → positive Google-review wording; below =
  // "low" tier → apology + still shows the link but soft). NULL reward
  // text = reward step hidden.
  if (!ssCols.some((c) => c.name === "insigna_reviews_enabled")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN insigna_reviews_enabled INTEGER NOT NULL DEFAULT 0");
  }
  // INSIGNA member messages (owner 2026-10-03): the birthday greeting and the
  // "we miss you" text pushed to consenting members. NULL = built-in default.
  if (!ssCols.some((c) => c.name === "insigna_member_birthday_text")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN insigna_member_birthday_text TEXT");
  }
  if (!ssCols.some((c) => c.name === "insigna_member_winback_text")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN insigna_member_winback_text TEXT");
  }
  if (!ssCols.some((c) => c.name === "insigna_review_reward_text")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN insigna_review_reward_text TEXT");
  }
  if (!ssCols.some((c) => c.name === "insigna_review_high_threshold")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN insigna_review_high_threshold INTEGER NOT NULL DEFAULT 4");
  }
  // RECRUITA form template (2026-06-01) — JSON describing the
  // standard application form. Lets admin toggle/rename/reorder the
  // built-in fields without code changes. NULL = use the hardcoded
  // default from lib/recruita-form-template.ts. See that file for
  // the schema and the default value.
  if (!ssCols.some((c) => c.name === "recruita_form_template_json")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN recruita_form_template_json TEXT");
  }
  // Privacy policy URL (2026-06-01) — single global URL the admin
  // pastes once (typically a Canva published-link or PDF on the
  // company site). Every PDPA consent banner (recruita apply, booking
  // form, walk-in, etc.) reads from here and renders a "ดูนโยบาย"
  // button when set. NULL/empty = no button rendered (legacy
  // behaviour). Plaintext URL — not a secret.
  if (!ssCols.some((c) => c.name === "privacy_policy_url")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN privacy_policy_url TEXT");
  }
  // RECRUITA inline PDPA notice (2026-06-01) — the consent text shown
  // INSIDE the apply form (not a link out). Admin authors it in
  // /admin/system-settings. NULL/empty = render the built-in
  // DEFAULT_RECRUITA_PDPA_TEXT from lib/recruita.ts. Plaintext, with
  // newlines preserved on render.
  if (!ssCols.some((c) => c.name === "recruita_pdpa_text")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN recruita_pdpa_text TEXT");
  }
  // RECRUITA interview venue map/navigation link (2026-06-11) — the
  // "นำทางมาสถานที่นัดสัมภาษณ์" button on the interview-invite LINE card
  // opens this. Owner pastes a Google Maps / share URL once in
  // /admin/system-settings. NULL/empty = the button is omitted.
  if (!ssCols.some((c) => c.name === "recruita_interview_map_url")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN recruita_interview_map_url TEXT");
  }
  // RECRUITA health-check instructions (2026-06-14) — admin-editable body
  // shown on the "ตรวจสุขภาพ" LINE card sent to applicants who passed the
  // interview. NULL/empty = the card uses the built-in default text.
  if (!ssCols.some((c) => c.name === "recruita_health_check_message")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN recruita_health_check_message TEXT");
  }
  // NOKHOOK OS PORTAL OA "add friend" deep link (2026-06-15) — shown as a
  // button on the welcome card sent to a freshly-hired employee so they add
  // the staff OA and start receiving PERSONA notifications. NULL = button
  // omitted.
  if (!ssCols.some((c) => c.name === "portal_oa_link")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN portal_oa_link TEXT");
  }
  // RECRUITA PDPA policy image (2026-06-02) — admin uploads an image
  // (PNG/JPG/WebP) of the privacy notice instead of typing dense text.
  // The apply form renders a "เปิดดูนโยบาย" button linking to the
  // public serve route. We store the absolute file path (under
  // data/recruita/_pdpa/, outside www-root) + its mime. NULL = no
  // image → apply form falls back to DEFAULT_RECRUITA_PDPA_TEXT.
  if (!ssCols.some((c) => c.name === "recruita_pdpa_image_path")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN recruita_pdpa_image_path TEXT");
  }
  if (!ssCols.some((c) => c.name === "recruita_pdpa_image_mime")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN recruita_pdpa_image_mime TEXT");
  }
  // Executive group LINE id (2026-06-01) — RECRUITA-specific. When
  // set, new application submissions push a Flex card into this
  // chat so owners see incoming candidates without polling the
  // admin UI. Distinct from global_staff_group_id, which is for
  // PERSONA/ASCENDA cross-branch staff notifications.
  if (!ssCols.some((c) => c.name === "recruita_exec_group_id")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN recruita_exec_group_id TEXT");
  }
  // Dedupe key for the once-a-day meal-coupon summary pushed to the exec group
  // at the cutoff (owner 2026-07-12). Stores the last YYYY-MM-DD it was sent.
  if (!ssCols.some((c) => c.name === "meal_coupon_summary_sent_date")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN meal_coupon_summary_sent_date TEXT");
  }
  // MEALPASS 2.0 cron dedupe (owner 2026-08-09): last work-day accrued (YYYY-MM-DD)
  // and last month expired (YYYY-MM), so repeated cron pings don't re-scan.
  if (!ssCols.some((c) => c.name === "mealpass_accrued_date")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN mealpass_accrued_date TEXT");
  }
  if (!ssCols.some((c) => c.name === "mealpass_expired_ym")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN mealpass_expired_ym TEXT");
  }
  // HR group name label (owner 2026-06-06) — shown next to every
  // notification setting so admin can see "this goes to XXXX group"
  // without having to remember which group ID maps to which chat.
  if (!ssCols.some((c) => c.name === "recruita_exec_group_name")) {
    db.exec("ALTER TABLE system_settings ADD COLUMN recruita_exec_group_name TEXT");
  }
  // SSO contribution settings (2026-05-26). Thailand defaults are
  // (SSO rate + cap live in payroll_settings table — adjust those via
  //  /admin/persona/payroll/settings, not here. We tried adding a
  //  duplicate copy on system_settings but it just causes drift between
  //  the two sources of truth. Single source = payroll_settings.)

  // ── Branch-level approval tiers (2026-05-26) ──────────────────────
  //
  // Replaces the per-user reports_to_user_id chain with a 2-tier
  // structure configured per branch:
  //   tier 1 = supervisors (any 1 approves → bumps to tier 2)
  //   tier 2 = executives  (any 1 approves → request approved)
  // Owner direction was: chain should be branch-level, not per-user.
  // The old reports_to_user_id column is kept in users for backward
  // compatibility but no UI writes to it anymore.
  db.exec(`
    CREATE TABLE IF NOT EXISTS branch_approval_tiers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      tier_level INTEGER NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (branch_id, tier_level, user_id)
    );
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_bat_branch_tier
      ON branch_approval_tiers (branch_id, tier_level);
  `);

  // ── Organization chart (2026-08-24) ───────────────────────────────
  // Nodes are PLACEMENTS on a branch's chart: (branch_id, user_id, department).
  // The same employee may be placed more than once, and reporting is stored in
  // org_chart_edges (node→parent_node), so a placement can sit under several
  // managers. This is the v2 shape; v1 databases (with reports_to_user_id +
  // UNIQUE(branch_id,user_id)) are migrated to it in the block below.
  db.exec(`
    CREATE TABLE IF NOT EXISTS org_chart_nodes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      department TEXT,
      sort_order INTEGER NOT NULL DEFAULT 100,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_org_chart_branch ON org_chart_nodes (branch_id);
  `);

  // Org-chart v2 (2026-08-24): nodes are PLACEMENTS, not people — the same
  // employee can be placed more than once (e.g. branch manager AND head of a
  // sub-team), and each placement can sit under MORE THAN ONE parent (matrix /
  // dual reporting). Reporting edges connect node→node (placement ids).
  //
  // The v1 org_chart_nodes had UNIQUE(branch_id,user_id) + a single
  // reports_to_user_id column. Rebuild it once (drop the uniqueness so
  // duplicates are allowed) and convert the old single-manager pointers into
  // node→node edges. Detected by the presence of the reports_to_user_id column.
  const orgNodeCols = db.prepare("PRAGMA table_info(org_chart_nodes)").all() as Array<{ name: string }>;
  const orgIsV1 = orgNodeCols.some((c) => c.name === "reports_to_user_id");
  if (orgIsV1) {
    // Rebuild org_chart_nodes to the v2 shape (drop reports_to_user_id + the
    // (branch_id,user_id) uniqueness so a person can be placed multiple times).
    // Ids are preserved. Done BEFORE org_chart_edges exists, so renaming the
    // table can't rewrite a dependent FK onto the temp copy. The legacy
    // single-manager pointers are stashed on the _v1 copy for the backfill below.
    db.exec("ALTER TABLE org_chart_nodes RENAME TO org_chart_nodes_v1");
    db.exec(`
      CREATE TABLE org_chart_nodes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        department TEXT,
        sort_order INTEGER NOT NULL DEFAULT 100,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);
    db.exec(`
      INSERT INTO org_chart_nodes (id, branch_id, user_id, department, sort_order, created_at)
        SELECT id, branch_id, user_id, department, sort_order, created_at FROM org_chart_nodes_v1
    `);
    db.exec("CREATE INDEX IF NOT EXISTS idx_org_chart_branch ON org_chart_nodes (branch_id)");
  }
  // Edges reference the final org_chart_nodes.
  db.exec(`
    CREATE TABLE IF NOT EXISTS org_chart_edges (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      node_id INTEGER NOT NULL REFERENCES org_chart_nodes(id) ON DELETE CASCADE,
      parent_node_id INTEGER NOT NULL REFERENCES org_chart_nodes(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (node_id, parent_node_id)
    );
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_org_edges_branch ON org_chart_edges (branch_id);
    CREATE INDEX IF NOT EXISTS idx_org_edges_parent ON org_chart_edges (parent_node_id);
  `);
  // One employee can report to MORE THAN ONE supervisor (owner 2026-10-04). The list
  // lives here; users.supervisor_user_id stays as the first/primary one so older readers
  // keep working. Backfilled once from the single column (INSERT OR IGNORE → idempotent).
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_supervisors (
      user_id            INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      supervisor_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      sort_order         INTEGER NOT NULL DEFAULT 0,
      created_at         TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, supervisor_user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_user_supervisors_sup ON user_supervisors (supervisor_user_id);
  `);
  if (orgIsV1) {
    // Convert legacy reports_to_user_id → node→node edges. Node ids were
    // preserved above, and v1 had one node per user per branch, so each
    // manager pointer resolves to exactly one node. Then drop the _v1 copy.
    db.exec(`
      INSERT OR IGNORE INTO org_chart_edges (branch_id, node_id, parent_node_id)
        SELECT o.branch_id, o.id, m.id
          FROM org_chart_nodes_v1 o
          JOIN org_chart_nodes_v1 m ON m.branch_id = o.branch_id AND m.user_id = o.reports_to_user_id
         WHERE o.reports_to_user_id IS NOT NULL AND o.reports_to_user_id <> o.user_id
    `);
    db.exec("DROP TABLE org_chart_nodes_v1");
  }

  // current_tier tracks where a pending leave/resignation request is
  // in the approval pipeline. NULL on rows submitted before the
  // migration — those still use the legacy current_approver_user_id
  // path. New rows submitted after the migration must have current_tier
  // set (the submission API enforces it).
  const lrColsT = db.prepare("PRAGMA table_info(leave_requests)").all() as Array<{ name: string }>;
  if (!lrColsT.some((c) => c.name === "current_tier")) {
    db.exec("ALTER TABLE leave_requests ADD COLUMN current_tier INTEGER");
  }
  const rrColsT = db.prepare("PRAGMA table_info(resignation_requests)").all() as Array<{ name: string }>;
  if (!rrColsT.some((c) => c.name === "current_tier")) {
    db.exec("ALTER TABLE resignation_requests ADD COLUMN current_tier INTEGER");
  }
  // branch_id on resignation_requests (added 2026-05-27 hotfix). The
  // tier-escalation cron sweep joins by branch_id; without this
  // column on resignation_requests the sweep threw SqliteError every
  // tick. Backfill from each requester's primary user_branches row
  // for any existing rows so the cron query stops short-circuiting.
  if (!rrColsT.some((c) => c.name === "branch_id")) {
    db.exec("ALTER TABLE resignation_requests ADD COLUMN branch_id INTEGER REFERENCES branches(id)");
    db.exec(`
      UPDATE resignation_requests
      SET branch_id = (
        SELECT ub.branch_id FROM user_branches ub
        WHERE ub.user_id = resignation_requests.user_id
        ORDER BY ub.branch_id ASC
        LIMIT 1
      )
      WHERE branch_id IS NULL
    `);
  }

  // Phase 1C v9: replaces_id for resignation_requests
  const rrcols = db.prepare("PRAGMA table_info(resignation_requests)").all() as Array<{ name: string }>;
  if (!rrcols.some((c) => c.name === "replaces_id")) {
    db.exec("ALTER TABLE resignation_requests ADD COLUMN replaces_id INTEGER");
  }

  // Chain-of-command tracking for resignation requests — same shape
  // as leave_requests so the assign-on-create + cron escalation
  // helpers work for both via a small switch on table name.
  if (!rrcols.some((c) => c.name === "current_approver_user_id")) {
    db.exec("ALTER TABLE resignation_requests ADD COLUMN current_approver_user_id INTEGER REFERENCES users(id)");
  }
  if (!rrcols.some((c) => c.name === "escalated_to_level")) {
    db.exec("ALTER TABLE resignation_requests ADD COLUMN escalated_to_level INTEGER NOT NULL DEFAULT 0");
  }
  if (!rrcols.some((c) => c.name === "last_escalated_at")) {
    db.exec("ALTER TABLE resignation_requests ADD COLUMN last_escalated_at TEXT");
  }
  if (!rrcols.some((c) => c.name === "approval_history")) {
    db.exec("ALTER TABLE resignation_requests ADD COLUMN approval_history TEXT");
  }
  db.exec("CREATE INDEX IF NOT EXISTS idx_resignation_approver_pending ON resignation_requests(current_approver_user_id, status)");

  // Phase 1C v10: ref_no — เลขอ้างอิง [Prefix]YYYYMM + 2-digit seq ต่อเดือน
  // Leave = "L", Resignation = "R"
  if (!lnames.has("ref_no")) db.exec("ALTER TABLE leave_requests ADD COLUMN ref_no TEXT");
  if (!rrcols.some((c) => c.name === "ref_no")) {
    db.exec("ALTER TABLE resignation_requests ADD COLUMN ref_no TEXT");
  }
  // Backfill — รองรับทั้ง NULL (fresh upgrade) และ legacy format (YYYYMMDD##)
  function backfillRefNo(
    table: "leave_requests" | "resignation_requests",
    prefix: "L" | "R",
    indexName: string
  ): void {
    // detect: any row missing ref_no OR not matching prefix → re-seq ทั้งหมด
    const needs = (db.prepare(
      `SELECT COUNT(*) AS n FROM ${table}
       WHERE ref_no IS NULL OR substr(ref_no, 1, 1) != ?`
    ).get(prefix) as { n: number }).n;
    if (needs === 0) return;

    // drop unique index ก่อน (เพราะจะ rewrite ค่าทั้งหมด อาจชนกันชั่วคราว)
    db.exec(`DROP INDEX IF EXISTS ${indexName}`);
    db.prepare(`UPDATE ${table} SET ref_no = NULL`).run();

    const rows = db.prepare(
      `SELECT id, created_at FROM ${table} ORDER BY created_at, id`
    ).all() as Array<{ id: number; created_at: string }>;
    const monthlySeq: Record<string, number> = {};
    const upd = db.prepare(`UPDATE ${table} SET ref_no = ? WHERE id = ?`);
    for (const r of rows) {
      const ts = new Date(r.created_at).getTime();
      // Bangkok YYYYMM
      const bkkMonth = new Date(ts + 7 * 60 * 60 * 1000).toISOString().slice(0, 7).replace("-", "");
      monthlySeq[bkkMonth] = (monthlySeq[bkkMonth] || 0) + 1;
      const seq = String(monthlySeq[bkkMonth]).padStart(2, "0");
      upd.run(`${prefix}${bkkMonth}${seq}`, r.id);
    }
  }
  backfillRefNo("leave_requests", "L", "idx_leave_ref_no");
  backfillRefNo("resignation_requests", "R", "idx_resignation_ref_no");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_leave_ref_no ON leave_requests(ref_no)");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_resignation_ref_no ON resignation_requests(ref_no)");

  // Phase 1C v7: same migration for resignation_requests
  const rrSql = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='resignation_requests'"
  ).get() as { sql: string } | undefined;
  if (rrSql && !rrSql.sql.includes("'revision_requested'")) {
    db.exec(`
      BEGIN;
      CREATE TABLE resignation_requests_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        proposed_last_day TEXT NOT NULL,
        computed_min_last_day TEXT NOT NULL,
        reason TEXT NOT NULL,
        evidence_filename TEXT,
        is_special_request INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN
          ('pending','approved','rejected','cancelled','revision_requested')),
        decided_by INTEGER REFERENCES users(id),
        decided_at TEXT,
        decision_note TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      INSERT INTO resignation_requests_new SELECT * FROM resignation_requests;
      DROP TABLE resignation_requests;
      ALTER TABLE resignation_requests_new RENAME TO resignation_requests;
      CREATE INDEX IF NOT EXISTS idx_resignation_user ON resignation_requests(user_id);
      CREATE INDEX IF NOT EXISTS idx_resignation_status ON resignation_requests(status, created_at);
      COMMIT;
    `);
  }

  // ── Phase 1D — Payroll fields on users ─────────────────────────────
  // PT = paid by hour (hourly_rate), FT = paid monthly (monthly_salary).
  // pay_cycle = 'weekly' (จันทร์) | 'monthly' (สิ้นเดือน). Default null = ยังไม่ตั้ง.
  const ucols3 = db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>;
  const unames3 = new Set(ucols3.map((c) => c.name));
  // is_test_account (2026-05-27) — flag to hide the row from every
  // operational list (employees table, payroll run, roster picker,
  // approval-chain config, daily attendance summary, etc.). Owner
  // direction: test accounts must NEVER mix with real staff in any
  // production view. They stay visible on test-notification +
  // super-admin config screens for system testing.
  //
  // Backfill heuristic: any account whose username is exactly "admin",
  // starts with "test", or whose display_name contains the Thai word
  // "ทดสอบ" is auto-flagged on first migration run. Admin can flip
  // the bit later via the employee edit modal checkbox.
  if (!unames3.has("is_test_account")) {
    db.exec("ALTER TABLE users ADD COLUMN is_test_account INTEGER NOT NULL DEFAULT 0");
    db.exec(`
      UPDATE users
      SET is_test_account = 1
      WHERE LOWER(username) = 'admin'
         OR LOWER(username) LIKE 'test%'
         OR display_name LIKE '%ทดสอบ%'
    `);
  }
  if (!unames3.has("employee_code")) db.exec("ALTER TABLE users ADD COLUMN employee_code TEXT");
  if (!unames3.has("national_id"))   db.exec("ALTER TABLE users ADD COLUMN national_id TEXT");
  if (!unames3.has("bank_name"))     db.exec("ALTER TABLE users ADD COLUMN bank_name TEXT");
  if (!unames3.has("bank_account"))  db.exec("ALTER TABLE users ADD COLUMN bank_account TEXT");
  if (!unames3.has("tax_id"))        db.exec("ALTER TABLE users ADD COLUMN tax_id TEXT");
  if (!unames3.has("sso_id"))        db.exec("ALTER TABLE users ADD COLUMN sso_id TEXT");
  if (!unames3.has("hourly_rate"))    db.exec("ALTER TABLE users ADD COLUMN hourly_rate REAL");
  if (!unames3.has("monthly_salary")) db.exec("ALTER TABLE users ADD COLUMN monthly_salary REAL");
  if (!unames3.has("pay_cycle"))      db.exec("ALTER TABLE users ADD COLUMN pay_cycle TEXT");
  // What-is-new popup (owner 2026-12-11): only the id of the newest release note this person has acknowledged — overwritten each time, no history kept.
  if (!unames3.has("release_ack"))    db.exec("ALTER TABLE users ADD COLUMN release_ack TEXT");
  // PT→FT transition (owner 2026-07-12): the date a staff was converted to
  // full-time. During the CALENDAR MONTH of this date they're paid weekly at a
  // fix-rate (monthly_salary ÷ #Mondays) with WHT 3%; from the next month they
  // become a normal monthly FT. NULL = not in / past transition.
  if (!unames3.has("ft_started_at")) db.exec("ALTER TABLE users ADD COLUMN ft_started_at TEXT");
  // ft_salary_paid_through (owner 2026-08-18) — YYYY-MM-DD. For a PT→FT transition
  // employee whose transition-month salary was already settled by the RETIRED weekly
  // (÷weeks) method, a later weekly round must NOT re-pay the base for transition-
  // month days on/before this date (OT + double-pay premium still pay). Also, a
  // weekly round never pays for days past the transition month — those defer to that
  // month's monthly round (see computeLineForEmployee). NULL = normal salary/30×days.
  if (!unames3.has("ft_salary_paid_through")) db.exec("ALTER TABLE users ADD COLUMN ft_salary_paid_through TEXT");
  // FT→PT switch (owner 2026-08-31): the date a full-timer converts to part-time
  // (clean month boundary). The record stays employment_type='ft' + pay_cycle so
  // they keep running in the monthly cycle, but the pay engine treats them as PT
  // (hourly, from the roster when no-clock) for periods in/after this date's
  // month, and as FT (salary) before it — period-relative, so backfilled months
  // still compute correctly. NULL = not converting. hourly_rate holds the PT rate.
  if (!unames3.has("pt_started_at")) db.exec("ALTER TABLE users ADD COLUMN pt_started_at TEXT");
  // Doctor Fee switch (owner 2026-08): the date a doctor stops earning ค่าเวร
  // (shift/daily/hourly) and instead earns a Doctor Fee — a % of the clinic's
  // HSC service revenue on rostered days (see lib/df-db.ts), posted into payroll
  // as a labeled addition. From this date's period onward the pay engine gives
  // the doctor ZERO base/OT/SVC (the DF is their pay); before it, unchanged.
  // NULL = not on DF. Period-relative, like pt_started_at.
  if (!unames3.has("df_started_at")) db.exec("ALTER TABLE users ADD COLUMN df_started_at TEXT");
  // Per-doctor WHT rate for the weekly DF payout (owner 2026-09-11). When the
  // clinic pays a doctor via the weekly DF round (not payroll), the transfer is a
  // professional fee: this rate (e.g. 0.03 = ภ.ง.ด.53 3%) is withheld and booked
  // as a ภาษีหัก ณ ที่จ่าย payable. 0 = ไม่หัก. Only the weekly-round program reads
  // it; the legacy payroll DF path is unaffected.
  if (!unames3.has("df_wht_rate")) db.exec("ALTER TABLE users ADD COLUMN df_wht_rate REAL NOT NULL DEFAULT 0");
  // Guarantee (การันตี) DF program (owner 2026-09-13). A doctor may agree an
  // hourly guarantee instead of pure DF: they are paid MAX(guarantee, DF) for the
  // week, where guarantee = df_guarantee_rate (baht/hour) × their rostered hours.
  // The clinic fronts any shortfall (DF < guarantee); a later week where DF beats
  // the guarantee first repays that carried-forward shortfall before the doctor
  // pockets anything above guarantee — so the deficit rolls forward indefinitely
  // (never resets). A guarantee doctor earns the guarantee-adjusted amount INSTEAD
  // of plain DF. df_guarantee_enabled = on/off; df_guarantee_rate = baht per hour;
  // df_guarantee_wht = whether the weekly transfer withholds WHT on the guarantee
  // payout (1 = หัก like DF, 0 = ไม่หัก) — owner decides per doctor.
  if (!unames3.has("df_guarantee_enabled")) db.exec("ALTER TABLE users ADD COLUMN df_guarantee_enabled INTEGER NOT NULL DEFAULT 0");
  if (!unames3.has("df_guarantee_rate")) db.exec("ALTER TABLE users ADD COLUMN df_guarantee_rate REAL NOT NULL DEFAULT 0");
  if (!unames3.has("df_guarantee_wht")) db.exec("ALTER TABLE users ADD COLUMN df_guarantee_wht INTEGER NOT NULL DEFAULT 1");
  // Month-aware flip (replaces the old blanket flip above): move FT-weekly →
  // monthly once their transition month has passed. FT converted THIS month stay
  // weekly; legacy FT-weekly with no ft_started_at flip immediately (old rule).
  // Runs every boot — idempotent, self-correcting when the month rolls over.
  {
    const bkkMonthNow = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 7);
    db.prepare(
      `UPDATE users SET pay_cycle = 'monthly'
         WHERE employment_type = 'ft' AND pay_cycle = 'weekly'
           AND (ft_started_at IS NULL OR substr(ft_started_at, 1, 7) < ?)`
    ).run(bkkMonthNow);
  }
  // Phase 1D v2 — salary_tax_mode
  // 'sso' = ในระบบ (หักประกันสังคม 5% เพดาน sso_cap)
  // 'wht' = นอกระบบ (หักภาษี ณ ที่จ่าย 3% ไม่หักประกันสังคม)
  if (!unames3.has("salary_tax_mode")) {
    db.exec("ALTER TABLE users ADD COLUMN salary_tax_mode TEXT NOT NULL DEFAULT 'sso'");
  }
  // sso_start_month (owner 2026-09-03) — the YYYY-MM a person entered ประกันสังคม.
  // Service charge accrued in months BEFORE this is still หัก ณ ที่จ่าย 3% even if
  // the person is now 'sso' (e.g. ฐิติรัตน์ entered SSO in ส.ค. but the 20 ส.ค.
  // payout is ก.ค.'s SVC → WHT). NULL = no boundary (current mode applies to all).
  if (!unames3.has("sso_start_month")) {
    db.exec("ALTER TABLE users ADD COLUMN sso_start_month TEXT");
  }
  // 2026-05-30 — PDPA: gate payroll/salary visibility per-admin.
  //   0 = admin cannot see payroll pages or salary columns
  //   1 = super_admin has granted this admin payroll access
  // Default 0 closes the visibility leak immediately on deploy
  // (admins used to see every employee's monthly_salary in the
  // employee list). super_admin always sees payroll regardless of
  // this flag — gate enforced in `userCanViewPayroll()`.
  if (!unames3.has("can_view_payroll")) {
    db.exec("ALTER TABLE users ADD COLUMN can_view_payroll INTEGER NOT NULL DEFAULT 0");
  }

  // Conditions HR typed by hand for an employee (owner 2026-11-10): the terms sent at offer time
  // live on the RECRUITA application, but people taken on another way have nothing there, and HR
  // sometimes needs to add to or correct them. Separate from the RECRUITA text, which is never edited.
  if (!unames3.has("manual_offer_conditions")) db.exec("ALTER TABLE users ADD COLUMN manual_offer_conditions TEXT");
  if (!unames3.has("manual_offer_by")) db.exec("ALTER TABLE users ADD COLUMN manual_offer_by INTEGER");
  if (!unames3.has("manual_offer_at")) db.exec("ALTER TABLE users ADD COLUMN manual_offer_at TEXT");

  // payroll_settings — singleton (id always = 1)
  // OT modes:
  //  'flat'  = ใช้เรทพิเศษของร้าน (default 25 บาท / 15 นาที = 100/ชม.)
  //  'legal' = ใช้กฎหมายแรงงานไทย (1.5x ของค่าจ้างต่อชั่วโมงในวันทำงานปกติ)
  db.exec(`
    CREATE TABLE IF NOT EXISTS payroll_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      ot_mode TEXT NOT NULL DEFAULT 'flat' CHECK (ot_mode IN ('flat','legal')),
      ot_flat_per_15min REAL NOT NULL DEFAULT 25,
      break_threshold_minutes INTEGER NOT NULL DEFAULT 300,
      break_deduction_minutes INTEGER NOT NULL DEFAULT 30,
      long_shift_threshold_minutes INTEGER NOT NULL DEFAULT 480,
      long_shift_break_minutes INTEGER NOT NULL DEFAULT 60,
      sso_rate REAL NOT NULL DEFAULT 0.05,
      sso_cap REAL NOT NULL DEFAULT 875,
      pt_default_hourly_rate REAL NOT NULL DEFAULT 50,
      wht_rate REAL NOT NULL DEFAULT 0.03,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_by INTEGER REFERENCES users(id)
    );
    INSERT OR IGNORE INTO payroll_settings (id) VALUES (1);
  `);
  // Phase 1D v2 — bump existing rows + add new columns if upgrading
  const psCols = db.prepare("PRAGMA table_info(payroll_settings)").all() as Array<{ name: string }>;
  if (!psCols.some((c) => c.name === "wht_rate")) {
    db.exec("ALTER TABLE payroll_settings ADD COLUMN wht_rate REAL NOT NULL DEFAULT 0.03");
  }
  // Phase 1D v6 — superadmin PIN (bcrypt-hashed) for unlocking paid periods
  if (!psCols.some((c) => c.name === "superadmin_pin_hash")) {
    db.exec("ALTER TABLE payroll_settings ADD COLUMN superadmin_pin_hash TEXT");
  }
  // Bump SSO cap from old default 750 → 875 (Thai SSO ceiling adjustment)
  db.exec("UPDATE payroll_settings SET sso_cap = 875 WHERE sso_cap = 750");

  // Audit log of payroll-period events that require a PIN:
  //   - 'unlock'     paid → finalized (superadmin PIN)
  //   - 'force_open' create a period whose pay_date is still in the future
  //                  (the user's own PIN)
  db.exec(`
    CREATE TABLE IF NOT EXISTS payroll_period_unlocks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      period_id INTEGER NOT NULL REFERENCES payroll_periods(id) ON DELETE CASCADE,
      unlocked_by INTEGER REFERENCES users(id),
      reason TEXT NOT NULL,
      unlocked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_payroll_period_unlocks_period
      ON payroll_period_unlocks(period_id);
  `);
  // Add action column for distinguishing event types (default 'unlock' for old rows)
  const puCols = db.prepare("PRAGMA table_info(payroll_period_unlocks)").all() as Array<{ name: string }>;
  if (!puCols.some((c) => c.name === "action")) {
    db.exec("ALTER TABLE payroll_period_unlocks ADD COLUMN action TEXT NOT NULL DEFAULT 'unlock'");
  }

  // ── Phase C v8 — messaging_channels (multi-channel LINE OA) ─────────
  // Platform channels (scope='platform') = OA ที่ใช้ทุก module ของ NOKHOOK OS
  //   ตัวอย่าง: code='ikigai-os' ใช้กับ PERSONA (clock-in card) + ASCENDA
  // Per-branch channels (scope='reserva') = OA ของแต่ละร้าน — เก็บไว้สำหรับ
  //   อนาคต ตอนนี้ RESERVA ยังอ่านจาก branches.line_channel_token เป็นหลัก
  db.exec(`
    CREATE TABLE IF NOT EXISTS messaging_channels (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scope TEXT NOT NULL CHECK (scope IN ('platform','reserva')),
      code TEXT UNIQUE NOT NULL,                  -- slug used in webhook URL
      label TEXT NOT NULL,                        -- 'NOKHOOK OS', 'NAMA PASTA SRIRACHA'
      branch_id INTEGER REFERENCES branches(id),  -- NULL when scope='platform'
      channel_secret TEXT,
      channel_token TEXT,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_by INTEGER REFERENCES users(id)
    );
    INSERT OR IGNORE INTO messaging_channels (scope, code, label)
      VALUES ('platform', 'ikigai-os', 'NOKHOOK OS');
  `);
  // Phase C v9 — LIFF ID per channel (RESERVA needs it on the booking page
  // to auto-capture the customer's LINE userId when they tap the Rich Menu).
  // Lives on messaging_channels even though the LIFF app is created under a
  // separate LINE Login channel — the Bot link feature pairs them.
  const mcCols = db.prepare("PRAGMA table_info(messaging_channels)").all() as Array<{ name: string }>;
  if (!mcCols.some((c) => c.name === "liff_id")) {
    db.exec("ALTER TABLE messaging_channels ADD COLUMN liff_id TEXT");
  }
  // 2026-06-01 — RECRUITA needs a second LIFF id because the apply
  // page (LIFF #1) and the status page (LIFF #2) live at different
  // endpoint URLs but should both authenticate the same candidate.
  // Both LIFF apps live under the same LINE Login channel → same
  // userId — but each LIFF id is tied to its endpoint by LINE. Older
  // channels (platform/reserva) only need one, so this column is
  // nullable and unused there.
  if (!mcCols.some((c) => c.name === "liff_id_status")) {
    db.exec("ALTER TABLE messaging_channels ADD COLUMN liff_id_status TEXT");
  }

  // ── 2026-06-01 RECRUITA OA support ─────────────────────────────
  // RECRUITA uses a separate LINE OA ("NOKHOOK Recruit") for the
  // candidate-facing flow so the message blasts to applicants don't
  // bleed into the main NOKHOOK OS staff channel. Schema needs:
  //   1. CHECK constraint widened to accept scope='recruita'
  //   2. Seed row code='ikigai-recruit' so the admin UI always has
  //      a target to fill in.
  //
  // The original CHECK only allowed 'platform' | 'reserva'. SQLite
  // doesn't support ALTER on CHECK, so we rebuild the table when the
  // constraint is missing. Detected by trying a no-op test insert
  // inside a savepoint — cheaper than parsing sqlite_master and
  // safer than regex on stored DDL.
  let scopeCheckOk = false;
  try {
    db.exec("SAVEPOINT scope_check");
    db.prepare(
      "INSERT INTO messaging_channels (scope, code, label) VALUES ('recruita', '__probe__', '__probe__')"
    ).run();
    db.exec("ROLLBACK TO SAVEPOINT scope_check");
    db.exec("RELEASE SAVEPOINT scope_check");
    scopeCheckOk = true;
  } catch {
    try { db.exec("ROLLBACK TO SAVEPOINT scope_check"); db.exec("RELEASE SAVEPOINT scope_check"); }
    catch { /* probe already rolled back */ }
  }
  if (!scopeCheckOk) {
    // Rebuild — copy rows into a new table that allows 'recruita',
    // drop the old one, rename. PRAGMA foreign_keys is on per
    // top-of-file, so we briefly turn it off to keep the swap simple.
    db.exec("PRAGMA foreign_keys = OFF");
    // Re-read the column list — by now liff_id and liff_id_status may
    // have been added by the ALTERs above. Using the stale `mcCols`
    // snapshot here would falsely report liff_id_status as missing
    // and silently drop it during rebuild.
    const liveCols = db.prepare("PRAGMA table_info(messaging_channels)").all() as Array<{ name: string }>;
    const hasStatusCol = liveCols.some((c) => c.name === "liff_id_status");
    const statusCreate = hasStatusCol ? "liff_id_status TEXT," : "";
    const statusInsertCols = hasStatusCol ? ", liff_id_status" : "";
    const statusSelectCols = hasStatusCol ? ", liff_id_status" : "";
    db.exec(`
      CREATE TABLE messaging_channels_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope TEXT NOT NULL CHECK (scope IN ('platform','reserva','recruita')),
        code TEXT UNIQUE NOT NULL,
        label TEXT NOT NULL,
        branch_id INTEGER REFERENCES branches(id),
        channel_secret TEXT,
        channel_token TEXT,
        liff_id TEXT,
        ${statusCreate}
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_by INTEGER REFERENCES users(id)
      );
      INSERT INTO messaging_channels_new
        (id, scope, code, label, branch_id, channel_secret, channel_token,
         liff_id, updated_at, updated_by${statusInsertCols})
      SELECT id, scope, code, label, branch_id, channel_secret, channel_token,
             liff_id, updated_at, updated_by${statusSelectCols}
      FROM messaging_channels;
      DROP TABLE messaging_channels;
      ALTER TABLE messaging_channels_new RENAME TO messaging_channels;
    `);
    db.exec("PRAGMA foreign_keys = ON");
  }

  db.exec(`
    INSERT OR IGNORE INTO messaging_channels (scope, code, label)
      VALUES ('recruita', 'ikigai-recruit', 'NOKHOOK Recruit');
  `);

  // 2026-06-14 — configurable "add OA as friend" deep link for the RECRUITA
  // apply gate (RC-4). Shown to applicants who open the form OUTSIDE LINE so
  // they can add the NOKHOOK Recruit OA and re-enter via the Rich Menu (LIFF),
  // where their LINE userId is captured. Editable in the RECRUITA OA settings;
  // NULL/empty falls back to DEFAULT_RECRUITA_OA_LINK. Placed AFTER the scope
  // rebuild above so it survives on freshly-rebuilt tables too.
  const mcCols2 = db.prepare("PRAGMA table_info(messaging_channels)").all() as Array<{ name: string }>;
  if (!mcCols2.some((c) => c.name === "oa_link")) {
    db.exec("ALTER TABLE messaging_channels ADD COLUMN oa_link TEXT");
  }

  // 2026-07-10 — DELIVERA in-app LINE connection. Add scope='delivera' so the
  // customer + ทีมงานส่งสุข channels can be configured in-app (token/secret/LIFF)
  // like RESERVA/RECRUITA, instead of only via .env. Same probe-then-rebuild
  // pattern; the rebuild copies ALL current columns (incl. liff_id_status +
  // oa_link, which exist by now) so nothing is dropped.
  let deliveraScopeOk = false;
  try {
    db.exec("SAVEPOINT dv_scope");
    db.prepare("INSERT INTO messaging_channels (scope, code, label) VALUES ('delivera', '__dvprobe__', '__dvprobe__')").run();
    db.exec("ROLLBACK TO SAVEPOINT dv_scope");
    db.exec("RELEASE SAVEPOINT dv_scope");
    deliveraScopeOk = true;
  } catch {
    try { db.exec("ROLLBACK TO SAVEPOINT dv_scope"); db.exec("RELEASE SAVEPOINT dv_scope"); }
    catch { /* probe already rolled back */ }
  }
  if (!deliveraScopeOk) {
    db.exec("PRAGMA foreign_keys = OFF");
    db.exec(`
      CREATE TABLE messaging_channels_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope TEXT NOT NULL CHECK (scope IN ('platform','reserva','recruita','delivera')),
        code TEXT UNIQUE NOT NULL,
        label TEXT NOT NULL,
        branch_id INTEGER REFERENCES branches(id),
        channel_secret TEXT,
        channel_token TEXT,
        liff_id TEXT,
        liff_id_status TEXT,
        oa_link TEXT,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_by INTEGER REFERENCES users(id)
      );
      INSERT INTO messaging_channels_new
        (id, scope, code, label, branch_id, channel_secret, channel_token, liff_id, liff_id_status, oa_link, updated_at, updated_by)
      SELECT id, scope, code, label, branch_id, channel_secret, channel_token, liff_id, liff_id_status, oa_link, updated_at, updated_by
      FROM messaging_channels;
      DROP TABLE messaging_channels;
      ALTER TABLE messaging_channels_new RENAME TO messaging_channels;
    `);
    db.exec("PRAGMA foreign_keys = ON");
  }
  db.exec(`
    INSERT OR IGNORE INTO messaging_channels (scope, code, label) VALUES ('delivera', 'delivera-customer', 'DELIVERA · ลูกค้า');
    INSERT OR IGNORE INTO messaging_channels (scope, code, label) VALUES ('delivera', 'delivera-rider', 'DELIVERA · ทีมงานส่งสุข');
  `);

  // Auto-seed one row per branch (code = branch.slug, scope='reserva') so
  // the admin UI always has something to render. Idempotent — INSERT OR
  // IGNORE on the unique 'code' column.
  db.exec(`
    INSERT OR IGNORE INTO messaging_channels (scope, code, label, branch_id)
    SELECT 'reserva', slug, name, id FROM branches
  `);

  // Migrate any legacy per-branch creds (branches.line_channel_token/secret)
  // into the new messaging_channels rows. Only fills empty slots — never
  // overwrites a value already entered through the new admin UI.
  db.exec(`
    UPDATE messaging_channels
    SET channel_token = (
      SELECT b.line_channel_token FROM branches b
      WHERE b.id = messaging_channels.branch_id
    )
    WHERE scope = 'reserva'
      AND channel_token IS NULL
      AND EXISTS (
        SELECT 1 FROM branches b
        WHERE b.id = messaging_channels.branch_id
          AND b.line_channel_token IS NOT NULL
      );
    UPDATE messaging_channels
    SET channel_secret = (
      SELECT b.line_channel_secret FROM branches b
      WHERE b.id = messaging_channels.branch_id
    )
    WHERE scope = 'reserva'
      AND channel_secret IS NULL
      AND EXISTS (
        SELECT 1 FROM branches b
        WHERE b.id = messaging_channels.branch_id
          AND b.line_channel_secret IS NOT NULL
      );
  `);

  // ── One-time payroll data wipe (per user request to start fresh) ──
  // Tracked via PRAGMA user_version so it runs exactly once per database.
  const userVer = db.pragma("user_version", { simple: true }) as number;
  if (userVer < 1) {
    // Guard for a FRESH database: these tables are created ~10 lines below, so on
    // a brand-new DB the DELETEs would throw and abort the whole migration. A
    // fresh DB has no legacy payroll data to wipe — skip and just mark done.
    if (tableExists(db, "payroll_periods")) {
      db.exec(`
        DELETE FROM payroll_period_unlocks;
        DELETE FROM payroll_lines;
        DELETE FROM payroll_periods;
      `);
    }
    db.pragma("user_version = 1");
  }

  // ── Phase 1D / C2 — Payroll periods + lines ────────────────────────
  // payroll_periods = หนึ่งรอบจ่าย (รายสัปดาห์ จันทร์-อาทิตย์ หรือ รายเดือน)
  // payroll_lines   = หนึ่งบรรทัด ต่อ พนักงาน ต่อ รอบ — snapshot ของการคำนวณ
  db.exec(`
    CREATE TABLE IF NOT EXISTS payroll_periods (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cycle TEXT NOT NULL CHECK (cycle IN ('weekly','monthly')),
      period_start TEXT NOT NULL,                  -- YYYY-MM-DD inclusive (Bangkok)
      period_end TEXT NOT NULL,                    -- YYYY-MM-DD inclusive
      pay_date TEXT NOT NULL,                      -- YYYY-MM-DD วันที่จ่ายจริง
      status TEXT NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft','finalized','cancelled')),
      ot_mode_snapshot TEXT,                       -- snapshot ตอนคำนวณครั้งแรก
      ot_flat_per_15min_snapshot REAL,
      computed_by INTEGER REFERENCES users(id),
      computed_at TEXT,
      finalized_by INTEGER REFERENCES users(id),
      finalized_at TEXT,
      notes TEXT,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (cycle, period_start, period_end)
    );
    CREATE INDEX IF NOT EXISTS idx_payroll_periods_dates
      ON payroll_periods(period_start, period_end);
    CREATE INDEX IF NOT EXISTS idx_payroll_periods_status
      ON payroll_periods(status, period_end);

    CREATE TABLE IF NOT EXISTS payroll_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      period_id INTEGER NOT NULL REFERENCES payroll_periods(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id),
      -- snapshot of employee at compute time
      employee_code TEXT,
      display_name TEXT NOT NULL,
      employment_type TEXT,                        -- 'pt' | 'ft' | NULL
      pay_cycle_snapshot TEXT,                     -- 'weekly' | 'monthly' | NULL
      hourly_rate_snapshot REAL,
      monthly_salary_snapshot REAL,
      salary_tax_mode_snapshot TEXT,               -- 'sso' | 'wht' (Phase 1D v2)
      holiday_minutes INTEGER NOT NULL DEFAULT 0,  -- minutes worked on public_holidays (PT premium)
      -- time/work data (minutes)
      shift_minutes INTEGER NOT NULL DEFAULT 0,    -- ก่อนหักพัก
      break_deducted_minutes INTEGER NOT NULL DEFAULT 0,
      regular_minutes INTEGER NOT NULL DEFAULT 0,
      ot_minutes INTEGER NOT NULL DEFAULT 0,
      days_worked INTEGER NOT NULL DEFAULT 0,
      leave_days REAL NOT NULL DEFAULT 0,
      unpaired_clockins INTEGER NOT NULL DEFAULT 0,
      -- pay components (THB)
      base_pay REAL NOT NULL DEFAULT 0,
      ot_pay REAL NOT NULL DEFAULT 0,
      service_charge REAL NOT NULL DEFAULT 0,
      other_additions REAL NOT NULL DEFAULT 0,
      gross_pay REAL NOT NULL DEFAULT 0,
      sso_amount REAL NOT NULL DEFAULT 0,
      tax_amount REAL NOT NULL DEFAULT 0,
      other_deductions REAL NOT NULL DEFAULT 0,
      net_pay REAL NOT NULL DEFAULT 0,
      -- manual override (admin can adjust + add note)
      overridden INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      -- "ตรวจแล้ว" review sign-off (owner 2026-08-03): admin marks a line reviewed
      -- after checking its calc. Auto-cleared whenever the line's numbers change.
      reviewed_at TEXT,
      reviewed_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (period_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_payroll_lines_period
      ON payroll_lines(period_id);
    CREATE INDEX IF NOT EXISTS idx_payroll_lines_user
      ON payroll_lines(user_id);
  `);

  // Unpaid-leave days on a payroll line (owner 2026-06-17). Opt-in: default
  // 0 means no change to any existing line. When > 0 the compute deducts
  // salary/30 per day from FT base pay (see payroll-compute.ts).
  const plColsUnpaid = db.prepare("PRAGMA table_info(payroll_lines)").all() as Array<{ name: string }>;
  if (!plColsUnpaid.some((c) => c.name === "unpaid_leave_days")) {
    db.exec("ALTER TABLE payroll_lines ADD COLUMN unpaid_leave_days REAL NOT NULL DEFAULT 0");
  }
  // The baht actually cut from the FT base for those days (owner 2026-10-01):
  // persisted so every surface (summary, export, payslip) shows the engine's
  // exact figure instead of re-deriving salary/30 × days — which is wrong when
  // the base was clamped to 0. 0 for PT (their unpaid day is simply no pay).
  if (!plColsUnpaid.some((c) => c.name === "unpaid_leave_deduction")) {
    db.exec("ALTER TABLE payroll_lines ADD COLUMN unpaid_leave_deduction REAL NOT NULL DEFAULT 0");
    // Backfill historical lines (reviewed/finalized ones are never recomputed):
    // salary/30 per day, capped at the salary — the engine's figure in every
    // non-clamped case. Runs once, inside the same guard as the ALTER.
    db.exec(`
      UPDATE payroll_lines
      SET unpaid_leave_deduction = MIN(ROUND(monthly_salary_snapshot / 30.0 * unpaid_leave_days, 2), monthly_salary_snapshot)
      WHERE employment_type = 'ft' AND unpaid_leave_days > 0 AND COALESCE(monthly_salary_snapshot, 0) > 0
    `);
  }

  // payroll_line_audit — accountability trail for manual edits to a
  // payroll line (owner 2026-06-02: "แอดมินแก้ได้ แต่ต้องกด PIN แล้ว
  // บันทึก log การแก้ไขไว้ด้วย"). Every PIN-verified edit appends one
  // row with the full before/after JSON of the line's editable fields,
  // who did it, and an optional note. Money data → never silently
  // mutated.
  db.exec(`
    CREATE TABLE IF NOT EXISTS payroll_line_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      period_id INTEGER NOT NULL,
      target_user_id INTEGER NOT NULL,
      admin_id INTEGER NOT NULL REFERENCES users(id),
      mode TEXT NOT NULL,              -- 'hours' | 'amount'
      before_json TEXT NOT NULL,
      after_json TEXT NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_payroll_line_audit_period
      ON payroll_line_audit(period_id, target_user_id);
  `);

  // payroll_line_days — per-day clock-in/out OVERRIDES, payroll-scoped
  // (owner 2026-06-03). When an admin edits a day's recorded time in the
  // payroll modal we store it here, NOT on time_entries — the staff's
  // real attendance log is never mutated. Recompute merges these over
  // the auto time-clock data: a (period,user,date) row replaces whatever
  // the time-clock said for that day. NULL clock_in/clock_out = that day
  // has no paid shift (e.g. marked absent). Times are 'HH:MM' BKK local.
  db.exec(`
    CREATE TABLE IF NOT EXISTS payroll_line_days (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      period_id INTEGER NOT NULL REFERENCES payroll_periods(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL,
      work_date TEXT NOT NULL,          -- YYYY-MM-DD (BKK)
      clock_in TEXT,                    -- 'HH:MM' or NULL
      clock_out TEXT,                   -- 'HH:MM' or NULL
      edited_by INTEGER REFERENCES users(id),
      edited_at TEXT,
      UNIQUE (period_id, user_id, work_date)
    );
    CREATE INDEX IF NOT EXISTS idx_payroll_line_days_pu
      ON payroll_line_days(period_id, user_id);
  `);

  // payroll_day_branch — per-day BRANCH reattribution (owner 2026-07-31).
  // เคส: ลงเวลาสาขานามะตอนเช้า แต่ถูกเรียกไปช่วยไฮโปทั้งวัน → ค่าแรงวันนั้นควรเป็น
  // ค่าใช้จ่ายของไฮโป ไม่ใช่นามะ. On (user, work_date) the day's worked time is
  // booked to branch_id, OVERRIDING where the punch was physically recorded
  // (time_entries.branch_id). Period-INDEPENDENT on purpose: payroll is one
  // period per branch, so a single (user,date) row must be visible to BOTH the
  // source branch's period (to DROP the day) and the target branch's period (to
  // ADD it). The pay engine derives each day's "effective branch" = this row's
  // branch_id when present, else the punch's own branch, then keeps a day in a
  // period iff its effective branch == that period's branch. One row per
  // (user, date) → a day is always booked to exactly one branch (no double
  // count). Deleting the row reverts to the punched branch.
  db.exec(`
    CREATE TABLE IF NOT EXISTS payroll_day_branch (
      user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      work_date TEXT NOT NULL,          -- YYYY-MM-DD (BKK)
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      edited_by INTEGER REFERENCES users(id),
      edited_at TEXT,
      PRIMARY KEY (user_id, work_date)
    );
    CREATE INDEX IF NOT EXISTS idx_payroll_day_branch_bd
      ON payroll_day_branch(branch_id, work_date);
  `);

  // Itemised other-deductions on a payroll line (owner 2026-07-04) — e.g.
  // กยศ., เงินกู้, ค่าปรับ. Each has a label + amount; their SUM is written back
  // to payroll_lines.other_deductions so net stays consistent, and the
  // breakdown is shown on the payslip/report. Keyed by (period_id, user_id) so
  // they survive line recomputes.
  db.exec(`
    CREATE TABLE IF NOT EXISTS payroll_line_deductions (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      period_id  INTEGER NOT NULL REFERENCES payroll_periods(id) ON DELETE CASCADE,
      user_id    INTEGER NOT NULL REFERENCES users(id),
      label      TEXT NOT NULL,
      amount     REAL NOT NULL DEFAULT 0,
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_payroll_line_deductions_pu
      ON payroll_line_deductions(period_id, user_id);
  `);

  // 2026-06-03: per-day FIELD overrides on payroll_line_days. The admin
  // edits any wrong value in the daily breakdown directly (PIN + log) and
  // the typed value wins over the computed one. All nullable — null = use
  // the computed value, so existing payroll is unaffected unless an admin
  // explicitly overrides a field.
  const pldCols = db.prepare("PRAGMA table_info(payroll_line_days)")
    .all() as Array<{ name: string }>;
  const addPld = (col: string, decl: string) => {
    if (!pldCols.some((c) => c.name === col)) {
      db.exec(`ALTER TABLE payroll_line_days ADD COLUMN ${col} ${decl}`);
    }
  };
  addPld("sched_in", "TEXT");      // 'HH:MM' override of the gate start
  addPld("sched_out", "TEXT");     // 'HH:MM' override of the gate end
  addPld("break_min", "INTEGER");  // override break minutes
  addPld("worked_min", "INTEGER"); // override regular working minutes
  addPld("ot_min", "INTEGER");     // (legacy) override OT minutes — superseded by ot_until
  addPld("ot_pay", "REAL");        // override OT pay (THB)
  // 2026-06-03b: OT is no longer typed as hours — the admin enters the
  // approved "until" time (HH:MM) and the engine extends the worked
  // window to it, then the 8h split decides regular vs OT rate. Falls
  // back to the approved ot_requests row when this is null.
  addPld("ot_until", "TEXT");      // 'HH:MM' approved OT until-time override
  // ขาดงานไม่ลา ที่แอดมิน "ยืนยันหักเงิน" (owner 2026-09-04) — 1 = หักฐานเงินเดือน
  // salary/30 สำหรับวันนี้ (พนักงานประจำเต็มเดือน). ระบบ "ขึ้นธง" วันที่น่าสงสัย
  // (มีกะแต่ไม่ตอกบัตร/ตอกไม่ครบ + ไม่มีใบลา) แต่จะไม่หักจนกว่าแอดมินจะติ๊กยืนยัน.
  addPld("unpaid_absence", "INTEGER"); // 1 = admin-confirmed ขาดงานไม่ลา (หักเงิน)
  // ละทิ้งงานกลางวัน (owner 2026-09-28): พนักงานหายไปช่วงพัก ไม่กลับมา แอดมินลงเวลา
  // ออกให้เพื่อคำนวณค่าตอบแทนช่วงที่ทำจริง แต่ต้องบันทึกเป็นหลักฐาน + ทำโทษ.
  // walk_off = 1 ทำเครื่องหมายวันนั้นว่าละทิ้งงาน, note = เหตุการณ์ที่บันทึกไว้.
  addPld("walk_off", "INTEGER");   // 1 = ละทิ้งงานกลางคัน (ทำโทษ) — ค่าตอบแทนยังคิดจากเวลาที่ลงออกให้
  addPld("note", "TEXT");          // free-text evidence note for the day (walk-off reason ฯลฯ)

  // Phase 1D v2 — add new columns to existing payroll_lines if upgrading
  const plCols = db.prepare("PRAGMA table_info(payroll_lines)").all() as Array<{ name: string }>;
  const plNames = new Set(plCols.map((c) => c.name));
  if (!plNames.has("salary_tax_mode_snapshot")) {
    db.exec("ALTER TABLE payroll_lines ADD COLUMN salary_tax_mode_snapshot TEXT");
  }
  if (!plNames.has("holiday_minutes")) {
    db.exec("ALTER TABLE payroll_lines ADD COLUMN holiday_minutes INTEGER NOT NULL DEFAULT 0");
  }
  // drink_deductions (owner 2026-07-30): staff drink-welfare purchases from จ้อจี้
  // (paid by the staff, deducted here). A SEPARATE deduction column so it never
  // collides with the admin-managed other_deductions; recomputed from the
  // partner_drink_orders ledger at each line build/recompute. net_pay stores the
  // amount AFTER this deduction.
  if (!plNames.has("drink_deductions")) {
    db.exec("ALTER TABLE payroll_lines ADD COLUMN drink_deductions REAL NOT NULL DEFAULT 0");
  }
  // mealpass_deductions (owner 2026-08-10): cross-company MEALPASS purchases
  // (ศาลาชิลล์) charged to the buyer via payroll. A SEPARATE deduction column
  // (like drink_deductions) so it never collides with other_deductions;
  // recomputed from the mealpass_ledger 'payroll_charge' rows at each line
  // build/recompute, and only in the buyer's HOME-branch round. net_pay stores
  // the amount AFTER this deduction.
  if (!plNames.has("mealpass_deductions")) {
    db.exec("ALTER TABLE payroll_lines ADD COLUMN mealpass_deductions REAL NOT NULL DEFAULT 0");
  }
  // meeting_fee (owner 2026-09-02): เบี้ยประชุม — an after-hours executive-meeting
  // allowance (200 บาท/ชม. per minute) paid via payroll as a distinct "เบี้ยประชุม"
  // line in ค่าตอบแทน. TAXABLE (in the tax base), summed from exec_meeting_attendance
  // for meetings whose date falls in the period; recomputed each build.
  if (!plNames.has("meeting_fee")) {
    db.exec("ALTER TABLE payroll_lines ADD COLUMN meeting_fee REAL NOT NULL DEFAULT 0");
  }
  // เงินช่วยเหลือพิเศษ / เบิกล่วงหน้า (owner 2026-10-11): folded into the line from the
  // staff_special_payments ledger after every build/recompute (special-payments.ts).
  //   special_payment   — aid paid out early; an earning in gross_pay, taxed with the line
  //   special_tax       — the withholding that aid added to tax_amount
  //   special_paid_out  — aid + advances already transferred; deducted from net_pay only
  if (!plNames.has("special_payment")) {
    db.exec("ALTER TABLE payroll_lines ADD COLUMN special_payment REAL NOT NULL DEFAULT 0");
  }
  if (!plNames.has("special_tax")) {
    db.exec("ALTER TABLE payroll_lines ADD COLUMN special_tax REAL NOT NULL DEFAULT 0");
  }
  if (!plNames.has("special_paid_out")) {
    db.exec("ALTER TABLE payroll_lines ADD COLUMN special_paid_out REAL NOT NULL DEFAULT 0");
  }
  // Ledger of one-off payments made outside the payroll run. kind 'aid' = a grant
  // (added to the month's income, taxed as wages, then netted off because it was
  // already paid); 'advance' = early draw of earned pay (netted off, not extra income).
  // Rows are never deleted — a mistaken row is voided with a reason.
  db.exec(`
    CREATE TABLE IF NOT EXISTS staff_special_payments (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id     INTEGER NOT NULL REFERENCES users(id),
      kind        TEXT NOT NULL CHECK (kind IN ('aid','advance')),
      paid_on     TEXT NOT NULL,                       -- YYYY-MM-DD (Asia/Bangkok)
      amount      REAL NOT NULL CHECK (amount > 0),
      reason      TEXT NOT NULL,
      created_by  INTEGER NOT NULL REFERENCES users(id),
      created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      voided_at   TEXT,
      voided_by   INTEGER REFERENCES users(id),
      void_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_special_payments_user_date
      ON staff_special_payments(user_id, paid_on);
  `);
  // category (owner 2026-12-02): "กรณีอื่นๆ" — a third kind of special payment that is treated exactly like aid (income, taxed with the line, netted off the
  // transfer) but shown under its own name. Stored as kind 'aid' + category 'other', so the kind CHECK and every calculation stay untouched. NULL = ordinary.
  {
    const spCols = new Set((db.prepare("PRAGMA table_info(staff_special_payments)").all() as Array<{ name: string }>).map((c) => c.name));
    if (!spCols.has("category")) db.exec("ALTER TABLE staff_special_payments ADD COLUMN category TEXT");
  }
  // "ตรวจแล้ว" review sign-off (owner 2026-08-03) — auto-cleared on any line change.
  if (!plNames.has("reviewed_at")) {
    db.exec("ALTER TABLE payroll_lines ADD COLUMN reviewed_at TEXT");
  }  // "ทำรายการแล้ว" (owner 2026-10-19): the person's pay has been actually transferred. Pay-all / post-all stay
  // locked until every person on the cycle is ticked.
  if (!plNames.has("transferred_at")) {
    db.exec("ALTER TABLE payroll_lines ADD COLUMN transferred_at TEXT");
    db.exec("ALTER TABLE payroll_lines ADD COLUMN transferred_by INTEGER");
  }

  if (!plNames.has("reviewed_by")) {
    db.exec("ALTER TABLE payroll_lines ADD COLUMN reviewed_by INTEGER REFERENCES users(id)");
  }
  // is_helper (owner 2026-08-17): this line is a CROSS-COMPANY/BRANCH HELPER paid a
  // flat day rate (user_branches.daily_rate) rather than their own hourly/salary.
  // base_pay = daily_rate × วันที่มีลงเวลา, WHT 3% by the paying company, no SSO.
  // Drives the "ช่วยงานรายวัน" badge + payslip line. 0 = normal payroll line.
  if (!plNames.has("is_helper")) {
    db.exec("ALTER TABLE payroll_lines ADD COLUMN is_helper INTEGER NOT NULL DEFAULT 0");
  }

  // Phase 1D v3 — payroll_periods.target ('pt' | 'ft' | 'all')
  // 'pt' = พนักงานพาร์ทไทม์เท่านั้น (รายชั่วโมง)
  // 'ft' = พนักงานประจำเท่านั้น (เงินเดือน, รายสัปดาห์ หรือรายเดือนตาม pay_cycle)
  // 'all' = legacy / mixed — เก็บไว้เพื่อ backward compat ของ row เก่า
  const ppCols = db.prepare("PRAGMA table_info(payroll_periods)").all() as Array<{ name: string }>;
  const ppNames = new Set(ppCols.map((c) => c.name));
  if (!ppNames.has("target")) {
    db.exec("ALTER TABLE payroll_periods ADD COLUMN target TEXT NOT NULL DEFAULT 'all'");
  }

  // Phase 1D v4 — paid status + data_source
  if (!ppNames.has("paid_at")) {
    db.exec("ALTER TABLE payroll_periods ADD COLUMN paid_at TEXT");
  }
  if (!ppNames.has("paid_by")) {
    db.exec("ALTER TABLE payroll_periods ADD COLUMN paid_by INTEGER REFERENCES users(id)");
  }
  // posted_at/posted_by (owner 2026-07-21): posting to ACCOUNTA is now a separate
  // 3rd step (ลงบัญชี) AFTER ทำจ่าย, not automatic at finalize. "posted" = posted_at
  // set while status='paid'. Kept as columns (not a new status value) to avoid a
  // CHECK-widening table rebuild + updating every status-consumer view.
  if (!ppNames.has("posted_at")) {
    db.exec("ALTER TABLE payroll_periods ADD COLUMN posted_at TEXT");
  }
  if (!ppNames.has("posted_by")) {
    db.exec("ALTER TABLE payroll_periods ADD COLUMN posted_by INTEGER REFERENCES users(id)");
  }
  // 'auto'   = compute regular/OT minutes from time_entries + leave_requests
  // 'manual' = create empty rows; admin types hours/days manually
  if (!ppNames.has("data_source")) {
    db.exec("ALTER TABLE payroll_periods ADD COLUMN data_source TEXT NOT NULL DEFAULT 'auto'");
  }
  // Phase 1D v5 — pay_date for monthly periods is now "5th of NEXT month".
  // Backfill existing DRAFT monthly periods that still use period_end as pay_date
  // (the old default was period_end). Finalized/paid periods are left untouched.
  db.exec(`
    UPDATE payroll_periods
    SET pay_date = printf(
      '%04d-%02d-05',
      CASE WHEN CAST(substr(period_end, 6, 2) AS INTEGER) = 12
           THEN CAST(substr(period_end, 1, 4) AS INTEGER) + 1
           ELSE CAST(substr(period_end, 1, 4) AS INTEGER)
      END,
      CASE WHEN CAST(substr(period_end, 6, 2) AS INTEGER) = 12
           THEN 1
           ELSE CAST(substr(period_end, 6, 2) AS INTEGER) + 1
      END
    )
    WHERE cycle = 'monthly' AND status = 'draft' AND pay_date = period_end;
  `);

  // Recreate payroll_periods if status CHECK doesn't include 'paid' (SQLite has no ALTER CHECK)
  const ppSql = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='payroll_periods'"
  ).get() as { sql: string } | undefined;
  if (ppSql && !ppSql.sql.includes("'paid'")) {
    db.exec(`
      BEGIN;
      CREATE TABLE payroll_periods_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        cycle TEXT NOT NULL CHECK (cycle IN ('weekly','monthly')),
        period_start TEXT NOT NULL,
        period_end TEXT NOT NULL,
        pay_date TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft'
          CHECK (status IN ('draft','finalized','cancelled','paid')),
        ot_mode_snapshot TEXT,
        ot_flat_per_15min_snapshot REAL,
        computed_by INTEGER REFERENCES users(id),
        computed_at TEXT,
        finalized_by INTEGER REFERENCES users(id),
        finalized_at TEXT,
        notes TEXT,
        created_by INTEGER REFERENCES users(id),
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        target TEXT NOT NULL DEFAULT 'all',
        paid_at TEXT,
        paid_by INTEGER REFERENCES users(id),
        data_source TEXT NOT NULL DEFAULT 'auto',
        UNIQUE (cycle, period_start, period_end)
      );
      INSERT INTO payroll_periods_new
        (id, cycle, period_start, period_end, pay_date, status,
         ot_mode_snapshot, ot_flat_per_15min_snapshot,
         computed_by, computed_at, finalized_by, finalized_at,
         notes, created_by, created_at, target, paid_at, paid_by, data_source)
      SELECT id, cycle, period_start, period_end, pay_date, status,
             ot_mode_snapshot, ot_flat_per_15min_snapshot,
             computed_by, computed_at, finalized_by, finalized_at,
             notes, created_by, created_at,
             COALESCE(target, 'all'),
             paid_at, paid_by,
             COALESCE(data_source, 'auto')
      FROM payroll_periods;
      DROP TABLE payroll_periods;
      ALTER TABLE payroll_periods_new RENAME TO payroll_periods;
      CREATE INDEX IF NOT EXISTS idx_payroll_periods_dates
        ON payroll_periods(period_start, period_end);
      CREATE INDEX IF NOT EXISTS idx_payroll_periods_status
        ON payroll_periods(status, period_end);
      COMMIT;
    `);
  }

  // 2026-06-10 Per-branch payroll periods. payroll_periods was global, so
  // computePayrollPeriod pulled EVERY employee across all branches into a
  // single period (owner: NAMA's FT payroll listed AT HOME staff). Add
  // branch_id + widen UNIQUE to include it so each branch keeps its own
  // period for the same dates. foreign_keys is OFF during the swap
  // (payroll_lines references this table) so the DROP can't cascade-delete
  // the lines; legacy rows carry branch_id = NULL (treated as "all
  // branches" by the compute fallback).
  const ppBranchSql = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='payroll_periods'"
  ).get() as { sql: string } | undefined;
  if (ppBranchSql && !ppBranchSql.sql.includes("branch_id")) {
    db.exec("PRAGMA foreign_keys = OFF");
    db.exec(`
      CREATE TABLE payroll_periods_b (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        cycle TEXT NOT NULL CHECK (cycle IN ('weekly','monthly')),
        period_start TEXT NOT NULL,
        period_end TEXT NOT NULL,
        pay_date TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft'
          CHECK (status IN ('draft','finalized','cancelled','paid')),
        ot_mode_snapshot TEXT,
        ot_flat_per_15min_snapshot REAL,
        computed_by INTEGER REFERENCES users(id),
        computed_at TEXT,
        finalized_by INTEGER REFERENCES users(id),
        finalized_at TEXT,
        notes TEXT,
        created_by INTEGER REFERENCES users(id),
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        target TEXT NOT NULL DEFAULT 'all',
        paid_at TEXT,
        paid_by INTEGER REFERENCES users(id),
        data_source TEXT NOT NULL DEFAULT 'auto',
        branch_id INTEGER REFERENCES branches(id),
        UNIQUE (cycle, period_start, period_end, branch_id)
      );
      INSERT INTO payroll_periods_b
        (id, cycle, period_start, period_end, pay_date, status,
         ot_mode_snapshot, ot_flat_per_15min_snapshot,
         computed_by, computed_at, finalized_by, finalized_at,
         notes, created_by, created_at, target, paid_at, paid_by, data_source, branch_id)
      SELECT id, cycle, period_start, period_end, pay_date, status,
             ot_mode_snapshot, ot_flat_per_15min_snapshot,
             computed_by, computed_at, finalized_by, finalized_at,
             notes, created_by, created_at, target, paid_at, paid_by, data_source, NULL
      FROM payroll_periods;
      DROP TABLE payroll_periods;
      ALTER TABLE payroll_periods_b RENAME TO payroll_periods;
      CREATE INDEX IF NOT EXISTS idx_payroll_periods_dates
        ON payroll_periods(period_start, period_end);
      CREATE INDEX IF NOT EXISTS idx_payroll_periods_status
        ON payroll_periods(status, period_end);
      CREATE INDEX IF NOT EXISTS idx_payroll_periods_branch
        ON payroll_periods(branch_id, period_end);
    `);
    db.exec("PRAGMA foreign_keys = ON");
  }

  // ─────────────────────────────────────────────────────────────
  // TC-P (Profile Phase A) — multi-tenant companies + expanded
  // employee fields + disciplinary warning system.
  //
  // companies   — top-level tenant. A branch belongs to one company.
  //               Future expansion: more companies in the group can
  //               own their own branches; staff can move between
  //               companies via user_branches.
  //
  // users add-ons — Phase A profile fields the owner needs for
  //                 payroll/HR (title prefix, names, DOB, addresses,
  //                 emergency contact, job title, supervisor, ...).
  //
  // disciplinary_warnings + disciplinary_warning_views — written-
  //                 warning letters admin issues to staff. Staff has
  //                 to PIN-acknowledge, OR the system auto-
  //                 acknowledges if they viewed it and then left the
  //                 page (so "I never saw it" can't be claimed).
  // ─────────────────────────────────────────────────────────────

  db.exec(`
    CREATE TABLE IF NOT EXISTS companies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name_th TEXT NOT NULL,
      name_en TEXT,
      tax_id TEXT,
      address TEXT,
      phone TEXT,
      email TEXT,
      logo_url TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  // vat_registered (owner 2026-06-20): per-company VAT status. When 1, sales
  // carry 7% output VAT and ภพ.30 = output − input; when 0 (e.g. a VAT-exempt
  // clinic) the ledger shows only accumulated input VAT, no ภพ.30.
  const compCols = db.prepare("PRAGMA table_info(companies)").all() as Array<{ name: string }>;
  if (!compCols.some((c) => c.name === "vat_registered")) {
    db.exec("ALTER TABLE companies ADD COLUMN vat_registered INTEGER NOT NULL DEFAULT 0");
  }
  // pay_cycle_weekday (owner 2026-06-27): the company's weekly รอบจ่าย day,
  // 0=Sun..6=Sat. A credit (ค้างชำระ) bill whose vendor gave no explicit due
  // date defaults its ครบกำหนดชำระ to the next occurrence of this weekday.
  // Default 1 = จันทร์.
  if (!compCols.some((c) => c.name === "pay_cycle_weekday")) {
    db.exec("ALTER TABLE companies ADD COLUMN pay_cycle_weekday INTEGER NOT NULL DEFAULT 1");
  }

  // Seed the default company on first run so existing branches have
  // somewhere to point. Name comes from the owner's empeo screenshot.
  const companyCount = (db.prepare(
    "SELECT COUNT(*) AS n FROM companies"
  ).get() as { n: number }).n;
  if (companyCount === 0) {
    db.prepare(`
      INSERT INTO companies (name_th, name_en)
      VALUES (?, ?)
    `).run("บริษัท อิคิไก เวลล์เกรด จำกัด", "Ikigai Wellgrade Co., Ltd.");
  }

  // branches.company_id — FK to companies. We backfill to the lowest
  // company id (the seed above) for legacy branches that pre-date
  // this column.
  const branchCols = db.prepare("PRAGMA table_info(branches)").all() as Array<{ name: string }>;
  const branchColNames = new Set(branchCols.map((c) => c.name));
  if (!branchColNames.has("company_id")) {
    db.exec("ALTER TABLE branches ADD COLUMN company_id INTEGER REFERENCES companies(id)");
    const defaultCompanyId = (db.prepare(
      "SELECT id FROM companies ORDER BY id ASC LIMIT 1"
    ).get() as { id: number } | undefined)?.id ?? null;
    if (defaultCompanyId) {
      db.prepare("UPDATE branches SET company_id = ? WHERE company_id IS NULL").run(defaultCompanyId);
    }
  }

  // Per-branch registered address + tax branch code. Each branch
  // files its own ที่อยู่จดทะเบียน for government paperwork
  // (ใบกำกับภาษี / หนังสือราชการ). tax_branch_code: '00000' =
  // สำนักงานใหญ่, '00001'+ = สาขาที่ N. When a company has zero
  // branches the company's own address is treated as the head
  // office at document time. Idempotent per-column ALTER.
  const branchRegCols = new Set(
    (db.prepare("PRAGMA table_info(branches)").all() as Array<{ name: string }>)
      .map((c) => c.name)
  );
  if (!branchRegCols.has("reg_address")) {
    db.exec("ALTER TABLE branches ADD COLUMN reg_address TEXT");
  }
  if (!branchRegCols.has("tax_branch_code")) {
    db.exec("ALTER TABLE branches ADD COLUMN tax_branch_code TEXT");
  }

  // ─────────────────────────────────────────────────────────────
  // Multi-tenant RBAC.
  //
  // Companies are owner-managed via /admin/companies — the migration
  // does NOT seed or rename them (an earlier auto-seed created a
  // duplicate when the owner's chosen names didn't match the
  // hard-coded ones). It only guarantees the two extra branches
  // exist as selectable rows; company assignment is done in the UI.
  //
  // user_branches.is_admin — per-branch admin grant. A sub-admin
  // only manages branches where this flag is 1; super_admin is
  // global and ignores it. Existing rows default to 0 (plain
  // membership, no admin powers) — super_admin grants explicitly.
  // ─────────────────────────────────────────────────────────────

  // New branches (idempotent by slug). NAMA + HYPOPLARAEMIA already
  // exist from db:init; only the two clinic/lab branches are added.
  // company_id stays NULL — the owner assigns it on /admin/companies.
  const ensureBranch = db.prepare(
    "INSERT OR IGNORE INTO branches (slug, name) VALUES (?, ?)"
  );
  ensureBranch.run("at-home-clinic", "AT HOME CLINIC");
  ensureBranch.run("omnia-health-lab", "OMNIA HEALTH LABORATORY");

  // user_branches.is_admin — idempotent column add (PRAGMA-guarded).
  const ubCols = db.prepare("PRAGMA table_info(user_branches)").all() as Array<{ name: string }>;
  if (!ubCols.some((c) => c.name === "is_admin")) {
    db.exec("ALTER TABLE user_branches ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0");
  }

  // 2026-06-03: repair admins onboarded via invite BEFORE the invite flow
  // set is_admin. Their user_branches row defaulted to is_admin=0, so a
  // role='admin' account ended up with zero admin-branches — requireAdmin
  // treated them as staff and the sidebar's "มุมมองผู้ดูแลระบบ" switch never
  // showed. Repair: any active role='admin' user with NO is_admin=1 branch
  // gets is_admin=1 on every branch they belong to. Idempotent (the
  // NOT EXISTS clause stops matching once repaired) and scoped to the
  // broken state, so admins with an intentional per-branch split are left
  // alone. super_admin is global and isn't role='admin' here.
  if (columnExists(db, "users", "status")) {
    db.exec(`
      UPDATE user_branches SET is_admin = 1
      WHERE user_id IN (
        SELECT u.id FROM users u
        WHERE u.role = 'admin' AND u.status NOT IN ('disabled', 'resigned', 'terminated')
          AND NOT EXISTS (
            SELECT 1 FROM user_branches ub2
            WHERE ub2.user_id = u.id AND ub2.is_admin = 1
          )
      )
    `);
  }

  // user_branches.is_primary — the employee's HOME branch (owner 2026-07-14).
  // A multi-branch staffer (rotates between NAMA/HYPO) has one primary branch;
  // FT monthly salary is paid ONLY at the primary branch (no double-pay across
  // branches), while OT + service charge still follow the branch worked each
  // day. Idempotent column add (PRAGMA-guarded), then backfill exactly one
  // primary per user (lowest branch_id) for anyone who has memberships but no
  // primary yet — so every existing employee gets a deterministic home branch.
  if (!ubCols.some((c) => c.name === "is_primary")) {
    db.exec("ALTER TABLE user_branches ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0");
  }
  db.exec(`
    UPDATE user_branches SET is_primary = 1
    WHERE branch_id IN (
      SELECT MIN(ub.branch_id) FROM user_branches ub
      WHERE ub.user_id = user_branches.user_id
    )
    AND user_id NOT IN (
      SELECT user_id FROM user_branches WHERE is_primary = 1
    )
  `);

  // user_branches.hourly_rate — per-branch PT pay rate (owner 2026-08-04).
  // พรนภาทำงานหลายสาขา ค่าตอบแทนแต่ละที่ไม่เท่ากัน (ขึ้นกับสถานที่ลงเวลา). NULL =
  // ใช้เรตปกติของพนักงาน (users.hourly_rate). รอบเงินเดือนของสาขาไหน ใช้เรตของ
  // สาขานั้นถ้าตั้งไว้ ไม่งั้น fallback เรตปกติ. FT (เงินเดือน) ไม่ใช้ — จ่ายที่สาขาหลัก.
  if (!ubCols.some((c) => c.name === "hourly_rate")) {
    db.exec("ALTER TABLE user_branches ADD COLUMN hourly_rate REAL");
  }
  // user_branches.daily_rate — per-branch CROSS-COMPANY/BRANCH HELPER day rate
  // (owner 2026-08-17). พรนภา สังกัด AT HOME CLINIC ไปช่วยงานอีกบริษัท 350 บาท/วัน:
  // ตั้งค่านี้ตรงสิทธิ์สาขาที่ไปช่วย → รอบรายสัปดาห์ของสาขานั้นดึงเธอเข้ามาแล้วคิด
  // rate × จำนวนวันที่มีลงเวลา (ไม่สนชั่วโมง), หัก ณ ที่จ่าย 3% โดยบริษัทผู้จ่าย,
  // ไม่หักประกันสังคม (ข้ามบริษัท). NULL = ไม่ใช่ผู้ช่วยรายวันที่สาขานี้ (พฤติกรรมเดิม).
  if (!ubCols.some((c) => c.name === "daily_rate")) {
    db.exec("ALTER TABLE user_branches ADD COLUMN daily_rate REAL");
  }

  // users — Phase A profile columns. All nullable (existing rows
  // keep working). Idempotent per-column ALTER.
  const phaseAUserCols = db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>;
  const phaseAUserSet = new Set(phaseAUserCols.map((c) => c.name));
  const userCol = (name: string, ddl: string) => {
    if (!phaseAUserSet.has(name)) db.exec(`ALTER TABLE users ADD COLUMN ${name} ${ddl}`);
  };
  // Personal
  userCol("title_prefix",   "TEXT");      // นาย / นาง / นางสาว / ฯลฯ
  userCol("first_name_th",  "TEXT");
  userCol("last_name_th",   "TEXT");
  userCol("first_name_en",  "TEXT");
  userCol("last_name_en",   "TEXT");
  userCol("nickname_th",    "TEXT");
  userCol("nickname_en",    "TEXT");
  userCol("dob",            "TEXT");      // YYYY-MM-DD
  userCol("nationality",    "TEXT");
  userCol("race",           "TEXT");
  userCol("religion",       "TEXT");
  userCol("marital_status", "TEXT");      // single / married / divorced / widowed
  userCol("military_status","TEXT");      // exempt / passed / pending / served
  userCol("blood_type",     "TEXT");      // A / B / AB / O (+/-)
  userCol("height_cm",      "REAL");
  userCol("weight_kg",      "REAL");
  userCol("personal_notes", "TEXT");
  // Contact
  userCol("personal_email", "TEXT");
  userCol("corporate_email","TEXT");
  userCol("mobile_phone",   "TEXT");
  userCol("work_phone",     "TEXT");
  userCol("line_id",        "TEXT");      // human-readable LINE handle (NOT the userId)
  userCol("house_address",      "TEXT");
  userCol("house_subdistrict",  "TEXT");
  userCol("house_district",     "TEXT");
  userCol("house_province",     "TEXT");
  userCol("house_postcode",     "TEXT");
  userCol("contact_address",        "TEXT");
  userCol("contact_subdistrict",    "TEXT");
  userCol("contact_district",       "TEXT");
  userCol("contact_province",       "TEXT");
  userCol("contact_postcode",       "TEXT");
  userCol("contact_same_as_house",  "INTEGER NOT NULL DEFAULT 0");
  userCol("emergency_name",         "TEXT");
  userCol("emergency_relationship", "TEXT");
  userCol("emergency_phone",        "TEXT");
  // Employment
  userCol("supervisor_user_id", "INTEGER REFERENCES users(id)");
  // Backfill the multi-supervisor list from the single column (owner 2026-10-04) — here, after
  // the column is guaranteed to exist; INSERT OR IGNORE keeps it idempotent.
  db.exec(`
    INSERT OR IGNORE INTO user_supervisors (user_id, supervisor_user_id, sort_order)
      SELECT id, supervisor_user_id, 0 FROM users
       WHERE supervisor_user_id IS NOT NULL AND supervisor_user_id <> id
  `);
  userCol("job_title",          "TEXT");  // free-text เช่น "พนักงานทั่วไปภายในร้าน"
  userCol("contract_end_date",  "TEXT");  // YYYY-MM-DD
  userCol("employment_status",  "TEXT");  // probation / permanent
  userCol("track_attendance",   "INTEGER NOT NULL DEFAULT 1");  // 0 = admin/exec doesn't clock in
  // Service-charge eligibility, decoupled from track_attendance (owner 2026-07-21):
  // 1 = ได้รับส่วนแบ่ง SVC (ค่าเริ่มต้น ทุกคนในสาขา รวมแอดมินที่ลงเวลา), 0 = ตัดออกจากกองกลาง SVC
  userCol("receives_service_charge", "INTEGER NOT NULL DEFAULT 1");
  userCol("hire_mode",          "TEXT");  // monthly / daily / hourly
  userCol("payment_method",     "TEXT");  // bank / cash
  userCol("driver_license_no",  "TEXT");
  userCol("manpower_type",      "TEXT");  // new / replacement
  userCol("department",         "TEXT");  // service / kitchen / management / other (ฝ่าย — owner 2026-10-02)
  // Self-onboarding gate: when 1, staff is allowed to edit their own
  // profile via /staff/persona/profile. Admin flips to 0 after they
  // confirm the data is complete (so staff can't change KYC fields).
  userCol("profile_self_edit_open", "INTEGER NOT NULL DEFAULT 1");
  // Face-scan opt-in photo URL (path under /uploads/face/<uuid>.jpg
  // when present). Optional — not all branches use face scan.
  userCol("face_photo_url",     "TEXT");
  userCol("photo_path",         "TEXT");      // staff profile photo (owner 2026-12-17): file under data/staff-photos, shown on the org chart
  // Group-insurance enrolment month (owner 2026-08-02): YYYY-MM the ฿350/month
  // SVC withholding starts from. Chosen by hand because enrolment isn't always on
  // the hire date (the owner waits for a cycle). NULL = not enrolled → no
  // deduction. The FT 3-month / PT 12-month window counts from THIS month.
  userCol("group_insurance_start_month", "TEXT");

  // One-time PII repair (owner 2026-07-13): the RECRUITA hire path stored the
  // candidate's national_id as an enc:v1: blob into users.national_id — but that
  // column is PLAINTEXT by design (national-ID login compares length=13; the
  // admin edit form validates max(20)). So RECRUITA hires couldn't be saved
  // ("invalid_body national_id"). Decrypt any encrypted value left in these
  // plaintext PII columns. Idempotent: once decrypted the LIKE no longer matches.
  {
    const uc = new Set((db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>).map((c) => c.name));
    for (const col of ["national_id", "tax_id", "sso_id"] as const) {
      if (!uc.has(col)) continue;
      const rows = db.prepare(`SELECT id, ${col} AS v FROM users WHERE ${col} LIKE 'enc:v1:%'`).all() as Array<{ id: number; v: string }>;
      const upd = db.prepare(`UPDATE users SET ${col} = ? WHERE id = ?`);
      for (const r of rows) {
        if (!isEncrypted(r.v)) continue;
        const plain = decryptSecret(r.v);
        // Only rewrite when we got a real plaintext back — never null out the
        // column on a decrypt miss (wrong key), which would lose the value.
        if (plain != null && !isEncrypted(plain)) upd.run(plain, r.id);
      }
    }
  }

  // Disciplinary warnings (TC-P §8).
  //   Severity ladder: verbal → written_1 → written_2 → final.
  //   acknowledged_method:
  //     'pin_explicit'  — staff entered correct PIN and tapped Acknowledge
  //     'auto_on_leave' — staff opened the warning, didn't ack, and
  //                       left the page. The client beforeunload
  //                       handler POSTs auto-ack so the warning is
  //                       counted as "seen + tacitly accepted".
  db.exec(`
    CREATE TABLE IF NOT EXISTS disciplinary_warnings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      issued_by_user_id INTEGER NOT NULL REFERENCES users(id),
      issued_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      severity TEXT NOT NULL CHECK (severity IN ('verbal','written_1','written_2','final')),
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      reason_category TEXT,
      evidence_filename TEXT,
      effective_date TEXT,
      acknowledged_at TEXT,
      acknowledged_method TEXT CHECK (acknowledged_method IN ('pin_explicit','auto_on_leave')),
      auto_ack_reason TEXT,
      ref_no TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_discipline_user_status
      ON disciplinary_warnings(user_id, acknowledged_at);
    CREATE INDEX IF NOT EXISTS idx_discipline_branch_issued
      ON disciplinary_warnings(branch_id, issued_at);
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS disciplinary_warning_views (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      warning_id INTEGER NOT NULL REFERENCES disciplinary_warnings(id) ON DELETE CASCADE,
      viewed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      ip TEXT,
      user_agent TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_discipline_view_warning
      ON disciplinary_warning_views(warning_id, viewed_at);
  `);

  // Validity window — added 2026-05-22. Lets the admin specify how
  // many months a warning stays "active" for the purposes of
  // escalation. After this many months past issued_at, the warning
  // is treated as expired and no longer counts toward "previous
  // offence within active window" calculations. NULL = no expiry
  // (warning is active indefinitely, legacy behavior).
  const dwCols = db.prepare("PRAGMA table_info(disciplinary_warnings)").all() as Array<{ name: string }>;
  const dwNames = new Set(dwCols.map((c) => c.name));
  if (!dwNames.has("validity_months")) {
    db.exec("ALTER TABLE disciplinary_warnings ADD COLUMN validity_months INTEGER");
  }
  // Admin can VOID a warning (owner 2026-10-04 — e.g. the app was down when someone
  // could not clock out). A voided warning stays on record but no longer counts
  // toward escalation, and the staff no longer sees it.
  // Each column is checked on its own so a half-applied migration heals on the next boot.
  if (!dwNames.has("voided_at")) db.exec("ALTER TABLE disciplinary_warnings ADD COLUMN voided_at TEXT");
  if (!dwNames.has("voided_by")) db.exec("ALTER TABLE disciplinary_warnings ADD COLUMN voided_by INTEGER REFERENCES users(id)");
  if (!dwNames.has("void_reason")) db.exec("ALTER TABLE disciplinary_warnings ADD COLUMN void_reason TEXT");

  // ─────────────────────────────────────────────────────────────
  // TC-A (Account management + RBAC) — 2026-05-14
  //
  //   users.role is widened from {admin,staff} to {super_admin,admin,
  //   staff} via an in-place column rewrite — the legacy CHECK
  //   constraint on the existing column doesn't include super_admin.
  //
  //   users.status — gates login. pending_invite means the row was
  //   created by an admin but the staff hasn't redeemed their invite
  //   link yet (so username/password/PIN aren't set).
  //
  //   invites — single-use, 7-day-TTL tokens admin generates to
  //   onboard new staff via LINE. Each row links to a user_id; opening
  //   the link in LINE captures the staff's LIFF userId and binds it
  //   back to the user.
  //
  //   emergency_credentials — admin-issued 24h-TTL username+password
  //   override so staff can log in without LINE in a pinch
  //   (phone dead, account locked, etc.). Once the staff logs in
  //   with one, it's marked used.
  //
  //   impersonation_log — every time super_admin or admin "logs in as"
  //   a staff for debugging, a row is appended. Required for
  //   defensible audit ("who did what" must distinguish the real
  //   actor from the impersonated session).
  // ─────────────────────────────────────────────────────────────

  // Widen users.role CHECK to include 'super_admin'. Existing rows
  // keep their value; only the constraint changes. Same in-place
  // technique used for bookings.status earlier.
  const userTableDdl = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='users'"
  ).get() as { sql: string } | undefined;
  if (userTableDdl && /CHECK\s*\(\s*role\s+IN\s*\([^)]*\)/i.test(userTableDdl.sql)
      && !/'super_admin'/.test(userTableDdl.sql)) {
    const userCols = db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>;
    const colList = userCols.map((c) => `"${c.name}"`).join(", ");
    const newDdl = userTableDdl.sql.replace(
      /CHECK\s*\(\s*role\s+IN\s*\([^)]+\)\s*\)/i,
      "CHECK (role IN ('super_admin','admin','staff'))"
    ).replace(
      // Match `CREATE TABLE [IF NOT EXISTS] (users|"users"|`users`)`
      // explicitly. The previous `["`]?users["`]?\b` pattern failed when
      // SQLite stored the DDL with quoted name — `\b` couldn't match
      // between two non-word chars (`"` and ` `), so regex backtracked
      // to leave the closing quote unconsumed, producing
      // `CREATE TABLE users_new" (...)` which throws "unrecognized token".
      /CREATE TABLE\s+(?:IF NOT EXISTS\s+)?(?:"users"|`users`|users)/i,
      "CREATE TABLE users_new"
    );
    db.exec("BEGIN");
    try {
      db.exec(newDdl);
      db.exec(`INSERT INTO users_new (${colList}) SELECT ${colList} FROM users`);
      db.exec("DROP TABLE users");
      db.exec("ALTER TABLE users_new RENAME TO users");
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }

  // users.status — gates login. 'active' is the default for legacy rows.
  const userColsForStatus = db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>;
  if (!userColsForStatus.some((c) => c.name === "status")) {
    db.exec("ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','pending_invite','disabled'))");
  }
  if (!userColsForStatus.some((c) => c.name === "last_login_at")) {
    db.exec("ALTER TABLE users ADD COLUMN last_login_at TEXT");
  }

  // 2026-05-28: extend users.status CHECK with 'resigned' so the
  // nightly resignation sweep can flip users when their approved
  // resignation's proposed_last_day has passed. Same rebuild pattern
  // used for users.role above — SQLite CHECK constraints are immutable
  // so the only way to widen is to clone the table.
  const userTableDdlForStatus = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='users'"
  ).get() as { sql: string } | undefined;
  if (userTableDdlForStatus
      && /CHECK\s*\(\s*status\s+IN\s*\([^)]*\)/i.test(userTableDdlForStatus.sql)
      && !/'resigned'/.test(userTableDdlForStatus.sql)) {
    const userCols2 = db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>;
    const colList = userCols2.map((c) => `"${c.name}"`).join(", ");
    const newDdl = userTableDdlForStatus.sql
      .replace(
        /CHECK\s*\(\s*status\s+IN\s*\([^)]+\)\s*\)/i,
        "CHECK (status IN ('active','pending_invite','disabled','resigned'))"
      )
      .replace(
      // Match `CREATE TABLE [IF NOT EXISTS] (users|"users"|`users`)`
      // explicitly. The previous `["`]?users["`]?\b` pattern failed when
      // SQLite stored the DDL with quoted name — `\b` couldn't match
      // between two non-word chars (`"` and ` `), so regex backtracked
      // to leave the closing quote unconsumed, producing
      // `CREATE TABLE users_new" (...)` which throws "unrecognized token".
      /CREATE TABLE\s+(?:IF NOT EXISTS\s+)?(?:"users"|`users`|users)/i,
      "CREATE TABLE users_new"
    );
    db.exec("BEGIN");
    try {
      db.exec(newDdl);
      db.exec(`INSERT INTO users_new (${colList}) SELECT ${colList} FROM users`);
      db.exec("DROP TABLE users");
      db.exec("ALTER TABLE users_new RENAME TO users");
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }

  // 2026-06-19: extend users.status CHECK with 'terminated' — the
  // involuntary-termination flow (เลิกจ้าง) flips a user to 'terminated'
  // (distinct from voluntary 'resigned' and admin 'disabled') so HR
  // reports can tell the three apart. Same clone-table rebuild pattern
  // as the 'resigned' widen above (SQLite CHECK constraints are
  // immutable). Placed AFTER the 'resigned' block so the DDL it reads
  // already carries the 4-value CHECK; explicit-alternation CREATE TABLE
  // match avoids the \b-vs-quote backtracking bug that broke prod
  // 2026-05-28.
  const userTableDdlForTerm = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='users'"
  ).get() as { sql: string } | undefined;
  if (userTableDdlForTerm
      && /CHECK\s*\(\s*status\s+IN\s*\([^)]*\)/i.test(userTableDdlForTerm.sql)
      && !/'terminated'/.test(userTableDdlForTerm.sql)) {
    const utCols = db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>;
    const colList = utCols.map((c) => `"${c.name}"`).join(", ");
    const newDdl = userTableDdlForTerm.sql
      .replace(
        /CHECK\s*\(\s*status\s+IN\s*\([^)]+\)\s*\)/i,
        "CHECK (status IN ('active','pending_invite','disabled','resigned','terminated'))"
      )
      .replace(
        /CREATE TABLE\s+(?:IF NOT EXISTS\s+)?(?:"users"|`users`|users)/i,
        "CREATE TABLE users_new"
      );
    // users is the parent of many FK columns (bookings.created_by,
    // payroll_lines, time_entries, etc.). With foreign_keys ON the DROP
    // would fail on existing child rows, so disable enforcement around
    // the swap — same pattern as the payroll_periods / mounjaro rebuilds.
    // PRAGMA is a no-op inside a transaction, so it must sit OUTSIDE the
    // BEGIN/COMMIT. Identical column copy preserves every id, so no
    // reference is orphaned. (This is the FK-safety the 'resigned' widen
    // above lacked — it only got away with it by being skipped on fresh
    // installs whose base schema already carries 'resigned'.)
    db.exec("PRAGMA foreign_keys = OFF");
    db.exec("BEGIN");
    try {
      db.exec(newDdl);
      db.exec(`INSERT INTO users_new (${colList}) SELECT ${colList} FROM users`);
      db.exec("DROP TABLE users");
      db.exec("ALTER TABLE users_new RENAME TO users");
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    } finally {
      db.exec("PRAGMA foreign_keys = ON");
    }
  }

  // 2026-05-30: widen time_entries_audit.action CHECK to include
  // 'cert-approve' and 'cert-reject'. The time-certification approve
  // route INSERTs into this audit table with action='cert-approve'
  // — under the legacy CHECK constraint that throws
  // SQLITE_CONSTRAINT_CHECK, the whole transaction rolls back, and
  // the admin sees "approve button doesn't work" because nothing
  // succeeded. Same CHECK-widening pattern as users.role/status above.
  //
  // The CREATE TABLE statement at the top of this function now has
  // the widened CHECK so fresh installs are correct; this block
  // upgrades existing prod tables in place.
  const auditTableDdl = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='time_entries_audit'"
  ).get() as { sql: string } | undefined;
  if (auditTableDdl
      && /CHECK\s*\(\s*action\s+IN\s*\([^)]*\)/i.test(auditTableDdl.sql)
      && !/'cert-approve'/.test(auditTableDdl.sql)) {
    const auditCols = db.prepare("PRAGMA table_info(time_entries_audit)").all() as Array<{ name: string }>;
    const colList = auditCols.map((c) => `"${c.name}"`).join(", ");
    const newDdl = auditTableDdl.sql
      .replace(
        /CHECK\s*\(\s*action\s+IN\s*\([^)]+\)\s*\)/i,
        "CHECK (action IN ('delete','edit','create','cert-approve','cert-reject'))"
      )
      .replace(
        // Same explicit-alternation pattern that fixed the 2026-05-28
        // users-table rebuild bug. `\b` against `"` is unreliable, so
        // enumerate quoted / backticked / bare names explicitly.
        /CREATE TABLE\s+(?:IF NOT EXISTS\s+)?(?:"time_entries_audit"|`time_entries_audit`|time_entries_audit)/i,
        "CREATE TABLE time_entries_audit_new"
      );
    db.exec("BEGIN");
    try {
      db.exec(newDdl);
      db.exec(`INSERT INTO time_entries_audit_new (${colList}) SELECT ${colList} FROM time_entries_audit`);
      db.exec("DROP TABLE time_entries_audit");
      db.exec("ALTER TABLE time_entries_audit_new RENAME TO time_entries_audit");
      // Re-create the index — DROP TABLE drops it implicitly.
      db.exec("CREATE INDEX IF NOT EXISTS idx_time_audit_created ON time_entries_audit(created_at)");
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }

  // resigned_at — ISO timestamp the cron stamped when it flipped the
  // user's status to 'resigned'. Used by the 1-year purge sweep to
  // pick rows up for deletion. NULL for users who haven't gone
  // through the resignation flow.
  // Defensive try/catch around ALTER — if the column was added by a
  // manual SQL fix on prod (and the PRAGMA cache is stale for any
  // reason), the "duplicate column name" error is benign and we
  // swallow it so boot doesn't loop-crash. Any other error rethrows.
  const userColsForResign = db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>;
  if (!userColsForResign.some((c) => c.name === "resigned_at")) {
    try {
      db.exec("ALTER TABLE users ADD COLUMN resigned_at TEXT");
    } catch (e) {
      if (!String(e).includes("duplicate column")) throw e;
    }
  }

  // terminated_at — ISO ts stamped when the termination sweep flips a
  // user to 'terminated'. Parallel to resigned_at; the 1-year purge
  // sweep treats both the same so payroll back-references survive a
  // full tax-year close. (owner 2026-06-19 — involuntary termination.)
  const userColsForTerm = db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>;
  if (!userColsForTerm.some((c) => c.name === "terminated_at")) {
    try {
      db.exec("ALTER TABLE users ADD COLUMN terminated_at TEXT");
    } catch (e) {
      if (!String(e).includes("duplicate column")) throw e;
    }
  }

  // termination_records — involuntary-termination (เลิกจ้าง) cases.
  // Distinct from the staff-initiated resignation_requests: admin
  // creates these, severance is computed from tenure (พรบ.คุ้มครอง
  // แรงงาน ม.118), and a 'scheduled' record locks the account to
  // status='terminated' on effective_date via the nightly cron sweep.
  // No staff submission, no approval chain — the admin owns the call.
  db.exec(`
    CREATE TABLE IF NOT EXISTS termination_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      branch_id INTEGER REFERENCES branches(id),
      termination_type TEXT NOT NULL
        CHECK (termination_type IN ('probation_fail','just_cause','no_cause','contract_end')),
      reason TEXT NOT NULL,
      evidence_filename TEXT,
      effective_date TEXT NOT NULL,               -- YYYY-MM-DD last working day
      tenure_days INTEGER,                         -- hire_date → effective_date snapshot
      severance_days INTEGER NOT NULL DEFAULT 0,
      severance_amount REAL NOT NULL DEFAULT 0,
      severance_auto INTEGER NOT NULL DEFAULT 1,   -- 0 = admin overrode the figure
      status TEXT NOT NULL DEFAULT 'scheduled'
        CHECK (status IN ('scheduled','executed','cancelled')),
      ref_no TEXT,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      executed_at TEXT,
      cancelled_at TEXT,
      cancelled_by INTEGER REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_termination_user ON termination_records(user_id);
    CREATE INDEX IF NOT EXISTS idx_termination_sweep ON termination_records(status, effective_date);
  `);

  // Promote the bootstrap 'admin' account to super_admin so the
  // setup wizard / role grants have a starting point. Idempotent
  // (only runs when nobody is currently super_admin).
  const hasSuperAdmin = (db.prepare(
    "SELECT COUNT(*) AS n FROM users WHERE role = 'super_admin'"
  ).get() as { n: number }).n;
  if (hasSuperAdmin === 0) {
    db.prepare(
      "UPDATE users SET role = 'super_admin' WHERE username = 'admin'"
    ).run();
  }

  // Invites — single-use tokens admin generates to onboard new staff.
  db.exec(`
    CREATE TABLE IF NOT EXISTS invites (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      kind TEXT NOT NULL DEFAULT 'onboard' CHECK (kind IN ('onboard','reset','rebind_line'))
    );
    CREATE INDEX IF NOT EXISTS idx_invites_user ON invites(user_id);
    CREATE INDEX IF NOT EXISTS idx_invites_token ON invites(token);
  `);

  // Emergency credentials — 24h temporary login override.
  db.exec(`
    CREATE TABLE IF NOT EXISTS emergency_credentials (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      temp_username TEXT NOT NULL UNIQUE,
      temp_password_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_by INTEGER NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      revoked_at TEXT,
      revoke_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_emergency_user ON emergency_credentials(user_id);
    CREATE INDEX IF NOT EXISTS idx_emergency_temp_username ON emergency_credentials(temp_username);
  `);

  // Impersonation log — non-deletable audit trail. Every "log in as"
  // by super_admin or admin appends a row at start + closes on stop.
  db.exec(`
    CREATE TABLE IF NOT EXISTS impersonation_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      impersonator_id INTEGER NOT NULL REFERENCES users(id),
      target_user_id INTEGER NOT NULL REFERENCES users(id),
      started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      ended_at TEXT,
      reason TEXT,
      ip TEXT,
      user_agent TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_impersonation_active
      ON impersonation_log(impersonator_id, ended_at)
      WHERE ended_at IS NULL;
  `);

  // Employee health check-ups — food-handler medical certificate
  // (แบบ ส.ณ.11 / ผู้สัมผัสอาหาร). One row per certificate; the
  // per-disease checklist is stored as JSON in items_json so the
  // reference item list can evolve without a migration. We keep full
  // history (multiple rows per user); the UI shows the latest by
  // checkup_date and derives valid/expiring/expired from expiry_date.
  db.exec(`
    CREATE TABLE IF NOT EXISTS health_checkups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      branch_id INTEGER REFERENCES branches(id),
      checkup_date TEXT NOT NULL,
      expiry_date TEXT,
      clinic_name TEXT,
      doctor_name TEXT,
      cert_no TEXT,
      overall_result TEXT NOT NULL DEFAULT 'pass'
        CHECK (overall_result IN ('pass','fail','conditional')),
      items_json TEXT,
      attachment_url TEXT,
      notes TEXT,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_health_checkups_user
      ON health_checkups(user_id, checkup_date DESC);
    CREATE INDEX IF NOT EXISTS idx_health_checkups_branch
      ON health_checkups(branch_id);
  `);

  // 2026-06-04: occupational-health exam type (owner). Classifies each
  // employee health record into one of the post-hire exam categories:
  //   'periodic'        — ตรวจประจำปี (the existing ส.ณ.11 food-handler cert
  //                       is a periodic exam → existing rows default here)
  //   'pre_placement'   — ก่อนเริ่มงาน ตามปัจจัยเสี่ยงของตำแหน่ง
  //   'return_to_work'  — ประเมินกลับเข้าทำงานหลังพัก
  // (Pre-employment lives in RECRUITA, before the person is an employee.)
  const hcCols = db.prepare("PRAGMA table_info(health_checkups)")
    .all() as Array<{ name: string }>;
  if (!hcCols.some((c) => c.name === "exam_type")) {
    db.exec("ALTER TABLE health_checkups ADD COLUMN exam_type TEXT NOT NULL DEFAULT 'periodic'");
  }

  // ══════════════════════════════════════════════════════════════════
  // Mounjaro Employee Wellness — phase 2 (clinical data, owner 2026-06-04)
  //
  // SQLite has no row-level security, so isolation is enforced in the
  // application gateway (src/lib/mounjaro-db.ts) + audited + tested.
  // Access model (locked in docs/mounjaro-integration-plan.md §14):
  //   • employee   → only their own rows (via enrollment_id)
  //   • doctor     → only patients where attending_doctor_id = self,
  //                  unlocked by their license_no
  //   • nurse      → NO clinical view (this phase)
  //   • super_admin/HR → aggregate stats only, never raw clinical rows
  // JSON columns are TEXT (no jsonb). Soft-delete via deleted_at so the
  // medical record survives a PDPA erasure (kept under lawful basis).
  // ══════════════════════════════════════════════════════════════════

  // Clinical access flags on users (super_admin grants; pattern mirrors
  // can_view_payroll). userCol() is idempotent (PRAGMA-guarded).
  userCol("clinical_role", "TEXT");                 // 'doctor' | 'nurse' | NULL
  userCol("license_no", "TEXT");                    // professional license (unlock gate)
  userCol("is_hr_analytics", "INTEGER NOT NULL DEFAULT 0");
  // ประชุมผู้บริหาร (owner 2026-09-02): a per-person permanent exemption from
  // เบี้ยประชุม — an exec who attends but is not paid the meeting allowance.
  userCol("meeting_fee_exempt", "INTEGER NOT NULL DEFAULT 0");
  // ผู้บริหารระดับสูง (owner 2026-09-25): a manually-assigned C-level flag. Not a
  // permission — only powers the "C-level" quick-select chip in the exec-meeting
  // invitee picker (and future exec-only broadcasts). Independent of role and of
  // meeting_fee_exempt.
  userCol("is_c_level", "INTEGER NOT NULL DEFAULT 0");
  // ผู้บริหารสูงสุด (owner 2026-11-26): one approval from this person is enough where the rule says "2 executives or the top executive".
  userCol("is_top_exec", "INTEGER NOT NULL DEFAULT 0");

  db.exec(`
    CREATE TABLE IF NOT EXISTS mounjaro_enrollments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','active','withdrawn','completed')),
      enrolled_at TEXT, completed_at TEXT,
      consent_signed_at TEXT, consent_version TEXT,
      withdrawn_reason TEXT,
      portal_erased_at TEXT,                  -- PDPA soft-delete (portal side)
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(employee_id)
    );

    CREATE TABLE IF NOT EXISTS mounjaro_patients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      enrollment_id INTEGER NOT NULL UNIQUE
        REFERENCES mounjaro_enrollments(id) ON DELETE CASCADE,
      attending_doctor_id INTEGER REFERENCES users(id),  -- เจ้าของไข้
      hn TEXT,                                  -- จากระบบแอทโฮมคลินิก (กรอกมือ)
      baseline_json TEXT,
      comorbidities_json TEXT,
      contraindications_json TEXT,
      medications_json TEXT,
      notes TEXT, start_date TEXT,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT,
      deleted_at TEXT
    );

    CREATE TABLE IF NOT EXISTS mounjaro_visits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_id INTEGER NOT NULL REFERENCES mounjaro_patients(id) ON DELETE CASCADE,
      date TEXT,
      dose REAL CHECK (dose IN (2.5,5,7.5,10,12.5,15)),
      weight REAL, bp TEXT, hr INTEGER, hba1c REAL, fbs REAL, waist REAL,
      side_effects_json TEXT,
      hypo_count INTEGER,
      adherence TEXT CHECK (adherence IN ('full','missed1','missed2','held')),
      decision TEXT CHECK (decision IN ('maintain','increase','decrease','hold')),
      next_visit TEXT, notes TEXT,
      entered_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS mounjaro_self_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      enrollment_id INTEGER NOT NULL
        REFERENCES mounjaro_enrollments(id) ON DELETE CASCADE,
      date TEXT, weight REAL, injection_done INTEGER,
      side_effect_diary_json TEXT, notes_for_doctor TEXT,
      doctor_reply TEXT, replied_by INTEGER REFERENCES users(id), replied_at TEXT,
      logged_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS mounjaro_audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      action TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id INTEGER,
      ip_address TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS mounjaro_consent_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      version TEXT NOT NULL UNIQUE,
      body TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- Exercise log (owner #11-16, 2026-06-06). One row per activity the
    -- participant self-records (multiple per day allowed). met/level are
    -- snapshotted from exerciseCatalog at log time so historical rows are
    -- stable even if the catalog changes. kcal_est is NULL when we have no
    -- baseline weight (shown as "—", never invented).
    CREATE TABLE IF NOT EXISTS mounjaro_exercise_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      enrollment_id INTEGER NOT NULL
        REFERENCES mounjaro_enrollments(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      activity_id TEXT NOT NULL,
      level TEXT NOT NULL,
      duration_min INTEGER NOT NULL,
      met REAL NOT NULL,
      rpe INTEGER NOT NULL,
      kcal_est REAL,
      source TEXT NOT NULL DEFAULT 'self-select',
      logged_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_mj_enroll_employee ON mounjaro_enrollments(employee_id);
    CREATE INDEX IF NOT EXISTS idx_mj_patient_doctor  ON mounjaro_patients(attending_doctor_id);
    CREATE INDEX IF NOT EXISTS idx_mj_visit_patient   ON mounjaro_visits(patient_id);
    CREATE INDEX IF NOT EXISTS idx_mj_selflog_enroll  ON mounjaro_self_logs(enrollment_id);
    CREATE INDEX IF NOT EXISTS idx_mj_exlog_enroll    ON mounjaro_exercise_logs(enrollment_id, date DESC);
    CREATE INDEX IF NOT EXISTS idx_mj_audit_user      ON mounjaro_audit_log(user_id, created_at DESC);

    -- HR / management aggregate view — NO row identifies a person.
    DROP VIEW IF EXISTS mounjaro_program_stats;
    CREATE VIEW mounjaro_program_stats AS
      SELECT
        (SELECT COUNT(*) FROM mounjaro_enrollments) AS total_enrolled,
        (SELECT COUNT(*) FROM mounjaro_enrollments WHERE status='active') AS active_count,
        (SELECT COUNT(*) FROM mounjaro_enrollments WHERE status='pending') AS pending_count,
        (SELECT COUNT(*) FROM mounjaro_enrollments WHERE status='withdrawn') AS withdrawn_count,
        (SELECT COUNT(*) FROM mounjaro_enrollments WHERE status='completed') AS completed_count;
  `);

  // Seed a default active consent version if none exists (super_admin can
  // add new versions later; a version bump forces re-consent).
  const hasMjConsent = db.prepare("SELECT 1 FROM mounjaro_consent_versions LIMIT 1").get();
  if (!hasMjConsent) {
    db.prepare("INSERT INTO mounjaro_consent_versions (version, body, active) VALUES ('v1', ?, 1)").run(
      "ข้าพเจ้ายินยอมเข้าร่วมโครงการ Mounjaro Employee Wellness โดยสมัครใจ และยินยอมให้แพทย์/พยาบาล IKIGAI MediHealth (AT HOME CLINIC) เก็บรวบรวม ใช้ และประมวลผลข้อมูลสุขภาพของข้าพเจ้า (น้ำหนัก ผลตรวจ อาการข้างเคียง ฯลฯ) เพื่อการดูแลรักษาและติดตามผลภายใต้โครงการนี้เท่านั้น\n\n" +
      "• ข้อมูลสุขภาพถือเป็นข้อมูลส่วนบุคคลอ่อนไหวตาม พ.ร.บ.คุ้มครองข้อมูลส่วนบุคคล (PDPA)\n" +
      "• เฉพาะแพทย์เจ้าของไข้เท่านั้นที่เข้าถึงข้อมูลการรักษาของข้าพเจ้าได้ ทุกการเข้าถึงถูกบันทึก\n" +
      "• ฝ่ายบุคคล/ผู้บริหารเห็นเพียงสถิติภาพรวม ไม่เห็นข้อมูลรายบุคคล\n" +
      "• ข้าพเจ้าสามารถขอออกจากโครงการ ขอดู หรือขอลบข้อมูลในพอร์ทัลได้ทุกเมื่อ (เวชระเบียนคลินิกเก็บตามที่กฎหมายกำหนด)\n" +
      "• ข้าพเจ้าเข้าใจว่ายา Tirzepatide (Mounjaro) ต้องใช้ภายใต้การดูแลของแพทย์ และอาจมีผลข้างเคียง"
    );
  }

  // Daily self-log extras (2026-06-05): vitals + a food/exercise diary so
  // participants can log every day (not only at clinic visits) and the
  // data can feed the progress chart. PRAGMA-guarded ALTERs — the table
  // is created above via CREATE TABLE IF NOT EXISTS which never adds
  // columns to an already-existing table.
  {
    const slCols = new Set(
      (db.prepare("PRAGMA table_info(mounjaro_self_logs)").all() as Array<{ name: string }>)
        .map((c) => c.name)
    );
    if (!slCols.has("bp")) db.exec("ALTER TABLE mounjaro_self_logs ADD COLUMN bp TEXT");
    if (!slCols.has("hr")) db.exec("ALTER TABLE mounjaro_self_logs ADD COLUMN hr INTEGER");
    if (!slCols.has("fbs")) db.exec("ALTER TABLE mounjaro_self_logs ADD COLUMN fbs REAL");
    if (!slCols.has("diary")) db.exec("ALTER TABLE mounjaro_self_logs ADD COLUMN diary TEXT");
  }

  // Consent "last updated" timestamp (2026-06-05): the editor shows
  // "อัปเดตล่าสุดเมื่อวันที่ …" instead of a vN label. Versions are kept
  // internally (re-consent logic compares them) but not surfaced.
  {
    const cvCols = new Set(
      (db.prepare("PRAGMA table_info(mounjaro_consent_versions)").all() as Array<{ name: string }>)
        .map((c) => c.name)
    );
    if (!cvCols.has("updated_at")) db.exec("ALTER TABLE mounjaro_consent_versions ADD COLUMN updated_at TEXT");
  }

  // Doctor-invite flow (owner 2026-06-06): enrollment is now always
  // initiated by a doctor. The employee CANNOT self-enroll; they can
  // only confirm an invitation sent by the attending doctor.
  //   invited_by_doctor_id — who sent the invite
  //   invited_at           — when the invite was sent
  //   employee_confirmed_at — when the employee accepted
  // An enrollment without employee_confirmed_at is "waiting for employee
  // to confirm". Only confirmed enrollments show in the doctor's intake
  // list. This removes the need for a self-enroll banner on the staff
  // portal.
  {
    const enrCols2 = new Set(
      (db.prepare("PRAGMA table_info(mounjaro_enrollments)").all() as Array<{ name: string }>)
        .map((c) => c.name)
    );
    if (!enrCols2.has("invited_by_doctor_id"))
      db.exec("ALTER TABLE mounjaro_enrollments ADD COLUMN invited_by_doctor_id INTEGER REFERENCES users(id)");
    if (!enrCols2.has("invited_at"))
      db.exec("ALTER TABLE mounjaro_enrollments ADD COLUMN invited_at TEXT");
    if (!enrCols2.has("employee_confirmed_at"))
      db.exec("ALTER TABLE mounjaro_enrollments ADD COLUMN employee_confirmed_at TEXT");
  }

  // ══════════════════════════════════════════════════════════════════
  // Health module — facility config + exam PDF + leave-approval (2026-06-05)
  // ──────────────────────────────────────────────────────────────────
  // health_facilities — the company's contracted health-consulting clinic
  // (was hardcoded "AT HOME CLINIC" everywhere). Admin maintains name +
  // license + address; the self-portal, consent text and clinical UI pull
  // the default facility instead of a literal string. Multiple rows are
  // supported (is_default flags the one used by default).
  db.exec(`
    CREATE TABLE IF NOT EXISTS health_facilities (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      license_no TEXT,
      address TEXT,
      logo_path TEXT,                          -- public path, e.g. /ahc-logo.png
      is_default INTEGER NOT NULL DEFAULT 0,   -- exactly one row = 1
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT
    );
  `);
  // Seed the company's facility once (owner 2026-06-05): แอทโฮมคลินิกเวชกรรม
  // สาขาบ่อวิน, ใบอนุญาตประกอบกิจการสถานพยาบาลเลขที่ 20101005164. Address left
  // blank for the admin to fill. Guarded by "no rows yet" so it never
  // overwrites later admin edits.
  const hasFacility = db.prepare("SELECT 1 FROM health_facilities LIMIT 1").get();
  if (!hasFacility) {
    db.prepare(`
      INSERT INTO health_facilities (name, license_no, address, logo_path, is_default)
      VALUES (?, ?, NULL, ?, 1)
    `).run("แอทโฮมคลินิกเวชกรรม สาขาบ่อวิน", "20101005164", "/ahc-logo.png");
  }

  // health_checkups: attach the actual exam PDF/image (owner 2026-06-05).
  // The legacy attachment_url (a Drive link) stays for back-compat; new
  // uploads land in file_path (+ file_mime) served via an auth-gated route.
  {
    const hc2 = new Set(
      (db.prepare("PRAGMA table_info(health_checkups)").all() as Array<{ name: string }>)
        .map((c) => c.name)
    );
    if (!hc2.has("file_path")) db.exec("ALTER TABLE health_checkups ADD COLUMN file_path TEXT");
    if (!hc2.has("file_mime")) db.exec("ALTER TABLE health_checkups ADD COLUMN file_mime TEXT");
  }

  // mounjaro_enrollments: doctor-approved withdraw/erase (owner 2026-06-05).
  // Leaving the program or erasing portal data is no longer immediate — the
  // employee files a request (pending_action), the attending doctor
  // approves, and only then is withdrawSelf/eraseMyData executed.
  {
    const enrCols = new Set(
      (db.prepare("PRAGMA table_info(mounjaro_enrollments)").all() as Array<{ name: string }>)
        .map((c) => c.name)
    );
    if (!enrCols.has("pending_action")) db.exec("ALTER TABLE mounjaro_enrollments ADD COLUMN pending_action TEXT"); // 'withdraw' | 'erase' | NULL
    if (!enrCols.has("pending_action_reason")) db.exec("ALTER TABLE mounjaro_enrollments ADD COLUMN pending_action_reason TEXT");
    if (!enrCols.has("pending_action_at")) db.exec("ALTER TABLE mounjaro_enrollments ADD COLUMN pending_action_at TEXT");
  }

  // Annual health check-up programme — phase 2 schema (docs/annual-checkup-plan.md). Isolated from the rest of the boot: a
  // failure here must never stop the clock-in system from starting, and it is idempotent so the next boot retries.
  try { ensureAnnualCheckupSchema(db); } catch (e) { console.error("[migrate] annual check-up schema failed:", e); }
  try { ensureHealthReportSchema(db); } catch (e) { console.error("[migrate] health report schema failed:", e); }

  // ══════════════════════════════════════════════════════════════════
  // RBAC — บทบาท/สิทธิ์การเข้าถึงโมดูล (2026-06-04)
  // ──────────────────────────────────────────────────────────────────
  // Generic, owner-definable roles that grant access to admin MODULES
  // (PERSONA / RESERVA / RECRUITA / INSIGNA / ASCENDA). Layered ADDITIVELY
  // on top of the existing role/branch gates so nobody loses access:
  //   • super_admin   → bypasses everything (god) — never needs a role.
  //   • legacy admins → keep entering the console; backfilled with the
  //                     "ผู้ดูแลระบบ (ทุกโมดูล)" system role so the new
  //                     module gates don't bite them.
  //   • staff         → no roles = no admin access (unchanged). Assign a
  //                     role to grant specific module access.
  // Payroll (can_view_payroll), clinical (clinical_role + license_no) and
  // HR-aggregate (is_hr_analytics) keep their dedicated grants — those are
  // PDPA-sensitive and stay where they are. The role catalog lives in
  // src/lib/rbac.ts (shared with the UI). userCan() lives in auth.ts.
  // ══════════════════════════════════════════════════════════════════
  db.exec(`
    CREATE TABLE IF NOT EXISTS rbac_roles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT UNIQUE,                          -- stable key for system roles; NULL for custom
      name TEXT NOT NULL,
      description TEXT,
      is_system INTEGER NOT NULL DEFAULT 0,     -- 1 = seeded, cannot be deleted
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS rbac_role_permissions (
      role_id INTEGER NOT NULL REFERENCES rbac_roles(id) ON DELETE CASCADE,
      permission_key TEXT NOT NULL,
      PRIMARY KEY (role_id, permission_key)
    );
    CREATE TABLE IF NOT EXISTS rbac_user_roles (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role_id INTEGER NOT NULL REFERENCES rbac_roles(id) ON DELETE CASCADE,
      assigned_by INTEGER REFERENCES users(id),
      assigned_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, role_id)
    );
    CREATE INDEX IF NOT EXISTS idx_rbac_uroles_user ON rbac_user_roles(user_id);
    CREATE INDEX IF NOT EXISTS idx_rbac_rperms_role ON rbac_role_permissions(role_id);
  `);

  // First-run seed + backfill. Guarded by the existence of the system
  // role: it runs EXACTLY ONCE (when the role is first created), so any
  // later edits/removals the owner makes in the UI stick across reboots.
  const legacyAdminRole = db.prepare(
    "SELECT id FROM rbac_roles WHERE key = 'legacy_admin'"
  ).get() as { id: number } | undefined;
  if (!legacyAdminRole) {
    const info = db.prepare(
      "INSERT INTO rbac_roles (key, name, description, is_system) VALUES ('legacy_admin', ?, ?, 1)"
    ).run(
      "ผู้ดูแลระบบ (ทุกโมดูล)",
      "บทบาทระบบ — เข้าถึงทุกโมดูลผู้ดูแล (PERSONA / RESERVA / RECRUITA / INSIGNA / ASCENDA / ACCOUNTA) เทียบเท่าผู้ดูแลเดิม"
    );
    const roleId = Number(info.lastInsertRowid);
    // All module permissions (must match RBAC_PERMISSION_KEYS in lib/rbac.ts).
    for (const perm of [
      "persona.manage", "reserva.manage", "recruita.access",
      "insigna.view", "ascenda.view", "accounta.manage"
    ]) {
      db.prepare(
        "INSERT OR IGNORE INTO rbac_role_permissions (role_id, permission_key) VALUES (?, ?)"
      ).run(roleId, perm);
    }
    // Backfill: every current non-super_admin who passes requireAdmin
    // (role='admin' with at least one admin branch) gets the all-modules
    // role — so their effective access is identical post-migration.
    // super_admin is excluded (it bypasses RBAC entirely).
    db.prepare(`
      INSERT OR IGNORE INTO rbac_user_roles (user_id, role_id, assigned_by)
      SELECT u.id, ?, NULL
      FROM users u
      WHERE u.role = 'admin'
        AND EXISTS (
          SELECT 1 FROM user_branches ub
          WHERE ub.user_id = u.id AND ub.is_admin = 1
        )
    `).run(roleId);
  }

  // ── One-time backfill of module permissions added AFTER the initial
  // legacy_admin seed ────────────────────────────────────────────────
  // The seed block above runs only when legacy_admin is first created, so
  // permissions shipped in later releases (e.g. accounta.manage, 2026-06-16,
  // when FEASIBILITY moved behind requirePermission) would never reach
  // existing installs — every current full-admin would silently lose the
  // module. Backfill each new key EXACTLY ONCE (tracked per-key) so a later
  // owner removal in the role UI still sticks across reboots.
  db.exec(`
    CREATE TABLE IF NOT EXISTS rbac_perm_backfills (
      permission_key TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  const legacyRoleForBackfill = db.prepare(
    "SELECT id FROM rbac_roles WHERE key = 'legacy_admin'"
  ).get() as { id: number } | undefined;
  if (legacyRoleForBackfill) {
    for (const perm of ["accounta.manage", "ir.manage", "reporta.manage"]) {
      const already = db.prepare(
        "SELECT 1 FROM rbac_perm_backfills WHERE permission_key = ?"
      ).get(perm);
      if (!already) {
        db.prepare(
          "INSERT OR IGNORE INTO rbac_role_permissions (role_id, permission_key) VALUES (?, ?)"
        ).run(legacyRoleForBackfill.id, perm);
        db.prepare(
          "INSERT OR IGNORE INTO rbac_perm_backfills (permission_key) VALUES (?)"
        ).run(perm);
      }
    }
  }

  // ── INVENTA — clinic stock-count module ──────────────────────────
  // Per-branch drug/equipment inventory. Items live in a physical grid
  // (row A–E × col 1–6) with a pick-frequency colour (R rare / Y med /
  // G frequent) so the bin code "D4R" helps new staff find things.
  // unit_cost is always per *smallest* unit (e.g. per tablet) — derived
  // from a purchase price ÷ total smallest-unit qty so order rounds can
  // be costed even when bills quote packs/strips. Expiry is out of
  // scope for v1 (APSX is the system of record for that).
  db.exec(`
    CREATE TABLE IF NOT EXISTS inventa_suppliers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER REFERENCES branches(id),
      name TEXT NOT NULL,
      order_cycle TEXT,
      lead_time TEXT,
      contact TEXT,
      note TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_inventa_suppliers_branch
      ON inventa_suppliers(branch_id);

    CREATE TABLE IF NOT EXISTS inventa_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER REFERENCES branches(id),
      item_code TEXT,
      barcode TEXT,
      name TEXT NOT NULL,
      generic_name TEXT,
      cgd_code TEXT,
      category TEXT,
      item_type TEXT NOT NULL DEFAULT 'drug'
        CHECK (item_type IN ('drug','equipment')),
      unit TEXT,
      unit_cost REAL NOT NULL DEFAULT 0,
      last_purchase_price REAL,
      last_purchase_units REAL,
      price_opd REAL,
      price_ipd REAL,
      price_uc REAL,
      supplier_id INTEGER REFERENCES inventa_suppliers(id),
      grid_row TEXT,
      grid_col INTEGER,
      pick_freq TEXT CHECK (pick_freq IN ('R','Y','G')),
      safety_stock INTEGER NOT NULL DEFAULT 50,
      current_qty INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_inventa_items_branch
      ON inventa_items(branch_id, active);
    CREATE INDEX IF NOT EXISTS idx_inventa_items_barcode
      ON inventa_items(barcode);

    CREATE TABLE IF NOT EXISTS inventa_counts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER REFERENCES branches(id),
      count_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open','submitted')),
      note TEXT,
      counted_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      submitted_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_inventa_counts_branch
      ON inventa_counts(branch_id, count_date DESC);

    CREATE TABLE IF NOT EXISTS inventa_count_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      count_id INTEGER NOT NULL REFERENCES inventa_counts(id) ON DELETE CASCADE,
      item_id INTEGER NOT NULL REFERENCES inventa_items(id),
      prev_qty INTEGER,
      counted_qty INTEGER,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_inventa_count_lines_count
      ON inventa_count_lines(count_id);

    CREATE TABLE IF NOT EXISTS inventa_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER REFERENCES branches(id),
      status TEXT NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft','sent','approved','received','cancelled')),
      note TEXT,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      sent_at TEXT,
      approved_by INTEGER REFERENCES users(id),
      approved_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_inventa_orders_branch
      ON inventa_orders(branch_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS inventa_order_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES inventa_orders(id) ON DELETE CASCADE,
      item_id INTEGER NOT NULL REFERENCES inventa_items(id),
      supplier_id INTEGER REFERENCES inventa_suppliers(id),
      qty_on_hand INTEGER,
      suggested_qty INTEGER,
      order_qty INTEGER NOT NULL DEFAULT 0,
      unit_cost_at_order REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_inventa_order_lines_order
      ON inventa_order_lines(order_id);

    -- Purchase-order edit audit (owner 2026-06-07). When an admin/creator
    -- edits a 'sent' PO (qty change / add / remove line) or sends an
    -- 'approved' PO back for correction, we record who + before/after so
    -- there's a trail. PIN-gated at the API; this is the log half.
    CREATE TABLE IF NOT EXISTS inventa_order_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES inventa_orders(id) ON DELETE CASCADE,
      admin_id INTEGER NOT NULL REFERENCES users(id),
      action TEXT NOT NULL,            -- 'edit' | 'send_back'
      before_json TEXT NOT NULL,
      after_json TEXT NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_inventa_order_audit_order
      ON inventa_order_audit(order_id, created_at DESC);

    -- Waste log (owner 2026-09-22): a record of stock lost to spoilage/expiry/
    -- breakage etc. LOG-ONLY — it never touches inventa_items.current_qty, so it
    -- can't clash with the stock-count flow. item name/unit/cost are snapshotted
    -- so a historical entry keeps its value even if the item changes later.
    CREATE TABLE IF NOT EXISTS inventa_waste (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER REFERENCES branches(id),
      item_id INTEGER REFERENCES inventa_items(id),
      item_name TEXT NOT NULL,
      unit TEXT,
      unit_cost REAL NOT NULL DEFAULT 0,
      qty REAL NOT NULL,
      reason TEXT NOT NULL DEFAULT 'other'
        CHECK (reason IN ('expired','damaged','spoiled','spill','prep_loss','contaminated','recall','lost','other')),
      note TEXT,
      photo_path TEXT,
      wasted_on TEXT NOT NULL,
      logged_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_inventa_waste_branch
      ON inventa_waste(branch_id, wasted_on DESC);
  `);

  // Evidence photo on a waste entry (owner 2026-09-22). Added after the table so
  // a DB created by the first waste release (no photo_path) gets the column too.
  {
    const wCols = new Set(
      (db.prepare("PRAGMA table_info(inventa_waste)").all() as Array<{ name: string }>).map((c) => c.name)
    );
    if (!wCols.has("photo_path")) {
      db.exec("ALTER TABLE inventa_waste ADD COLUMN photo_path TEXT");
    }
  }

  // Public share token for the supplier-facing PO PDF (owner 2026-06-08).
  // A random token lets a supplier open the PDF (no login, cost hidden)
  // from a link the owner forwards. Generated lazily on first use.
  {
    const ordCols = new Set(
      (db.prepare("PRAGMA table_info(inventa_orders)").all() as Array<{ name: string }>).map((c) => c.name)
    );
    if (!ordCols.has("public_token")) {
      db.exec("ALTER TABLE inventa_orders ADD COLUMN public_token TEXT");
    }
  }

  // Widen inventa_orders.status to track the full procurement flow (owner
  // 2026-06-08): + 'paid','shipping','returned'; + payment_method ('cash'
  // |'credit'). SQLite can't ALTER a CHECK, so rebuild the table — SAFE
  // pattern (explicit alternations, NOT \b-regex; mirrors the inventa_
  // lookups rebuild). Idempotent: only runs while the old CHECK is live.
  {
    const ordSql = (db.prepare(
      "SELECT sql FROM sqlite_master WHERE type='table' AND name='inventa_orders'"
    ).get() as { sql: string } | undefined)?.sql ?? "";
    if (ordSql && !ordSql.includes("'shipping'")) {
      // FK is ON (top of file): a DROP TABLE inventa_orders would do an
      // implicit DELETE that CASCADE-deletes inventa_order_lines +
      // inventa_order_audit. Turn FK OFF around the swap (must be OUTSIDE
      // the txn or it's a no-op) — same pattern as the messaging_channels
      // rebuild above. Order ids are preserved so the children stay valid;
      // FK is restored in finally.
      db.exec("PRAGMA foreign_keys = OFF");
      try {
      db.transaction(() => {
        db.exec(`
          CREATE TABLE inventa_orders_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            branch_id INTEGER REFERENCES branches(id),
            status TEXT NOT NULL DEFAULT 'draft'
              CHECK (status IN ('draft','sent','approved','paid','shipping','received','returned','cancelled')),
            note TEXT,
            created_by INTEGER REFERENCES users(id),
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            sent_at TEXT,
            approved_by INTEGER REFERENCES users(id),
            approved_at TEXT,
            public_token TEXT,
            payment_method TEXT
          );
          INSERT INTO inventa_orders_new
            (id, branch_id, status, note, created_by, created_at, sent_at, approved_by, approved_at, public_token)
            SELECT id, branch_id, status, note, created_by, created_at, sent_at, approved_by, approved_at, public_token
            FROM inventa_orders;
          DROP TABLE inventa_orders;
          ALTER TABLE inventa_orders_new RENAME TO inventa_orders;
          CREATE INDEX IF NOT EXISTS idx_inventa_orders_branch
            ON inventa_orders(branch_id, created_at DESC);
        `);
      })();
      } finally {
        db.exec("PRAGMA foreign_keys = ON");
      }
    }
  }

  // Stock-applied marker (owner 2026-06-11): when a PO is received we add
  // its quantities to on-hand stock exactly once. This timestamp records
  // that it happened so the bump can't be applied twice — and so POs that
  // were already 'received' BEFORE this feature shipped (NULL marker) can
  // be topped up on demand via the "ปรับสต๊อกตามใบนี้" button without
  // double-counting. Standalone idempotent ALTER (runs after the status
  // rebuild above, regardless of its state).
  {
    const ordCols2 = new Set(
      (db.prepare("PRAGMA table_info(inventa_orders)").all() as Array<{ name: string }>).map((c) => c.name)
    );
    if (!ordCols2.has("stock_applied_at")) {
      db.exec("ALTER TABLE inventa_orders ADD COLUMN stock_applied_at TEXT");
    }
  }

  // INVENTA configurable lookups — admin-editable option lists used by
  // the item form (grid row prefixes, storage cabinets, smallest-unit
  // names, drug categories). kind discriminates the list. branch_id
  // NULL = global default seen by every branch; a branch can add its
  // own rows on top.
  db.exec(`
    CREATE TABLE IF NOT EXISTS inventa_lookups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER REFERENCES branches(id),
      kind TEXT NOT NULL
        CHECK (kind IN ('row','storage','unit','category')),
      value TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 100,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_inventa_lookups_kind
      ON inventa_lookups(kind, active);
  `);

  // Storage-cabinet column on items (ตู้ยา / ตู้เก็บยาควบคุม / ตู้เย็น).
  const invCols = db.prepare("PRAGMA table_info(inventa_items)")
    .all() as Array<{ name: string }>;
  if (!invCols.some((c) => c.name === "storage_location")) {
    db.exec("ALTER TABLE inventa_items ADD COLUMN storage_location TEXT");
  }
  // ACCOUNTA category of a stock item (owner 2026-12-12): lets a purchase bill that mixes COL and other consumables post to each category.
  if (!invCols.some((c) => c.name === "accounta_category")) db.exec("ALTER TABLE inventa_items ADD COLUMN accounta_category TEXT");

  // ── 2026-05-31 INVENTA expansion ────────────────────────────
  // Owner direction: catalogue listings were getting dense — adding
  // a short `code` to every taxonomy (categories, locations,
  // suppliers) lets us render two-line cells (CODE big / full name
  // small) and surface filter/sort menus by code. display_order
  // (suppliers) joins the existing inventa_lookups.sort_order in
  // letting admin reorder via ↑↓ buttons in the settings UI.
  //
  // Code is intentionally OPTIONAL — legacy rows pass through with
  // NULL code, the UI falls back to the full name. Once admin opens
  // the row to edit, they're prompted to fill it in.

  // inventa_lookups: code column (kind ∈ {row, storage, unit, category})
  const lookupCols = db.prepare("PRAGMA table_info(inventa_lookups)")
    .all() as Array<{ name: string }>;
  if (!lookupCols.some((c) => c.name === "code")) {
    db.exec("ALTER TABLE inventa_lookups ADD COLUMN code TEXT");
  }

  // inventa_items: cost_price (ราคาทุน) — the owner wanted ราคาทุน
  // tracked explicitly per item, separate from unit_cost (which is the
  // moving avg recomputed on each receipt) and definitely separate
  // from any selling price column. PO totals on the create-PO screen
  // estimate from cost_price (falling back to unit_cost when null).
  if (!invCols.some((c) => c.name === "cost_price")) {
    db.exec("ALTER TABLE inventa_items ADD COLUMN cost_price REAL");
  }

  // inventa_items: pack_unit + pack_size (N5, owner 2026-06-10). An
  // OPTIONAL larger packaging unit + how many smallest-units it holds,
  // e.g. 1 กล่อง = 10 เม็ด. Lets staff count + order in packs while the
  // base quantities (current_qty / order_qty / counted_qty) stay in the
  // smallest unit — pack is purely a data-entry + display convenience,
  // so unit_cost / totals are unaffected. NULL pack_unit or pack_size<=1
  // → the item has no pack concept and everything behaves as before.
  if (!invCols.some((c) => c.name === "pack_unit")) {
    db.exec("ALTER TABLE inventa_items ADD COLUMN pack_unit TEXT");
  }
  if (!invCols.some((c) => c.name === "pack_size")) {
    db.exec("ALTER TABLE inventa_items ADD COLUMN pack_size REAL");
  }

  // inventa_items: fractional-count mode (owner 2026-06-16). For a liquid in
  // a bottle (e.g. anaesthetic) you can't count a discrete unit — staff count
  // "full bottles + % of the open bottle" with a slider. count_mode flags the
  // item; qty_frac holds the on-hand in BOTTLES as a DECIMAL (e.g. 3.2). For
  // such items safety_stock (0-100) is read as "% of one bottle", and the
  // order/receive unit stays whole bottles. Discrete items are completely
  // untouched (count_mode='discrete', qty_frac NULL — the integer current_qty
  // path is unchanged).
  if (!invCols.some((c) => c.name === "count_mode")) {
    db.exec("ALTER TABLE inventa_items ADD COLUMN count_mode TEXT NOT NULL DEFAULT 'discrete'");
  }
  if (!invCols.some((c) => c.name === "qty_frac")) {
    db.exec("ALTER TABLE inventa_items ADD COLUMN qty_frac REAL");
  }

  // inventa_items: reorder mute (owner 2026-06-16). For look-alike/sound-
  // alike substitutes — when a brand isn't in use right now, the staff can
  // mute it so it stops appearing in the "should order" list even when it's
  // below its reorder point. Keeps the reorder list short + un-confusing. The
  // item is otherwise fully active (still counted, still in the catalogue).
  if (!invCols.some((c) => c.name === "reorder_muted")) {
    db.exec("ALTER TABLE inventa_items ADD COLUMN reorder_muted INTEGER NOT NULL DEFAULT 0");
  }

  // inventa_suppliers: code + display_order
  const supplierCols = db.prepare("PRAGMA table_info(inventa_suppliers)")
    .all() as Array<{ name: string }>;
  if (!supplierCols.some((c) => c.name === "code")) {
    db.exec("ALTER TABLE inventa_suppliers ADD COLUMN code TEXT");
  }
  if (!supplierCols.some((c) => c.name === "display_order")) {
    db.exec("ALTER TABLE inventa_suppliers ADD COLUMN display_order INTEGER NOT NULL DEFAULT 100");
  }
  // Unified vendor master (owner 2026-06-25): inventa_suppliers becomes the one
  // branch-scoped ผู้จำหน่าย/คู่ค้า list shared with ACCOUNTA. Carry the ACCOUNTA
  // fields (tax id + default category) + a needs_review flag for OCR auto-creates.
  if (!supplierCols.some((c) => c.name === "tax_id")) {
    db.exec("ALTER TABLE inventa_suppliers ADD COLUMN tax_id TEXT");
  }
  if (!supplierCols.some((c) => c.name === "category")) {
    db.exec("ALTER TABLE inventa_suppliers ADD COLUMN category TEXT");
  }
  if (!supplierCols.some((c) => c.name === "created_by")) {
    db.exec("ALTER TABLE inventa_suppliers ADD COLUMN created_by INTEGER REFERENCES users(id)");
  }
  if (!supplierCols.some((c) => c.name === "needs_review")) {
    db.exec("ALTER TABLE inventa_suppliers ADD COLUMN needs_review INTEGER NOT NULL DEFAULT 0");
  }
  // รอบจ่าย — free-text payment cycle/credit terms for this ผู้จำหน่าย, captured on
  // the new-vendor prompt (owner 2026-07-06). e.g. "ทุกวันที่ 5" / "เครดิต 30 วัน".
  if (!supplierCols.some((c) => c.name === "pay_cycle")) {
    db.exec("ALTER TABLE inventa_suppliers ADD COLUMN pay_cycle TEXT");
  }
  // Vendor registration checklist (owner 2026-12-03) — eight questions asked before working with a vendor, kept ON the shared vendor master
  // (inventa_suppliers). NULL = not answered. reg_status: NULL = never registered (every old vendor), 'draft' = partly filled, 'pending' = all
  // eight answered and waiting for an admin, 'approved'. Additive only.
  {
    const vc = new Set((db.prepare("PRAGMA table_info(inventa_suppliers)").all() as Array<{ name: string }>).map((c) => c.name));
    const add = (name: string, ddl: string) => { if (!vc.has(name)) db.exec(`ALTER TABLE inventa_suppliers ADD COLUMN ${name} ${ddl}`); };
    add("v_vat", "TEXT");                // 'yes' | 'no'                       มี VAT ไหม
    add("v_credit_days", "INTEGER");     // 0 = no credit, N = N days          เครดิตไหม
    add("v_pay_methods", "TEXT");        // comma list                         ชำระยังไง
    add("v_invoice_type", "TEXT");       // tax_invoice|receipt|cash_bill|delivery_note|none   ออกบิลแบบไหน
    add("v_bill_with_goods", "TEXT");    // 'yes' | 'no'                       ส่งบิลพร้อมสินค้ามาไหม
    add("v_docs_online", "TEXT");        // 'yes' | 'no'                       เอกสารออนไลน์ไหม
    add("v_docs_channel", "TEXT");       // free text (LINE / email …)
    add("v_delivery_days", "TEXT");      // comma list of 0..6 (0 = Sunday)    ส่งวันไหนบ้าง
    add("v_lead_days", "INTEGER");       // days to arrive                     ถึงในกี่วัน
    add("reg_status", "TEXT");
    add("reg_by", "INTEGER REFERENCES users(id)");
    add("reg_at", "TEXT");
    add("reg_approved_by", "INTEGER REFERENCES users(id)");
    add("reg_approved_at", "TEXT");
    // Supplier LINE group (owner 2026-12-07): one group id per supplier; the platform OA pushes PO approved/cancelled notices there. NULL = off.
    add("line_group_id", "TEXT");
    // Vendor merge (owner 2026-12-07): a merged-away duplicate stays as an inactive row pointing at the vendor it was merged into.
    add("merged_into", "INTEGER");
  }
  // Passkeys (owner 2026-12-08): sign in with Face ID / fingerprint / Windows Hello — only the device's PUBLIC key is kept (no biometric data). Admins and executives first.
  db.exec(`
    CREATE TABLE IF NOT EXISTS passkeys (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      credential_id TEXT NOT NULL UNIQUE,
      public_key    BLOB NOT NULL,
      counter       INTEGER NOT NULL DEFAULT 0,
      transports    TEXT,
      device_name   TEXT NOT NULL DEFAULT '',
      created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_used_at  TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_passkeys_user ON passkeys(user_id);
  `);
  // POS payment name → ACCOUNTA income channel (owner 2026-12-08): lets the POS-file vs shift-close check compare sales per payment type.
  // channel_name '' = "do not compare" (e.g. a complimentary tender). A name with no row is matched by a guess (sales-reconcile.ts).
  db.exec(`
    CREATE TABLE IF NOT EXISTS pos_payment_map (
      branch_id    INTEGER NOT NULL,
      pos_name     TEXT NOT NULL,
      channel_name TEXT NOT NULL,
      updated_by   INTEGER,
      updated_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (branch_id, pos_name)
    );
  `);
  // Pairs the owner marked "not duplicates — keep separate" (e.g. two branches of the same company): never offered for merging again.
  db.exec(`
    CREATE TABLE IF NOT EXISTS vendor_merge_ignores (
      branch_id  INTEGER NOT NULL,
      a_id       INTEGER NOT NULL,
      b_id       INTEGER NOT NULL,
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (a_id, b_id)
    );
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS vendor_merges (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id   INTEGER NOT NULL,
      keep_id     INTEGER NOT NULL,
      keep_name   TEXT NOT NULL,
      merged_id   INTEGER NOT NULL,
      merged_name TEXT NOT NULL,
      undo_json   TEXT NOT NULL,
      summary     TEXT NOT NULL DEFAULT '',
      merged_by   INTEGER NOT NULL,
      merged_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      undone_at   TEXT,
      undone_by   INTEGER
    );
  `);
  // One-time seed: bring existing ACCOUNTA vendors into the per-branch master,
  // scoped to the branches that actually used them (distinct branch on their
  // bills). Additive + idempotent — only inserts a (branch, name) that's
  // missing, carrying tax_id/category from the matching accounta_vendor. No
  // deletes, no FK remap (expense display reads the denormalised vendor_name).
  try {
    // EXCLUDE payroll- AND svc-posted bills — their vendor_name is the EMPLOYEE
    // being paid ("พนักงานพาร์ทไทม์ X" / a staff name for SVC), not a supplier
    // (owner 2026-06-27: "พนักงานไม่ใช่ผู้จำหน่าย"; SVC payout added 2026-07-21).
    const usage = db.prepare(`
      SELECT DISTINCT e.branch_id AS branch_id, TRIM(e.vendor_name) AS name
        FROM accounta_expenses e
       WHERE e.branch_id IS NOT NULL AND e.payroll_period_id IS NULL
         AND e.svc_payout_batch_id IS NULL AND e.df_round_id IS NULL
         AND TRIM(COALESCE(e.vendor_name,'')) <> ''
    `).all() as Array<{ branch_id: number; name: string }>;
    const findSup = db.prepare(
      "SELECT id FROM inventa_suppliers WHERE branch_id = ? AND name = ? COLLATE NOCASE"
    );
    const findVen = db.prepare(
      "SELECT tax_id, category FROM accounta_vendors WHERE name = ? COLLATE NOCASE LIMIT 1"
    );
    const insSup = db.prepare(`
      INSERT INTO inventa_suppliers (branch_id, name, tax_id, category, display_order, active, needs_review)
      VALUES (?, ?, ?, ?, 100, 1, 0)
    `);
    const seed = db.transaction(() => {
      for (const u of usage) {
        if (findSup.get(u.branch_id, u.name)) continue;
        const v = findVen.get(u.name) as { tax_id: string | null; category: string | null } | undefined;
        insSup.run(u.branch_id, u.name, v?.tax_id ?? null, v?.category ?? null);
      }
    });
    seed();
    // Clean up employee names the FIRST seed (before this fix) pulled in:
    // suppliers whose name appears ONLY on payroll bills and is not referenced
    // by any INVENTA item. Idempotent — a no-op once removed.
    db.exec(`
      DELETE FROM inventa_suppliers WHERE id IN (
        SELECT s.id FROM inventa_suppliers s
        WHERE s.name COLLATE NOCASE IN (
          SELECT DISTINCT TRIM(vendor_name) FROM accounta_expenses
           WHERE (payroll_period_id IS NOT NULL OR svc_payout_batch_id IS NOT NULL OR df_round_id IS NOT NULL)
             AND TRIM(COALESCE(vendor_name,'')) <> ''
        )
        AND s.name COLLATE NOCASE NOT IN (
          SELECT DISTINCT TRIM(vendor_name) FROM accounta_expenses
           WHERE payroll_period_id IS NULL AND svc_payout_batch_id IS NULL AND df_round_id IS NULL
             AND TRIM(COALESCE(vendor_name,'')) <> ''
        )
        AND NOT EXISTS (SELECT 1 FROM inventa_items i WHERE i.supplier_id = s.id)
      )
    `);
  } catch (e) {
    console.warn("[migrate] vendor master seed skipped:", e);
  }

  // inventa_counts: reopen tracking (owner 2026-06-03). A submitted
  // count round can be reopened for correction with a PIN; we stamp who
  // did it + when so the round's history is auditable.
  const countCols = db.prepare("PRAGMA table_info(inventa_counts)")
    .all() as Array<{ name: string }>;
  if (!countCols.some((c) => c.name === "reopened_at")) {
    db.exec("ALTER TABLE inventa_counts ADD COLUMN reopened_at TEXT");
  }
  if (!countCols.some((c) => c.name === "reopened_by")) {
    db.exec("ALTER TABLE inventa_counts ADD COLUMN reopened_by INTEGER REFERENCES users(id)");
  }

  // 2026-06-03: configurable ประเภทสินค้า (item_type). Owner wants to
  // add their own types (ยา / เวชภัณฑ์ / อุปกรณ์สำนักงาน …) instead of the
  // hard-coded สินค้า/วัสดุอุปกรณ์.
  //   (a) Widen inventa_lookups.kind CHECK to allow 'item_type'. Safe
  //       rebuild — small config table, no incoming FKs.
  //   (b) Add inventa_items.item_type_label (free-form, lookup-driven).
  //       We DON'T rebuild the core inventa_items table: the legacy
  //       item_type column + its CHECK stay (back-compat); item_type_label
  //       is the new user-facing value.
  const luSql = (db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='inventa_lookups'"
  ).get() as { sql: string } | undefined)?.sql ?? "";
  if (luSql && !luSql.includes("item_type")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE inventa_lookups_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          branch_id INTEGER REFERENCES branches(id),
          kind TEXT NOT NULL
            CHECK (kind IN ('row','storage','unit','category','item_type')),
          value TEXT NOT NULL,
          sort_order INTEGER NOT NULL DEFAULT 100,
          active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          code TEXT
        );
        INSERT INTO inventa_lookups_new
          (id, branch_id, kind, value, sort_order, active, created_at, code)
          SELECT id, branch_id, kind, value, sort_order, active, created_at, code
          FROM inventa_lookups;
        DROP TABLE inventa_lookups;
        ALTER TABLE inventa_lookups_new RENAME TO inventa_lookups;
        CREATE INDEX IF NOT EXISTS idx_inventa_lookups_kind
          ON inventa_lookups(kind, active);
      `);
    })();
  }
  const invCols2 = db.prepare("PRAGMA table_info(inventa_items)")
    .all() as Array<{ name: string }>;
  // Every item has a code (owner 2026-12-08): items with none get ITM-000123 so each can have a QR label and be found by scan. New items are coded where they are created.
  try { assignMissingItemCodes(db); } catch (e) { console.error("[migrate] item codes skipped:", e); }
  if (!invCols2.some((c) => c.name === "item_type_label")) {
    db.exec("ALTER TABLE inventa_items ADD COLUMN item_type_label TEXT");
    db.exec(`
      UPDATE inventa_items
      SET item_type_label = CASE item_type
            WHEN 'equipment' THEN 'วัสดุอุปกรณ์' ELSE 'สินค้า' END
      WHERE item_type_label IS NULL
    `);
  }
  // Seed each branch's default item types (idempotent).
  db.exec(`
    INSERT INTO inventa_lookups (branch_id, kind, value, sort_order)
    SELECT b.id, 'item_type', v.val, v.ord
    FROM branches b
    CROSS JOIN (SELECT 'สินค้า' AS val, 10 AS ord UNION ALL SELECT 'วัสดุอุปกรณ์', 20) v
    WHERE NOT EXISTS (
      SELECT 1 FROM inventa_lookups l WHERE l.branch_id = b.id AND l.kind = 'item_type'
    )
  `);

  // inventa_item_lots — per-receipt lot tracking with expiry.
  // Multi-lot per item so the clinic can spot "Vitamin B is overstocked
  // because lot A expires next month AND lot B was just received".
  // Pragmatic v1 choice: lots track receipts + expiry; current_qty on
  // inventa_items remains the source of truth for "how much do we have"
  // (lots don't enforce sum). Operationally this matches how the team
  // counts: they count totals, not per-lot, so anchoring to current_qty
  // avoids breaking the existing count flow.
  //
  // expiry_date is YYYY-MM-DD (date-only). qty is per smallest unit
  // (same scale as items.current_qty). lot_number is admin-typed; not
  // unique (different items can share a lot number from the same
  // supplier).
  db.exec(`
    CREATE TABLE IF NOT EXISTS inventa_item_lots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL REFERENCES inventa_items(id) ON DELETE CASCADE,
      lot_number TEXT,
      expiry_date TEXT,
      qty INTEGER NOT NULL DEFAULT 0,
      received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      note TEXT,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_inventa_item_lots_item
      ON inventa_item_lots(item_id);
    CREATE INDEX IF NOT EXISTS idx_inventa_item_lots_expiry
      ON inventa_item_lots(expiry_date) WHERE expiry_date IS NOT NULL;

    -- Cost-change audit (owner F6 2026-06-07): every time a goods receipt
    -- changes an item's cost price we record old→new + who/when, so the
    -- owner can trace why a cost moved. source='receive' for the lot/
    -- receiving flow; room for other sources later.
    CREATE TABLE IF NOT EXISTS inventa_cost_changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL REFERENCES inventa_items(id) ON DELETE CASCADE,
      old_cost REAL,
      new_cost REAL NOT NULL,
      source TEXT NOT NULL DEFAULT 'receive',
      lot_id INTEGER,
      changed_by INTEGER REFERENCES users(id),
      changed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_inventa_cost_changes_item
      ON inventa_cost_changes(item_id, changed_at DESC);
  `);

  // Per-receipt cost paid (owner F6 2026-06-07). PRAGMA-guarded ALTER —
  // CREATE TABLE IF NOT EXISTS above never adds a column to an existing
  // lots table.
  {
    const lotCols = new Set(
      (db.prepare("PRAGMA table_info(inventa_item_lots)").all() as Array<{ name: string }>)
        .map((c) => c.name)
    );
    if (!lotCols.has("unit_cost")) db.exec("ALTER TABLE inventa_item_lots ADD COLUMN unit_cost REAL");
  }

  // Branches gain an idempotency stamp for the daily INVENTA expiry
  // alert (#92). Same once-per-day-per-branch pattern as the
  // attendance summary — the cron tick checks the stored date vs
  // today and short-circuits when they match.
  const bnamesInv = db.prepare("PRAGMA table_info(branches)")
    .all() as Array<{ name: string }>;
  if (!bnamesInv.some((c) => c.name === "inventa_expiry_alert_last_sent_date")) {
    db.exec("ALTER TABLE branches ADD COLUMN inventa_expiry_alert_last_sent_date TEXT");
  }

  // INVENTA ships with NO preset lookups. Each business defines its
  // own categories / units / storage locations / colour-band meaning
  // from /staff/inventa/settings, so the dropdowns start empty rather
  // than pre-filled with clinic-specific values. (Existing installs
  // that still carry the old seed clear it via the super_admin
  // "ล้างข้อมูล INVENTA" tool — see /api/inventa/admin/reset.)

  // ── RECRUITA — recruitment module (2026-05-31, Phase 0) ──────
  // Standalone module: applicants come through a separate LINE OA
  // ("NOKHOOK RECRUIT") and don't touch the main users table until
  // hire. Once admin clicks "รับเข้าทำงาน" on an application, a
  // bridge transaction creates the PERSONA users row + carries
  // every field listed in EmployeeProfile (1:1 map → no re-entry).
  //
  // Table layout:
  //   recruita_positions     — open positions admin maintains
  //   recruita_candidates    — one row per real person (deduped by
  //                              national_id or email+phone)
  //   recruita_applications  — one row per (candidate × position)
  //                              attempt; this is where stage lives
  //   recruita_documents     — encrypted file refs (photo / resume /
  //                              ID copy / education cert / …)
  //
  // Per-position custom questions live on positions.custom_questions
  // as JSON; answers on applications.custom_answers as JSON. Four
  // types supported: text / single / multi / rating — admin defines
  // the shape, the LIFF form renders dynamically.
  db.exec(`
    CREATE TABLE IF NOT EXISTS recruita_positions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER REFERENCES branches(id),
      code TEXT,                    -- optional short code, e.g. "BAR-01"
      title TEXT NOT NULL,          -- public-facing title
      department TEXT,
      employment_type TEXT,         -- 'ft' | 'pt' | 'contract'
      jd_summary TEXT,              -- one-liner shown on listing
      jd_full TEXT,                 -- full markdown JD on detail page
      requirements TEXT,            -- markdown/free text
      benefits TEXT,                -- markdown/free text
      salary_min REAL,
      salary_max REAL,
      vacancies INTEGER NOT NULL DEFAULT 1,
      /** JSON array of custom questions admin defined for this role.
       *  Shape: [{ id, order, required, type, label, hint?, config? }]
       *  type ∈ 'text'|'single'|'multi'|'rating'.
       *  config carries type-specific fields (options, scale, etc.). */
      custom_questions TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'open', -- 'open' | 'closed' | 'draft'
      opened_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      closed_at TEXT,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_recruita_positions_status
      ON recruita_positions(status, branch_id);
  `);
  // 2026-06-01 — salary_type column on recruita_positions. Owner needs
  // to advertise hourly / daily / monthly rates because PT roles
  // (FOH part-timers, kitchen cover shifts) are paid hourly while
  // career positions are monthly. salary_min/max stay as numeric;
  // this column drives the unit label in the listing card.
  // 'monthly' is the default for backward compat — existing rows
  // were all monthly when only one type was supported.
  const rpCols = db.prepare("PRAGMA table_info(recruita_positions)").all() as Array<{ name: string }>;
  if (!rpCols.some((c) => c.name === "salary_type")) {
    db.exec("ALTER TABLE recruita_positions ADD COLUMN salary_type TEXT NOT NULL DEFAULT 'monthly'");
  }
  db.exec(`

    CREATE TABLE IF NOT EXISTS recruita_candidates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      /** Deduplication key — sha256(national_id) when provided, else
       *  sha256(lower(email)+normalized_phone). Lets us recognise the
       *  same person applying to multiple positions without revealing
       *  their PII in queries. */
      dedupe_hash TEXT,
      /** LINE userId of the applicant once they enter via LIFF.
       *  NULL for web-form applicants (Phase 0). */
      line_user_id TEXT,
      -- Personal (matches EmployeeProfile shape so bridge is direct)
      title_prefix TEXT,
      first_name_th TEXT,
      last_name_th TEXT,
      first_name_en TEXT,
      last_name_en TEXT,
      nickname_th TEXT,
      nickname_en TEXT,
      dob TEXT,                      -- YYYY-MM-DD
      gender TEXT,                   -- 'male' | 'female'
      nationality TEXT,
      marital_status TEXT,
      military_status TEXT,
      religion TEXT,
      /** Encrypted via secret-vault (enc:v1:…). Plaintext never
       *  hits the DB — see secret-vault.ts. */
      national_id_encrypted TEXT,
      -- Contact
      personal_email TEXT,
      mobile_phone TEXT,
      line_id TEXT,
      house_address TEXT,
      house_subdistrict TEXT,
      house_district TEXT,
      house_province TEXT,
      house_postcode TEXT,
      contact_address TEXT,
      contact_subdistrict TEXT,
      contact_district TEXT,
      contact_province TEXT,
      contact_postcode TEXT,
      contact_same_as_house INTEGER NOT NULL DEFAULT 1,
      emergency_name TEXT,
      emergency_relationship TEXT,
      emergency_phone TEXT,
      -- Structured history (JSON arrays — flexible row counts)
      /** [{ level, institution, faculty, major, year_finished, gpa }] */
      education_json TEXT NOT NULL DEFAULT '[]',
      /** [{ company, position, started, ended, salary, reason_left }] */
      experience_json TEXT NOT NULL DEFAULT '[]',
      /** [{ language, level }] — e.g. {language:'TH', level:'native'} */
      skills_language_json TEXT NOT NULL DEFAULT '[]',
      /** Free-form list, one per line */
      skills_other TEXT,
      /** [{ name, relationship, phone }] — required 2 by convention */
      references_json TEXT NOT NULL DEFAULT '[]',
      /** ผู้แนะนำ (referral, owner 2026-09-03) — users.id ของพนักงานที่แนะนำผู้สมัคร
       *  คนนี้มา. NULL = ไม่มีผู้แนะนำ. เลือกตอนสมัคร ล็อกไม่ให้แก้ภายหลัง. ใช้คำนวณ
       *  ค่าแนะนำ 500฿ เมื่อผู้ถูกแนะนำผ่านเกณฑ์ (อายุงาน 119 วัน + ขาด/สาย ≤20% +
       *  ส่งเวร ≥50%). */
      referred_by_user_id INTEGER,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_recruita_candidates_dedupe
      ON recruita_candidates(dedupe_hash) WHERE dedupe_hash IS NOT NULL;
    -- idx_recruita_candidates_line is created as a UNIQUE index in a
    -- dedup-first migration after this block (RC-2, owner 2026-06-13) —
    -- it can't be inline because existing rows may share a userId and a
    -- UNIQUE create would throw at boot before the dedup runs.

    CREATE TABLE IF NOT EXISTS recruita_applications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      candidate_id INTEGER NOT NULL REFERENCES recruita_candidates(id) ON DELETE CASCADE,
      position_id INTEGER NOT NULL REFERENCES recruita_positions(id),
      /** Lifecycle stage. Phase 0 only writes 'applied'; later phases
       *  advance via the kanban + bridge. */
      stage TEXT NOT NULL DEFAULT 'applied',
        -- 'applied' | 'screening' | 'interview' | 'offered'
        -- | 'accepted' | 'hired' | 'rejected' | 'withdrawn'
      expected_salary REAL,
      earliest_start_date TEXT,
      why_join TEXT,               -- free-text "ทำไมอยากร่วมงาน"
      /** JSON object — { [questionId]: answerValue }. answerValue type
       *  follows the question type: string for text/single, string[]
       *  for multi, number for rating. */
      custom_answers TEXT NOT NULL DEFAULT '{}',
      /** PDPA: consent timestamp + originating IP. Required to submit. */
      consent_at TEXT,
      consent_ip TEXT,
      consent_user_agent TEXT,
      /** When the bridge fires, hired_user_id points at the new
       *  users row so we can navigate from RECRUITA → PERSONA. */
      hired_user_id INTEGER REFERENCES users(id),
      hired_at TEXT,
      hired_by INTEGER REFERENCES users(id),
      submitted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_recruita_applications_stage
      ON recruita_applications(stage, position_id);
    CREATE INDEX IF NOT EXISTS idx_recruita_applications_candidate
      ON recruita_applications(candidate_id);

    CREATE TABLE IF NOT EXISTS recruita_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      candidate_id INTEGER NOT NULL REFERENCES recruita_candidates(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,            -- 'photo' | 'resume' | 'id_copy' | 'education_cert' | 'house_reg' | 'other'
      original_filename TEXT,
      mime_type TEXT,
      size_bytes INTEGER,
      /** Path on disk under /var/www/reserva/data/recruita/<candidateId>/
       *  Filename is randomised so URL guessing fails. */
      stored_path TEXT NOT NULL,
      uploaded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_recruita_documents_candidate
      ON recruita_documents(candidate_id, kind);

    -- 2026-06-01 OA follower tracker. Plain table of userId + the
    -- channel scope they followed, with a timestamp. Two complementary
    -- recency-link paths:
    --   (a) candidate adds OA AFTER applying → existing follow-event
    --       path matches them to the most-recent unlinked candidate row
    --   (b) candidate adds OA BEFORE applying → this table lets the
    --       application-submit path find their userId and link
    -- Rows expire 30 days after follow (PDPA — we don't need the
    -- linkage info forever).
    CREATE TABLE IF NOT EXISTS line_oa_recent_followers (
      line_user_id TEXT NOT NULL,
      channel_scope TEXT NOT NULL,
      followed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      consumed_at TEXT,
      PRIMARY KEY (line_user_id, channel_scope)
    );
    CREATE INDEX IF NOT EXISTS idx_line_followers_recent
      ON line_oa_recent_followers(channel_scope, followed_at)
      WHERE consumed_at IS NULL;

    -- 2026-06-01 Dual-admin approval for RECRUITA stage transitions.
    -- Owner wanted: every stage change on a candidate's application
    -- requires TWO different admin users to approve, each entering
    -- their own PIN. The first admin's click no longer commits the
    -- change — it just opens a "pending" request that the second
    -- admin must approve. Prevents both fat-finger drops and
    -- single-actor abuse (e.g. one admin secretly rejecting a
    -- candidate they don't like).
    --
    -- Lifecycle:
    --   requested → approved      (stage committed, notification fires)
    --   requested → cancelled    (admin1 or any super_admin aborts)
    --   requested → expired      (24h passed without 2nd approval)
    CREATE TABLE IF NOT EXISTS recruita_stage_change_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      application_id INTEGER NOT NULL REFERENCES recruita_applications(id) ON DELETE CASCADE,
      from_stage TEXT NOT NULL,
      to_stage TEXT NOT NULL,
      requested_by INTEGER NOT NULL REFERENCES users(id),
      requested_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      approver_user_id INTEGER REFERENCES users(id),
      approver_at TEXT,
      cancelled_by INTEGER REFERENCES users(id),
      cancelled_at TEXT,
      cancel_reason TEXT,
      /** 24h soft-expire — a request that's been sitting too long is
       *  probably stale (interviewer left, plan changed). Status flips
       *  to 'expired' at read time; admin can re-create. */
      expires_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','approved','cancelled','expired'))
    );
    CREATE INDEX IF NOT EXISTS idx_recruita_stagereq_app
      ON recruita_stage_change_requests(application_id, status);
    CREATE INDEX IF NOT EXISTS idx_recruita_stagereq_pending
      ON recruita_stage_change_requests(status, expires_at)
      WHERE status = 'pending';

    -- 2026-06-09 Self-service interview scheduling. The admin defines a
    -- pool of bookable 1-hour slots (generated from selected weekdays ×
    -- a date range × a daily time window). An applicant whose
    -- application reached the 'interview' stage picks an OPEN slot on
    -- the public status page; booking is first-come-first-served.
    --
    -- Concurrency is guarded by a CONDITIONAL update
    --   UPDATE ... SET status='booked' WHERE id=? AND status='open'
    -- and checking changes()===1 — NOT by relying on a UNIQUE over a
    -- nullable column (SQLite treats NULLs as distinct, per CLAUDE.md).
    -- booked_application_id ON DELETE SET NULL: if the linked
    -- application is later purged (PDPA) the slot is reclaimed by the
    -- "orphan sweep" (status='booked' AND booked_application_id IS NULL
    -- → back to 'open') in recruita-interview-slots.ts.
    CREATE TABLE IF NOT EXISTS recruita_interview_slots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slot_date TEXT NOT NULL,        -- 'YYYY-MM-DD' Bangkok-local
      start_time TEXT NOT NULL,       -- 'HH:MM' 24h
      end_time TEXT NOT NULL,         -- 'HH:MM'
      location TEXT,                  -- optional venue text
      status TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open','booked')),
      booked_application_id INTEGER REFERENCES recruita_applications(id) ON DELETE SET NULL,
      booked_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (slot_date, start_time)
    );
    CREATE INDEX IF NOT EXISTS idx_recruita_slots_date
      ON recruita_interview_slots(slot_date, status);
    CREATE INDEX IF NOT EXISTS idx_recruita_slots_booked
      ON recruita_interview_slots(booked_application_id);
  `);

  // Referral (owner 2026-09-03) — the referrer a candidate picked at apply time.
  // Added here (not inline) so existing DBs gain the column idempotently at boot.
  if (!columnExists(db, "recruita_candidates", "referred_by_user_id")) {
    db.exec("ALTER TABLE recruita_candidates ADD COLUMN referred_by_user_id INTEGER");
  }
  // Referral part 2 (owner 2026-09-04) — carry the referrer onto the hired
  // employee + a referrals ledger. The 500฿ reward pays the referrer once the
  // referred employee reaches 119 days AND clears the attendance gates.
  if (!columnExists(db, "users", "referred_by_user_id")) {
    db.exec("ALTER TABLE users ADD COLUMN referred_by_user_id INTEGER");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS referrals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      /** พนักงานใหม่ที่ถูกแนะนำมา — 1 referral ต่อคน (UNIQUE). */
      referred_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      /** พนักงานผู้แนะนำ (ผู้รับค่าแนะนำ). */
      referrer_user_id INTEGER NOT NULL REFERENCES users(id),
      hire_date TEXT,               -- วันเข้างานของผู้ถูกแนะนำ (เริ่มนับ 119 วัน)
      eligible_on TEXT,             -- hire_date + 119 วัน = วันประเมิน
      reward_amount REAL NOT NULL DEFAULT 500,
      -- pending → qualified → paid | disqualified | cancelled
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','qualified','paid','disqualified','cancelled')),
      qualified_at TEXT,
      disqualify_reason TEXT,       -- ข้อที่ไม่ผ่าน (late_absence / attendance / retention / resigned)
      paid_at TEXT,
      paid_period_id INTEGER REFERENCES payroll_periods(id) ON DELETE SET NULL,
      note TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT,
      UNIQUE (referred_user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_referrals_referrer ON referrals(referrer_user_id);
    CREATE INDEX IF NOT EXISTS idx_referrals_status ON referrals(status, eligible_on);
  `);

  // ── Quality document control (WI/WP) — owner 2026-09-04 ───────────────
  // ISO-style controlled documents: a master (stable doc_code) + revisions
  // (draft → pending → approved → obsolete), content held in-system (HTML) and/
  // or as an attached file, plus per-version read acknowledgements from staff.
  db.exec(`
    CREATE TABLE IF NOT EXISTS quality_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_type TEXT NOT NULL CHECK (doc_type IN ('WI','WP')),  -- Work Instruction / Work Procedure
      doc_code TEXT NOT NULL UNIQUE,                           -- WI-001, WP-001 (stable across revisions)
      title TEXT NOT NULL,
      department TEXT,
      owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,   -- ผู้รับผิดชอบเอกสาร
      branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,    -- ขอบเขต (null = ทุกสาขา)
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT
    );
    CREATE TABLE IF NOT EXISTS quality_document_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id INTEGER NOT NULL REFERENCES quality_documents(id) ON DELETE CASCADE,
      rev INTEGER NOT NULL,                                    -- 1,2,3…
      status TEXT NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft','pending','approved','obsolete','rejected')),
      content TEXT,                                            -- in-system body (HTML), nullable
      file_path TEXT, file_name TEXT, file_mime TEXT,          -- attached file, nullable
      change_summary TEXT,                                     -- สรุปการแก้ไขรอบนี้
      effective_date TEXT,                                     -- วันที่มีผลบังคับใช้ (YYYY-MM-DD)
      created_by INTEGER REFERENCES users(id),
      submitted_at TEXT,
      approved_by INTEGER REFERENCES users(id),
      approved_at TEXT,
      reject_reason TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT,
      UNIQUE (document_id, rev)
    );
    CREATE INDEX IF NOT EXISTS idx_qdv_document ON quality_document_versions(document_id, rev);
    CREATE INDEX IF NOT EXISTS idx_qdv_status ON quality_document_versions(status);
    CREATE TABLE IF NOT EXISTS quality_document_acks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      version_id INTEGER NOT NULL REFERENCES quality_document_versions(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      acknowledged_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (version_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_qda_version ON quality_document_acks(version_id);
  `);

  // RC-2 (owner 2026-06-13) — one LINE account per candidate. The removed
  // phone-search bind (RC-1) let the same line_user_id sit on multiple
  // candidate rows, so one person's notifications reached another. Step 1:
  // dedup — NULL the binding on EVERY row of any duplicated userId (we don't
  // guess which is the real owner; an admin re-links via the unlinked list).
  // Step 2: a partial UNIQUE index so any future cross-bind fails loudly.
  // Dedup-before-constraint + IF NOT EXISTS = idempotent and boot-safe; this
  // never throws on existing data the way an inline UNIQUE create would.
  db.prepare(`
    UPDATE recruita_candidates
    SET line_user_id = NULL, updated_at = datetime('now')
    WHERE line_user_id IN (
      SELECT line_user_id FROM recruita_candidates
      WHERE line_user_id IS NOT NULL
      GROUP BY line_user_id HAVING COUNT(*) > 1
    )
  `).run();
  db.exec(`
    DROP INDEX IF EXISTS idx_recruita_candidates_line;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_recruita_candidates_line
      ON recruita_candidates(line_user_id) WHERE line_user_id IS NOT NULL;
  `);

  // 2026-06-10 Stage-change requests no longer expire (owner). Resurrect
  // any request that the old 24h TTL already auto-expired so a second
  // admin can still approve it. Safe + effectively one-time: once the
  // no-expiry code is live, no new 'expired' rows are ever created.
  db.exec("UPDATE recruita_stage_change_requests SET status = 'pending' WHERE status = 'expired'");

  // 2026-06-11 (owner): clear STALE pending stage-change requests. Under the
  // old "every move needs 2 admins" rule, applications got moved by other
  // means while a request lingered — so the pipeline still shows a redundant
  // "รออนุมัติเปลี่ยนสถานะ" tag even though the card already sits in the new
  // column. A pending request whose from_stage no longer matches the
  // application's CURRENT stage can never be validly approved anyway
  // (approveStageRequest rejects it as 'stage_changed_under_us'), so cancel
  // it and let the card just reflect its current column. Idempotent — once
  // cancelled the row is no longer 'pending'.
  db.exec(`
    UPDATE recruita_stage_change_requests
       SET status = 'cancelled',
           cancelled_at = CURRENT_TIMESTAMP,
           cancel_reason = 'ระบบยกเลิกอัตโนมัติ: ใบสมัครเปลี่ยนสถานะไปแล้ว (ปรับเกณฑ์อนุมัติ 2026-06-11)'
     WHERE status = 'pending'
       AND from_stage <> (
         SELECT a.stage FROM recruita_applications a WHERE a.id = application_id
       )
  `);

  // 2026-06-01 NOTE — an earlier draft of this migration added
  //   users.admin_pin_hash + admin_pin_set_at + admin_pin_failed_attempts
  //   + admin_pin_locked_until
  // for a separate "admin PIN" gating RECRUITA stage approvals. The
  // owner correctly pointed out that users.pin_hash already exists
  // (4-digit time-clock PIN) and reusing it is the right call. The
  // dead columns survive on prod from the deploy of commit 054ed55 —
  // harmless. New databases skip them entirely. lib/admin-pin.ts now
  // reads users.pin_hash directly.

  // ── 2026-05-31 RECRUITA additive fields ──────────────────────
  // Surfaced after reviewing the owner's existing Google Form
  // ("ระบบให้ข้อมูลสำหรับสมัครงานออนไลน์", 191 responses). These
  // are universal (apply to every position) so they live on the
  // canonical tables. Role-specific things like "หัตถการทางการ
  // แพทย์" stay as per-position custom_questions JSON instead.
  //
  // Split rationale:
  //   • candidate-level → identity / lifestyle / history that
  //     follows the person across positions
  //   • application-level → answers about THIS specific job
  //     attempt (e.g., expected income for this role, where
  //     they heard about THIS opening, truth declaration tied
  //     to THIS submission)
  const cCols = db.prepare("PRAGMA table_info(recruita_candidates)")
    .all() as Array<{ name: string }>;
  const addCandidate = (col: string, ddl: string) => {
    if (!cCols.some((c) => c.name === col)) {
      db.exec(`ALTER TABLE recruita_candidates ADD COLUMN ${col} ${ddl}`);
    }
  };
  // Distinct from `nationality` (สัญชาติ vs เชื้อชาติ on the form)
  addCandidate("race", "TEXT");
  // 'family' | 'own_home' | 'rental' | 'dormitory' | 'other'
  addCandidate("housing_type", "TEXT");
  // 'has_license' | 'no_license' | 'not_applicable' — for nurse /
  // medical-tech / public-health roles only
  addCandidate("professional_license_status", "TEXT");
  // 0/1 from "เคยป่วยหนัก/โรคติดต่อร้ายแรงมาก่อนหรือไม่"
  addCandidate("prior_illness", "INTEGER");
  addCandidate("prior_illness_detail", "TEXT");
  // "ถ้าเคยสมัครกับบริษัทมาก่อน เคยสมัครเมื่อไหร่"
  addCandidate("prior_application_at", "TEXT");
  // "เขียนชื่อ/โทร/อาชีพของผู้อ้างถึง 1 คน (ไม่ใช่ญาติ/นายจ้าง)"
  addCandidate("referee_external_text", "TEXT");

  const aCols = db.prepare("PRAGMA table_info(recruita_applications)")
    .all() as Array<{ name: string }>;
  const addApplication = (col: string, ddl: string) => {
    if (!aCols.some((c) => c.name === col)) {
      db.exec(`ALTER TABLE recruita_applications ADD COLUMN ${col} ${ddl}`);
    }
  };
  // "ทราบข่าวสารการสมัครจากช่องทางใด"
  addApplication("info_source", "TEXT");
  // 0/1 from "สามารถไปปฏิบัติงานต่างจังหวัดได้หรือไม่"
  addApplication("can_travel", "INTEGER");
  // "คุณมีความคาดหวัง/เป้าหมายอะไรกับการสมัครเข้ามาทำงานกับเรา"
  addApplication("goals", "TEXT");
  // 0/1 — Section 8 of the form, "ยอมรับ รับรองความถูกต้อง"
  addApplication("truth_declaration_accepted", "INTEGER");
  // Snapshot of last work experience pulled out of the JSON for
  // pipeline filtering (admin often wants "applicants whose last
  // role was X" without parsing JSON in SQL).
  addApplication("last_workplace", "TEXT");
  addApplication("last_position", "TEXT");
  addApplication("last_tenure", "TEXT");
  addApplication("last_salary", "TEXT");
  addApplication("last_reason_left", "TEXT");
  // Interview scheduling (2026-06-02). interview_at is a NAIVE Bangkok
  // local datetime "YYYY-MM-DDTHH:MM" (same convention as bookings — no
  // timezone), set by admin from a datetime-local picker. location/note
  // are free text shown to the candidate in the scheduling push.
  addApplication("interview_at", "TEXT");
  addApplication("interview_location", "TEXT");
  addApplication("interview_note", "TEXT");

  // Post-interview health check (2026-06-04). After the interview the
  // candidate must clear a medical check before they can be hired — they
  // bring their own certificate OR get tested at AT HOME CLINIC, and the
  // admin records the outcome here. The result file (if any) is stored in
  // recruita_documents with kind='health_result'. Hiring is blocked until
  // health_check_status = 'passed'.
  addApplication("health_check_status", "TEXT");    // 'pending' | 'passed' | 'failed'
  addApplication("health_check_provider", "TEXT");  // 'self' | 'at_home'
  addApplication("health_check_at", "TEXT");         // 'YYYY-MM-DD'
  addApplication("health_check_note", "TEXT");
  addApplication("health_checked_by", "INTEGER");    // users.id who recorded it

  // First work day, set when the admin moves the application to 'offered'
  // (owner 2026-06-15). Captured in a popup at offer time and shown on the
  // offer card pushed to the candidate. 'YYYY-MM-DD' (Bangkok date).
  addApplication("offer_start_date", "TEXT");
  // Offered compensation (owner 2026-06-15) — shown on the offer card so the
  // candidate can accept/reject an informed offer. offer_salary_type =
  // 'monthly' | 'hourly'. Defaults the hire-bridge salary fields later.
  addApplication("offer_salary", "REAL");
  addApplication("offer_salary_type", "TEXT");   // 'monthly' | 'hourly'
  // Per-candidate special conditions, typed at offer time (owner 2026-06-17).
  // Free text shown on the offer card + the candidate's status page. NULL =
  // none (card omits the section).
  addApplication("offer_conditions", "TEXT");
  // Admin-confirmed interview appointment (owner 2026-06-17). Once 1, the
  // candidate can no longer reschedule/cancel their interview. Independent
  // of the day-of lock (a confirmed future appointment is also frozen).
  addApplication("interview_confirmed", "INTEGER");  // 0/1, NULL = not confirmed

  // Walk-in visits (added 2026-05-24) — staff records anyone who walks
  // in without a booking. Mirrors a slice of `bookings`: phone is the
  // identity key used to decide "first-time vs returning". Walk-ins
  // also qualify for the free-ice-cream promo when first-time, so they
  // carry the same verification_code + redemption_status enum as
  // bookings — staff scans / shows the code at handoff. ASCENDA reads
  // this table to credit the staff member who took the entry.
  //   guest_name        — short label only ("คุณ A", "ลูกค้าผู้ชาย").
  //                        Not PDPA-sensitive on its own; phone is.
  //   party_size        — adults + kids combined, single integer.
  //   phone             — required so we can match first-time across
  //                        bookings + walk_in_visits. Hashed lookup
  //                        is fine (we just need equality).
  //   first_time        — snapshot at insert time (1/0). Determines
  //                        redemption_status default.
  //   recorded_by_user_id — the staff who keyed the row. ASCENDA
  //                        scoring credits this user.
  db.exec(`
    CREATE TABLE IF NOT EXISTS walk_in_visits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      visited_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      guest_name TEXT,
      phone TEXT,
      party_size INTEGER NOT NULL DEFAULT 1,
      table_id INTEGER REFERENCES tables(id),
      occasion TEXT,
      notes TEXT,
      first_time INTEGER NOT NULL DEFAULT 0,
      verification_code TEXT,
      redemption_status TEXT,
      redeemed_at TEXT,
      redeemed_by_user_id INTEGER REFERENCES users(id),
      recorded_by_user_id INTEGER NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_walk_in_visits_branch_date
      ON walk_in_visits(branch_id, visited_at);
    CREATE INDEX IF NOT EXISTS idx_walk_in_visits_phone
      ON walk_in_visits(phone) WHERE phone IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_walk_in_visits_code
      ON walk_in_visits(verification_code)
      WHERE verification_code IS NOT NULL;
  `);

  // Staff credits ledger (added 2026-05-24) — append-only log of every
  // ASCENDA-eligible action a staff member performs. Today it only
  // tracks "captured a first-time customer" but the enum will expand
  // (closing-task on-time, no missed clock-ins, etc) once ASCENDA
  // scoring goes live. Stored as a separate table (not a column on
  // walk_in_visits / bookings) so future credit kinds that aren't
  // tied to a single source row still fit cleanly.
  //   kind              — 'first_time_capture' for now. Open enum,
  //                        validated in the API layer not the DB so
  //                        new kinds don't need a migration.
  //   points            — integer score delta (positive = earned).
  //                        Default 1; future weights set per-kind in
  //                        application code.
  //   ref_table/ref_id  — the row that triggered the credit. NULL
  //                        when admin-granted manually.
  db.exec(`
    CREATE TABLE IF NOT EXISTS staff_credits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      branch_id INTEGER REFERENCES branches(id),
      kind TEXT NOT NULL,
      points INTEGER NOT NULL DEFAULT 1,
      ref_table TEXT,
      ref_id INTEGER,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_staff_credits_user
      ON staff_credits(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_staff_credits_kind
      ON staff_credits(kind, created_at);
  `);

  // ── ASCENDA — KPI / OKR evaluation (2026-05-27) ────────────────────
  //
  // Three tables drive the module:
  //   ascenda_kpis            — the criteria definitions admin can
  //                              add/remove/reweight. `kind` selects
  //                              which calculator (or "manual") feeds
  //                              the actual value; `scope` decides
  //                              whether each branch gets its own
  //                              evaluation or one company-wide row.
  //   ascenda_results         — one row per (kpi, branch?, period).
  //                              period_key = "YYYY-MM" for monthly
  //                              progression; quarter/year summaries
  //                              are aggregated on the fly from these.
  //   branch_daily_revenue    — daily revenue input, fed from the
  //                              shift_close checklist (Phase 3) plus
  //                              manual admin edits. Used by the
  //                              auto-calculated COL % and sales
  //                              growth % KPIs.
  //
  // Owner direction (2026-05-27):
  //   • Per-KPI scope (branch vs company) — some KPIs evaluated per
  //     branch (attendance, accidents, COG, COL), some aggregated
  //     company-wide (sales growth).
  //   • Monthly progression with quarter + year rollups computed at
  //     view time (no separate quarter/year rows in the DB).
  //   • Weighted scoring: each branch's monthly score = Σ (kpi_weight
  //     × pass?1:0) ÷ Σ kpi_weight × 100. Display as percentage.
  db.exec(`
    CREATE TABLE IF NOT EXISTS ascenda_kpis (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scope TEXT NOT NULL CHECK (scope IN ('branch','company')),
      kind TEXT NOT NULL,
      -- Enum identifying calculator + data source:
      --   'attendance_pct'    auto from time_entries + leave_requests
      --   'incident_count'    manual count
      --   'wrong_order_count' manual count
      --   'complaint_count'   manual count
      --   'cog_pct'           manual percentage
      --   'col_pct_auto'      auto from roster × rate ÷ rev_avg_3m
      --   'sales_growth_pct'  auto from monthly revenue
      --   'manual_number'     generic numeric (admin enters)
      --   'manual_pct'        generic percentage (admin enters)
      title TEXT NOT NULL,
      description TEXT,
      unit TEXT,
      -- '%', 'ครั้ง', 'บาท' — display suffix only.
      target_value REAL,
      target_op TEXT CHECK (target_op IN ('lte','gte','eq')),
      -- lte = actual ≤ target = pass (cost/error caps)
      -- gte = actual ≥ target = pass (sales growth)
      weight INTEGER NOT NULL DEFAULT 1,
      -- Higher = counts more toward the rolled-up branch score.
      display_order INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT,
      updated_by INTEGER REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_ascenda_kpis_scope_active
      ON ascenda_kpis (scope, active, display_order);
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS ascenda_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kpi_id INTEGER NOT NULL REFERENCES ascenda_kpis(id) ON DELETE CASCADE,
      branch_id INTEGER REFERENCES branches(id) ON DELETE CASCADE,
      -- NULL for company-scope KPIs; non-null for branch-scope rows.
      period_key TEXT NOT NULL,
      -- YYYY-MM (e.g. "2026-05"). Quarter/year views aggregate these.
      actual_value REAL,
      status TEXT CHECK (status IN ('pass','fail','na','pending')),
      notes TEXT,
      computed_by_system INTEGER NOT NULL DEFAULT 0,
      -- 1 = auto-filled by the engine (attendance/COL/sales) and so
      --     the row regenerates when source data changes
      -- 0 = manual entry (incidents/complaints/orders/COG) — engine
      --     leaves these alone unless admin clears them first.
      recorded_by INTEGER REFERENCES users(id),
      recorded_at TEXT,
      UNIQUE (kpi_id, branch_id, period_key)
    );
    CREATE INDEX IF NOT EXISTS idx_ascenda_results_period
      ON ascenda_results (period_key);
    CREATE INDEX IF NOT EXISTS idx_ascenda_results_branch_period
      ON ascenda_results (branch_id, period_key);
  `);

  // ── Competency assessment (owner 2026-06-23) ──────────────────────
  // Individual radar-chart skill assessment — separate from the branch-KPI
  // evaluation above. Three groups (professional/soft/managing) on a 1–5 scale;
  // dimensions below their target are "weak points" that feed an Individual
  // Development Plan. competency_items is the per-track training-matrix catalog
  // (restaurant/clinic/admin). Career-path levels link in a later phase.
  db.exec(`
    CREATE TABLE IF NOT EXISTS competency_dimensions (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      grp            TEXT NOT NULL CHECK (grp IN ('professional','soft','managing')),
      name           TEXT NOT NULL,
      description    TEXT,
      default_target REAL NOT NULL DEFAULT 4,        -- target on the 1–5 scale
      sort_order     INTEGER NOT NULL DEFAULT 0,
      active         INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS competency_items (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      track        TEXT NOT NULL,                    -- 'restaurant' | 'clinic' | 'admin'
      grp          TEXT NOT NULL CHECK (grp IN ('professional','soft','managing')),
      name         TEXT NOT NULL,
      dimension_id INTEGER REFERENCES competency_dimensions(id) ON DELETE SET NULL,
      sort_order   INTEGER NOT NULL DEFAULT 0,
      active       INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_competency_items_track ON competency_items(track, grp, sort_order);
    CREATE TABLE IF NOT EXISTS competency_assessments (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      period_key  TEXT NOT NULL,                     -- "2026-Q2" / "2026-06"
      track       TEXT,
      reviewer_id INTEGER REFERENCES users(id),
      status      TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','final')),
      note        TEXT,
      created_by  INTEGER REFERENCES users(id),
      created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (user_id, period_key)
    );
    CREATE TABLE IF NOT EXISTS competency_scores (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      assessment_id  INTEGER NOT NULL REFERENCES competency_assessments(id) ON DELETE CASCADE,
      dimension_id   INTEGER NOT NULL REFERENCES competency_dimensions(id) ON DELETE CASCADE,
      self_score     REAL,
      reviewer_score REAL,
      target_score   REAL,
      note           TEXT,
      UNIQUE (assessment_id, dimension_id)
    );
  `);
  // Seed the 7 radar dimensions + the per-track catalog once.
  if ((db.prepare("SELECT COUNT(*) AS n FROM competency_dimensions").get() as { n: number }).n === 0) {
    const dim = db.prepare("INSERT INTO competency_dimensions (grp, name, description, default_target, sort_order) VALUES (?, ?, ?, ?, ?)");
    const dims: Array<[string, string, string, number]> = [
      ["professional", "ทักษะวิชาชีพตามตำแหน่ง", "ความรู้/ทักษะเฉพาะงานของตำแหน่งนั้น", 4],
      ["professional", "คุณภาพงาน/ความแม่นยำ", "ความถูกต้อง เรียบร้อย ได้มาตรฐาน", 4],
      ["soft", "ใจรักบริการ", "ดูแลลูกค้า/คนไข้ด้วยความใส่ใจ", 4],
      ["soft", "การสื่อสาร/ทำงานเป็นทีม", "สื่อสารชัดเจน ประสานงานกับทีมได้", 4],
      ["soft", "ความรับผิดชอบ/วินัย/ตรงเวลา", "มาตรงเวลา รับผิดชอบงานที่ได้รับ", 4],
      ["soft", "การแก้ปัญหา/ปรับตัว", "แก้ปัญหาหน้างาน ปรับตัวกับการเปลี่ยนแปลง", 4],
      ["managing", "ภาวะผู้นำ/วางแผน/สอนงาน", "นำทีม วางแผน สอนงาน (ระดับหัวหน้า)", 3]
    ];
    dims.forEach((d, i) => dim.run(d[0], d[1], d[2], d[3], i));
    const item = db.prepare("INSERT INTO competency_items (track, grp, name, sort_order) VALUES (?, ?, ?, ?)");
    const items: Array<[string, string, string]> = [
      // restaurant
      ["restaurant", "professional", "ทำอาหารตามสูตร/มาตรฐานรสชาติ"], ["restaurant", "professional", "คุมต้นทุน-ของเสีย (food cost)"],
      ["restaurant", "professional", "ความปลอดภัยอาหาร (GHP/ใบผู้สัมผัสอาหาร)"], ["restaurant", "professional", "ความรู้เมนู + POS/ปิดยอด"],
      ["restaurant", "soft", "ใจรักบริการ + จัดการข้อร้องเรียน"], ["restaurant", "soft", "ทำงานเป็นทีม + รับมือช่วง peak"],
      ["restaurant", "managing", "จัดเวร-กำลังคน"], ["restaurant", "managing", "ตรวจมาตรฐาน QSC"], ["restaurant", "managing", "สั่งของ/คุมสต็อก + OJT สอนงาน"],
      // clinic
      ["clinic", "professional", "หัตถการพื้นฐาน (V/S, ฉีดยา, ทำแผล)"], ["clinic", "professional", "BLS/CPR"],
      ["clinic", "professional", "ความปลอดภัยด้านยา + IC ป้องกันการติดเชื้อ"], ["clinic", "professional", "เวชระเบียน-นัด + เบิกประกัน"],
      ["clinic", "soft", "สื่อสารกับคนไข้ (empathy) + PDPA"], ["clinic", "soft", "จัดการคิว/ข้อร้องเรียน"],
      ["clinic", "managing", "บริหารคิว-นัด"], ["clinic", "managing", "คุมสต็อกยา-เวชภัณฑ์"], ["clinic", "managing", "มาตรฐานคุณภาพคลินิก + สอนงาน"],
      // admin
      ["admin", "professional", "บัญชี-ภาษีพื้นฐาน"], ["admin", "professional", "จัดซื้อ-คุมสต็อก"],
      ["admin", "professional", "ใช้ระบบ NOKHOOK OS + payroll/HR"], ["admin", "professional", "Excel/ทำรายงาน"],
      ["admin", "soft", "ประสานงาน/สื่อสาร + ความละเอียด"], ["admin", "soft", "รักษาความลับ"],
      ["admin", "managing", "วางแผน-คุมงบ"], ["admin", "managing", "บริหารทีม + วิเคราะห์ข้อมูล"]
    ];
    items.forEach((it, i) => item.run(it[0], it[1], it[2], i));
  }
  // company_id (2026-05-27 owner direction): company-scope KPIs
  // evaluated PER company, not aggregated to one global row. Owner
  // wording: "ASCENDA มีผลกับทุกบริษัท ทุกสาขา แต่ให้พิจารณาแยกกัน"
  // — every company + every branch is in scope, but evaluated
  // separately. Branch-scope rows already split per branch; this
  // column lets company-scope rows split per company.
  //   branch-scope row → branch_id set, company_id NULL
  //   company-scope row → branch_id NULL, company_id set
  // Uniqueness is enforced manually in the upsert path (NULL ≠ NULL
  // in SQLite UNIQUE means the inline constraint above wouldn't
  // dedupe company-scope rows across companies — the lookup-first
  // pattern in the API/engine handles it without a table rebuild).
  const arCols = db.prepare("PRAGMA table_info(ascenda_results)").all() as Array<{ name: string }>;
  if (!arCols.some((c) => c.name === "company_id")) {
    db.exec("ALTER TABLE ascenda_results ADD COLUMN company_id INTEGER REFERENCES companies(id) ON DELETE CASCADE");
    db.exec("CREATE INDEX IF NOT EXISTS idx_ascenda_results_company_period ON ascenda_results (company_id, period_key)");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS branch_daily_revenue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      revenue REAL NOT NULL,
      recorded_by INTEGER REFERENCES users(id),
      recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      source TEXT,
      -- 'shift_close' (set by Phase 3 hook) | 'admin_edit' | NULL.
      UNIQUE (branch_id, date)
    );
    CREATE INDEX IF NOT EXISTS idx_branch_revenue_branch_date
      ON branch_daily_revenue (branch_id, date);
  `);

  // bill_count (owner 2026-06-25): จำนวนบิล/ใบเสร็จทั้งวัน — staff enter it next to
  // ยอดขาย at shift-close; the ACCOUNTA daybook shows it per day. Nullable so
  // existing rows + revenue-only backfills stay valid.
  const bdrCols = db.prepare("PRAGMA table_info(branch_daily_revenue)").all() as Array<{ name: string }>;
  if (!bdrCols.some((c) => c.name === "bill_count")) {
    db.exec("ALTER TABLE branch_daily_revenue ADD COLUMN bill_count INTEGER");
  }

  // Seed the 7 default KPIs the owner specified. Idempotent — only
  // inserts when ascenda_kpis is empty so editing/removing seeded
  // rows in production doesn't bring them back on next boot.
  const kpiCount = (db.prepare(
    "SELECT COUNT(*) AS n FROM ascenda_kpis"
  ).get() as { n: number }).n;
  if (kpiCount === 0) {
    const ins = db.prepare(`
      INSERT INTO ascenda_kpis
        (scope, kind, title, description, unit, target_value, target_op, weight, display_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    // Branch-scope KPIs (1-6) — each branch evaluated separately.
    ins.run("branch", "attendance_pct", "อัตราการขาด/ลา/มาสาย",
      "เปอร์เซ็นต์ของชั่วโมงที่ทีมขาด ลา หรือมาสาย เทียบกับชั่วโมงที่วางแผนไว้",
      "%", 10, "lte", 2, 1);
    ins.run("branch", "incident_count", "อุบัติเหตุในที่ทำงาน",
      "จำนวนครั้งของอุบัติเหตุที่เกิดขึ้นในที่ทำงาน รวมพนักงานบาดเจ็บและทรัพย์สินเสียหาย",
      "ครั้ง", 0, "lte", 3, 2);
    ins.run("branch", "wrong_order_count", "ออเดอร์ผิด / ปฏิเสธลูกค้า",
      "จำนวนครั้งของออเดอร์ที่ทำผิดสเป็คหรือปฏิเสธคำสั่งของลูกค้า",
      "ครั้ง", 0, "lte", 2, 3);
    ins.run("branch", "complaint_count", "ข้อร้องเรียนจากลูกค้า",
      "จำนวนข้อร้องเรียนที่เข้ามาจากลูกค้าทุกช่องทาง (LINE / Google / ฯลฯ)",
      "ครั้ง", 0, "lte", 2, 4);
    ins.run("branch", "cog_pct", "ต้นทุนวัตถุดิบ (COG)",
      "Cost of Goods — เปอร์เซ็นต์ของต้นทุนวัตถุดิบเทียบกับยอดขาย เป้า ≤ 35%",
      "%", 35, "lte", 2, 5);
    ins.run("branch", "col_pct_auto", "ต้นทุนแรงงาน (COL)",
      "Cost of Labour — คำนวณอัตโนมัติจากชั่วโมงตามตารางเวร × ค่าตอบแทน ÷ รายได้เฉลี่ย 3 เดือนหลังสุด เป้า ≤ 20%",
      "%", 20, "lte", 2, 6);
    // Company-scope KPI (7) — one evaluation across all branches.
    ins.run("company", "sales_growth_pct", "ยอดขายเฉลี่ยโต",
      "เปรียบเทียบยอดขายเฉลี่ยรายเดือนกับเดือนก่อนหน้า เป้า ≥ 20%",
      "%", 20, "gte", 3, 7);
  }

  // ── INSIGNA (2026-05-30) ────────────────────────────────────
  // Privacy-first marketing intelligence engine. Lives in-process
  // (Mode A from spec section 2) — same Next.js, same SQLite file,
  // but logically isolated:
  //   - Tables prefixed `insigna_*` so the PII lint below can
  //     scan them in isolation and refuse the migration if any
  //     forbidden column slips in.
  //   - Hash salt (INSIGNA_SALT) read from env in lib/insigna/hash.ts
  //     — NEVER referenced from booking code, enforced by code
  //     organization rather than process boundary.
  //   - Foreign keys are intra-INSIGNA only. We do NOT reference
  //     users.id, bookings.id, etc. — pseudonymity must survive
  //     even an "insigna_* only" leak.
  //
  // See INSIGNA spec sections 3 + 6 for the full data model + privacy
  // requirements. The CREATE TABLE blocks below mirror sections 3.1
  // through 3.13 verbatim.
  db.exec(`
    -- 3.1 Customer (pseudonymous profile). customer_hash is the
    -- 64-char hex output of HMAC-SHA256(line_user_id OR phone,
    -- INSIGNA_SALT). No PII columns — PII lives in the booking
    -- system (users table). NEVER add name/phone/email/dob here.
    CREATE TABLE IF NOT EXISTS insigna_customers (
      customer_hash         TEXT PRIMARY KEY,
      birth_year            INTEGER,
      gender                TEXT CHECK (gender IN ('M','F','X')),
      consent_marketing     INTEGER NOT NULL DEFAULT 0,
      consent_analytics     INTEGER NOT NULL DEFAULT 0,
      acquisition_source    TEXT,
      acquisition_campaign  TEXT,
      acquisition_date      TEXT,
      created_at            TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_visit_at         TEXT,
      total_visits          INTEGER NOT NULL DEFAULT 0,
      persona_tag           TEXT,
      churn_risk_score      REAL NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_insigna_customers_persona ON insigna_customers(persona_tag);
    CREATE INDEX IF NOT EXISTS idx_insigna_customers_churn ON insigna_customers(churn_risk_score) WHERE churn_risk_score > 0.5;

    -- 3.2 Reservation shadow record. reservation_id is the opaque
    -- token pushed by booking; we do NOT decode it back to the real
    -- bookings.id (cross-wall integrity).
    CREATE TABLE IF NOT EXISTS insigna_reservations (
      reservation_id        TEXT PRIMARY KEY,
      customer_hash         TEXT NOT NULL REFERENCES insigna_customers(customer_hash) ON DELETE CASCADE,
      booked_at             TEXT NOT NULL,
      scheduled_at          TEXT NOT NULL,
      party_size            INTEGER NOT NULL,
      channel               TEXT NOT NULL CHECK (channel IN ('LINE','WALKIN','PARTNER','PHONE')),
      status                TEXT NOT NULL CHECK (status IN ('CONFIRMED','CANCELLED','NOSHOW','COMPLETED')),
      special_occasion      TEXT,
      modified_count        INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_insigna_reservations_customer ON insigna_reservations(customer_hash);
    CREATE INDEX IF NOT EXISTS idx_insigna_reservations_scheduled ON insigna_reservations(scheduled_at);

    -- 3.3 Visit — the unit of analysis. visit_token is random per
    -- visit (no relation to reservation_id pattern) so a leaked
    -- visits row reveals no reservation context unless joined.
    CREATE TABLE IF NOT EXISTS insigna_visits (
      visit_token           TEXT PRIMARY KEY,
      customer_hash         TEXT NOT NULL REFERENCES insigna_customers(customer_hash) ON DELETE CASCADE,
      reservation_id        TEXT REFERENCES insigna_reservations(reservation_id) ON DELETE SET NULL,
      arrived_at            TEXT NOT NULL,
      departed_at           TEXT,
      party_size            INTEGER NOT NULL,
      party_type            TEXT NOT NULL CHECK (party_type IN ('SOLO','COUPLE','FAMILY','FRIENDS','BUSINESS','UNKNOWN')),
      table_id              TEXT,
      table_zone            TEXT CHECK (table_zone IN ('INDOOR','OUTDOOR','BAR','WINDOW','PRIVATE')),
      weather               TEXT,
      visit_trigger_src     TEXT,
      staff_notes           TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_insigna_visits_customer ON insigna_visits(customer_hash);
    CREATE INDEX IF NOT EXISTS idx_insigna_visits_arrived ON insigna_visits(arrived_at);

    -- 3.4 Order items. menu_name_snapshot is DENORMALIZED — that's
    -- intentional per spec (historical accuracy if a menu item is
    -- later renamed). It's a menu name, NOT a customer name; the
    -- _snapshot suffix is what the PII lint allows past the 'name'
    -- blacklist.
    CREATE TABLE IF NOT EXISTS insigna_order_items (
      order_item_id         INTEGER PRIMARY KEY AUTOINCREMENT,
      visit_token           TEXT NOT NULL REFERENCES insigna_visits(visit_token) ON DELETE CASCADE,
      menu_id               TEXT NOT NULL,
      menu_name_snapshot    TEXT NOT NULL,
      category              TEXT NOT NULL CHECK (category IN ('APPETIZER','MAIN','PASTA','DESSERT','DRINK','WINE','OTHER')),
      quantity              INTEGER NOT NULL,
      unit_price            REAL NOT NULL,
      special_request       TEXT,
      is_repeat_order       INTEGER NOT NULL DEFAULT 0,
      ordered_at            TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_insigna_order_items_visit ON insigna_order_items(visit_token);
    CREATE INDEX IF NOT EXISTS idx_insigna_order_items_menu ON insigna_order_items(menu_id);

    -- 3.5 Menu interactions (browse behavior). Optional source —
    -- only populated when LIFF menu surfaces are integrated (Phase 5).
    CREATE TABLE IF NOT EXISTS insigna_menu_interactions (
      interaction_id        INTEGER PRIMARY KEY AUTOINCREMENT,
      visit_token           TEXT NOT NULL REFERENCES insigna_visits(visit_token) ON DELETE CASCADE,
      menu_id               TEXT NOT NULL,
      action                TEXT NOT NULL CHECK (action IN ('VIEWED','EXPANDED','ADDED','REMOVED')),
      time_spent_sec        INTEGER,
      ordered               INTEGER NOT NULL DEFAULT 0,
      timestamp             TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_insigna_menu_interactions_visit ON insigna_menu_interactions(visit_token);

    -- 3.6 Feedback. comment is free-text customer review — it may
    -- contain incidental PII (a name a customer voluntarily includes
    -- e.g. "the waiter Jay was great"). We accept that as inherent
    -- to feedback content; the PII lint targets *column intent*, not
    -- the value. AI sentiment + theme extraction stays NULL until
    -- Phase 2 swaps in Claude API.
    CREATE TABLE IF NOT EXISTS insigna_feedback (
      feedback_id           INTEGER PRIMARY KEY AUTOINCREMENT,
      visit_token           TEXT NOT NULL UNIQUE REFERENCES insigna_visits(visit_token) ON DELETE CASCADE,
      rating                INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
      food_rating           INTEGER CHECK (food_rating BETWEEN 1 AND 5),
      service_rating        INTEGER CHECK (service_rating BETWEEN 1 AND 5),
      ambience_rating       INTEGER CHECK (ambience_rating BETWEEN 1 AND 5),
      comment               TEXT,
      sentiment             TEXT,
      themes                TEXT,
      submitted_at          TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- 3.7 Tags (derived / staff-added / AI-suggested).
    CREATE TABLE IF NOT EXISTS insigna_customer_tags (
      id                    INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_hash         TEXT NOT NULL REFERENCES insigna_customers(customer_hash) ON DELETE CASCADE,
      tag                   TEXT NOT NULL,
      source                TEXT NOT NULL CHECK (source IN ('DERIVED','STAFF','AI')),
      confidence            REAL NOT NULL DEFAULT 1.0,
      created_at            TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(customer_hash, tag)
    );

    -- 3.8 Marketing campaigns.
    CREATE TABLE IF NOT EXISTS insigna_marketing_campaigns (
      campaign_id           TEXT PRIMARY KEY,
      channel               TEXT NOT NULL,
      campaign_name         TEXT NOT NULL,  -- "name" → "campaign_name" so the lint doesn't choke
      start_date            TEXT NOT NULL,
      end_date              TEXT,
      budget                REAL NOT NULL DEFAULT 0,
      actual_spend          REAL NOT NULL DEFAULT 0,
      goal_metric           TEXT,
      notes                 TEXT
    );

    -- 3.9 Campaign touchpoints. metadata is JSON-encoded text.
    CREATE TABLE IF NOT EXISTS insigna_campaign_touchpoints (
      id                    INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_hash         TEXT NOT NULL REFERENCES insigna_customers(customer_hash) ON DELETE CASCADE,
      campaign_id           TEXT NOT NULL REFERENCES insigna_marketing_campaigns(campaign_id) ON DELETE CASCADE,
      touchpoint_type       TEXT NOT NULL,
      timestamp             TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      metadata              TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_insigna_touchpoints_customer ON insigna_campaign_touchpoints(customer_hash);

    -- 3.10 Attribution ledger.
    CREATE TABLE IF NOT EXISTS insigna_attribution_ledger (
      id                    INTEGER PRIMARY KEY AUTOINCREMENT,
      visit_token           TEXT NOT NULL REFERENCES insigna_visits(visit_token) ON DELETE CASCADE,
      campaign_id           TEXT REFERENCES insigna_marketing_campaigns(campaign_id) ON DELETE SET NULL,
      channel               TEXT NOT NULL,
      attribution_model     TEXT NOT NULL CHECK (attribution_model IN ('first_touch','last_touch','linear','time_decay','position')),
      attributed_revenue    REAL NOT NULL,
      attribution_weight    REAL NOT NULL,
      computed_at           TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_insigna_attribution_visit ON insigna_attribution_ledger(visit_token);

    -- 3.11 Referral codes. The OWNER is the customer who gets the
    -- credit when their friends use it.
    CREATE TABLE IF NOT EXISTS insigna_referral_codes (
      code                       TEXT PRIMARY KEY,
      owner_customer_hash        TEXT NOT NULL REFERENCES insigna_customers(customer_hash) ON DELETE CASCADE,
      created_at                 TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      expires_at                 TEXT,
      uses_count                 INTEGER NOT NULL DEFAULT 0,
      converted_count            INTEGER NOT NULL DEFAULT 0,
      total_attributed_revenue   REAL NOT NULL DEFAULT 0
    );

    -- 3.12 Daily rollup precompute.
    CREATE TABLE IF NOT EXISTS insigna_daily_marketing_rollup (
      id                    INTEGER PRIMARY KEY AUTOINCREMENT,
      rollup_date           TEXT NOT NULL,
      channel               TEXT NOT NULL,
      spend                 REAL NOT NULL DEFAULT 0,
      new_customers         INTEGER NOT NULL DEFAULT 0,
      visits                INTEGER NOT NULL DEFAULT 0,
      revenue               REAL NOT NULL DEFAULT 0,
      roas                  REAL,
      cac                   REAL,
      computed_at           TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(rollup_date, channel)
    );

    -- 3.13 Ingestion audit. payload_hash is a hash of the payload,
    -- NOT the payload itself — that's the entire point. Anyone
    -- reading the audit can verify "this exact event was processed
    -- at this exact moment" without recovering what the event
    -- contained. customer_hash is allowed (it's already
    -- pseudonymous everywhere else).
    CREATE TABLE IF NOT EXISTS insigna_ingestion_audit (
      id                    INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type            TEXT NOT NULL,
      customer_hash         TEXT,
      payload_hash          TEXT NOT NULL,
      received_at           TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      processed             INTEGER NOT NULL DEFAULT 1,
      error                 TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_insigna_audit_received ON insigna_ingestion_audit(received_at);

    -- 3.14 Review funnel (owner 2026-09-23). A feedback flow the customer
    -- opens from a QR / LINE link after a visit: rate 1-5 (+ optional axes
    -- + free-text), then EVERYONE is offered the branch's Google review
    -- link — the wording just leans positive on a high score and
    -- apologetic on a low one (NO gating: routing only satisfied customers
    -- to Google violates Google policy, so the link is shown to all;
    -- owner-confirmed 2026-09-23). The reward is granted for completing the
    -- survey, never for a positive or a Google review. The only identity
    -- link is the OPTIONAL customer_hash (the one-way INSIGNA pseudonym,
    -- allowed by the lint) — no name/phone/email is ever stored; the
    -- comment field may carry incidental PII the customer types, the same
    -- caveat as insigna_feedback.comment.
    CREATE TABLE IF NOT EXISTS insigna_review_requests (
      token             TEXT PRIMARY KEY,           -- random, unguessable; keys the reward + tracking
      branch_id         INTEGER REFERENCES branches(id) ON DELETE SET NULL,
      rating            INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
      food_rating       INTEGER CHECK (food_rating BETWEEN 1 AND 5),
      service_rating    INTEGER CHECK (service_rating BETWEEN 1 AND 5),
      ambience_rating   INTEGER CHECK (ambience_rating BETWEEN 1 AND 5),
      return_intent     INTEGER CHECK (return_intent IN (0, 1)),  -- "จะกลับมาอีกไหม", optional
      comment           TEXT,
      -- Optional link to a returning customer WITHOUT storing PII: the
      -- one-way INSIGNA pseudonym HMAC(line:<userId>) (owner 2026-09-23,
      -- "พ่วง userID แต่ไม่เก็บชื่อ"). NULL for anonymous QR reviews. It's
      -- the same customer_hash used across INSIGNA, so the PII lint allows
      -- it; the raw LINE id is resolved from review_invites and hashed at
      -- the call site, never stored here.
      customer_hash     TEXT,
      tier              TEXT NOT NULL CHECK (tier IN ('high', 'low')),  -- routing bucket at submit time
      routed_google     INTEGER NOT NULL DEFAULT 0,  -- did we surface the Google CTA (1 whenever URL configured)
      clicked_google    INTEGER NOT NULL DEFAULT 0,  -- did they tap through to Google
      reward_code       TEXT,                        -- issued on completion (survey), for next-visit claim
      reward_claimed    INTEGER NOT NULL DEFAULT 0,
      reward_claimed_at TEXT,
      created_at        TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_insigna_review_created ON insigna_review_requests(created_at);
    CREATE INDEX IF NOT EXISTS idx_insigna_review_branch ON insigna_review_requests(branch_id, created_at);
    -- NOTE: the customer_hash index is created AFTER the ALTER guard below,
    -- not here — on a DB where insigna_review_requests already exists WITHOUT
    -- customer_hash, this CREATE TABLE is a no-op, so indexing customer_hash
    -- here would throw "no such column" before the ALTER adds it (prod boot
    -- outage 2026-09-24). Index it once the column is guaranteed to exist.
    -- UNIQUE so a minted reward code is unambiguous at redemption. SQLite
    -- allows many NULLs in a UNIQUE index, so no-reward rows are unaffected.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_insigna_review_reward ON insigna_review_requests(reward_code);

    -- Review invite links (owner 2026-09-23). Maps an opaque token to the
    -- LINE userId it was sent to, so a review opened from a LINE thank-you
    -- card can be tied to that customer's INSIGNA pseudonym. This is an
    -- OPERATIONAL table (like bookings) holding a raw line_user_id — NOT an
    -- insigna_* table, by design: the id is resolved and hashed at submit,
    -- and only the hash crosses into INSIGNA storage. Anonymous QR reviews
    -- carry no token and never touch this table.
    CREATE TABLE IF NOT EXISTS review_invites (
      token         TEXT PRIMARY KEY,
      line_user_id  TEXT NOT NULL,
      branch_id     INTEGER REFERENCES branches(id) ON DELETE CASCADE,
      created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      expires_at    TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_review_invites_expires ON review_invites(expires_at);

    -- Bill ↔ customer link (INSIGNA CRM Phase 1, owner 2026-09-24). Ties a POS
    -- receipt (salesa_receipts key: branch+date+bill_no) to a customer's
    -- pseudonym so their basket / spend / visit times / frequency can be rolled
    -- up per person. No FK to insigna_customers on purpose — a customer known
    -- only from a LINE review (not the visit graph) can still be linked. Carries
    -- no PII (customer_hash is the one-way pseudonym); UNIQUE on the bill so one
    -- receipt belongs to at most one customer.
    CREATE TABLE IF NOT EXISTS insigna_customer_bills (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_hash TEXT NOT NULL,
      branch_id     INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      sale_date     TEXT NOT NULL,
      bill_no       TEXT NOT NULL,
      linked_by     INTEGER REFERENCES users(id),
      linked_at     TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (branch_id, sale_date, bill_no)
    );
    CREATE INDEX IF NOT EXISTS idx_insigna_customer_bills_cust ON insigna_customer_bills(customer_hash);

    -- Unified customer-chat inbox (owner 2026-09-26). Inbound messages from
    -- every customer channel (LINE OA per branch first; Facebook later) land in
    -- one place so staff reply from the back office. channel_code is the webhook
    -- code (messaging_channels.code / branch slug) used to resolve the SEND
    -- token. external_user_id is the platform id (LINE userId) — operational,
    -- like review_invites; display_name is fetched once for a usable list.
    CREATE TABLE IF NOT EXISTS inbox_conversations (
      id                   INTEGER PRIMARY KEY AUTOINCREMENT,
      channel              TEXT NOT NULL DEFAULT 'line',
      channel_code         TEXT NOT NULL,
      branch_id            INTEGER REFERENCES branches(id) ON DELETE SET NULL,
      external_user_id     TEXT NOT NULL,
      display_name         TEXT,
      last_message_at      TEXT,
      last_message_preview TEXT,
      last_inbound_at      TEXT,
      unread               INTEGER NOT NULL DEFAULT 0,
      status               TEXT NOT NULL DEFAULT 'open',   -- 'open' | 'closed'
      created_at           TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (channel, channel_code, external_user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_inbox_conv_recent ON inbox_conversations(last_message_at DESC);
    CREATE INDEX IF NOT EXISTS idx_inbox_conv_branch ON inbox_conversations(branch_id, last_message_at DESC);
    CREATE TABLE IF NOT EXISTS inbox_messages (
      id                  INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id     INTEGER NOT NULL REFERENCES inbox_conversations(id) ON DELETE CASCADE,
      direction           TEXT NOT NULL,   -- 'in' (customer) | 'out' (staff)
      body                TEXT NOT NULL,
      sent_by             INTEGER REFERENCES users(id),
      external_message_id TEXT,
      media_kind          TEXT,   -- 'image' | 'sticker' | null (text)
      media_ref           TEXT,   -- sticker: stickerId; image: null (uses external_message_id)
      created_at          TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_inbox_msg_conv ON inbox_messages(conversation_id, id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_inbox_msg_extid ON inbox_messages(external_message_id) WHERE external_message_id IS NOT NULL;
  `);
  // media_kind/media_ref (owner 2026-09-26): render an actual image (fetched
  // on-demand from LINE by external_message_id) or a sticker (from LINE's sticker
  // CDN by media_ref = stickerId) instead of a "[รูปภาพ]"/"[สติกเกอร์]" placeholder.
  {
    const imcols = db.prepare("PRAGMA table_info(inbox_messages)").all() as Array<{ name: string }>;
    if (!imcols.some((c) => c.name === "media_kind")) db.exec("ALTER TABLE inbox_messages ADD COLUMN media_kind TEXT");
    if (!imcols.some((c) => c.name === "media_ref")) db.exec("ALTER TABLE inbox_messages ADD COLUMN media_ref TEXT");
  }
  // Facebook Messenger channel (owner 2026-09-29) — a connected Page so its
  // Messenger chats land in the same น้องฮูก inbox as LINE (channel='facebook').
  // Tokens stored encrypted (secret-vault). page_id is the webhook channel_code.
  db.exec(`
    CREATE TABLE IF NOT EXISTS facebook_channels (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      page_id      TEXT UNIQUE NOT NULL,
      page_name    TEXT,
      access_token TEXT,                         -- enc:v1: Page access token (Send API)
      app_secret   TEXT,                         -- enc:v1: App secret (webhook signature)
      verify_token TEXT,                         -- webhook verification token (GET handshake)
      branch_id    INTEGER REFERENCES branches(id) ON DELETE SET NULL,
      updated_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_by   INTEGER REFERENCES users(id)
    );
  `);
  db.exec(`

    -- CLINICA (owner 2026-09-26): AT HOME CLINIC HIS imports, stored at line-item
    -- grain so ANALYTICA can aggregate by day/month/any range. Import is
    -- range-based (replace-in-range), so re-importing a span overwrites cleanly.
    CREATE TABLE IF NOT EXISTS clinica_bills (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id     INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      bill_no       TEXT NOT NULL,
      bill_date     TEXT NOT NULL DEFAULT '',   -- ISO; '' when the source date was unparseable
      bill_time     TEXT,
      hn            TEXT,
      payer_group   TEXT,                        -- กลุ่มลูกค้า (เงินสด / ประกันแต่ละเจ้า / บริษัท)
      staff         TEXT,                        -- ผู้ทำรายการ
      gross         REAL NOT NULL DEFAULT 0,
      bill_discount REAL NOT NULL DEFAULT 0,
      net           REAL NOT NULL DEFAULT 0,     -- รวมสุทธิ (บิลนี้)
      paid          REAL NOT NULL DEFAULT 0,
      due           REAL NOT NULL DEFAULT 0,     -- ยอดค้างชำระ (AR)
      created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (branch_id, bill_no)
    );
    CREATE INDEX IF NOT EXISTS idx_clinica_bills_date ON clinica_bills(branch_id, bill_date);
    CREATE INDEX IF NOT EXISTS idx_clinica_bills_payer ON clinica_bills(branch_id, payer_group);
    CREATE TABLE IF NOT EXISTS clinica_bill_items (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      bill_id       INTEGER NOT NULL REFERENCES clinica_bills(id) ON DELETE CASCADE,
      code          TEXT,
      name          TEXT,
      qty           REAL NOT NULL DEFAULT 0,
      unit          TEXT,
      line_gross    REAL NOT NULL DEFAULT 0,
      line_discount REAL NOT NULL DEFAULT 0,
      line_net      REAL NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_clinica_items_bill ON clinica_bill_items(bill_id);
    CREATE TABLE IF NOT EXISTS clinica_visits (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id   INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      visit_no    TEXT NOT NULL,
      visit_date  TEXT NOT NULL DEFAULT '',
      visit_time  TEXT,
      hn          TEXT,
      gender      TEXT,
      birth_date  TEXT,
      doctor      TEXT,
      dx_code     TEXT NOT NULL DEFAULT '',   -- '' not NULL, so the UNIQUE dedup below is reliable (CLAUDE.md: NULL≠NULL in UNIQUE)
      dx_th       TEXT,
      dx_en       TEXT,
      created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (branch_id, visit_no, dx_code)
    );
    CREATE INDEX IF NOT EXISTS idx_clinica_visits_date ON clinica_visits(branch_id, visit_date);

    -- Receipt Report (owner 2026-10-04): how each bill was paid (cash / bank /
    -- receivable), one row per receipt payment line. Range-replace by receipt date,
    -- like invoices. Receipt dates can be back-dated to the service day, so these
    -- rows say WHAT was paid and through which channel — not when late money arrived.
    CREATE TABLE IF NOT EXISTS clinica_receipts (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id     INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      receipt_no    TEXT NOT NULL,
      installment   INTEGER NOT NULL DEFAULT 1,
      bill_no       TEXT NOT NULL DEFAULT '',   -- เอกสารอ้างอิง (BL invoice this receipt settles)
      receipt_date  TEXT NOT NULL DEFAULT '',
      receipt_time  TEXT,
      hn            TEXT,
      payer_group   TEXT,
      channel       TEXT NOT NULL DEFAULT '',   -- ช่องทางชำระ as printed, e.g. 'เงินสด (เงินสด)'
      paid          REAL NOT NULL DEFAULT 0,
      fee           REAL NOT NULL DEFAULT 0,
      outstanding   REAL NOT NULL DEFAULT 0,    -- > 0 when the line books a receivable (insurer share)
      created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (branch_id, receipt_no, installment)
    );
    CREATE INDEX IF NOT EXISTS idx_clinica_receipts_date ON clinica_receipts(branch_id, receipt_date);
    CREATE INDEX IF NOT EXISTS idx_clinica_receipts_bill ON clinica_receipts(branch_id, bill_no);

    -- Late payments of receivables, detected when an import shows a bill's
    -- outstanding amount dropped (or the bill left the outstanding report).
    -- settled_date defaults to the import day and is confirmed/edited by a person;
    -- only confirmed rows feed cash-in downstream.
    CREATE TABLE IF NOT EXISTS clinica_settlements (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id     INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      bill_no       TEXT NOT NULL,
      bill_date     TEXT NOT NULL DEFAULT '',
      payer_group   TEXT,
      amount        REAL NOT NULL,
      detected_on   TEXT NOT NULL,              -- ISO day the import noticed it
      settled_date  TEXT NOT NULL,              -- ISO day the money arrived (editable)
      channel       TEXT,                       -- where it landed (set on confirm)
      status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','dismissed')),
      source        TEXT NOT NULL DEFAULT 'invoice',
      confirmed_by  INTEGER REFERENCES users(id),
      confirmed_at  TEXT,
      created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_clinica_settle_branch ON clinica_settlements(branch_id, status, settled_date);
    CREATE INDEX IF NOT EXISTS idx_clinica_settle_bill ON clinica_settlements(branch_id, bill_no);

    -- Other billed amounts (owner 2026-12-12): income billed (วางบิล) to a company / agency that is NOT in the HIS files, keyed by hand in the clinic report.
    -- Counted in the report (total, receivable, by customer) and posted to ACCOUNTA as an open receivable until it is marked paid.
    CREATE TABLE IF NOT EXISTS clinica_other_bills (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id   INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      bill_date   TEXT NOT NULL,                 -- the date the bill (วางบิล) was made
      customer    TEXT NOT NULL,                 -- the company / agency billed (shown like a payer group)
      doc_no      TEXT NOT NULL DEFAULT '',      -- the billing document number
      description TEXT NOT NULL DEFAULT '',
      amount      REAL NOT NULL,                 -- total, VAT included
      paid_date   TEXT,                          -- when the money arrived (NULL = still owed)
      channel     TEXT,                          -- where it landed
      created_by  INTEGER REFERENCES users(id),
      created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at  TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_clinica_other_branch ON clinica_other_bills(branch_id, bill_date);
    -- Live sales of a day while the shift is still open (owner 2026-12-12): the POS report (FeedMe) read every hour and keyed here — per-channel rows go to accounta_income
    -- (source='live_sales'); this keeps the bill / draft figures. The shift close replaces both with the final numbers.
    CREATE TABLE IF NOT EXISTS live_sales (
      branch_id   INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      sales_date  TEXT NOT NULL,
      bill_count  INTEGER NOT NULL DEFAULT 0,
      draft_count INTEGER NOT NULL DEFAULT 0,
      draft_nett  REAL NOT NULL DEFAULT 0,
      void_count  INTEGER NOT NULL DEFAULT 0,
      bill_nett   REAL NOT NULL DEFAULT 0,
      note        TEXT,
      captured_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      captured_by INTEGER REFERENCES users(id),
      PRIMARY KEY (branch_id, sales_date)
    );
    -- The HIS bills and the hand-keyed ones as one list, for the report's money figures (ids of the keyed ones are negative so they never meet a bill item).
    DROP VIEW IF EXISTS clinica_bills_all;
    CREATE VIEW clinica_bills_all AS
      SELECT id, branch_id, bill_no, bill_date, bill_time, hn, payer_group, staff, gross, bill_discount, net, paid, due, created_at FROM clinica_bills
      UNION ALL
      SELECT -id, branch_id, 'OB-' || id, bill_date, NULL, NULL, customer, NULL, amount, 0, amount,
             CASE WHEN paid_date IS NOT NULL THEN amount ELSE 0 END, CASE WHEN paid_date IS NULL THEN amount ELSE 0 END, created_at FROM clinica_other_bills;
  `);

  // Idempotent add for DBs that created insigna_review_requests before the
  // customer_hash column landed (owner 2026-09-23). Must run BEFORE the
  // customer_hash index is created — on an existing table the CREATE TABLE
  // above is a no-op, so the column only appears here.
  const rrCols = db.prepare("PRAGMA table_info(insigna_review_requests)").all() as Array<{ name: string }>;
  if (!rrCols.some((c) => c.name === "customer_hash")) {
    db.exec("ALTER TABLE insigna_review_requests ADD COLUMN customer_hash TEXT");
  }
  // Now the column exists in every case (fresh CREATE TABLE or ALTER above),
  // so the index is safe to create.
  db.exec("CREATE INDEX IF NOT EXISTS idx_insigna_review_customer ON insigna_review_requests(customer_hash)");

  // ── INSIGNA membership (owner 2026-10-03) ──────────────────────────────
  // A customer signs up from the branch LINE OA (QR → keyword → sign-up page),
  // gives the minimum we need for marketing — birthday (day/month/year as
  // three numbers, never a full date column), gender, a coarse home area,
  // how they found us, and their marketing consent — and gets a member code
  // YYMMXXXX (พ.ศ. year, month, 4-digit sequence: 69100001 = the first
  // sign-up of ตุลาคม 2569). No name is stored anywhere. member_code and
  // scan_token are pseudonyms (the PII lint allows them); the LINE userId
  // stays in the operational member_links table outside the wall.
  {
    const cc = new Set((db.prepare("PRAGMA table_info(insigna_customers)").all() as Array<{ name: string }>).map((c) => c.name));
    const add = (col: string, ddl: string) => { if (!cc.has(col)) db.exec(`ALTER TABLE insigna_customers ADD COLUMN ${col} ${ddl}`); };
    add("member_code", "TEXT");          // 'YYMMXXXX'
    add("member_since", "TEXT");         // ISO datetime of sign-up
    add("birth_month", "INTEGER");       // 1-12
    add("birth_day", "INTEGER");         // 1-31
    add("home_area", "TEXT");            // coarse: อำเภอ / จังหวัด the customer typed
    add("consent_at", "TEXT");           // when the privacy notice was accepted
    add("scan_token", "TEXT");           // random; the member-card QR staff scan at checkout
    add("signup_branch_id", "INTEGER");  // the branch OA they signed up through
    // Indexes only once the columns are guaranteed (2026-05-28 lesson).
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_insigna_customers_member_code ON insigna_customers(member_code)");
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_insigna_customers_scan_token ON insigna_customers(scan_token)");
    db.exec("CREATE INDEX IF NOT EXISTS idx_insigna_customers_birth ON insigna_customers(birth_month, birth_day)");
  }
  db.exec(`
    -- Per-month member-code counter: ym 'YYMM' (พ.ศ.) → last sequence issued.
    CREATE TABLE IF NOT EXISTS insigna_member_seq (
      ym    TEXT PRIMARY KEY,
      last  INTEGER NOT NULL DEFAULT 0
    );
    -- OPERATIONAL (not insigna_*): the customer's persistent link to their own
    -- member card (/m?t=…). Holds the raw LINE userId like review_invites does;
    -- the id is hashed at the call site and only the hash enters INSIGNA.
    CREATE TABLE IF NOT EXISTS member_links (
      line_user_id  TEXT PRIMARY KEY,
      token         TEXT NOT NULL UNIQUE,
      branch_id     INTEGER REFERENCES branches(id) ON DELETE SET NULL,
      created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    -- Bill links made at checkout BEFORE the day's receipt file is imported
    -- (owner 2026-10-03: staff scan the member QR and type the bill number).
    -- Resolved into insigna_customer_bills by the receipt import / the cron.
    CREATE TABLE IF NOT EXISTS insigna_pending_bills (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_hash TEXT NOT NULL,
      branch_id     INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      sale_date     TEXT NOT NULL,
      bill_no       TEXT NOT NULL,
      linked_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (branch_id, sale_date, bill_no)
    );
    -- Member messages already pushed (birthday greeting once a year, win-back
    -- at most every 30 days) so a second click never repeats a message.
    CREATE TABLE IF NOT EXISTS insigna_member_pushes (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_hash TEXT NOT NULL,
      kind          TEXT NOT NULL,                 -- 'birthday' | 'winback'
      sent_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      sent_by       INTEGER REFERENCES users(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_insigna_member_pushes ON insigna_member_pushes(customer_hash, kind, sent_at);
  `);

  // ── FEASIBILITY (project investment feasibility, owner 2026-06-16) ──
  // One row per project. `inputs` holds the whole assumptions/startup/cost
  // model as JSON (shape in src/lib/feasibility.ts); all results are computed
  // client-side. `summary_cache` is a tiny {verdict, profit, payback} blob for
  // the list page so it needn't recompute every card. Scoped per creator in
  // the query layer (admin/super_admin only) — the SQLite equivalent of the
  // spec's RLS.
  db.exec(`
    CREATE TABLE IF NOT EXISTS feasibility_projects (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      created_by    INTEGER NOT NULL REFERENCES users(id),
      company       TEXT NOT NULL,
      project_name  TEXT NOT NULL,
      location      TEXT,
      business_type TEXT,
      status        TEXT NOT NULL DEFAULT 'draft',
      inputs        TEXT NOT NULL DEFAULT '{}',
      summary_cache TEXT,
      created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_feasibility_owner
      ON feasibility_projects(created_by, updated_at DESC);

    -- Itemised startup spend (owner 2026-06-16). Each startup category
    -- (construction/ffe/…) can hold a ledger of real payments — date, payee,
    -- amount, withholding tax (baht or %), document type + image, paid/pending.
    -- The category's number in feasibility_projects.inputs is kept = SUM(amount)
    -- of its items. Scoped via the parent project's owner.
    CREATE TABLE IF NOT EXISTS feasibility_startup_items (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id     INTEGER NOT NULL REFERENCES feasibility_projects(id) ON DELETE CASCADE,
      category       TEXT NOT NULL,
      paid_date      TEXT,
      item_name      TEXT NOT NULL,
      payee          TEXT,
      amount         REAL NOT NULL DEFAULT 0,
      wht_mode       TEXT NOT NULL DEFAULT 'none',  -- 'none' | 'baht' | 'pct'
      wht_value      REAL NOT NULL DEFAULT 0,
      doc_type       TEXT,                          -- 'tax_invoice' | 'receipt'
      payment_status TEXT NOT NULL DEFAULT 'paid',  -- 'paid' | 'pending'
      doc_image_path TEXT,
      created_at     TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at     TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_feasibility_startup_project
      ON feasibility_startup_items(project_id, category);
  `);

  // ── ACCOUNTA — expense ledger (owner 2026-06-16) ───────────────────
  // รายจ่าย: vendor bills, some paid / some on credit-term (ค้างชำระ).
  // Two time axes so we can show ACCRUAL (ตามบิล, by bill_date) vs CASH
  // FLOW (กระแสเงินสด, by paid_date) — e.g. a credit-card buy is booked in
  // the bill month but the cash only leaves when paid_date lands.
  // VAT (ภาษีซื้อ) is derived from the VAT-inclusive total when the bill
  // carries a full tax invoice (owner choice 2026-06-16): vat = round(total*7/107).
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounta_vendors (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT NOT NULL,
      tax_id      TEXT,
      category    TEXT,                          -- default category hint
      active      INTEGER NOT NULL DEFAULT 1,
      created_by  INTEGER REFERENCES users(id),
      created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_accounta_vendors_active
      ON accounta_vendors(active, name);

    CREATE TABLE IF NOT EXISTS accounta_expenses (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id       INTEGER REFERENCES branches(id),
      company_id      INTEGER REFERENCES companies(id),
      bill_date       TEXT NOT NULL,                 -- accrual date (วันที่ตามบิล)
      vendor_id       INTEGER REFERENCES accounta_vendors(id),
      vendor_name     TEXT,                          -- denormalised (free-text ok)
      category        TEXT,
      description     TEXT,
      amount_total    REAL NOT NULL DEFAULT 0,       -- VAT-inclusive total entered
      has_tax_invoice INTEGER NOT NULL DEFAULT 0,    -- มีใบกำกับภาษีเต็มรูป
      vat_amount      REAL NOT NULL DEFAULT 0,       -- ภาษีซื้อ (derived, overridable)
      base_amount     REAL NOT NULL DEFAULT 0,       -- amount_total - vat_amount
      payment_status  TEXT NOT NULL DEFAULT 'paid',  -- 'paid' | 'unpaid' (ค้างชำระ/เครดิตเทอม)
      payment_method  TEXT,                          -- 'cash'|'transfer'|'credit_card'|'director'|'other'
      paid_date       TEXT,                          -- cash-flow date (เงินออกจริง); null while unpaid
      doc_path        TEXT,                          -- uploaded receipt/invoice image (outside www-root)
      doc_mime        TEXT,
      ocr_source      TEXT,                          -- model id when created via OCR, else null
      ocr_cost_baht   REAL,                          -- estimated OCR cost for this bill
      review_status   TEXT NOT NULL DEFAULT 'confirmed', -- 'draft' (บิลจากไลน์ รอแอดมินตรวจ+ผูกสาขา) | 'confirmed'
      line_message_id TEXT,                          -- LINE message id when submitted via chat (dedup on webhook retry)
      note            TEXT,
      created_by      INTEGER REFERENCES users(id),
      created_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_accounta_expenses_bill
      ON accounta_expenses(branch_id, bill_date DESC);
    CREATE INDEX IF NOT EXISTS idx_accounta_expenses_paid
      ON accounta_expenses(payment_status, paid_date);

    -- OCR usage log: one row per bill-scan call, so the toggle UI can show
    -- "ใช้ไปแล้วกี่บาทเดือนนี้" without re-summing the Anthropic dashboard.
    CREATE TABLE IF NOT EXISTS accounta_ocr_usage (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      model         TEXT NOT NULL,
      input_tokens  INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      cost_baht     REAL NOT NULL DEFAULT 0,
      expense_id    INTEGER REFERENCES accounta_expenses(id) ON DELETE SET NULL,
      created_by    INTEGER REFERENCES users(id),
      created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_accounta_ocr_usage_created
      ON accounta_ocr_usage(created_at);

    -- Smart น้องฮูก usage log: one row per AI question, so the settings UI
    -- can show running spend (same pattern as the OCR counter).
    CREATE TABLE IF NOT EXISTS owl_ai_usage (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      model         TEXT NOT NULL,
      input_tokens  INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      cost_baht     REAL NOT NULL DEFAULT 0,
      question      TEXT,
      created_by    INTEGER REFERENCES users(id),
      created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_owl_ai_usage_created
      ON owl_ai_usage(created_at);

    -- Financial-analysis (กูรูการเงิน) usage log: one row per analysis call, so
    -- the AI spend counter can include it (same pattern as OCR / น้องฮูก). Uses
    -- Opus 4.8 so cost is priced via owlAiCostBaht, not the OCR table.
    CREATE TABLE IF NOT EXISTS fin_analysis_usage (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      model         TEXT NOT NULL,
      input_tokens  INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      cost_baht     REAL NOT NULL DEFAULT 0,
      branch_id     INTEGER REFERENCES branches(id) ON DELETE SET NULL,
      created_by    INTEGER REFERENCES users(id),
      created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_fin_analysis_usage_created
      ON fin_analysis_usage(created_at);

    -- Owner-extensible picklists (owner 2026-06-17): expense categories
    -- (seeded from the owner's Excel chart — UT/RT/GD/…) and payment
    -- channels (so future "director credit card · bank X" can be added
    -- without code). Expenses store the NAME as text; these tables are
    -- the dropdown source + add-new target.
    CREATE TABLE IF NOT EXISTS accounta_categories (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      code       TEXT,
      name       TEXT NOT NULL UNIQUE,
      description    TEXT,                 -- chart description (EN + TH)
      target_pct_min REAL,                 -- benchmark % of revenue (low)
      target_pct_max REAL,                 -- benchmark % of revenue (high)
      sort_order INTEGER NOT NULL DEFAULT 100,
      active     INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS accounta_payment_methods (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT NOT NULL UNIQUE,
      sort_order INTEGER NOT NULL DEFAULT 100,
      active     INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- เงินสด/บัญชีธนาคารที่ติดตาม (owner 2026-06-22, PEAK-style "เงินคงเหลือ").
    -- We don't tag each transaction to an account, so balances are tracked as
    -- manual snapshots: the owner records each account's balance + the as-of
    -- date; the dashboard shows them + a total. branch_id NULL = ทั้งบริษัท.
    CREATE TABLE IF NOT EXISTS accounta_cash_accounts (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id     INTEGER REFERENCES branches(id),
      name          TEXT NOT NULL,                 -- e.g. "เงินสดหน้าร้าน", "กสิกร xxxx"
      type          TEXT NOT NULL DEFAULT 'cash',  -- 'cash' | 'bank'
      bank_label    TEXT,                          -- free text: ธนาคาร/เลขบัญชีย่อ
      balance       REAL NOT NULL DEFAULT 0,       -- ยอดคงเหลือล่าสุด (snapshot)
      balance_as_of TEXT,                          -- YYYY-MM-DD ของยอดล่าสุด
      sort_order    INTEGER NOT NULL DEFAULT 100,
      active        INTEGER NOT NULL DEFAULT 1,
      note          TEXT,
      created_by    INTEGER REFERENCES users(id),
      created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_accounta_cash_accounts_branch
      ON accounta_cash_accounts(branch_id, active, sort_order);

    -- เงินสดย่อย (owner 2026-12-24, imprest): one fund per branch with ONE holder, a fixed
    -- วงเงิน and a per-item cap. Money in/out is logged in petty_cash_entries; every spend also
    -- creates a paid accounta_expenses row (payment_method = the fund's cash-account name) so the
    -- ledger stays the single source. The fund's cash account balance is kept in step.
    CREATE TABLE IF NOT EXISTS petty_cash_funds (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id       INTEGER NOT NULL UNIQUE REFERENCES branches(id),
      holder_user_id  INTEGER REFERENCES users(id),
      limit_amount    REAL NOT NULL DEFAULT 0,
      item_cap        REAL NOT NULL DEFAULT 0,       -- 0 = no per-item cap
      cash_account_id INTEGER REFERENCES accounta_cash_accounts(id),
      active          INTEGER NOT NULL DEFAULT 1,
      created_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS petty_cash_entries (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      fund_id     INTEGER NOT NULL REFERENCES petty_cash_funds(id),
      kind        TEXT NOT NULL CHECK (kind IN ('topup','spend')),
      entry_date  TEXT NOT NULL,
      amount      REAL NOT NULL,
      description TEXT,
      vendor_name TEXT,
      category    TEXT,
      expense_id  INTEGER,
      paid_by     INTEGER REFERENCES users(id),      -- the "จ่ายแล้ว" stamp: who recorded it
      created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      voided_at   TEXT,
      voided_by   INTEGER REFERENCES users(id),
      void_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_petty_cash_entries_fund ON petty_cash_entries(fund_id, entry_date DESC, id DESC);

    -- รายรับ by payment channel (owner 2026-06-17, from the Excel income
    -- side). Channels are an owner-extensible picklist; income rows record
    -- one amount per channel per day per branch.
    CREATE TABLE IF NOT EXISTS accounta_income_channels (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT NOT NULL UNIQUE,
      sort_order INTEGER NOT NULL DEFAULT 100,
      active     INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS accounta_income (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id   INTEGER REFERENCES branches(id),
      company_id  INTEGER REFERENCES companies(id),
      income_date TEXT NOT NULL,
      channel     TEXT,
      amount      REAL NOT NULL DEFAULT 0,
      note        TEXT,
      created_by  INTEGER REFERENCES users(id),
      created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_accounta_income_date
      ON accounta_income(branch_id, income_date DESC);
  `);

  // Financial-channel master (owner 2026-06-25): accounta_cash_accounts grows
  // from a plain cash/bank snapshot into the PEAK-style "ช่องทางการเงิน" master —
  // bank-account detail + กรรมการ credit-card detail (last 4 only, never the full
  // PAN/CVV) + ใช้รับเงิน/ใช้จ่ายเงิน flags. Feeds the วิธีจ่าย dropdown on รายจ่าย.
  // All additive + nullable; existing rows keep working as cash/bank.
  const cashCols = db.prepare("PRAGMA table_info(accounta_cash_accounts)").all() as Array<{ name: string }>;
  const addCashCol = (name: string, ddl: string) => {
    if (!cashCols.some((c) => c.name === name)) db.exec(`ALTER TABLE accounta_cash_accounts ADD COLUMN ${ddl}`);
  };
  addCashCol("bank_name", "bank_name TEXT");                 // ธนาคาร (ธ.ไทยพาณิชย์)
  addCashCol("account_type", "account_type TEXT");           // ประเภทบัญชี (ออมทรัพย์/กระแสรายวัน)
  addCashCol("account_name", "account_name TEXT");           // ชื่อบัญชี
  addCashCol("account_no", "account_no TEXT");               // เลขบัญชี (full — owner's own accounts)
  addCashCol("account_branch", "account_branch TEXT");       // ชื่อสาขาธนาคาร
  addCashCol("account_branch_no", "account_branch_no TEXT"); // เลขที่สาขาธนาคาร
  addCashCol("description", "description TEXT");              // คำอธิบายช่องทาง
  addCashCol("nickname", "nickname TEXT");                   // ชื่อเล่นบัญชี (KBiz / SCB ออมทรัพย์) — owner 2026-12-24
  addCashCol("card_last4", "card_last4 TEXT");               // บัตรเครดิตกรรมการ: 4 ตัวท้ายเท่านั้น
  addCashCol("settle_day", "settle_day INTEGER");            // วันเตรียมโอน/ตัดรอบ (1-31) — full-pay paid_date defaults to this
  addCashCol("use_income", "use_income INTEGER NOT NULL DEFAULT 1");   // ใช้รับเงิน
  addCashCol("use_expense", "use_expense INTEGER NOT NULL DEFAULT 1"); // ใช้จ่ายเงิน
  addCashCol("purpose", "purpose TEXT");                     // หน้าที่บัญชี: savings|working|payroll_tax|procurement|other (owner 2026-11-26)

  // ── Bank reconciliation (owner 2026-11-26: monthly) ───────────────────────────────────────────
  // A statement file (CSV / Excel from the bank) is imported per account; each line is matched to what the system already knows
  // (an ACCOUNTA expense / income, or the other side of a transfer between company accounts), or set aside with a reason.
  // A month is closed per account when every line is matched or explained. Additive only.
  db.exec(`
    CREATE TABLE IF NOT EXISTS bank_statements (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id      INTEGER NOT NULL REFERENCES accounta_cash_accounts(id),
      file_name       TEXT NOT NULL DEFAULT '',
      first_date      TEXT, last_date TEXT,
      opening_balance REAL, closing_balance REAL,
      line_count      INTEGER NOT NULL DEFAULT 0,
      chain_breaks    INTEGER NOT NULL DEFAULT 0,
      imported_by     INTEGER REFERENCES users(id),
      imported_at     TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS bank_lines (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      statement_id INTEGER NOT NULL REFERENCES bank_statements(id) ON DELETE CASCADE,
      account_id   INTEGER NOT NULL REFERENCES accounta_cash_accounts(id),
      period       TEXT NOT NULL,                          -- YYYY-MM of tx_date
      tx_date      TEXT NOT NULL,
      description  TEXT NOT NULL DEFAULT '',
      debit        REAL NOT NULL DEFAULT 0,                -- money out
      credit       REAL NOT NULL DEFAULT 0,                -- money in
      balance      REAL,
      line_hash    TEXT NOT NULL,
      status       TEXT NOT NULL DEFAULT 'unmatched' CHECK (status IN ('unmatched','matched','ignored')),
      match_kind   TEXT CHECK (match_kind IN ('expense','income','transfer','explained')),
      match_ref    INTEGER,                                -- expense id / income id / the other bank line id
      reason       TEXT NOT NULL DEFAULT '',               -- for 'explained' (bank fee, interest, saving transfer …)
      auto         INTEGER NOT NULL DEFAULT 0,
      matched_by   INTEGER REFERENCES users(id),
      matched_at   TEXT,
      UNIQUE (account_id, line_hash)
    );
    CREATE INDEX IF NOT EXISTS idx_bank_lines_acct_period ON bank_lines(account_id, period, status);
    CREATE TABLE IF NOT EXISTS bank_recon_periods (
      account_id        INTEGER NOT NULL REFERENCES accounta_cash_accounts(id),
      period            TEXT NOT NULL,
      status            TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
      opening_balance   REAL, closing_balance REAL,
      total_debit       REAL NOT NULL DEFAULT 0, total_credit REAL NOT NULL DEFAULT 0,
      note              TEXT NOT NULL DEFAULT '',
      closed_by         INTEGER REFERENCES users(id),
      closed_at         TEXT,
      PRIMARY KEY (account_id, period)
    );
  `);

  // Per-branch income channels (owner 2026-06-21). Each branch records money
  // through a DIFFERENT set of channels (a restaurant: Cash/QR/Grab/cards; a
  // clinic: Cash/PromptPay + insurer credit accounts). The original table had
  // a global UNIQUE(name) which blocks two branches both having "Cash", so we
  // rebuild it: add branch_id + swap to UNIQUE(branch_id, name). Existing rows
  // keep branch_id NULL = shared defaults shown to any branch that hasn't set
  // up its own list yet. No FK references the channel id (accounta_income
  // stores the channel NAME as free text), so the rebuild is safe.
  const chCols = db.prepare("PRAGMA table_info(accounta_income_channels)").all() as Array<{ name: string }>;
  if (!chCols.some((c) => c.name === "branch_id")) {
    db.exec("PRAGMA foreign_keys = OFF");
    const rebuild = db.transaction(() => {
      db.exec(`
        CREATE TABLE accounta_income_channels_new (
          id         INTEGER PRIMARY KEY AUTOINCREMENT,
          branch_id  INTEGER REFERENCES branches(id) ON DELETE CASCADE,
          name       TEXT NOT NULL,
          sort_order INTEGER NOT NULL DEFAULT 100,
          active     INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        INSERT INTO accounta_income_channels_new (id, branch_id, name, sort_order, active, created_at)
          SELECT id, NULL, name, sort_order, active, created_at FROM accounta_income_channels;
        DROP TABLE accounta_income_channels;
        ALTER TABLE accounta_income_channels_new RENAME TO accounta_income_channels;
        CREATE UNIQUE INDEX idx_income_channel_branch_name ON accounta_income_channels(branch_id, name);
      `);
    });
    rebuild();
    db.exec("PRAGMA foreign_keys = ON");
  }
  // show_on_close (owner 2026-06-21): per-channel toggle for whether staff
  // must fill it on the shift-close report. A channel can exist in the list
  // (for manual รายรับ entry, e.g. an insurer credit account) without cluttering
  // the close form. DEFAULT 1 = appears, preserving current behaviour.
  const chCols2 = db.prepare("PRAGMA table_info(accounta_income_channels)").all() as Array<{ name: string }>;
  if (!chCols2.some((c) => c.name === "show_on_close")) {
    db.exec("ALTER TABLE accounta_income_channels ADD COLUMN show_on_close INTEGER NOT NULL DEFAULT 1");
  }
  // is_credit (owner 2026-06-22): the channel is paid on credit/ค้างชำระ (e.g.
  // an insurer that settles later). Its amount counts toward today's SALES
  // (accrual) but NOT toward cash received — it becomes an outstanding AR until
  // marked รับชำระแล้ว. DEFAULT 0 = received same day.
  if (!chCols2.some((c) => c.name === "is_credit")) {
    db.exec("ALTER TABLE accounta_income_channels ADD COLUMN is_credit INTEGER NOT NULL DEFAULT 0");
  }

  // Per-user ACCOUNTA branch access (owner 2026-06-25): who can see/process a
  // branch's accounting data — separate from staff membership (user_branches),
  // so a central bookkeeper can be granted branches they don't work at. A row =
  // view access; can_confirm = may post drafts into the ledger. super_admin is
  // implicitly all-branches/confirm (not stored).
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounta_access (
      user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      branch_id   INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      can_confirm INTEGER NOT NULL DEFAULT 0,
      granted_by  INTEGER REFERENCES users(id),
      created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, branch_id)
    );
  `);
  // Seed each branch's real channels (owner 2026-06-22, "สร้างให้ตามที่เห็น").
  // Guarded: only seeds a branch that has NO channels of its own yet, so it
  // never overwrites the owner's later edits. Matched by branch name.
  function seedBranchChannels(branchName: string, chans: Array<{ name: string; credit?: boolean }>): void {
    const b = db.prepare("SELECT id FROM branches WHERE name = ? COLLATE NOCASE").get(branchName) as { id: number } | undefined;
    if (!b) return;
    const has = db.prepare("SELECT 1 FROM accounta_income_channels WHERE branch_id = ? LIMIT 1").get(b.id);
    if (has) return;
    const ins = db.prepare(
      "INSERT INTO accounta_income_channels (branch_id, name, sort_order, active, show_on_close, is_credit) VALUES (?, ?, ?, 1, 1, ?)"
    );
    chans.forEach((c, i) => ins.run(b.id, c.name, (i + 1) * 10, c.credit ? 1 : 0));
  }
  seedBranchChannels("NAMA PASTA SRIRACHA", [
    { name: "เงินสด" }, { name: "QR / พร้อมเพย์" },
    { name: "บัตรเครดิต VISA" }, { name: "บัตรเครดิต Mastercard" },
    { name: "บัตรเครดิต JCB" }, { name: "บัตรเครดิต UnionPay" },
    { name: "Grab delivery" }, { name: "Lineman delivery" }
  ]);
  seedBranchChannels("AT HOME CLINIC", [
    { name: "เงินสด" }, { name: "PromptPay" },
    { name: "Allianz", credit: true }, { name: "AIA", credit: true },
    { name: "Generali", credit: true }, { name: "Tokio Marine", credit: true },
    { name: "OceanLife", credit: true }, { name: "TRIGO QUALITY", credit: true }
  ]);

  // source (owner 2026-06-21): tag where an income row came from so the
  // daily shift-close total can flow straight into the รายรับ ledger and
  // stay idempotent. 'manual' = admin keyed it; 'shift_close' = auto-synced
  // from branch_daily_revenue (the "ยอดขายวันนี้" staff enter at close).
  // One shift_close row per (branch_id, income_date) — upserted, not unique-
  // constrained (branch_id can be NULL on a draft and SQLite NULLs dodge
  // UNIQUE), so the sync does a lookup-first dedup instead.
  const incCols = db.prepare("PRAGMA table_info(accounta_income)").all() as Array<{ name: string }>;
  if (!incCols.some((c) => c.name === "source")) {
    db.exec("ALTER TABLE accounta_income ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'");
  }
  // is_outstanding + settled_date (owner 2026-06-22): a credit/ค้างชำระ income
  // row counts as sales but is an open receivable until collected. settled_date
  // = when it was marked รับชำระแล้ว (cash actually arrived). DEFAULT 0 = cash
  // received same day as the sale.
  if (!incCols.some((c) => c.name === "is_outstanding")) {
    db.exec("ALTER TABLE accounta_income ADD COLUMN is_outstanding INTEGER NOT NULL DEFAULT 0");
  }
  if (!incCols.some((c) => c.name === "settled_date")) {
    db.exec("ALTER TABLE accounta_income ADD COLUMN settled_date TEXT");
  }
  // is_vat (owner 2026-06-27): whether this income line carries 7% output VAT.
  // Sales are taxable → DEFAULT 1 (preserves every existing row). Non-revenue
  // inflows (เงินยืมกรรมการ / เงินกู้ธนาคาร) are is_vat=0 so they don't inflate
  // ภาษีขาย/ภพ.30. Only the taxable portion feeds outputVat in the dashboard.
  if (!incCols.some((c) => c.name === "is_vat")) {
    db.exec("ALTER TABLE accounta_income ADD COLUMN is_vat INTEGER NOT NULL DEFAULT 1");
  }
  // is_revenue (owner 2026-06-28): whether this line counts as ยอดขาย (sales).
  // Sales → 1 (drives the sales averages / forecast / per-bill). Financing
  // inflows (เงินกู้/เงินยืม) → 0: money-in (still in รายรับ + the channel donut)
  // but NOT sales, so they don't inflate ยอดขายเฉลี่ย/ประมาณการ. DEFAULT 1.
  // (Distinct from is_vat: a VAT-exempt sale is is_vat=0 but is_revenue=1.)
  if (!incCols.some((c) => c.name === "is_revenue")) {
    db.exec("ALTER TABLE accounta_income ADD COLUMN is_revenue INTEGER NOT NULL DEFAULT 1");
  }
  // ref (owner 2026-10-04): traceability key for rows an importer owns
  // (source='clinic': 'cash:<date>:<channel>', '<bill>#open', '<bill>#s<settlement id>')
  // so a row can be tied back to its bill. NULL for manual / shift-close rows.
  if (!incCols.some((c) => c.name === "ref")) {
    db.exec("ALTER TABLE accounta_income ADD COLUMN ref TEXT");
  }
  // Per-branch switch (owner 2026-10-04): a clinic branch whose ACCOUNTA income is
  // posted from the imported HIS files instead of the shift-close report.
  const brCols = db.prepare("PRAGMA table_info(branches)").all() as Array<{ name: string }>;
  if (!brCols.some((c) => c.name === "clinica_autopost")) {
    db.exec("ALTER TABLE branches ADD COLUMN clinica_autopost INTEGER NOT NULL DEFAULT 0");
  }
  // One-time fix for loans bulk-imported before these flags existed (owner
  // 2026-06-27/28): financing inflows on these exact channels are never taxable
  // sales, so flip is_vat + is_revenue to 0. Idempotent (no-op once set).
  db.prepare(
    "UPDATE accounta_income SET is_vat = 0, is_revenue = 0 WHERE (is_vat = 1 OR is_revenue = 1) AND channel IN ('เงินยืมกรรมการ','เงินกู้ธนาคาร','เงินกู้กรรมการ')"
  ).run();
  // Mirror every recorded shift-close day into the รายรับ ledger. Self-
  // guarding (NOT EXISTS) so it backfills June history once and is a no-op
  // thereafter — the shift_close row is the authoritative mirror of
  // branch_daily_revenue, so re-materialising a missing one is correct.
  db.exec(`
    INSERT INTO accounta_income
      (branch_id, company_id, income_date, channel, amount, note, created_by, source)
    SELECT r.branch_id, b.company_id, r.date, NULL, r.revenue,
           'ดึงอัตโนมัติจากรายงานปิดกะ (ยอดขายรวมทุกช่องทาง)', NULL, 'shift_close'
      FROM branch_daily_revenue r
      JOIN branches b ON b.id = r.branch_id
     WHERE NOT EXISTS (
       SELECT 1 FROM accounta_income i
        WHERE i.branch_id = r.branch_id AND i.income_date = r.date AND i.source = 'shift_close'
     );
  `);

  // LINE-bill drafts (owner 2026-06-18): a staff member sends a bill photo to
  // the LINE OA → OCR → a 'draft' expense (no branch yet) that the admin
  // reviews, assigns สาขา/บริษัท, and confirms. Additive ALTERs for DBs that
  // already created accounta_expenses without these columns. The partial
  // UNIQUE index dedups when LINE retries a webhook delivery.
  const expCols = db.prepare("PRAGMA table_info(accounta_expenses)").all() as Array<{ name: string }>;
  if (!expCols.some((c) => c.name === "review_status")) {
    db.exec("ALTER TABLE accounta_expenses ADD COLUMN review_status TEXT NOT NULL DEFAULT 'confirmed'");
  }
  if (!expCols.some((c) => c.name === "line_message_id")) {
    db.exec("ALTER TABLE accounta_expenses ADD COLUMN line_message_id TEXT");
  }
  // เลขที่ใบกำกับภาษี/บิล (owner 2026-07-11) — OCR reads it; used to flag a
  // duplicate bill (same invoice no + same issuer within a branch).
  if (!expCols.some((c) => c.name === "invoice_no")) {
    db.exec("ALTER TABLE accounta_expenses ADD COLUMN invoice_no TEXT");
    db.exec("CREATE INDEX IF NOT EXISTS idx_accounta_exp_invoice ON accounta_expenses(branch_id, invoice_no) WHERE invoice_no IS NOT NULL");
  }
  // ข้อความในสลิปโอน (owner 2027-01-02): a payment made without a PR/PO carries free text in the bank memo instead of a transfer code;
  // the same text is keyed here so the statement import can match the line on it.
  if (!expCols.some((c) => c.name === "slip_memo")) db.exec("ALTER TABLE accounta_expenses ADD COLUMN slip_memo TEXT");
  // ประเภทเอกสาร (owner 2026-06-20): receipt / tax_invoice / cash_bill /
  // transfer_slip / invoice / … (see DOC_TYPES in accounta.ts). Descriptive;
  // nullable.
  if (!expCols.some((c) => c.name === "doc_type")) {
    db.exec("ALTER TABLE accounta_expenses ADD COLUMN doc_type TEXT");
  }
  // payroll_period_id (owner 2026-06-22): when a payroll run is finalized, the
  // salary + ภาษีหัก ณ ที่จ่าย + ประกันสังคม expenses it auto-posts are tagged with
  // the period id so a re-finalize replaces them (delete-then-insert) and an
  // unfinalize removes them. NULL for ordinary manually-entered expenses.
  if (!expCols.some((c) => c.name === "payroll_period_id")) {
    db.exec("ALTER TABLE accounta_expenses ADD COLUMN payroll_period_id INTEGER REFERENCES payroll_periods(id) ON DELETE SET NULL");
    db.exec("CREATE INDEX IF NOT EXISTS idx_accounta_exp_payroll ON accounta_expenses(payroll_period_id)");
  }
  // svc_payout_batch_id (owner 2026-07-21): tags the ค่าแรง SVC + ภาษีหัก ณ ที่จ่าย
  // expenses auto-posted when a monthly service-charge batch is finalized, so a
  // re-post replaces them (delete-then-insert) and un-posting removes them —
  // exactly like payroll_period_id. NULL for ordinary expenses.
  if (!expCols.some((c) => c.name === "svc_payout_batch_id")) {
    db.exec("ALTER TABLE accounta_expenses ADD COLUMN svc_payout_batch_id INTEGER REFERENCES svc_payout_batches(id) ON DELETE SET NULL");
    db.exec("CREATE INDEX IF NOT EXISTS idx_accounta_exp_svc ON accounta_expenses(svc_payout_batch_id)");
  }
  // df_round_id (owner 2026-09-11): tags the ค่าตอบแทนแพทย์ (DF) + ภาษีหัก ณ ที่จ่าย
  // expenses auto-posted when a weekly Doctor-Fee round is paid, so a re-post
  // replaces them (delete-then-insert) and reverting removes them — exactly like
  // svc_payout_batch_id. NULL for ordinary expenses.
  if (!expCols.some((c) => c.name === "df_round_id")) {
    db.exec("ALTER TABLE accounta_expenses ADD COLUMN df_round_id INTEGER REFERENCES df_rounds(id) ON DELETE SET NULL");
    db.exec("CREATE INDEX IF NOT EXISTS idx_accounta_exp_df ON accounta_expenses(df_round_id)");
  }
  // revshare_transfer_key (owner 2026-11-02): "<partnerId>:<first day of the week>" tags the รายจ่าย booked for a
  // weekly transfer to a revenue-share partner, so booking it again updates that row instead of adding another.
  if (!expCols.some((c) => c.name === "revshare_transfer_key")) {
    db.exec("ALTER TABLE accounta_expenses ADD COLUMN revshare_transfer_key TEXT");
    db.exec("CREATE INDEX IF NOT EXISTS idx_accounta_exp_revshare_transfer ON accounta_expenses(revshare_transfer_key)");
  }
  // due_date (owner 2026-06-24): for credit-term unpaid bills — when payment is
  // due. Drives the "บิลค้างชำระ" reminder so overdue bills surface. NULL for
  // paid bills / unpaid bills with no agreed due date.
  if (!expCols.some((c) => c.name === "due_date")) {
    db.exec("ALTER TABLE accounta_expenses ADD COLUMN due_date TEXT");
  }
  // Credit-term due handling (owner 2026-07-21): how an unpaid bill's payment is
  // scheduled. due_mode ∈ {'on_receipt' (ชำระหลังได้รับสินค้า — no fixed date),
  // 'cycle' (ชำระวันจันทร์/รอบจ่ายถัดไป — due_date computed), 'date' (ชำระตามวัน
  // ครบกำหนดที่ระบุ)}. NULL for paid bills / legacy rows. due_reminded_at stamps
  // the day the LINE due-date reminder fired so the cron sends it once, not every
  // 5-minute tick.
  if (!expCols.some((c) => c.name === "due_mode")) {
    db.exec("ALTER TABLE accounta_expenses ADD COLUMN due_mode TEXT");
    // Seed: an existing unpaid bill that already has a due_date is a 'date' bill.
    db.exec("UPDATE accounta_expenses SET due_mode = 'date' WHERE payment_status = 'unpaid' AND due_date IS NOT NULL");
  }
  if (!expCols.some((c) => c.name === "due_reminded_at")) {
    db.exec("ALTER TABLE accounta_expenses ADD COLUMN due_reminded_at TEXT");
  }
  // capex_bucket (owner 2026-06-29): when a bill is CapEx (category "CP"), which
  // FEASIBILITY investment bucket it belongs to (construction/ffe/…). Lets a
  // tagged bill flow live into the project editor's "เงินลงทุนตั้งต้น". NULL for
  // non-CapEx / unassigned.
  if (!expCols.some((c) => c.name === "capex_bucket")) {
    db.exec("ALTER TABLE accounta_expenses ADD COLUMN capex_bucket TEXT");
  }
  // ocr_tax_id (owner 2026-06-29): the 13-digit เลขผู้เสียภาษี OCR read off a
  // LINE bill, kept so the sender's detail form + the admin review can see/confirm
  // it even when no vendor matched. NULL when not detected.
  if (!expCols.some((c) => c.name === "ocr_tax_id")) {
    db.exec("ALTER TABLE accounta_expenses ADD COLUMN ocr_tax_id TEXT");
  }
  // Withholding tax on an expense (owner 2026-07-05). wht_rate ∈ {0,.01,.03,.05};
  // wht_amount = base (ex-VAT) × rate — what the company withholds and remits
  // (ภ.ง.ด.3). Cash paid to the vendor = amount_total − wht_amount.
  if (!expCols.some((c) => c.name === "wht_rate")) {
    db.exec("ALTER TABLE accounta_expenses ADD COLUMN wht_rate REAL NOT NULL DEFAULT 0");
  }
  if (!expCols.some((c) => c.name === "wht_amount")) {
    db.exec("ALTER TABLE accounta_expenses ADD COLUMN wht_amount REAL NOT NULL DEFAULT 0");
  }
  // awaiting_doc (owner 2026-07-06): จ่ายแล้วลงบัญชีก่อนแต่ยังไม่ได้รับเอกสาร
  // (ใบเสร็จ/ใบกำกับภาษี). 1 = รอเอกสาร — the ledger flags it so it isn't forgotten.
  if (!expCols.some((c) => c.name === "awaiting_doc")) {
    db.exec("ALTER TABLE accounta_expenses ADD COLUMN awaiting_doc INTEGER NOT NULL DEFAULT 0");
  }
  // is_fixed (owner 2026-07-21): per-expense fixed/variable flag driving the
  // break-even card. 1 = ต้นทุนคงที่, 0 = ต้นทุนผันแปร. New manual expenses default
  // to variable (0); recurring/auto-posted (payroll, SVC) default to fixed (see
  // their inserts). We SEED existing rows once from the old category-code rule so
  // the break-even history is unchanged: everything EXCEPT known variable
  // (GD/FC) / excluded (CP/LN) categories and CapEx was "fixed" before — mark
  // those 1. (CP/LN/CapEx rows stay 0 but are excluded from break-even anyway.)
  // The account a paid purchase bill was paid from (owner 2026-12-14): set when the goods receipt is imported to ACCOUNTA.
  if (!expCols.some((c) => c.name === "cash_account_id")) db.exec("ALTER TABLE accounta_expenses ADD COLUMN cash_account_id INTEGER REFERENCES accounta_cash_accounts(id)");
  if (!expCols.some((c) => c.name === "is_fixed")) {
    db.exec("ALTER TABLE accounta_expenses ADD COLUMN is_fixed INTEGER NOT NULL DEFAULT 0");
    db.exec(`
      UPDATE accounta_expenses
         SET is_fixed = 1
       WHERE capex_bucket IS NULL
         AND COALESCE(category,'') NOT IN (
           SELECT name FROM accounta_categories WHERE code IN ('GD','FC','CP','LN')
         )
    `);
  }
  // feasibility_projects.branch_id (owner 2026-06-29): which branch's CapEx bills
  // feed this project's "เงินลงทุนตั้งต้น" live. NULL = no accounting link.
  const feasCols = db.prepare("PRAGMA table_info(feasibility_projects)").all() as Array<{ name: string }>;
  if (!feasCols.some((c) => c.name === "branch_id")) {
    db.exec("ALTER TABLE feasibility_projects ADD COLUMN branch_id INTEGER REFERENCES branches(id)");
  }
  // Recurring expense templates (owner 2026-06-30): "ตั้งรายจ่ายอัตโนมัติ ไม่ต้อง
  // ลงทุกเดือน". Monthly only — post a confirmed expense on day_of_month each
  // month from start_month to end_month (inclusive). last_posted_month guards
  // double-posting since cron pings every few minutes.
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounta_recurring_expenses (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id      INTEGER REFERENCES branches(id),
      company_id     INTEGER REFERENCES companies(id),
      vendor_name    TEXT,
      category       TEXT,
      capex_bucket   TEXT,
      doc_type       TEXT,
      description    TEXT,
      amount_total   REAL NOT NULL DEFAULT 0,
      has_tax_invoice INTEGER NOT NULL DEFAULT 0,
      vat_amount     REAL NOT NULL DEFAULT 0,
      wht_rate       REAL NOT NULL DEFAULT 0,           -- หัก ณ ที่จ่าย on each posted row
      payment_status TEXT NOT NULL DEFAULT 'unpaid',   -- generated rows' status
      payment_method TEXT,
      note           TEXT,
      day_of_month   INTEGER NOT NULL DEFAULT 1,        -- 1..31, clamped to month length
      start_month    TEXT NOT NULL,                     -- 'YYYY-MM' first month to post
      end_month      TEXT,                              -- 'YYYY-MM' last month (null = ต่อเนื่อง)
      active         INTEGER NOT NULL DEFAULT 1,
      last_posted_month TEXT,                           -- 'YYYY-MM' dedup guard
      created_by     INTEGER REFERENCES users(id),
      created_at     TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at     TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_accounta_recurring_branch
      ON accounta_recurring_expenses(branch_id, active);
  `);
  // WHT on a recurring template (owner 2026-07-06): every posted row carries the
  // same หัก ณ ที่จ่าย rate; amount is derived at post time (base × rate).
  {
    const recCols = db.prepare("PRAGMA table_info(accounta_recurring_expenses)").all() as Array<{ name: string }>;
    if (!recCols.some((c) => c.name === "wht_rate")) {
      db.exec("ALTER TABLE accounta_recurring_expenses ADD COLUMN wht_rate REAL NOT NULL DEFAULT 0");
    }
    // is_fixed (owner 2026-07-21): recurring/auto-posted expenses are ต้นทุนคงที่
    // by default — they're the "จ่ายอัตโนมัติทุกเดือน" the owner wants defaulted to
    // fixed. Each generated accounta_expenses row inherits this flag.
    if (!recCols.some((c) => c.name === "is_fixed")) {
      db.exec("ALTER TABLE accounta_recurring_expenses ADD COLUMN is_fixed INTEGER NOT NULL DEFAULT 1");
    }
  }
  // Director credit-card charges (owner 2026-07-02): each รูดบัตร (full or ผ่อน N
  // งวด) so the app can show how much to set aside per month to pay the bank on
  // schedule. Links to a cash_accounts credit_card row. Monthly due =
  // total_amount / installments over first_due_month .. +installments-1.
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounta_cc_charges (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id      INTEGER REFERENCES branches(id),
      card_id        INTEGER REFERENCES accounta_cash_accounts(id),
      card_name      TEXT,                              -- denormalised for display
      merchant       TEXT,                              -- ร้าน/ที่รูด
      description    TEXT,
      purchase_date  TEXT NOT NULL,                     -- YYYY-MM-DD
      total_amount   REAL NOT NULL DEFAULT 0,
      installments   INTEGER NOT NULL DEFAULT 1,        -- 1 = จ่ายเต็ม, N = ผ่อน N งวด
      first_due_month TEXT NOT NULL,                    -- 'YYYY-MM' bank first bills this
      note           TEXT,
      created_by     INTEGER REFERENCES users(id),
      created_at     TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at     TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_accounta_cc_charges_branch
      ON accounta_cc_charges(branch_id, card_id);
  `);
  // Extra attachments per expense (owner 2026-06-20, paypers-like #3.3):
  // the primary receipt stays on accounta_expenses.doc_path; ADDITIONAL
  // evidence (slips, a second invoice, …) lives here. Each row is uploaded
  // to Drive on confirm too (its own drive_file_id). FK cascade clears the
  // rows on expense delete; the route unlinks the files.
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounta_expense_docs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      expense_id INTEGER NOT NULL REFERENCES accounta_expenses(id) ON DELETE CASCADE,
      doc_path TEXT NOT NULL,
      doc_mime TEXT,
      label TEXT,
      drive_file_id TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      created_by INTEGER REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_accounta_expense_docs_exp ON accounta_expense_docs(expense_id);
  `);
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_accounta_expenses_linemsg " +
    "ON accounta_expenses(line_message_id) WHERE line_message_id IS NOT NULL"
  );

  // Google Drive sync (owner 2026-06-20): when a bill is CONFIRMED, upload
  // its receipt file to that BRANCH's own Drive, foldered by bill month.
  // Per-branch credentials — each branch has its own service account (option
  // A). The SA JSON is stored encrypted (secret-vault); client_email + root
  // folder id are plain for the admin UI. drive_file_id on the expense marks
  // a successful upload so re-confirm / re-attach doesn't duplicate.
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounta_drive_config (
      branch_id INTEGER PRIMARY KEY REFERENCES branches(id),
      enabled INTEGER NOT NULL DEFAULT 0,
      sa_json_enc TEXT,            -- encrypted full service-account JSON (enc:v1:…)
      sa_client_email TEXT,        -- shown in the admin UI (not secret)
      root_folder_id TEXT,         -- destination folder in the branch's Drive
      last_ok_at TEXT,             -- last successful upload / test
      last_error TEXT,             -- last failure message (admin UI)
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_by INTEGER REFERENCES users(id)
    );
  `);
  // OAuth columns (owner 2026-06-20): service accounts have no Drive storage
  // quota on consumer Gmail, so uploads failed. Switched to OAuth — each
  // branch authorises its own Google account once; the app uploads as that
  // user (their 15 GB quota) and auto-creates its own root folder. The SA
  // columns above are left in place but unused.
  const driveCols = db.prepare("PRAGMA table_info(accounta_drive_config)").all() as Array<{ name: string }>;
  for (const [col, ddl] of [
    ["oauth_refresh_token_enc", "ALTER TABLE accounta_drive_config ADD COLUMN oauth_refresh_token_enc TEXT"],
    ["oauth_email", "ALTER TABLE accounta_drive_config ADD COLUMN oauth_email TEXT"],
    ["oauth_root_folder_id", "ALTER TABLE accounta_drive_config ADD COLUMN oauth_root_folder_id TEXT"]
  ] as const) {
    if (!driveCols.some((c) => c.name === col)) {
      try { db.exec(ddl); } catch (e) { if (!String(e).includes("duplicate column")) throw e; }
    }
  }
  if (!expCols.some((c) => c.name === "drive_file_id")) {
    try { db.exec("ALTER TABLE accounta_expenses ADD COLUMN drive_file_id TEXT"); }
    catch (e) { if (!String(e).includes("duplicate column")) throw e; }
  }

  // Expense-category chart (owner 2026-06-18): description + benchmark % of
  // revenue per the owner's long-standing F&B cost chart, for an actual-vs-
  // target comparison. Additive columns + a backfill BY CODE that fills only
  // blanks (COALESCE) so owner edits stick. % are of REVENUE.
  const catCols = db.prepare("PRAGMA table_info(accounta_categories)").all() as Array<{ name: string }>;
  if (!catCols.some((c) => c.name === "description")) {
    db.exec("ALTER TABLE accounta_categories ADD COLUMN description TEXT");
  }
  if (!catCols.some((c) => c.name === "target_pct_min")) {
    db.exec("ALTER TABLE accounta_categories ADD COLUMN target_pct_min REAL");
  }
  if (!catCols.some((c) => c.name === "target_pct_max")) {
    db.exec("ALTER TABLE accounta_categories ADD COLUMN target_pct_max REAL");
  }

  // Seed the picklists once (guarded by emptiness so owner edits stick).
  // Categories mirror the Excel expense codes; PF=Profit is income-side
  // and intentionally excluded.
  // Cost month = the month BEFORE the bill (owner 2026-12-11: water / electricity paid this month are last month's usage). NULL = the default for the
  // category (utilities UT → 1 month back, everything else 0 = the bill date); a number overrides it.
  if (!(db.prepare("PRAGMA table_info(accounta_categories)").all() as Array<{ name: string }>).some((c) => c.name === "cost_lag_months")) db.exec("ALTER TABLE accounta_categories ADD COLUMN cost_lag_months INTEGER");
  // Per-branch categories (owner 2026-12-19): the category NAME stays the one key every table uses; a branch may show it under its own
  // name (alias), hide it from its pickers, or own a category nobody else sees (branch_id).
  if (!(db.prepare("PRAGMA table_info(accounta_categories)").all() as Array<{ name: string }>).some((c) => c.name === "branch_id")) db.exec("ALTER TABLE accounta_categories ADD COLUMN branch_id INTEGER REFERENCES branches(id)");
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounta_category_branch (
      category_id INTEGER NOT NULL REFERENCES accounta_categories(id) ON DELETE CASCADE,
      branch_id   INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      alias       TEXT,
      hidden      INTEGER NOT NULL DEFAULT 0,
      updated_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (category_id, branch_id)
    );
  `);
  const catCount = (db.prepare("SELECT COUNT(*) AS c FROM accounta_categories").get() as { c: number }).c;
  if (catCount === 0) {
    const seedCat = db.prepare(
      "INSERT OR IGNORE INTO accounta_categories (code, name, sort_order) VALUES (?, ?, ?)"
    );
    [
      ["RT", "ค่าเช่า"],
      ["UT", "สาธารณูปโภค (น้ำ/ไฟ/เน็ต/ระบบ)"],
      ["LB", "ค่าแรง/เงินเดือน/ประกันสังคม"],
      ["GD", "สินค้า/เวชภัณฑ์"],
      ["ER", "ค่าเช่าอุปกรณ์"],
      ["AO", "อุปกรณ์/ของใช้สำนักงาน"],
      ["MK", "การตลาด/โฆษณา"],
      ["RM", "ซ่อมบำรุง"],
      ["FC", "ค่าธรรมเนียมการเงิน/แพลตฟอร์ม"],
      ["MI", "เบ็ดเตล็ด"],
      ["CP", "รายจ่ายลงทุน/ครุภัณฑ์ (CapEx)"],
      ["LN", "ชำระเงินกู้"]
    ].forEach(([code, name], i) => seedCat.run(code, name, (i + 1) * 10));
  }
  // Partner revenue-share payout category (owner 2026-08). Added AFTER the
  // initial seed set, so upsert it idempotently every boot — this reaches
  // existing installs too (the seed block above only runs on an empty table).
  // code has no CHECK constraint and name is UNIQUE, so INSERT OR IGNORE is
  // safe + non-duplicating. NOT a COG: this is money collected on a partner's
  // behalf and forwarded (e.g. ศาลาชิลล์), booked here only when the owner
  // records revshare as gross-sales-then-expense. Placed before the benchmark
  // backfill below so its description gets filled on the same boot.
  db.prepare(
    "INSERT OR IGNORE INTO accounta_categories (code, name, sort_order) VALUES ('PR', 'ส่วนแบ่งจ่ายพันธมิตร', 130)"
  ).run();
  // Backfill the chart description + benchmark % BY CODE — runs every boot but
  // COALESCE only fills blanks, so it works for both fresh seeds + existing
  // installs and never clobbers an owner edit (owner 2026-06-18).
  const CAT_BENCHMARKS: Array<[string, string, number | null, number | null]> = [
    ["GD", "ต้นทุนสินค้า/วัตถุดิบ · Cost of goods sold (วัตถุดิบ, ของเสีย, ตัวอย่างโปรโมชัน)", 30, 40],
    ["LB", "ค่าแรง/เงินเดือน · Cost of labor (เงินเดือน, OT, ประกันสังคม, ยูนิฟอร์ม, โบนัส, เซอร์วิสชาร์จ)", 18, 25],
    ["RT", "ค่าเช่าสถานที่ · Rental", 5, 10],
    ["UT", "สาธารณูปโภค · Utilities (น้ำ/ไฟ/แก๊ส/เน็ต/ค่าขยะ)", 2, 4],
    ["ER", "ค่าเช่าอุปกรณ์ · Equipment rental", 0.5, 2],
    ["RM", "ซ่อมบำรุง · Repair & Maintenance", 1, 2],
    ["MK", "การตลาด/โฆษณา · Marketing & Promotion (โซเชียล, อินฟลู, สื่อสิ่งพิมพ์)", 2, 5],
    ["AO", "ค่าบริหาร/สำนักงาน · Admin & Office (เครื่องเขียน, ค่าบัญชี, ประกัน)", 1, 3],
    ["FC", "ค่าธรรมเนียมการเงิน/แพลตฟอร์ม · Financial & Platform (ค่าธรรมเนียมบัตร, GP เช่น GRAB)", 6, 12],
    ["MI", "เบ็ดเตล็ด · Miscellaneous (ข้าวพนักงาน, เลี้ยงทีม, ค่าปรับ ฯลฯ)", 0.5, 1],
    ["CP", "รายจ่ายลงทุน/ครุภัณฑ์ · CapEx (ลงทุนครั้งเดียว: อุปกรณ์, เฟอร์นิเจอร์, โครงสร้าง)", null, null],
    ["PR", "ส่วนแบ่งจ่ายพันธมิตร · Revenue-share payout (ยอดที่เก็บแทนแล้วโอนคืนพันธมิตร เช่น ศาลาชิลล์ — ไม่ใช่ COG/ต้นทุนสินค้า)", null, null]
  ];
  const setBench = db.prepare(
    "UPDATE accounta_categories SET description = COALESCE(description, ?), " +
    "target_pct_min = COALESCE(target_pct_min, ?), target_pct_max = COALESCE(target_pct_max, ?) " +
    "WHERE code = ?"
  );
  for (const [code, desc, mn, mx] of CAT_BENCHMARKS) setBench.run(desc, mn, mx, code);
  // Owner 2026-11-25: restaurant cost bands (COGS 30–35, labor 15–20, rent 15–20, utilities 1–5, G&A 1–5). Moves a
  // band only while it still holds the old seeded default, so a figure the owner edited is never overwritten.
  const moveBench = db.prepare(
    "UPDATE accounta_categories SET target_pct_min = ?, target_pct_max = ? WHERE code = ? AND target_pct_min = ? AND target_pct_max = ?"
  );
  for (const [code, oMn, oMx, nMn, nMx] of [["GD", 30, 40, 30, 35], ["LB", 18, 25, 15, 20], ["RT", 5, 10, 15, 20], ["UT", 2, 4, 1, 5], ["AO", 1, 3, 1, 5]] as const) {
    moveBench.run(nMn, nMx, code, oMn, oMx);
  }

  const pmCount = (db.prepare("SELECT COUNT(*) AS c FROM accounta_payment_methods").get() as { c: number }).c;
  if (pmCount === 0) {
    const seedPm = db.prepare(
      "INSERT OR IGNORE INTO accounta_payment_methods (name, sort_order) VALUES (?, ?)"
    );
    ["เงินสด", "โอนเงิน", "บัตรเครดิต", "กรรมการสำรองจ่าย", "อื่นๆ"]
      .forEach((name, i) => seedPm.run(name, (i + 1) * 10));
  }
  const icCount = (db.prepare("SELECT COUNT(*) AS c FROM accounta_income_channels").get() as { c: number }).c;
  if (icCount === 0) {
    const seedIc = db.prepare(
      "INSERT OR IGNORE INTO accounta_income_channels (name, sort_order) VALUES (?, ?)"
    );
    ["เงินสด", "QR / พร้อมเพย์", "บัตรเครดิต VISA", "บัตรเครดิต Mastercard",
     "บัตรเครดิต JCB", "บัตรเครดิต UnionPay"]
      .forEach((name, i) => seedIc.run(name, (i + 1) * 10));
  }

  // ── การประชุม + เชคลิสต์หลังประชุม (owner 2026-08-04) ─────────────
  // สรุปการประชุม (บันทึก/มติที่ตกลง) + รายการงานที่ต้องทำต่อ (action items)
  // มอบหมายรายคน + ติดตามสถานะ open/done เพื่อให้ "มีคนทำ" ไม่ใช่แค่คุยแล้วจบ.
  // meeting.branch_id NULL = ประชุมระดับบริษัท (ทุกสาขา). action item ผูกกับผู้รับ
  // ผิดชอบ (assignee) — ผู้รับผิดชอบหรือแอดมินกดปิดงานได้.
  db.exec(`
    CREATE TABLE IF NOT EXISTS meetings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER REFERENCES branches(id) ON DELETE CASCADE,  -- NULL = ทั้งบริษัท
      title TEXT NOT NULL,
      meeting_date TEXT NOT NULL,          -- YYYY-MM-DD (BKK)
      summary TEXT NOT NULL DEFAULT '',    -- สรุป/มติที่ประชุม
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_meetings_date ON meetings(meeting_date);
    CREATE INDEX IF NOT EXISTS idx_meetings_branch ON meetings(branch_id, meeting_date);

    CREATE TABLE IF NOT EXISTS meeting_action_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      meeting_id INTEGER NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      title TEXT NOT NULL,                 -- สิ่งที่ต้องทำ
      assignee_user_id INTEGER REFERENCES users(id),  -- ผู้รับผิดชอบ (NULL = ยังไม่มอบหมาย)
      due_date TEXT,                       -- YYYY-MM-DD (BKK), nullable
      status TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open','done')),
      done_at TEXT,
      done_by INTEGER REFERENCES users(id),
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_meeting_items_meeting ON meeting_action_items(meeting_id, sort_order);
    CREATE INDEX IF NOT EXISTS idx_meeting_items_assignee ON meeting_action_items(assignee_user_id, status);
  `);

  // ── ประชุมผู้บริหาร + เบี้ยประชุม (owner 2026-09-02) ──────────────────────
  // A distinct module from การประชุม (manager reports) above: an admin schedules
  // an after-hours executive meeting and invites specific staff. Only invitees
  // can join. On join the person presses "เข้าร่วมประชุม" (a meeting clock-in,
  // NOT a work clock-in — kept out of time_entries so it never counts as work);
  // pressing "สิ้นสุดการประชุม" stops the timer. They cannot end until their
  // minutes (วาระ/รายละเอียด/ข้อเสนอแนะ/แผนการจัดการ) are complete. เบี้ยประชุม =
  // 200 บาท/ชม. pro-rated per minute (like PT), taxable, folded into ค่าตอบแทน;
  // a per-person meeting_fee_exempt (on users) drops the fee for execs. After
  // everyone submits, AI summarises + builds a follow-up checklist + carryover.
  db.exec(`
    CREATE TABLE IF NOT EXISTS exec_meetings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,  -- NULL = ระดับบริษัท
      title TEXT NOT NULL,
      meeting_date TEXT NOT NULL,           -- YYYY-MM-DD (BKK)
      scheduled_at TEXT,                    -- optional ISO start hint
      status TEXT NOT NULL DEFAULT 'scheduled'
        CHECK (status IN ('scheduled','active','ended','closed')),
      ai_summary TEXT,                      -- AI meeting summary (markdown)
      ai_checklist TEXT,                    -- AI follow-up checklist (JSON)
      ai_carryover TEXT,                    -- outstanding items for next week (JSON)
      summarized_at TEXT,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_exec_meetings_date ON exec_meetings(meeting_date);
    CREATE INDEX IF NOT EXISTS idx_exec_meetings_status ON exec_meetings(status, meeting_date);

    -- Who is invited (only these may join).
    CREATE TABLE IF NOT EXISTS exec_meeting_invitees (
      meeting_id INTEGER NOT NULL REFERENCES exec_meetings(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (meeting_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_exec_meeting_invitees_user ON exec_meeting_invitees(user_id);

    -- Attendance timer per person (join → end). minutes/fee filled on end.
    CREATE TABLE IF NOT EXISTS exec_meeting_attendance (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      meeting_id INTEGER NOT NULL REFERENCES exec_meetings(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      joined_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      ended_at TEXT,
      minutes INTEGER,                      -- rounded to whole minutes on end
      fee_amount REAL,                      -- flat 50 บาท × floor(minutes/15), i.e. 200 บาท/ชม. — OT block rule, not OT rate (0 if exempt)
      fee_exempt INTEGER NOT NULL DEFAULT 0,-- snapshot of users.meeting_fee_exempt at end
      UNIQUE (meeting_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_exec_meeting_att_meeting ON exec_meeting_attendance(meeting_id);
    CREATE INDEX IF NOT EXISTS idx_exec_meeting_att_user ON exec_meeting_attendance(user_id, ended_at);

    -- Required minutes per attendee — all four fields must be filled to end.
    CREATE TABLE IF NOT EXISTS exec_meeting_minutes (
      meeting_id INTEGER NOT NULL REFERENCES exec_meetings(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      agenda TEXT NOT NULL DEFAULT '',       -- วาระ
      details TEXT NOT NULL DEFAULT '',       -- รายละเอียด
      suggestions TEXT NOT NULL DEFAULT '',   -- ข้อเสนอแนะ
      action_plan TEXT NOT NULL DEFAULT '',   -- แผนการจัดการ
      submitted_at TEXT,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (meeting_id, user_id)
    );

    -- Per-meeting เบี้ยประชุม branch override (owner 2026-09-29): when a person
    -- attends a meeting as another branch's representative, the admin can point
    -- their meeting fee at that branch instead of their home branch. No row = book
    -- to the home (primary) branch, i.e. the previous behaviour is the default.
    CREATE TABLE IF NOT EXISTS exec_meeting_fee_branch (
      meeting_id INTEGER NOT NULL REFERENCES exec_meetings(id) ON DELETE CASCADE,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      -- If the target branch is ever deleted, drop the override so the fee falls
      -- back to the person's home branch rather than orphaning to a dead branch.
      branch_id  INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      PRIMARY KEY (meeting_id, user_id)
    );
  `);

  // วาระประชุมแบบหลายหัวข้อ (owner 2026-09-02): a meeting can carry an ordered
  // list of preset วาระ (agenda topics) the admin fills in advance — locked
  // headers each attendee must answer — and each attendee's minutes become a
  // list of {topic, details, suggestions, action_plan} items (preset answers +
  // their own added วาระ). Stored as JSON TEXT; the legacy single-agenda columns
  // stay for back-compat and are read as one item when `items` is null.
  const emCols = db.prepare("PRAGMA table_info(exec_meetings)").all() as Array<{ name: string }>;
  if (!emCols.some((c) => c.name === "agenda_topics")) {
    db.exec("ALTER TABLE exec_meetings ADD COLUMN agenda_topics TEXT");  // JSON string[]
  }
  const emmCols = db.prepare("PRAGMA table_info(exec_meeting_minutes)").all() as Array<{ name: string }>;
  if (!emmCols.some((c) => c.name === "items")) {
    db.exec("ALTER TABLE exec_meeting_minutes ADD COLUMN items TEXT");   // JSON MinuteItem[]
  }
  // AI summary usage (owner 2026-09-02): tokens + estimated baht cost + which
  // model produced the latest summary, so the admin sees how much credit it used.
  // ai_status/ai_error drive the background summariser (a detailed summary can
  // outlast the reverse-proxy timeout, so it runs async and the UI polls).
  for (const [col, ddl] of [
    ["ai_in_tokens", "INTEGER"], ["ai_out_tokens", "INTEGER"],
    ["ai_cost_baht", "REAL"], ["ai_model", "TEXT"],
    ["ai_status", "TEXT"], ["ai_error", "TEXT"]
  ] as const) {
    if (!emCols.some((c) => c.name === col)) db.exec(`ALTER TABLE exec_meetings ADD COLUMN ${col} ${ddl}`);
  }

  // ── รายงานผู้จัดการ → เตรียมประชุมประจำสัปดาห์ (owner 2026-08-04) ──────
  // ผู้จัดการสาขา (role=admin) ส่งรายงานปิดกะ + สถานการณ์ประจำวัน + เรื่องที่อยาก
  // ยกเข้าประชุมประจำสัปดาห์. ทุกวันพุธ AI ช่วยสรุปรายงานทั้งสัปดาห์ (เก็บใน
  // meeting_prep_summaries) เพื่อใช้ตั้งวาระประชุม แล้วต่อยอดเป็น meetings +
  // meeting_action_items. branch_id NULL = ระดับบริษัท.
  db.exec(`
    CREATE TABLE IF NOT EXISTS manager_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER REFERENCES branches(id) ON DELETE CASCADE,  -- NULL = ระดับบริษัท
      report_date TEXT NOT NULL,                 -- YYYY-MM-DD (BKK)
      author_user_id INTEGER REFERENCES users(id),
      shift_summary TEXT NOT NULL DEFAULT '',    -- สรุปปิดกะ (ยอด/สถานการณ์การขาย)
      situation TEXT NOT NULL DEFAULT '',        -- สถานการณ์/ปัญหา/เหตุการณ์ประจำวัน
      meeting_topics TEXT NOT NULL DEFAULT '',   -- เรื่องที่อยากเสนอเข้าประชุมประจำสัปดาห์
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_manager_reports_branch_date ON manager_reports(branch_id, report_date);
    CREATE INDEX IF NOT EXISTS idx_manager_reports_date ON manager_reports(report_date);

    CREATE TABLE IF NOT EXISTS meeting_prep_summaries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      branch_id INTEGER REFERENCES branches(id) ON DELETE CASCADE,  -- NULL = ระดับบริษัท
      period_from TEXT NOT NULL,                 -- YYYY-MM-DD
      period_to TEXT NOT NULL,                   -- YYYY-MM-DD
      summary TEXT NOT NULL,                     -- ผลสรุปจาก AI (ภาษาไทย)
      report_count INTEGER NOT NULL DEFAULT 0,   -- จำนวนรายงานที่นำมาสรุป
      model TEXT,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_meeting_prep_branch ON meeting_prep_summaries(branch_id, period_to);
  `);

  // ── ทำงานในวันหยุดประเพณี: เลื่อน / ใช้สิทธิ์ (owner 2026-08-04) ──────
  // เมื่อพนักงานทำงานในวันหยุดประเพณี แอดมินเลือกให้รายคนต่อวัน:
  //   • 'defer' (เลื่อน)   → ทำงานวันนั้นได้ค่าจ้างปกติ ไม่ได้ 2 เท่า, ยกวันหยุด
  //                          ไปหยุดวันอื่น (โควตาไม่ลด — จะไปตัดตอนลาจริง)
  //   • 'use'   (ใช้สิทธิ์) → ถือวันนั้นเป็นวันหยุดแต่มาทำงาน → ได้ค่าจ้าง 2 เท่า
  //                          และโควตาวันหยุดประเพณี −1
  // engine รวมวัน 'use' ของแต่ละคนเข้ากับ doubleSet (2 เท่าเฉพาะคนนั้น) แยกจาก
  // public_holidays.double_pay ที่เป็น 2 เท่าทั้งบริษัท. โควตา −1 คิดใน leave.ts.
  db.exec(`
    CREATE TABLE IF NOT EXISTS holiday_work_choices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      work_date TEXT NOT NULL,             -- YYYY-MM-DD (BKK), วันหยุดประเพณี
      choice TEXT NOT NULL CHECK (choice IN ('defer','use')),
      decided_by INTEGER REFERENCES users(id),
      decided_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (user_id, work_date)
    );
    CREATE INDEX IF NOT EXISTS idx_holiday_choices_user ON holiday_work_choices(user_id, work_date);
  `);

  // ── INSIGNA PII lint (spec section 6.1, NON-NEGOTIABLE) ─────
  // Walk every column of every `insigna_*` table and refuse to
  // proceed if any column name looks like personal data. This
  // catches "developer adds an `email` column without thinking
  // about the privacy wall" — the boot fails loudly rather than
  // silently shipping a PII leak.
  //
  // The blacklist is intentionally exact-match (plus a couple of
  // tight prefixes) so legitimate columns like menu_name_snapshot
  // and table_zone don't trip it. Add to FORBIDDEN_PII_COLS below
  // if a new identity vector surfaces — never relax this gate.
  const FORBIDDEN_PII_COLS = new Set<string>([
    "phone", "mobile",
    "email",
    "dob", "birth_date", "birthdate",
    "address", "street", "postal_code", "zip_code",
    "ip_address", "ip",
    "line_user_id", "line_id", "user_id",
    "name", "first_name", "last_name", "display_name",
    "full_name", "customer_name", "real_name",
    "national_id", "tax_id", "passport"
  ]);
  const insignaTables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'insigna_%'"
  ).all() as Array<{ name: string }>;
  for (const t of insignaTables) {
    const cols = db.prepare(`PRAGMA table_info("${t.name}")`).all() as Array<{ name: string }>;
    for (const c of cols) {
      if (FORBIDDEN_PII_COLS.has(c.name)) {
        throw new Error(
          `[INSIGNA PII LINT] Table ${t.name} has forbidden column '${c.name}'. ` +
          `Personal-data columns are NOT allowed in INSIGNA storage — that's the ` +
          `whole privacy wall. Review spec section 6.1, then either rename the ` +
          `column (e.g. campaign_name instead of name) or move the data back to ` +
          `the booking system where it belongs.`
        );
      }
    }
  }
}

/** One row in the daily attendance roster — used by the group
 *  summary Flex card that lands in the shared staff group each
 *  time someone clocks in / out. */
export type AttendanceRow = {
  userId: number;
  displayName: string;
  employmentType: string | null;   // 'pt' / 'ft' / null
  inTs: string | null;             // ISO timestamp of today's first clock-in
  outTs: string | null;            // ISO timestamp of today's first clock-out
};

/** Build today's attendance roster for a branch. Returns one row per
 *  staff member assigned to the branch (via user_branches), sorted
 *  by display_name. Rows include the in/out timestamps when present
 *  so the caller can format "✓ มาแล้ว @08:32" vs "ยังไม่มา"
 *  without another query.
 *
 *  Time entries are scoped to the given Bangkok-local date so a
 *  late-night clock-out from the previous day doesn't leak into
 *  tomorrow's summary. */
export function getBranchAttendanceSummary(
  branchId: number,
  dateBkk: string
): AttendanceRow[] {
  const db = getDb();
  const startIso = new Date(`${dateBkk}T00:00:00+07:00`).toISOString();
  const endIso = new Date(`${dateBkk}T23:59:59+07:00`).toISOString();
  // LEFT JOIN time_entries twice (in + out) so users with neither
  // event today still appear in the roster as "absent".
  const rows = db.prepare(`
    SELECT u.id AS userId,
           u.display_name AS displayName,
           u.employment_type AS employmentType,
           (
             SELECT te.ts FROM time_entries te
             WHERE te.user_id = u.id AND te.branch_id = ?
               AND te.type = 'in' AND te.ts >= ? AND te.ts <= ?
             ORDER BY te.ts ASC LIMIT 1
           ) AS inTs,
           (
             SELECT te.ts FROM time_entries te
             WHERE te.user_id = u.id AND te.branch_id = ?
               AND te.type = 'out' AND te.ts >= ? AND te.ts <= ?
             ORDER BY te.ts ASC LIMIT 1
           ) AS outTs
    FROM users u
    JOIN user_branches ub ON ub.user_id = u.id
    WHERE ub.branch_id = ? AND u.role = 'staff'
    ORDER BY u.display_name COLLATE NOCASE ASC
  `).all(
    branchId, startIso, endIso,
    branchId, startIso, endIso,
    branchId
  ) as AttendanceRow[];
  return rows;
}

/** Append a row to persona_activity_log. Minimal interface — caller
 *  just supplies who did what + optional ref_id pointing at the
 *  affected row. Logging is best-effort; we swallow errors so a log
 *  insert can't take down the request (audit trails should never
 *  block the user-facing flow). */
export function logPersonaAction(
  userId: number,
  action: string,
  refId?: number | null
): void {
  try {
    getDb().prepare(`
      INSERT INTO persona_activity_log (user_id, action, ref_id, created_at)
      VALUES (?, ?, ?, ?)
    `).run(userId, action, refId ?? null, new Date().toISOString());
  } catch (e) {
    console.warn("logPersonaAction failed:", e);
  }
}

/** Fetch the system_settings singleton. The migration seeds the row
 *  on first boot so this never returns undefined — but we narrow
 *  via the result cast anyway for downstream safety. */
export function getSystemSettings(): SystemSettings {
  const row = getDb().prepare("SELECT * FROM system_settings WHERE id = 1").get() as
    | SystemSettings
    | undefined;
  // Defensive fallback if the seed somehow didn't run — return an
  // empty config rather than crashing callers that just want to
  // check "is global OA configured yet?".
  if (!row) {
    return {
      id: 1,
      global_line_channel_token: null,
      global_staff_group_id: null,
      default_escalation_hours: 24,
      improper_resignation_consequences: null,
      resignation_unlock_message: null,
      shift_greetings_work: null,
      shift_greetings_day_off: null,
      shift_greetings_on_leave: null,
      maintenance_message: null,
      maintenance_active: 0,
      updated_at: null,
      updated_by: null
    };
  }
  return row;
}

/** Write the singleton system_settings row. Treats empty strings as
 *  NULL so admin can clear a field by leaving it blank rather than
 *  having to type "null" or similar. */
export function updateSystemSettings(
  patch: {
    global_line_channel_token?: string | null;
    global_staff_group_id?: string | null;
    // System-wide escalation window (hours) used by approval-chain
    // when an approver doesn't decide in time. Per-user override was
    // removed 2026-05 — this is now the single source of truth.
    default_escalation_hours?: number | null;
    // Owner-authored policy text for improper-resignation
    // consequences. Free-form Thai/English; rendered as-is on staff
    // resignation form + admin decide modal.
    improper_resignation_consequences?: string | null;
    // Body of the LINE card sent when admin opens a staff's
    // resignation gate. `{ADMIN}` placeholder replaced at send time.
    resignation_unlock_message?: string | null;
    // Shift-reminder greeting overrides — newline-separated. NULL
    // (omit field) leaves unchanged; "" clears back to defaults.
    shift_greetings_work?: string | null;
    shift_greetings_day_off?: string | null;
    shift_greetings_on_leave?: string | null;
    // Maintenance banner template text. Persisted even when banner is
    // off so the owner doesn't have to retype on every deploy.
    maintenance_message?: string | null;
    // Toggle: 0/1. Banner renders when BOTH this is 1 AND
    // maintenance_message is non-empty.
    maintenance_active?: 0 | 1 | boolean;
    // Public privacy-policy URL. Empty string → NULL = no "ดูนโยบาย"
    // button rendered on consent surfaces.
    privacy_policy_url?: string | null;
    // LINE group id receiving new-RECRUITA-application + PERSONA HR pushes.
    // Empty string → NULL = silent (no push fired).
    recruita_exec_group_id?: string | null;
    // Human-readable name for the exec/HR group (display only, not validated).
    recruita_exec_group_name?: string | null;
    // Inline PDPA text for the apply form. Empty → NULL = use the
    // built-in default. Newlines preserved.
    recruita_pdpa_text?: string | null;
    // RECRUITA interview venue map/navigation link. Empty → NULL = the
    // "นำทางมาสถานที่นัดสัมภาษณ์" button is omitted from the invite card.
    recruita_interview_map_url?: string | null;
    // RECRUITA health-check card body. Empty → NULL = card uses default.
    recruita_health_check_message?: string | null;
    // NOKHOOK OS PORTAL OA add-friend link. Empty → NULL = button omitted.
    portal_oa_link?: string | null;
    // ACCOUNTA bill-OCR toggle (0/1) + chosen vision model.
    accounta_ocr_enabled?: 0 | 1 | boolean;
    accounta_ocr_model?: string | null;
    accounta_ocr_instructions?: string | null;   // owner-editable reading rules
    // Smart น้องฮูก toggle (0/1) + chosen Claude model.
    owl_ai_enabled?: 0 | 1 | boolean;
    owl_help_enabled?: 0 | 1 | boolean;
    owl_ai_model?: string | null;
  },
  updatedBy: number
): void {
  const norm = (v: string | null | undefined): string | null => {
    if (v === undefined) return undefined as unknown as string | null; // sentinel — leave unchanged
    const t = (v ?? "").trim();
    return t === "" ? null : t;
  };
  // Build dynamic UPDATE so callers can patch a subset of fields
  // without overwriting the others to NULL.
  const sets: string[] = [];
  const vals: Array<string | number | null> = [];
  if (Object.prototype.hasOwnProperty.call(patch, "global_line_channel_token")) {
    sets.push("global_line_channel_token = ?");
    // Encrypt at rest (PDPA hardening 2026-05). Read path in line.ts
    // funnels through decryptSecret() so plaintext callers don't notice.
    const raw = norm(patch.global_line_channel_token ?? null);
    vals.push(raw ? encryptSecret(raw) : raw);
  }
  if (Object.prototype.hasOwnProperty.call(patch, "global_staff_group_id")) {
    sets.push("global_staff_group_id = ?");
    vals.push(norm(patch.global_staff_group_id ?? null));
  }
  // Clamp 1–720 again at the DB boundary so a buggy caller can't
  // disable escalation by sending 0. Column is NOT NULL with default
  // 24, so we never write null here.
  if (Object.prototype.hasOwnProperty.call(patch, "default_escalation_hours") && patch.default_escalation_hours != null) {
    const v = Math.max(1, Math.min(720, Math.round(Number(patch.default_escalation_hours))));
    sets.push("default_escalation_hours = ?");
    vals.push(v);
  }
  if (Object.prototype.hasOwnProperty.call(patch, "improper_resignation_consequences")) {
    sets.push("improper_resignation_consequences = ?");
    // Free-text; empty → NULL so the staff form skips the section.
    const raw = (patch.improper_resignation_consequences ?? "").trim();
    vals.push(raw === "" ? null : raw);
  }
  if (Object.prototype.hasOwnProperty.call(patch, "resignation_unlock_message")) {
    sets.push("resignation_unlock_message = ?");
    // Free-text; empty → NULL so the unlock notification falls back
    // to the built-in default body.
    const raw = (patch.resignation_unlock_message ?? "").trim();
    vals.push(raw === "" ? null : raw);
  }
  // Shift-reminder greeting overrides — store as-is (preserving the
  // newlines that separate lines); empty → NULL so the picker falls
  // back to the built-in 4–5 default greetings per kind.
  for (const col of ["shift_greetings_work", "shift_greetings_day_off", "shift_greetings_on_leave"] as const) {
    if (Object.prototype.hasOwnProperty.call(patch, col)) {
      sets.push(`${col} = ?`);
      const raw = (patch[col] ?? "").trim();
      vals.push(raw === "" ? null : raw);
    }
  }
  // Maintenance banner — message is the template (persisted), active
  // is the on/off toggle. Both fields are independent so toggling
  // doesn't wipe the template text.
  if (Object.prototype.hasOwnProperty.call(patch, "maintenance_message")) {
    sets.push("maintenance_message = ?");
    const raw = (patch.maintenance_message ?? "").trim();
    vals.push(raw === "" ? null : raw);
  }
  if (Object.prototype.hasOwnProperty.call(patch, "maintenance_active")) {
    sets.push("maintenance_active = ?");
    vals.push(patch.maintenance_active ? 1 : 0);
  }
  if (Object.prototype.hasOwnProperty.call(patch, "privacy_policy_url")) {
    sets.push("privacy_policy_url = ?");
    const raw = (patch.privacy_policy_url ?? "").trim();
    vals.push(raw === "" ? null : raw);
  }
  if (Object.prototype.hasOwnProperty.call(patch, "recruita_exec_group_id")) {
    sets.push("recruita_exec_group_id = ?");
    const raw = (patch.recruita_exec_group_id ?? "").trim();
    vals.push(raw === "" ? null : raw);
  }
  if (Object.prototype.hasOwnProperty.call(patch, "recruita_exec_group_name")) {
    sets.push("recruita_exec_group_name = ?");
    const raw = (patch.recruita_exec_group_name ?? "").trim();
    vals.push(raw === "" ? null : raw);
  }
  if (Object.prototype.hasOwnProperty.call(patch, "recruita_pdpa_text")) {
    sets.push("recruita_pdpa_text = ?");
    // Preserve the body as-is (trim outer whitespace only); empty → NULL
    // so the form falls back to DEFAULT_RECRUITA_PDPA_TEXT.
    const raw = (patch.recruita_pdpa_text ?? "").trim();
    vals.push(raw === "" ? null : raw);
  }
  if (Object.prototype.hasOwnProperty.call(patch, "recruita_interview_map_url")) {
    sets.push("recruita_interview_map_url = ?");
    vals.push(norm(patch.recruita_interview_map_url));
  }
  if (Object.prototype.hasOwnProperty.call(patch, "recruita_health_check_message")) {
    sets.push("recruita_health_check_message = ?");
    vals.push(norm(patch.recruita_health_check_message));
  }
  if (Object.prototype.hasOwnProperty.call(patch, "portal_oa_link")) {
    sets.push("portal_oa_link = ?");
    vals.push(norm(patch.portal_oa_link));
  }
  if (Object.prototype.hasOwnProperty.call(patch, "accounta_ocr_enabled")) {
    sets.push("accounta_ocr_enabled = ?");
    vals.push(patch.accounta_ocr_enabled ? 1 : 0);
  }
  if (Object.prototype.hasOwnProperty.call(patch, "accounta_ocr_model")) {
    sets.push("accounta_ocr_model = ?");
    vals.push(norm(patch.accounta_ocr_model));
  }
  if (Object.prototype.hasOwnProperty.call(patch, "accounta_ocr_instructions")) {
    sets.push("accounta_ocr_instructions = ?");
    vals.push(norm(patch.accounta_ocr_instructions));
  }
  if (Object.prototype.hasOwnProperty.call(patch, "owl_ai_enabled")) {
    sets.push("owl_ai_enabled = ?");
    vals.push(patch.owl_ai_enabled ? 1 : 0);
  }
  if (Object.prototype.hasOwnProperty.call(patch, "owl_help_enabled")) {
    sets.push("owl_help_enabled = ?");
    vals.push(patch.owl_help_enabled ? 1 : 0);
  }
  if (Object.prototype.hasOwnProperty.call(patch, "owl_ai_model")) {
    sets.push("owl_ai_model = ?");
    vals.push(norm(patch.owl_ai_model));
  }
  if (sets.length === 0) return;
  sets.push("updated_at = ?", "updated_by = ?");
  vals.push(new Date().toISOString(), updatedBy);
  getDb().prepare(
    `UPDATE system_settings SET ${sets.join(", ")} WHERE id = 1`
  ).run(...vals);
}

export type Branch = {
  id: number;
  slug: string;
  name: string;
  company_id: number | null;
  reg_address: string | null;       // ที่อยู่จดทะเบียนของสาขา (เอกสารราชการ)
  tax_branch_code: string | null;   // '00000' = สำนักงานใหญ่, '00001'+ = สาขาที่ N
  open_time: string;
  close_time: string;
  slot_minutes: number;
  default_duration_minutes: number;
  reminder_minutes_before: number;
  line_channel_secret: string | null;
  line_channel_token: string | null;
  staff_line_user_ids: string | null;
  status: "open" | "coming_soon" | "closed";
  opens_on: string | null;          // YYYY-MM-DD เมื่อ status = coming_soon
  closed_weekdays: string | null;   // JSON array of 0-6, e.g., '[1]' = ปิดทุกจันทร์
  lunch_break_start: string | null; // HH:MM
  lunch_break_end: string | null;   // HH:MM
  lunch_break_weekdays: string | null;  // JSON array of 0-6
  no_lunch_break_dates: string | null;  // JSON array of YYYY-MM-DD
  display_order: number;            // sort key, lower = first (NAMA = 1)
  extra_button_label: string | null;   // Customer Flex card secondary CTA label
  extra_button_url: string | null;     // Customer Flex card secondary CTA URL
  contact_phone: string | null;        // Fallback phone shown in pending-confirmation LINE message
  // Public LINE OA "add friend" URL (e.g., https://line.me/R/ti/p/@xxx).
  // When set, /reserva (customer branch picker) opens this URL on
  // tap instead of /reserva/<slug> — customer adds the OA first,
  // then the OA's rich menu deep-links to the booking form.
  customer_line_oa_url: string | null;
  // JSON: Array<{ target_slug: string; url: string | null; enabled: boolean }>
  // Cross-promotion entries when /reserva is visited with ?from=<thisBranch>.
  cross_promotions: string | null;
  staff_group_id: string | null;       // LINE group ID for staff notifications (preferred over staff_line_user_ids when set)
  // Per-event notification audience toggles (1 = send, 0 = mute).
  // staff_reminder defaults to 0 — the time-to-arrive heads-up in the
  // staff group was too noisy and was the first toggle admin asked for.
  notify_customer_pending: number;
  notify_customer_created: number;
  notify_customer_reminder: number;
  notify_staff_pending: number;
  notify_staff_created: number;
  notify_staff_reminder: number;
  readiness_morning_time: string;      // HH:MM — used in รอบเช้า card title (e.g. "11:30")
  readiness_afternoon_time: string;    // HH:MM — used in รอบบ่าย card title (e.g. "16:00")
  brand_color: string | null;          // Hex e.g. '#e94560'. NULL = default IKIGAI ink colour.
  interview_address: string | null;    // RECRUITA per-branch สัมภาษณ์ venue text shown to the candidate
  interview_map_url: string | null;    // RECRUITA per-branch นำทาง map link on the LINE card
  // 2026-05-30 — shift_close default-field highlight toggles.
  // 1 = render in the red headline box at the top of the
  // post-shift summary card; 0 = fall through to the normal
  // checklist body (still bold via kind='amount', just less loud).
  // All three default 1 to preserve previous behaviour.
  sc_show_drawer_primary: number;
  sc_show_svc_primary: number;
  sc_show_revenue_primary: number;
  // 2026-05-30 — custom label (NULL = use hardcoded default) +
  // display order (lower renders first). Defaults 1/2/3 = legacy
  // closing → SVC → revenue sequence.
  sc_drawer_label: string | null;
  sc_svc_label: string | null;
  sc_revenue_label: string | null;
  sc_drawer_order: number;
  sc_svc_order: number;
  sc_revenue_order: number;
  // PERSONA Time Clock anti-cheat — see schema migration in getDb().
  latitude: number | null;
  longitude: number | null;
  geofence_radius_meters: number;
  geofence_enabled: number;            // 0/1
  clock_qr_token: string | null;
  clock_qr_enabled: number;            // 0/1
  clock_totp_secret: string | null;    // set = rotating-QR mode (owner 2026-07-14)
  clock_selfie_enabled: number;        // 0/1 — require a selfie at clock-in (owner 2026-07-14)
  // When 1, the shift_close staff form shows + requires a service
  // charge amount field at the top (feeds the staff-share
  // calculator). When 0 (default), the field is hidden and admin
  // backfills back-office. Added 2026-05-23.
  require_service_charge: number;      // 0/1
  require_yesterday_closing: number;   // 0/1
  require_morning_opening: number;     // 0/1
  require_today_closing: number;       // 0/1
  require_daily_revenue: number;       // 0/1 — shift_close "ยอดขายวันนี้"
  material_quota_enabled: number;      // 0/1 — material-purchase quota on shift_close
  material_target_sales: number;       // X — monthly sales target (baht)
  material_budget_pct: number;         // Y — max material cost as % of target sales (ceiling)
  material_budget_pct2: number | null; // Y2 — tighter/goal %COG for the quota range (nullable)
  material_reserve_pct: number;        // reserve added to the monthly quota, as % of the forecast sales (0 = none)
  material_purchase_weekday: number;   // 0=Sun … 6=Sat — the weekly buying day
  // Daily attendance summary (TC-6) — see migration block above.
  attendance_summary_time: string | null;           // HH:MM Bangkok, NULL = disabled
  attendance_summary_last_sent_date: string | null; // YYYY-MM-DD dedupe key
  shift_notify_time: string | null;                 // HH:MM Bangkok, NULL = auto disabled
  shift_notify_last_sent_date: string | null;       // YYYY-MM-DD dedupe key
  // Daily pending-requests digest (owner 2026-06-05) — see migration block.
  pending_digest_time: string | null;               // HH:MM Bangkok, NULL = digest disabled
  pending_digest_last_sent_date: string | null;     // YYYY-MM-DD dedupe key
  // Multiple attendance summaries (owner 2026-06-06) — routes to HR group.
  attendance_summary_times_json: string | null;     // JSON: ["08:30","17:00"]
  attendance_summary_sent_log: string | null;       // JSON: {"date":"…","sent":["08:30"]}
  // Per-branch INVENTA LINE group (owner 2026-06-06). NULL = global group.
  inventa_group_id: string | null;
  inventa_group_name: string | null;
  // INVENTA label print size in mm (owner 2026-06-08). Default 80×50.
  inventa_label_width_mm: number;
  inventa_label_height_mm: number;
  inventa_label_layout: string | null;
};

// Global (non-branch-scoped) configuration. Today it carries the
// NOKHOOK OS LINE OA credentials + the shared cross-branch staff
// group ID, used to route PERSONA notifications (daily reports,
// edit requests, decisions) to a single group where staff from
// every branch can read them. Booking notifications continue to
// use the per-branch OA — see Q1 in the LINE OA design spec.
//
// Singleton — only one row, id always = 1.
export type SystemSettings = {
  id: 1;
  global_line_channel_token: string | null;
  global_staff_group_id: string | null;
  // Hours an approver has before their pending leave/resignation
  // requests escalate up the chain-of-command. INTEGER, NOT NULL,
  // default 24. Set via /admin/system-settings.
  default_escalation_hours: number;
  // Owner-authored free text: "การลาออกไม่ถูกระเบียบจะเสียสิทธิ์
  // อะไรบ้าง". Shown to staff on the resignation form + to admin
  // beside the forfeit_svc checkbox on approval.
  improper_resignation_consequences: string | null;
  // LINE Flex body that fires when admin opens a staff's resignation
  // gate. `{ADMIN}` placeholder is replaced with the operator's
  // display_name. NULL/empty = use the built-in default.
  resignation_unlock_message: string | null;
  // Shift-reminder greeting overrides — newline-separated list per
  // kind. NULL/empty = fall back to pickShiftGreeting() defaults.
  // `{NAME}` placeholder is replaced with the recipient's nickname
  // with NO space after "พี่" (owner direction).
  shift_greetings_work: string | null;
  shift_greetings_day_off: string | null;
  shift_greetings_on_leave: string | null;
  /** Maintenance banner template — persistent text the owner authors
   *  once, kept in DB even when the banner is hidden. Pairs with
   *  maintenance_active (the on/off toggle) so toggling banner doesn't
   *  destroy the message. */
  maintenance_message: string | null;
  /** 0/1 toggle controlling whether the banner actually renders. Owner
   *  flips this before/after each deploy via /admin/system-settings.
   *  Banner shows iff active=1 AND message non-empty. */
  maintenance_active: number;
  /** ISO timestamp of the last /api/cron heartbeat. NULL = never
   *  pinged since the migration ran. Used by /admin/system-settings to
   *  surface "is the external cron actually firing?". */
  last_cron_run_at?: string | null;
  /** RECRUITA standard form template — JSON describing which fields
   *  appear on /recruita/apply/[id], their labels, required flag, and
   *  order. NULL = use the hardcoded DEFAULT_TEMPLATE from
   *  lib/recruita-form-template.ts (which mirrors the original
   *  hardcoded form). Admin edits via /admin/recruita/form-template. */
  recruita_form_template_json?: string | null;
  /** Public URL of the company's privacy policy / PDPA notice
   *  (typically a Canva published page or PDF on the website).
   *  Rendered as a "ดูนโยบาย" button on every consent surface in
   *  the app when set; consent surfaces hide the button on NULL. */
  privacy_policy_url?: string | null;
  /** LINE group id receiving the "new application submitted" Flex
   *  card pushed via the NOKHOOK OS platform OA. NULL/empty = no
   *  push fired (silent fallback so the form still works on a fresh
   *  install). */
  recruita_exec_group_id?: string | null;
  /** Human-readable label for recruita_exec_group_id — shown in the
   *  PERSONA settings UI so admin can see which group name each
   *  notification setting routes to without memorising IDs. */
  recruita_exec_group_name?: string | null;
  /** Inline PDPA consent text shown on the RECRUITA apply form.
   *  NULL/empty = render the built-in DEFAULT_RECRUITA_PDPA_TEXT.
   *  Plaintext; newlines preserved on render. */
  recruita_pdpa_text?: string | null;
  /** Absolute path + mime of the uploaded PDPA policy image shown on
   *  the RECRUITA apply form (served via /api/recruita/pdpa-image).
   *  NULL = no image → form falls back to the default text. */
  recruita_pdpa_image_path?: string | null;
  recruita_pdpa_image_mime?: string | null;
  /** RECRUITA interview venue map/navigation URL (e.g. Google Maps share
   *  link). NULL/empty = the "นำทางมาสถานที่นัดสัมภาษณ์" button is omitted
   *  from the interview-invite LINE card. */
  recruita_interview_map_url?: string | null;
  /** RECRUITA health-check card body (admin-editable). NULL/empty = the
   *  card falls back to DEFAULT_HEALTH_CHECK_MESSAGE in recruita-notify. */
  recruita_health_check_message?: string | null;
  /** NOKHOOK OS PORTAL OA add-friend deep link (e.g. https://lin.ee/xxxx).
   *  NULL/empty = the "เพิ่มเพื่อน NOKHOOK OS PORTAL" button is omitted from
   *  the welcome card sent to a freshly-hired employee. */
  portal_oa_link?: string | null;
  /** ACCOUNTA bill-OCR master toggle. 0/1, default 0. When 0 the scan
   *  endpoint refuses and the UI hides the "ถ่ายรูปบิล" path. */
  accounta_ocr_enabled?: number | null;
  /** Which Claude vision model the OCR scan uses. NULL = the default
   *  (Haiku 4.5) resolved in lib/accounta-ocr.ts. */
  accounta_ocr_model?: string | null;
  /** Owner-editable reading rules appended to the OCR prompt. NULL = none. */
  accounta_ocr_instructions?: string | null;
  /** Smart น้องฮูก (admin AI Q&A) master toggle. 0/1, default 0. */
  owl_ai_enabled?: number | null;
  /** น้องฮูก usage-help (all users, Claude over the FAQ) toggle. 0/1, default 0. */
  owl_help_enabled?: number | null;
  /** Which Claude model answers น้องฮูก. NULL = the default (Opus 4.8)
   *  resolved in lib/owl-ai-models.ts. */
  owl_ai_model?: string | null;
  updated_at: string | null;
  updated_by: number | null;
};

// ── TC-A (Account management) types ──────────────────────────────

export type InviteKind = "onboard" | "reset" | "rebind_line";

export type Invite = {
  id: number;
  user_id: number;
  token: string;
  expires_at: string;
  used_at: string | null;
  created_by: number | null;
  created_at: string;
  kind: InviteKind;
};

export type EmergencyCredential = {
  id: number;
  user_id: number;
  temp_username: string;
  temp_password_hash: string;
  expires_at: string;
  used_at: string | null;
  created_by: number;
  created_at: string;
  revoked_at: string | null;
  revoke_reason: string | null;
};

export type ImpersonationLog = {
  id: number;
  impersonator_id: number;
  target_user_id: number;
  started_at: string;
  ended_at: string | null;
  reason: string | null;
  ip: string | null;
  user_agent: string | null;
};

// ── TC-P (Profile Phase A) types ─────────────────────────────────

export type Company = {
  id: number;
  name_th: string;
  name_en: string | null;
  tax_id: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  logo_url: string | null;
  active: number;
  vat_registered?: number | null;
  pay_cycle_weekday?: number | null;   // 0=Sun..6=Sat weekly รอบจ่าย day (default 1=Mon)
  created_at: string;
};

export type DisciplinarySeverity =
  | "verbal" | "written_1" | "written_2" | "final";

export type DisciplinaryWarning = {
  id: number;
  branch_id: number;
  user_id: number;
  issued_by_user_id: number;
  issued_at: string;
  severity: DisciplinarySeverity;
  title: string;
  body: string;
  reason_category: string | null;
  evidence_filename: string | null;
  effective_date: string | null;
  acknowledged_at: string | null;
  acknowledged_method: "pin_explicit" | "auto_on_leave" | null;
  auto_ack_reason: string | null;
  ref_no: string | null;
  /** How many months this warning stays "active" for the purposes of
   *  escalating subsequent offenses. NULL = no expiry (legacy default).
   *  Set by admin at issue time; common values: 3, 6, 12, 24. */
  validity_months: number | null;
  /** Set when an admin voided the warning (kept on record, not counted). */
  voided_at: string | null;
  voided_by: number | null;
  void_reason: string | null;
};

export type ShiftCode = {
  id: number;
  branch_id: number;
  code: string;
  name: string | null;
  start_time: string;       // HH:MM
  end_time: string;         // HH:MM
  break_start: string | null;
  break_end: string | null;
  color: string | null;
  display_order: number;
  active: number;
  created_at: string;
  kind: "work" | "day_off";   // 'work' shift vs explicit day-off marker
};

export type RosterPosition = {
  id: number;
  branch_id: number;
  title: string;
  description: string | null;
  display_order: number;
  active: number;
  created_at: string;
};

export type RosterAssignment = {
  id: number;
  branch_id: number;
  assignment_date: string;  // YYYY-MM-DD
  position_id: number;
  user_id: number;
  shift_code_id: number;
  created_by: number | null;
  created_at: string;
  updated_by: number | null;
  updated_at: string | null;
};

/** Account role hierarchy.
 *   super_admin — single, undeletable account ('admin' username).
 *                 Manages companies, system settings, role assignment,
 *                 and impersonates other accounts for debugging.
 *   admin       — branch operator. Approves leave / discipline /
 *                 resignation, manages roster, sees PERSONA dashboards.
 *                 Promoted by super_admin only.
 *   staff       — base level. /staff/* only. */
export type UserRole = "super_admin" | "admin" | "staff";

export type User = {
  id: number;
  username: string;
  password_hash: string;
  display_name: string;
  /** Honorific prefix shown before display_name everywhere (คุณ / นพ. / etc.).
   *  Column is on the users table; rendered via lib/name.nameWithPrefix. */
  title_prefix: string | null;
  role: UserRole;
  /** Account state — gates login. Added to the lean User type so
   *  auth.ts can drop sessions for resigned/disabled rows without
   *  having to cast to EmployeeProfile. Same union as on the rich
   *  profile type below; keep them in sync. */
  status: "active" | "pending_invite" | "disabled" | "resigned";
  /** PDPA payroll-access flag (2026-05-30). 0/1. Promoted to the
   *  lean User type so `userCanViewPayroll(sessionUser)` works
   *  without casting — the gate runs in many places (sidebar,
   *  payroll page, employee list column) and threading the cast
   *  everywhere would be noise. super_admin ignores this flag. */
  can_view_payroll: number;
  /** Mounjaro Wellness program — clinical access (2026-06-04).
   *  clinical_role ('doctor'|'nurse') + license_no gate clinical-data
   *  access (only the attending doctor sees their own patients, unlocked
   *  with the license number). is_hr_analytics grants aggregate-only
   *  program stats. Defaults: null / null / 0. */
  clinical_role: "doctor" | "nurse" | null;
  license_no: string | null;
  is_hr_analytics: number;
};

/** Full Phase A employee profile row — superset of `User` with all
 *  the empeo-equivalent personal, contact and employment fields the
 *  admin edit modal and the staff self-edit page work with. Kept as
 *  a separate type so existing User consumers stay lean; views that
 *  need the rich profile cast to this. */
export type EmployeeProfile = {
  // Identity (from users table, same shape as User)
  id: number;
  username: string;
  display_name: string;
  role: UserRole;
  status: "active" | "pending_invite" | "disabled" | "resigned";
  /** ISO timestamp the cron stamped when status flipped to 'resigned'
   *  (proposed_last_day on the approved resignation passed). NULL for
   *  users who haven't gone through the resignation flow. Drives the
   *  1-year purge sweep. */
  resigned_at: string | null;
  // Personal
  title_prefix: string | null;
  first_name_th: string | null;
  last_name_th: string | null;
  first_name_en: string | null;
  last_name_en: string | null;
  nickname_th: string | null;
  nickname_en: string | null;
  dob: string | null;
  gender: "male" | "female" | null;
  nationality: string | null;
  race: string | null;
  religion: string | null;
  marital_status: string | null;
  military_status: string | null;
  blood_type: string | null;
  height_cm: number | null;
  weight_kg: number | null;
  personal_notes: string | null;
  national_id: string | null;
  // Contact
  personal_email: string | null;
  corporate_email: string | null;
  mobile_phone: string | null;
  work_phone: string | null;
  line_id: string | null;
  line_user_id: string | null;
  house_address: string | null;
  house_subdistrict: string | null;
  house_district: string | null;
  house_province: string | null;
  house_postcode: string | null;
  contact_address: string | null;
  contact_subdistrict: string | null;
  contact_district: string | null;
  contact_province: string | null;
  contact_postcode: string | null;
  contact_same_as_house: number;
  emergency_name: string | null;
  emergency_relationship: string | null;
  emergency_phone: string | null;
  // Employment
  supervisor_user_id: number | null;
  /** All supervisors (user_supervisors); supervisor_user_id is the first. Filled by the profile page. */
  supervisor_user_ids?: number[];
  job_title: string | null;
  hire_date: string | null;
  contract_end_date: string | null;
  employment_status: "probation" | "permanent" | null;
  employment_type: "pt" | "ft" | null;
  track_attendance: number;
  receives_service_charge: number;
  hire_mode: "monthly" | "daily" | "hourly" | null;
  payment_method: "bank" | "cash" | null;
  driver_license_no: string | null;
  manpower_type: "new" | "replacement" | null;
  department: "service" | "kitchen" | "management" | "other" | null;
  profile_self_edit_open: number;
  // Salary (already present)
  hourly_rate: number | null;
  monthly_salary: number | null;
  pay_cycle: "weekly" | "monthly" | null;
  salary_tax_mode: "sso" | "wht" | null;
  // Banking (already present)
  bank_name: string | null;
  bank_account: string | null;
  tax_id: string | null;
  sso_id: string | null;
  employee_code: string | null;
  // Shift / weekly off (already present, included for one-stop access)
  shift_start_time: string | null;
  weekly_off_days: string | null;
};

export type TableRow = {
  id: number;
  branch_id: number;
  zone_id: number | null;
  label: string;
  capacity: number;
  shape: "rect" | "round";
  x: number;
  y: number;
  width: number;
  height: number;
  active: number;
  sort_order: number;
  mergeable: number;
};

export type Zone = {
  id: number;
  branch_id: number;
  name: string;
  description: string | null;
  display_order: number;
  active: number;
  availability_rules: string | null;   // JSON (Sprint 3); null = always open within branch hours
  created_at: string;
  updated_at: string;
};

export type BookingStatus =
  | "pending_review"   // customer submitted but admin hasn't picked a table / confirmed yet
  | "confirmed"
  | "seated"
  | "no_show"
  | "cancelled"
  | "completed";

export type Booking = {
  id: number;
  branch_id: number;
  table_id: number | null;
  customer_name: string;
  customer_phone: string;
  party_size: number;
  source: string | null;
  customer_origin: string | null;     // sriracha | chonburi | other_province | null
  is_member: number | null;           // 1 / 0 / null
  lang: string | null;                // 'th' | 'en' | null (= legacy / unknown)
  booking_channel: string | null;     // 'online' | 'phone' | 'walkin' | null (= legacy)
  ref_no: string | null;              // 'R20260500001' — public reference shown on QR / Flex
  booking_date: string;
  booking_time: string;
  duration_minutes: number;
  status: BookingStatus;
  notes: string | null;
  line_user_id: string | null;
  created_by: number | null;
  created_at: string;
  updated_at: string;
  seated_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;       // shown to customer in cancellation Flex card
  food_allergy: string | null;        // dietary restrictions / allergies (free text)
  occasion: BookingOccasion | null;   // see OCCASION_KINDS — drives personalised reply
  // Verification + redemption (2026-05-24). NULL on legacy rows.
  verification_code: string | null;       // 6-char A-Z2-9 shown on Flex card + admin
  redemption_status: RedemptionStatus | null;
  redeemed_at: string | null;             // ISO when staff claimed
  redeemed_by_user_id: number | null;     // staff who clicked "เคลมไอติม"
};

/** Free-ice-cream redemption state machine. NULL = legacy row that
 *  pre-dates the feature. */
export type RedemptionStatus =
  | "eligible"        // first-time customer (no prior booking/walk-in matched by phone)
  | "claimed"         // staff handed the ice cream over (redeemed_at set)
  | "expired"         // 6 hours past booking_time without claim — cron sweeps
  | "not_eligible";   // returning customer — no offer

// Special-occasion enum — drives personalised LINE reply + staff
// preparation. Kept narrow on purpose so the reply templates stay
// hand-crafted per case. Customers who pick "other" or skip the
// field get the neutral confirmation copy.
export const OCCASION_KINDS = [
  "birthday",        // วันเกิด
  "anniversary",     // วันครบรอบ
  "business",        // ประชุมงาน
  "date",            // เดท
  "family",          // รวมญาติ / ครอบครัว
  "friends",         // พบเพื่อน
  "celebration",     // ฉลองทั่วไป
  "other"            // ระบุไว้ใน notes
] as const;
export type BookingOccasion = (typeof OCCASION_KINDS)[number];

// ── PERSONA: shift handover + readiness reports ──────────────────────
export type DailyReportType =
  | "shift_open"      // เปิดกะ (yesterday closing + drawer + 6-item checklist)
  | "shift_close"     // ปิดกะ (POS / EDC / expenses / OT / closing drawer)
  | "readiness_1130"  // รายงานความพร้อม รอบ 11:30
  | "readiness_1600"; // รายงานความพร้อม รอบ 16:00

export type DailyReport = {
  id: number;
  type: DailyReportType;
  branch_id: number;
  user_id: number;
  report_date: string;     // YYYY-MM-DD
  data: string;            // JSON of form fields
  created_at: string;
  updated_at: string;
};

export type ShiftChecklistItem = {
  id: number;
  type: "shift_open" | "shift_close" | "readiness_1130" | "readiness_1600";
  /** Per-branch since 2026-05 — admin manages each branch's list independently. */
  branch_id: number;
  label: string;
  /** Render mode on the staff form:
   *    'checkbox' — yes/no tick (default for legacy rows).
   *    'text'     — free-form text input (e.g. "เมนูที่ไม่พร้อมขาย").
   *    'choice'   — one-of-N radio. Admin types the options at the
   *                 same time as the label; staff picks exactly one.
   *    'amount'   — currency input. Staff enters a baht amount with
   *                 2 decimal places; the LINE card renders it Thai-
   *                 number formatted (12,345.67 บาท). */
  /** 'section' renders as a non-interactive group header on staff
   *  forms + LINE Flex — no checkbox / input. Used to visually group
   *  related rows underneath without forcing the staff to "answer"
   *  the header. Section rows are silently skipped in summary
   *  counts (done/skipped/incomplete). */
  kind: "checkbox" | "text" | "choice" | "amount" | "section";
  /** JSON-encoded `string[]` of choice options when kind === 'choice',
   *  null otherwise. Use `parseChecklistOptions(row)` to read. */
  options_json: string | null;
  /** Self-referential link for 2-level nesting. NULL = top-level row
   *  shown directly in the staff form. Non-NULL = child row rendered
   *  indented under its parent. Children inherit their own kind/
   *  options — the link is purely visual + grouping. */
  parent_id: number | null;
  /** When kind='amount', flags this row to be rendered above the
   *  checklist body on the LINE Flex card. Multiple rows can carry
   *  this — they stack in display_order, with the FIRST one shown in
   *  biggest type and subsequent ones smaller. Stored as 1 / 0. */
  is_headline_amount: number;
  /** Optional small-text help shown under the row's label on the
   *  staff form + LINE Flex card. Used for examples or clarifications
   *  the label itself shouldn't carry. */
  description: string | null;
  /** Section rows only: when 1, the amount-kind CHILDREN of this group
   *  are treated as payment channels and mirrored into the ACCOUNTA
   *  รายรับ ledger (channel = child label) on every shift-close submit.
   *  0 = group is display-only. Stored as 1 / 0. */
  income_breakdown: number;
  display_order: number;
  active: number;          // 1 / 0
  created_at: string;
};

// parseChecklistOptions() moved to ./checklist-options.ts so client
// components can import it without dragging better-sqlite3 into the
// browser bundle. Server callers import from there too.

// ══════════════════════════════════════════════════════════════════
// RBAC helpers — roles, permissions, assignments (2026-06-04)
// All queries are defensive (tables created by runMigrations on first
// getDb()). Permission keys are validated against RBAC_PERMISSION_KEYS
// by the API layer (lib/rbac.ts); these helpers trust their inputs.
// ══════════════════════════════════════════════════════════════════

export type RbacRole = {
  id: number;
  key: string | null;
  name: string;
  description: string | null;
  is_system: number;
  permissions: string[];
  user_count: number;
};

/** All roles with their permission keys + how many users hold each.
 *  Ordered system-roles-first, then by name. */
export function listRbacRoles(): RbacRole[] {
  const db = getDb();
  const roles = db.prepare(
    `SELECT id, key, name, description, is_system
       FROM rbac_roles
      ORDER BY is_system DESC, name COLLATE NOCASE`
  ).all() as Array<Omit<RbacRole, "permissions" | "user_count">>;
  return roles.map((r) => {
    const perms = db.prepare(
      "SELECT permission_key FROM rbac_role_permissions WHERE role_id = ?"
    ).all(r.id) as Array<{ permission_key: string }>;
    const cnt = db.prepare(
      "SELECT COUNT(*) AS n FROM rbac_user_roles WHERE role_id = ?"
    ).get(r.id) as { n: number };
    return {
      ...r,
      permissions: perms.map((p) => p.permission_key),
      user_count: cnt.n
    };
  });
}

/** Union of permission keys a user holds across all their roles.
 *  super_admin is handled by userCan() (auth.ts) — this is the raw set. */
export function getUserPermissions(userId: number): string[] {
  const db = getDb();
  try {
    const rows = db.prepare(
      `SELECT DISTINCT rp.permission_key
         FROM rbac_user_roles ur
         JOIN rbac_role_permissions rp ON rp.role_id = ur.role_id
        WHERE ur.user_id = ?`
    ).all(userId) as Array<{ permission_key: string }>;
    return rows.map((r) => r.permission_key);
  } catch {
    // RBAC tables not migrated yet (fresh/old DB) → no extra perms.
    return [];
  }
}

/** Role ids currently assigned to a user. */
export function getUserRoleIds(userId: number): number[] {
  const db = getDb();
  try {
    const rows = db.prepare(
      "SELECT role_id FROM rbac_user_roles WHERE user_id = ?"
    ).all(userId) as Array<{ role_id: number }>;
    return rows.map((r) => r.role_id);
  } catch {
    return [];
  }
}

/** Create a custom (non-system) role. Returns the new role id. */
export function createRbacRole(
  name: string,
  description: string | null,
  permissions: string[]
): number {
  const db = getDb();
  const tx = db.transaction(() => {
    const info = db.prepare(
      "INSERT INTO rbac_roles (key, name, description, is_system) VALUES (NULL, ?, ?, 0)"
    ).run(name.trim(), description?.trim() || null);
    const roleId = Number(info.lastInsertRowid);
    for (const p of [...new Set(permissions)]) {
      db.prepare(
        "INSERT OR IGNORE INTO rbac_role_permissions (role_id, permission_key) VALUES (?, ?)"
      ).run(roleId, p);
    }
    return roleId;
  });
  return tx();
}

/** Rename + reset the permission set of a role. System roles can be
 *  edited (their perms/name) but never deleted. */
export function updateRbacRole(
  id: number,
  name: string,
  description: string | null,
  permissions: string[]
): void {
  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare(
      "UPDATE rbac_roles SET name = ?, description = ? WHERE id = ?"
    ).run(name.trim(), description?.trim() || null, id);
    db.prepare("DELETE FROM rbac_role_permissions WHERE role_id = ?").run(id);
    for (const p of [...new Set(permissions)]) {
      db.prepare(
        "INSERT OR IGNORE INTO rbac_role_permissions (role_id, permission_key) VALUES (?, ?)"
      ).run(id, p);
    }
  });
  tx();
}

/** Delete a custom role (+ its permission rows and user assignments).
 *  System roles are protected. Returns false when blocked. */
export function deleteRbacRole(id: number): { ok: boolean; reason?: string } {
  const db = getDb();
  const role = db.prepare(
    "SELECT is_system FROM rbac_roles WHERE id = ?"
  ).get(id) as { is_system: number } | undefined;
  if (!role) return { ok: false, reason: "not_found" };
  if (role.is_system === 1) return { ok: false, reason: "system_role" };
  const tx = db.transaction(() => {
    db.prepare("DELETE FROM rbac_role_permissions WHERE role_id = ?").run(id);
    db.prepare("DELETE FROM rbac_user_roles WHERE role_id = ?").run(id);
    db.prepare("DELETE FROM rbac_roles WHERE id = ?").run(id);
  });
  tx();
  return { ok: true };
}

/** Replace the full set of roles a user holds (delete + insert in a tx).
 *  Invalid role ids are ignored (FK-style guard via a membership check). */
export function setUserRoles(
  userId: number,
  roleIds: number[],
  assignedBy: number | null
): void {
  const db = getDb();
  const valid = new Set(
    (db.prepare("SELECT id FROM rbac_roles").all() as Array<{ id: number }>)
      .map((r) => r.id)
  );
  const wanted = [...new Set(roleIds)].filter((rid) => valid.has(rid));
  const tx = db.transaction(() => {
    db.prepare("DELETE FROM rbac_user_roles WHERE user_id = ?").run(userId);
    for (const rid of wanted) {
      db.prepare(
        "INSERT OR IGNORE INTO rbac_user_roles (user_id, role_id, assigned_by) VALUES (?, ?, ?)"
      ).run(userId, rid, assignedBy);
    }
  });
  tx();
}
