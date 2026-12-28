// Loads a backup file into a database that holds no records yet.
//   Online backups arrive every night by email: garage-backup-YYYY-MM-DD.json.gz
//   Into Postgres (Neon):        DATABASE_URL set (in .env)   bun scripts/restore-backup.js FILE
//   Into a shop computer copy:   GARAGE_DATA=<folder>         bun scripts/restore-backup.js FILE
// It refuses a database that already has customers or papers, so it can never overwrite real records.
// Sign-ins are not in a backup: everyone signs in again, with the passwords they had.
// Add --yes to skip the question (for tests).
import { readFileSync } from "node:fs";

const file = process.argv[2];
const yes = process.argv.includes("--yes");
if (!file) {
  console.log("Usage: bun scripts/restore-backup.js <garage-backup-YYYY-MM-DD.json.gz> [--yes]");
  process.exit(2);
}
const { unpack, loadPg, loadSqlite } = await import("../src/transfer.js");
let copy;
try { copy = unpack(readFileSync(file)); }
catch (e) { console.log(`That file could not be read as a backup: ${e.message}`); process.exit(1); }
const records = Object.values(copy.tables || {}).reduce((a, t) => a + (t.rows?.length || 0), 0);

// Opening the database makes its tables, as the program does when it starts.
const { schemaDb } = await import("../src/db.js");
const Q = await import("../src/dbx.js");
const { describe } = await import("../src/pgschema.js");
const where = Q.isPostgres ? `Postgres at ${new URL(Q.DATABASE_URL).host}${new URL(Q.DATABASE_URL).pathname}` : `the garage.db in ${process.env.GARAGE_DATA || "data"}`;
const held = Number((await Q.get("SELECT (SELECT COUNT(*) FROM customers) + (SELECT COUNT(*) FROM docs) AS n")).n);
if (held > 0) {
  console.log(`Stopped: ${where} already holds ${held} customers and papers. A backup goes only into an empty database.`);
  process.exit(1);
}
console.log(`Backup made ${copy.made_at || "(date unknown)"}, ${records} records.\nInto: ${where}`);
if (!yes) {
  const answer = prompt("Type YES to load it:");
  if (String(answer || "").trim() !== "YES") { console.log("Nothing was changed."); process.exit(1); }
}
const d = describe(schemaDb);
try {
  const r = Q.isPostgres ? await loadPg(Q.pgClient(), d, copy) : loadSqlite(schemaDb, d, copy);
  console.log(`Loaded ${r.total} records.`);
  for (const n of r.notes) console.log(`Note: ${n}`);
  for (const p of r.linkProblems) console.log(`Link left off: ${p}`);
} catch (e) {
  console.log(e.message);
  process.exit(1);
}
process.exit(0);
