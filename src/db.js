// Garage records - database. One file, bun:sqlite. No installs needed.
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ROOT_DIR } from "./paths.js";
import { setSqlite, all as qAll, get as qGet, run as qRun, exec as qExec, tx, isPostgres, pgClient, DATABASE_URL } from "./dbx.js";
import { syncPgSchema } from "./pgschema.js";
import { syncPg } from "./testpg.js";
import { today } from "./lib.js";

export const DATA_DIR = process.env.GARAGE_DATA || join(ROOT_DIR, "data");
mkdirSync(DATA_DIR, { recursive: true });

// Photos live next to the database when a test data folder is used, and in the
// app folder's photos/ for the real shop. This keeps test photos out of the shop.
export const PHOTO_DIR = process.env.GARAGE_DATA ? join(DATA_DIR, "photos") : join(ROOT_DIR, "photos");
// Online (Postgres on Render) there is no disk that keeps files, so photos stay on the shop computer:
// the photo buttons are hidden and photos saved earlier are listed as kept at the shop.
export const PHOTOS_ON = !isPostgres;
mkdirSync(PHOTO_DIR, { recursive: true });

// Online (DATABASE_URL) the records live in Postgres: this SQLite database is then an empty one in
// memory where the tables below are built, and src/pgschema.js gives Postgres the same tables.
// So a new table or column goes in the SQL below as before, and reaches Postgres by itself. A change to
// existing records (an UPDATE in a migration) must go through qRun/qExec to reach Postgres; db.exec only
// changes this SQLite database. Old shop records are brought up to date before they move online
// (scripts/move-to-postgres.js runs this file on a copy of them).
const db = new Database(isPostgres ? ":memory:" : `${DATA_DIR}/garage.db`, { create: true });
db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA foreign_keys = ON;");
// Wait for a lock instead of failing at once when two writes meet.
db.exec("PRAGMA busy_timeout = 5000;");
setSqlite(db);

db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '');
-- The garage's own logo pictures (base64), kept with its records so the code carries only a plain emblem.
-- name: 'logo' (screens, sign-in) or 'logo-doc' (the dark band of printed papers).
CREATE TABLE IF NOT EXISTS brand_files (name TEXT PRIMARY KEY, type TEXT NOT NULL, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL, role TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
  paid INTEGER NOT NULL DEFAULT 1, login INTEGER NOT NULL DEFAULT 1,
  daily_rate REAL NOT NULL DEFAULT 0, commission_pct REAL NOT NULL DEFAULT 0, phone TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS counters (kind TEXT PRIMARY KEY, value INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY, code TEXT UNIQUE, name TEXT NOT NULL, address TEXT DEFAULT '',
  phone TEXT DEFAULT '', email TEXT DEFAULT '', kra_pin TEXT DEFAULT '', is_business INTEGER DEFAULT 0,
  is_fleet INTEGER DEFAULT 0, credit_days INTEGER NOT NULL DEFAULT 0, needs_order INTEGER NOT NULL DEFAULT 0, note TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS vehicles (
  id INTEGER PRIMARY KEY, reg_no TEXT NOT NULL UNIQUE, make_model TEXT DEFAULT '', mileage REAL DEFAULT 0,
  customer_id INTEGER REFERENCES customers(id), created_at TEXT NOT NULL DEFAULT (datetime('now')),
  brand TEXT DEFAULT '', model TEXT DEFAULT '', year TEXT DEFAULT '', color TEXT DEFAULT '',
  organisation TEXT DEFAULT '', driver TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS docs (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, number TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 1,
  doc_date TEXT NOT NULL, customer_id INTEGER, vehicle_id INTEGER, mileage REAL DEFAULT 0,
  complaint TEXT DEFAULT '', note TEXT DEFAULT '', ref TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'draft',
  vat_on INTEGER NOT NULL DEFAULT 1, vat_reason TEXT DEFAULT '',
  approved_how TEXT DEFAULT '', approved_by TEXT DEFAULT '',
  parent_id INTEGER, invoice_id INTEGER, jobcard_id INTEGER, intake_id INTEGER, valid_until TEXT DEFAULT '', due_on TEXT DEFAULT '',
  requisition_no TEXT DEFAULT '', order_no TEXT DEFAULT '',
  total REAL NOT NULL DEFAULT 0, subtotal REAL NOT NULL DEFAULT 0, vat REAL NOT NULL DEFAULT 0,
  voided INTEGER NOT NULL DEFAULT 0, user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')), extra TEXT DEFAULT '{}');
CREATE INDEX IF NOT EXISTS idx_docs_kind ON docs(kind, id);
CREATE INDEX IF NOT EXISTS idx_docs_kind_date ON docs(kind, doc_date);
CREATE INDEX IF NOT EXISTS idx_docs_kind_customer ON docs(kind, customer_id);
CREATE INDEX IF NOT EXISTS idx_docs_kind_status ON docs(kind, status);
CREATE TABLE IF NOT EXISTS lines (
  id INTEGER PRIMARY KEY, doc_kind TEXT NOT NULL, doc_id INTEGER NOT NULL, position INTEGER NOT NULL DEFAULT 0,
  description TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'labour', qty REAL NOT NULL DEFAULT 1,
  unit_price REAL NOT NULL DEFAULT 0, vat_on INTEGER NOT NULL DEFAULT 1, vat_reason TEXT DEFAULT '');
CREATE INDEX IF NOT EXISTS idx_lines_doc ON lines(doc_kind, doc_id);
CREATE TABLE IF NOT EXISTS parts (
  id INTEGER PRIMARY KEY, code TEXT UNIQUE, name TEXT NOT NULL, unit TEXT DEFAULT 'pcs',
  cost REAL NOT NULL DEFAULT 0, price REAL NOT NULL DEFAULT 0, stock REAL NOT NULL DEFAULT 0,
  reorder_level REAL NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1,
  category TEXT DEFAULT '', brand TEXT DEFAULT '', model TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS stock_moves (
  id INTEGER PRIMARY KEY, part_id INTEGER NOT NULL, moved_at TEXT NOT NULL DEFAULT (datetime('now')),
  qty REAL NOT NULL, unit_cost REAL NOT NULL DEFAULT 0, reason TEXT DEFAULT '', ref TEXT DEFAULT '', user_id INTEGER);
CREATE TABLE IF NOT EXISTS suppliers (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT DEFAULT '', kra_pin TEXT DEFAULT '', note TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS supplier_bills (
  id INTEGER PRIMARY KEY, number TEXT, supplier_id INTEGER NOT NULL, bill_date TEXT NOT NULL, ref TEXT DEFAULT '',
  net REAL NOT NULL DEFAULT 0, vat REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0, paid REAL NOT NULL DEFAULT 0,
  note TEXT DEFAULT '', jobcard_id INTEGER, user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY, exp_date TEXT NOT NULL, category TEXT NOT NULL, description TEXT NOT NULL,
  net REAL NOT NULL DEFAULT 0, vat REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0, method TEXT DEFAULT 'cash',
  ref TEXT DEFAULT '', user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS jobcard_costs (
  id INTEGER PRIMARY KEY, jobcard_id INTEGER NOT NULL, description TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'stock',
  qty REAL NOT NULL DEFAULT 1, unit_cost REAL NOT NULL DEFAULT 0, part_id INTEGER, supplier_ref TEXT DEFAULT '',
  bill_id INTEGER, vat REAL NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS jobcard_hours (
  id INTEGER PRIMARY KEY, jobcard_id INTEGER NOT NULL, user_id INTEGER NOT NULL, hours REAL NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS attendance (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, day TEXT NOT NULL, present INTEGER NOT NULL DEFAULT 1,
  note TEXT DEFAULT '', UNIQUE(user_id, day));
CREATE TABLE IF NOT EXISTS day_pay (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, day TEXT NOT NULL,
  amount REAL NOT NULL DEFAULT 0, note TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(user_id, day));
CREATE TABLE IF NOT EXISTS wages (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, period_start TEXT NOT NULL, period_end TEXT NOT NULL,
  days REAL NOT NULL DEFAULT 0, daily_rate REAL NOT NULL DEFAULT 0, wages REAL NOT NULL DEFAULT 0,
  commission REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0, paid_on TEXT DEFAULT '', note TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS assets (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, bought_on TEXT NOT NULL, cost REAL NOT NULL DEFAULT 0,
  life_years REAL NOT NULL DEFAULT 5, salvage REAL NOT NULL DEFAULT 0, disposed_on TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS journal (
  id INTEGER PRIMARY KEY, entry_date TEXT NOT NULL, account TEXT NOT NULL, debit REAL NOT NULL DEFAULT 0,
  credit REAL NOT NULL DEFAULT 0, memo TEXT DEFAULT '', source TEXT DEFAULT '', source_id INTEGER);
CREATE INDEX IF NOT EXISTS idx_journal_date ON journal(entry_date);
CREATE TABLE IF NOT EXISTS months (ym TEXT PRIMARY KEY, closed_at TEXT, closed_by INTEGER);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY, at TEXT NOT NULL DEFAULT (datetime('now')), user_id INTEGER, table_name TEXT,
  record_id INTEGER, action TEXT, old_value TEXT, new_value TEXT);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit(at);
CREATE TABLE IF NOT EXISTS debt_notes (
  id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL, invoice_id INTEGER,
  noted_on TEXT NOT NULL, user_id INTEGER, kind TEXT NOT NULL DEFAULT 'call', note TEXT DEFAULT '',
  promised_on TEXT DEFAULT '', promised_amount REAL NOT NULL DEFAULT 0, next_follow_up TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_debt_notes_customer ON debt_notes(customer_id, noted_on);
CREATE INDEX IF NOT EXISTS idx_debt_notes_dates ON debt_notes(promised_on, next_follow_up);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY, quotation_id INTEGER NOT NULL UNIQUE, customer_id INTEGER,
  requisition_no TEXT DEFAULT '', order_no TEXT DEFAULT '', order_date TEXT DEFAULT '',
  amount REAL NOT NULL DEFAULT 0, ordered_by TEXT DEFAULT '', note TEXT DEFAULT '',
  photo TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'waiting', reason TEXT DEFAULT '',
  user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id);
CREATE TABLE IF NOT EXISTS saved_filters (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, page TEXT NOT NULL, name TEXT NOT NULL, params TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS saved_reports (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, period_key TEXT NOT NULL, period_from TEXT NOT NULL, period_to TEXT NOT NULL,
  title TEXT NOT NULL, made_at TEXT NOT NULL DEFAULT (datetime('now')), made_by INTEGER, how TEXT NOT NULL DEFAULT 'scheduled',
  html TEXT NOT NULL, figures TEXT NOT NULL DEFAULT '{}', stamp TEXT NOT NULL DEFAULT '',
  email_status TEXT NOT NULL DEFAULT '', email_error TEXT NOT NULL DEFAULT '', emailed_at TEXT, opened_at TEXT);
CREATE INDEX IF NOT EXISTS idx_saved_reports_period ON saved_reports(kind, period_key);
CREATE TABLE IF NOT EXISTS petty_cash (
  id INTEGER PRIMARY KEY, entry_date TEXT NOT NULL, kind TEXT NOT NULL, amount REAL NOT NULL DEFAULT 0,
  description TEXT DEFAULT '', category TEXT DEFAULT '', worker_id INTEGER, worker_name TEXT DEFAULT '',
  expense_category TEXT DEFAULT '', vehicle_id INTEGER, jobcard_id INTEGER, expense_id INTEGER,
  receipt_no TEXT DEFAULT '', vat_on INTEGER NOT NULL DEFAULT 0, vat REAL NOT NULL DEFAULT 0,
  user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')), voided INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS petty_counts (
  day TEXT PRIMARY KEY, counted REAL NOT NULL DEFAULT 0, note TEXT DEFAULT '', user_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS scheduled_runs (
  id INTEGER PRIMARY KEY, job TEXT NOT NULL, period_key TEXT NOT NULL, started_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT, ok INTEGER, note TEXT NOT NULL DEFAULT '', UNIQUE(job, period_key));
`);

// A database made before an update gets the new columns here. No row is deleted.
const hasCol = (table, col) => db.query(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
// A person given a starting password (or the first-run accounts) must choose their own at the next sign-in.
if (!hasCol("users", "must_change")) db.exec("ALTER TABLE users ADD COLUMN must_change INTEGER NOT NULL DEFAULT 0;");
// When a session was last used, so it can end after 12 hours without use.
if (!hasCol("sessions", "last_seen")) db.exec("ALTER TABLE sessions ADD COLUMN last_seen TEXT;");
if (!hasCol("users", "paid")) db.exec("ALTER TABLE users ADD COLUMN paid INTEGER NOT NULL DEFAULT 1;");
if (!hasCol("users", "login")) db.exec("ALTER TABLE users ADD COLUMN login INTEGER NOT NULL DEFAULT 1;");
// Job title is separate from access. Access is one of the fixed roles below or "none" (no login).
if (!hasCol("users", "job_title")) {
  db.exec("ALTER TABLE users ADD COLUMN job_title TEXT NOT NULL DEFAULT '';");
  const ACCESS = ["director", "manager", "cashier", "mechanic", "storekeeper", "maintainer"];
  const TITLE = { director: "Director", manager: "Manager", cashier: "Sales person", mechanic: "Engineer", storekeeper: "Store keeper", maintainer: "Support" };
  for (const u of db.query("SELECT id, role, login FROM users").all()) {
    if (ACCESS.includes(u.role)) db.query("UPDATE users SET job_title=? WHERE id=?").run(TITLE[u.role], u.id);
    else {
      const text = String(u.role || "").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
      db.query("UPDATE users SET job_title=? WHERE id=?").run(text, u.id);
      // A person who does not sign in gets No login access. A signed-in login is left for the manager to decide.
      if (!u.login) db.query("UPDATE users SET role='none', login=0 WHERE id=?").run(u.id);
    }
  }
}
// How many days a customer may take to pay. 0 for individuals; organisations often get 30.
if (!hasCol("customers", "credit_days")) db.exec("ALTER TABLE customers ADD COLUMN credit_days INTEGER NOT NULL DEFAULT 0;");
// Organisations that send an order (LPO or requisition) before the garage invoices them.
if (!hasCol("customers", "needs_order")) db.exec("ALTER TABLE customers ADD COLUMN needs_order INTEGER NOT NULL DEFAULT 0;");
// The requisition and order (LPO) numbers copied from the organisation's order to its invoice.
if (!hasCol("docs", "requisition_no")) db.exec("ALTER TABLE docs ADD COLUMN requisition_no TEXT DEFAULT '';");
if (!hasCol("docs", "order_no")) db.exec("ALTER TABLE docs ADD COLUMN order_no TEXT DEFAULT '';");
if (!hasCol("supplier_bills", "jobcard_id")) db.exec("ALTER TABLE supplier_bills ADD COLUMN jobcard_id INTEGER;");
if (!hasCol("jobcard_costs", "bill_id")) db.exec("ALTER TABLE jobcard_costs ADD COLUMN bill_id INTEGER;");
// VAT paid on a receipt for a part bought for one job. It is input VAT, not part of the job cost.
if (!hasCol("jobcard_costs", "vat")) db.exec("ALTER TABLE jobcard_costs ADD COLUMN vat REAL NOT NULL DEFAULT 0;");
// Simpler job card lines: the worker on labour, VAT ticked on the line, how it was paid, and later links.
if (!hasCol("jobcard_costs", "worker_id")) db.exec("ALTER TABLE jobcard_costs ADD COLUMN worker_id INTEGER;");
if (!hasCol("jobcard_costs", "worker_name")) db.exec("ALTER TABLE jobcard_costs ADD COLUMN worker_name TEXT DEFAULT '';");
if (!hasCol("jobcard_costs", "vat_on")) db.exec("ALTER TABLE jobcard_costs ADD COLUMN vat_on INTEGER NOT NULL DEFAULT 0;");
if (!hasCol("jobcard_costs", "paid_from")) db.exec("ALTER TABLE jobcard_costs ADD COLUMN paid_from TEXT NOT NULL DEFAULT '';");
if (!hasCol("jobcard_costs", "wage_id")) db.exec("ALTER TABLE jobcard_costs ADD COLUMN wage_id INTEGER;");
if (!hasCol("jobcard_costs", "petty_id")) db.exec("ALTER TABLE jobcard_costs ADD COLUMN petty_id INTEGER;");
// One time: the old kinds become the four kinds used now. Saved VAT amounts stay as they are.
if (!isPostgres && (await setting("jobcard_lines_v2")) !== "1") {
  db.exec("UPDATE jobcard_costs SET kind='consumable' WHERE kind IN ('other','labour');");
  db.exec("UPDATE jobcard_costs SET worker_name = CASE WHEN COALESCE(worker_name,'')='' THEN 'Outside' ELSE worker_name END, kind='labour' WHERE kind='sublet';");
  db.exec("UPDATE jobcard_costs SET vat_on=1 WHERE vat > 0;");
  await setSetting("jobcard_lines_v2", "1");
}
// Phase 10: technician pay. A monthly salary, standby days, and payslips that split salary,
// standby, commission and labour paid through the payslip. Old payslips keep v2 = 0.
if (!hasCol("users", "monthly_salary")) db.exec("ALTER TABLE users ADD COLUMN monthly_salary REAL NOT NULL DEFAULT 0;");
if (!hasCol("attendance", "standby")) db.exec("ALTER TABLE attendance ADD COLUMN standby INTEGER NOT NULL DEFAULT 0;");
for (const col of ["salary", "labour", "labour_paid", "profit_base", "labour_typed"]) {
  if (!hasCol("wages", col)) db.exec(`ALTER TABLE wages ADD COLUMN ${col} REAL NOT NULL DEFAULT 0;`);
}
if (!hasCol("wages", "v2")) db.exec("ALTER TABLE wages ADD COLUMN v2 INTEGER NOT NULL DEFAULT 0;");
// The car registration code (CR-...) follows the job: quotation, invoice and job card keep it.
if (!hasCol("docs", "intake_id")) db.exec("ALTER TABLE docs ADD COLUMN intake_id INTEGER;");
// An invoice remembers the job card linked to it, so the printed invoice and receipt show it.
if (!hasCol("docs", "jobcard_id")) db.exec("ALTER TABLE docs ADD COLUMN jobcard_id INTEGER;");
db.exec(`UPDATE docs SET jobcard_id = (SELECT j.id FROM docs j WHERE j.kind='jobcard' AND j.invoice_id = docs.id ORDER BY j.id LIMIT 1)
  WHERE kind='invoice' AND (jobcard_id IS NULL OR jobcard_id = 0)
  AND EXISTS (SELECT 1 FROM docs j WHERE j.kind='jobcard' AND j.invoice_id = docs.id);`);
// Car details filled in at the front desk.
for (const col of ["brand", "model", "year", "color", "organisation", "driver"]) {
  if (!hasCol("vehicles", col)) db.exec(`ALTER TABLE vehicles ADD COLUMN ${col} TEXT DEFAULT '';`);
}
// Parts can be grouped by category and by the car brand and model they fit.
// A part that fits every car uses the brand "Universal" and model "All models".
for (const col of ["category", "brand", "model"]) {
  if (!hasCol("parts", col)) db.exec(`ALTER TABLE parts ADD COLUMN ${col} TEXT DEFAULT '';`);
}
// A blank part code is stored as NULL, so any number of parts can be left without a code.
db.exec("UPDATE parts SET code = NULL WHERE code IS NOT NULL AND TRIM(code) = ''");
// One supplier bill can add at most one cost to a job card, so a part is counted once.
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_jobcard_costs_bill ON jobcard_costs(bill_id) WHERE bill_id IS NOT NULL;");
// A document number is unique within its kind, so two processes cannot hand out the same one.
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_docs_kind_number ON docs(kind, number);");
// Lookups the list pages make for every row (after every column above exists): receipts and notes by invoice, papers by car, quotation and job card.
db.exec(`CREATE INDEX IF NOT EXISTS idx_docs_invoice ON docs(invoice_id, kind);
CREATE INDEX IF NOT EXISTS idx_docs_parent ON docs(parent_id, kind);
CREATE INDEX IF NOT EXISTS idx_docs_jobcard ON docs(jobcard_id, kind);
CREATE INDEX IF NOT EXISTS idx_docs_intake ON docs(intake_id);
CREATE INDEX IF NOT EXISTS idx_docs_vehicle ON docs(vehicle_id, kind);
CREATE INDEX IF NOT EXISTS idx_vehicles_customer ON vehicles(customer_id);
CREATE INDEX IF NOT EXISTS idx_jobcard_costs_jc ON jobcard_costs(jobcard_id);
CREATE INDEX IF NOT EXISTS idx_jobcard_hours_jc ON jobcard_hours(jobcard_id);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);`);

// Online: Postgres gets every table, column and index above (new ones are added; nothing is dropped).
if (isPostgres) await syncPgSchema(db, pgClient());

// A new garage starts with a placeholder name and no contact details: the director fills them in
// Settings, which then prints them on every paper. A garage's own details are never written here.
const DEFAULTS = {
  garage_name: "My Garage",
  garage_address: "",
  garage_phone: "",
  garage_email: "",
  garage_kra_pin: "",
  garage_tagline: "",
  vat_rate: "16",
  credit_approval_limit: "5000",
  mpesa_paybill: "",
  bank_name: "",
  bank_branch: "",
  bank_account: "",
  default_valid_days: "14",
  backup_dir: "",
  backup_usb_dir: "",
  last_backup_at: "",
  last_backup_note: "",
  report_emails: "",
  public_url: "",
};

for (const [k, v] of Object.entries(DEFAULTS)) {
  await qRun("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING", k, v);
}

export async function setting(key) {
  const r = await qGet("SELECT value FROM settings WHERE key = ?", key);
  return r ? r.value : "";
}
export async function setSetting(key, value) {
  await qRun("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, String(value ?? ""));
}
export async function allSettings() {
  const out = {};
  for (const r of await qAll("SELECT key, value FROM settings")) out[r.key] = r.value;
  return out;
}

// The starting passwords of the first-run accounts. An account still using one must change it at
// sign-in, and when the system runs online (HTTPS=1) such a sign-in is refused.
export const DEFAULT_PASSWORDS = ["Garage2026", "Maintainer2026"];

// First run: one director account, so the shop can log in and set everything up.
if (!(await qGet("SELECT id FROM users LIMIT 1"))) {
  const hash = Bun.password.hashSync(DEFAULT_PASSWORDS[0]);
  await qRun("INSERT INTO users (name, username, password_hash, role, daily_rate, must_change) VALUES (?,?,?,?,?,1)",
    "Director", "director", hash, "director", 0);
  await qRun("INSERT INTO users (name, username, password_hash, role, must_change) VALUES (?,?,?,?,1)",
    "Maintainer", "maintainer", Bun.password.hashSync(DEFAULT_PASSWORDS[1]), "maintainer");
}

// One time, before the system goes online: every login chooses a new password at the next sign-in,
// because earlier copies of README.md held the shop's passwords. must_change = 2 marks a password that
// others may have seen; online (HTTPS=1) such a sign-in is refused until a director or manager sets a new one.
if ((await setting("passwords_refreshed")) !== "2026-12") {
  await qExec("UPDATE users SET must_change = 2 WHERE login = 1 AND active = 1 AND must_change = 0");
  await setSetting("passwords_refreshed", "2026-12");
}

// Number series: one counter per document type, handed out by this one database.
export async function nextNumber(kind) {
  const prefix = { quotation: "QT", invoice: "INV", receipt: "RC", credit: "CN", debit: "DN", release: "RN", workreport: "WR", jobcard: "JC", supplierbill: "SB", intake: "CR" }[kind] || kind.toUpperCase();
  return tx(async (q) => {
    await q.run("INSERT INTO counters (kind, value) VALUES (?, 0) ON CONFLICT(kind) DO NOTHING", kind);
    await q.run("UPDATE counters SET value = value + 1 WHERE kind = ?", kind);
    const v = (await q.get("SELECT value FROM counters WHERE kind = ?", kind)).value;
    return `${prefix}-${String(v).padStart(4, "0")}`;
  });
}

// A number per day: the prefix, the date, then the count of that day's papers,
// e.g. JC-20261210-03 or CR-20261210-01. Past work can be entered on its own date
// without clashing with any other day.
export async function nextDayNumber(kind, prefix, docDate) {
  return tx(async (q) => {
    const day = String(docDate || "").slice(0, 10) || today();
    const key = day.replace(/-/g, "");
    const start = `${prefix}-${key}-`;
    let n = 0;
    for (const r of await q.all("SELECT number FROM docs WHERE kind = ? AND number LIKE ?", kind, `${start}%`)) {
      const v = Number(String(r.number).slice(start.length));
      if (v > n) n = v;
    }
    let number;
    do {
      n += 1;
      number = `${start}${String(n).padStart(2, "0")}`;
    } while (await q.get("SELECT 1 x FROM docs WHERE kind = ? AND number = ?", kind, number));
    return number;
  });
}

// Job cards use the date and the job's number for that day, e.g. JC-20261210-03.
export const nextJobNumber = (docDate) => nextDayNumber("jobcard", "JC", docDate);

// The direct SQLite handle, for the shop's own backup and the check scripts. With GARAGE_PG_TEST the
// check scripts get a stand-in that asks the test Postgres instead (src/testpg.js).
const dbExport = process.env.GARAGE_PG_TEST && !process.env.DATABASE_URL ? syncPg(DATABASE_URL) : db;
export { dbExport as db };
// The program's own tables, as SQLite describes them (on Postgres: the empty copy in memory).
export const schemaDb = db;
