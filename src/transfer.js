// Copying all the records from one database to another, ids included: the nightly online backup,
// restoring a backup, and the one-time move from the shop computer to Postgres.
// A copy is { format, version, made_at, from, tables: { name: { columns: [...], rows: [[...], ...] } } }.
import { describe, addForeignKeys } from "./pgschema.js";

export const FORMAT = "garage-system-records";
// Sign-ins are not copied: they would only end anyway, and a copy should not carry them.
export const SKIP = new Set(["sessions"]);

const q = (name) => `"${name}"`;
const plain = (v) => (typeof v === "bigint" ? Number(v) : v);
const keyOrder = (t) => (t.pk.length ? ` ORDER BY ${t.pk.map(q).join(", ")}` : "");

// Every table of the program's SQLite description (describe() of src/db.js's schema).
const tablesOf = (d) => d.tables.filter((t) => !SKIP.has(t.name));

export function dumpSqlite(sdb) {
  const d = describe(sdb);
  const tables = {};
  for (const t of tablesOf(d)) {
    const columns = t.cols.map((c) => c.name);
    const rows = sdb.query(`SELECT ${columns.map(q).join(", ")} FROM ${q(t.name)}${t.pk.length ? keyOrder(t) : " ORDER BY rowid"}`).values();
    for (const r of rows) for (const v of r) {
      if (v instanceof Uint8Array) throw new Error(`Table ${t.name} holds a file (binary data), which this copy does not carry.`);
    }
    tables[t.name] = { columns, rows };
  }
  return { format: FORMAT, version: 1, made_at: new Date().toISOString(), from: "sqlite", tables };
}

// d: the program's schema description; the rows come from Postgres in one consistent snapshot.
export async function dumpPg(pg, d) {
  const tables = {};
  await pg.begin(async (t) => {
    await t.unsafe("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    for (const tb of tablesOf(d)) {
      const columns = tb.cols.map((c) => c.name);
      const rows = await t.unsafe(`SELECT ${columns.map(q).join(", ")} FROM ${q(tb.name)}${keyOrder(tb)}`).values();
      tables[tb.name] = { columns, rows: rows.map((r) => r.map(plain)) };
    }
  });
  return { format: FORMAT, version: 1, made_at: new Date().toISOString(), from: "postgres", tables };
}

// Checks a copy against the tables it goes into, before anything is written. Returns the problems
// in plain words (empty when the copy fits), and which of the copy's columns each table takes.
export function plan(d, copy) {
  if (copy?.format !== FORMAT || !copy.tables) return { problems: ["This file is not a copy of the garage records."], loads: [] };
  const problems = [], loads = [], notes = [];
  for (const t of tablesOf(d)) {
    const src = copy.tables[t.name];
    if (!src) { notes.push(`${t.name}: not in the copy (left empty)`); continue; }
    const target = new Map(t.cols.map((c) => [c.name, c]));
    const take = src.columns.map((c, i) => [c, i]).filter(([c]) => target.has(c));
    const extra = src.columns.filter((c) => !target.has(c));
    if (extra.length) notes.push(`${t.name}: columns not used here: ${extra.join(", ")}`);
    let bad = 0;
    for (const row of src.rows) for (const [c, i] of take) {
      const v = row[i], type = String(target.get(c).type || "").toUpperCase();
      if (v === null) { if (target.get(c).notnull) bad++; continue; }
      if (type.includes("INT") && !(typeof v === "number" ? Number.isInteger(v) : /^-?\d+$/.test(String(v)))) bad++;
      else if (/REAL|FLOA|DOUB|NUM|DEC/.test(type) && !Number.isFinite(Number(v))) bad++;
    }
    if (bad) problems.push(`${t.name}: ${bad} value(s) do not fit their column (for example text in a number column)`);
    loads.push({ table: t, columns: take.map(([c]) => c), index: take.map(([, i]) => i), rows: src.rows });
  }
  for (const name of Object.keys(copy.tables)) if (!d.tables.some((t) => t.name === name) && !SKIP.has(name)) notes.push(`${name}: a table this program does not have (not copied)`);
  return { problems, loads, notes };
}

const rowsIn = (load) => load.rows.map((r) => load.index.map((i) => r[i]));

// Postgres: everything in one transaction, so a failure leaves the database as it was.
// The links between tables (foreign keys) come off while the records go in, and go back on after.
export async function loadPg(pg, d, copy, log = () => {}) {
  const { problems, loads, notes } = plan(d, copy);
  if (problems.length) throw new Error(`Nothing was copied:\n- ${problems.join("\n- ")}`);
  let total = 0;
  await pg.begin(async (t) => {
    for (const r of await t.unsafe("SELECT conrelid::regclass::text AS tbl, conname FROM pg_constraint WHERE contype = 'f' AND conname LIKE 'fk\\_%'")) {
      await t.unsafe(`ALTER TABLE ${r.tbl} DROP CONSTRAINT IF EXISTS ${q(r.conname)}`);
    }
    // Every table is emptied, sign-ins included: an old sign-in must not carry over to the new records.
    await t.unsafe(`TRUNCATE ${d.tables.map((tb) => q(tb.name)).join(", ")} RESTART IDENTITY`);
    for (const load of loads) {
      const rows = rowsIn(load);
      const per = Math.max(1, Math.floor(20000 / Math.max(1, load.columns.length)));
      for (let i = 0; i < rows.length; i += per) {
        const chunk = rows.slice(i, i + per);
        const params = [];
        const values = chunk.map((r) => `(${r.map((v) => {
          params.push(v === null || v === undefined ? null : typeof v === "number" ? String(v) : v);
          return `$${params.length}`;
        }).join(", ")})`).join(", ");
        await t.unsafe(`INSERT INTO ${q(load.table.name)} (${load.columns.map(q).join(", ")}) VALUES ${values}`, params);
      }
      total += rows.length;
      if (load.table.pk.length === 1 && /INT/i.test(load.table.cols.find((c) => c.name === load.table.pk[0])?.type || "")) {
        const pk = load.table.pk[0];
        await t.unsafe(`SELECT setval(pg_get_serial_sequence('${q(load.table.name)}', '${pk}'), COALESCE((SELECT MAX(${q(pk)}) FROM ${q(load.table.name)}), 0) + 1, false)`);
      }
      log(`${load.table.name}: ${rows.length}`);
    }
  });
  const linkProblems = await addForeignKeys(d, pg);
  return { total, notes, linkProblems };
}

// SQLite (a shop computer's garage.db): the same, with the links checked at the end.
export function loadSqlite(sdb, d, copy, log = () => {}) {
  const { problems, loads, notes } = plan(d, copy);
  if (problems.length) throw new Error(`Nothing was copied:\n- ${problems.join("\n- ")}`);
  let total = 0;
  sdb.exec("PRAGMA foreign_keys = OFF;");
  sdb.exec("BEGIN IMMEDIATE");
  try {
    for (const tb of d.tables) sdb.exec(`DELETE FROM ${q(tb.name)}`);
    for (const load of loads) {
      const ins = sdb.prepare(`INSERT INTO ${q(load.table.name)} (${load.columns.map(q).join(", ")}) VALUES (${load.columns.map(() => "?").join(", ")})`);
      const rows = rowsIn(load);
      for (const r of rows) ins.run(...r);
      total += rows.length;
      log(`${load.table.name}: ${rows.length}`);
    }
    sdb.exec("COMMIT");
  } catch (e) {
    try { sdb.exec("ROLLBACK"); } catch {}
    sdb.exec("PRAGMA foreign_keys = ON;");
    throw e;
  }
  sdb.exec("PRAGMA foreign_keys = ON;");
  const broken = sdb.query("PRAGMA foreign_key_check").all();
  return { total, notes, linkProblems: broken.length ? [`${broken.length} record(s) point at a record that is not there (first: ${broken[0].table} row ${broken[0].rowid} → ${broken[0].parent})`] : [] };
}

// Gzipped JSON, as the nightly backup sends it.
export const pack = (copy) => Bun.gzipSync(new TextEncoder().encode(JSON.stringify(copy)));
export function unpack(bytes) {
  const raw = bytes[0] === 0x1f && bytes[1] === 0x8b ? Bun.gunzipSync(bytes) : bytes;
  return JSON.parse(new TextDecoder().decode(raw));
}
