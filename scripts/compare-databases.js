// Compares two copies of the garage records, record by record: the shop computer's garage.db and the
// online Postgres after the move, or a database and a backup restored from it.
//   bun scripts/compare-databases.js <garage.db or postgres://...> <garage.db or postgres://... or online>
// "online" means DATABASE_URL (from .env). Prints any differences, the money per month side by side,
// and ends with the number of differences: 0 means the two hold the same records.
import { Database } from "bun:sqlite";
import { SQL } from "bun";
import { existsSync } from "node:fs";
import { pgText } from "../src/pgsql.js";

const plain = (v) => (typeof v === "bigint" ? Number(v) : v);

export async function openSide(where) {
  const url = where === "online" ? process.env.DATABASE_URL : where;
  if (/^postgres(ql)?:\/\//.test(String(url || ""))) {
    const pg = new SQL({ url, max: 2, bigint: true });
    const u = new URL(url);
    return {
      label: `${u.host}${u.pathname}`,
      all: async (sql, ...p) => (await pg.unsafe(pgText(sql), p.map((x) => (typeof x === "number" ? String(x) : x)))).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, plain(v)]))),
      values: async (sql) => (await pg.unsafe(pgText(sql)).values()).map((r) => r.map(plain)),
      tables: async () => (await pg.unsafe("SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' ORDER BY table_name")).map((r) => r.name),
      columns: async (t) => (await pg.unsafe("SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 ORDER BY ordinal_position", [t])).map((r) => r.name),
      close: () => pg.close(),
    };
  }
  if (!where || !existsSync(where)) throw new Error(`Not found: ${where}`);
  const d = new Database(where, { readonly: true });
  return {
    label: where,
    all: async (sql, ...p) => d.query(sql).all(...p),
    values: async (sql) => d.query(sql).values(),
    tables: async () => d.query("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name),
    columns: async (t) => d.query(`PRAGMA table_info("${t}")`).all().map((r) => r.name),
    close: () => d.close(),
  };
}

// Tables that are not records: sign-ins.
const SKIP_TABLES = new Set(["sessions"]);
// In Settings, the note of the last backup changes as the backup is made, so a backup never holds it.
const SKIP_ROWS = { settings: "key NOT IN ('schema_print', 'last_backup_at', 'last_backup_note')" };
// Which rows a table's check reads, in a fixed order.
const keyOf = { counters: "kind", months: "ym", petty_counts: "day", settings: "key" };

export async function compareSides(a, b, say = console.log) {
  let differences = 0;
  const ta = (await a.tables()).filter((t) => !SKIP_TABLES.has(t)), tb = new Set((await b.tables()).filter((t) => !SKIP_TABLES.has(t)));
  for (const t of ta) if (!tb.has(t)) { say(`Table ${t}: only in ${a.label}`); differences++; }
  for (const t of tb) if (!ta.includes(t)) { say(`Table ${t}: only in ${b.label}`); differences++; }
  say("Records per table:");
  for (const t of ta.filter((x) => tb.has(x))) {
    const ca = await a.columns(t), cbs = new Set(await b.columns(t));
    const cols = ca.filter((c) => cbs.has(c));
    const where = SKIP_ROWS[t] ? ` WHERE ${SKIP_ROWS[t]}` : "";
    const order = keyOf[t] || (ca.includes("id") ? "id" : cols[0]);
    const sql = `SELECT ${cols.map((c) => `"${c}"`).join(", ")} FROM "${t}"${where} ORDER BY "${order}"`;
    const [ra, rb] = [await a.values(sql), await b.values(sql)];
    // Rows are matched by their key (id, or the key of a settings-like table), whatever the order.
    const k = cols.indexOf(order);
    const ma = new Map(ra.map((r) => [JSON.stringify(r[k]), r])), mb = new Map(rb.map((r) => [JSON.stringify(r[k]), r]));
    let bad = 0, first = "";
    for (const key of new Set([...ma.keys(), ...mb.keys()])) {
      const x = ma.get(key), y = mb.get(key);
      if (x && y && JSON.stringify(x) === JSON.stringify(y)) continue;
      bad++;
      if (!first) {
        const what = !x ? `only in B` : !y ? `only in A` : cols.filter((c, i) => JSON.stringify(x[i] ?? null) !== JSON.stringify(y[i] ?? null)).join(", ");
        first = ` (first: ${order} ${JSON.parse(key)}: ${what})`;
      }
    }
    const extra = ca.length !== cbs.size ? `, columns ${ca.length} / ${cbs.size}` : "";
    say(`  ${t.padEnd(16)} ${String(ra.length).padStart(7)} ${String(rb.length).padStart(7)}${bad ? `   ${bad} differ${first}` : "   same"}${extra}`);
    differences += bad;
  }
  return differences;
}

// The money per month, as the reports count it, for the owner to see side by side.
const MONEY = [
  ["Sales (no VAT)", "SELECT substr(doc_date,1,7) m, SUM(subtotal) v FROM docs WHERE kind='invoice' AND voided=0 GROUP BY substr(doc_date,1,7)"],
  ["VAT", "SELECT substr(doc_date,1,7) m, SUM(vat) v FROM docs WHERE kind='invoice' AND voided=0 GROUP BY substr(doc_date,1,7)"],
  ["Payments in", "SELECT substr(doc_date,1,7) m, SUM(total) v FROM docs WHERE kind='receipt' AND voided=0 GROUP BY substr(doc_date,1,7)"],
  ["Job costs", "SELECT substr(j.doc_date,1,7) m, SUM(c.qty*c.unit_cost) v FROM jobcard_costs c JOIN docs j ON j.id=c.jobcard_id WHERE j.kind='jobcard' GROUP BY substr(j.doc_date,1,7)"],
  ["Expenses", "SELECT substr(exp_date,1,7) m, SUM(net) v FROM expenses GROUP BY substr(exp_date,1,7)"],
  ["Staff pay", "SELECT substr(period_end,1,7) m, SUM(total) v FROM wages GROUP BY substr(period_end,1,7)"],
  ["Petty cash spent", "SELECT substr(entry_date,1,7) m, SUM(amount) v FROM petty_cash WHERE kind='spent' AND voided=0 GROUP BY substr(entry_date,1,7)"],
];
const money = (n) => (Math.round(Number(n || 0) * 100) / 100).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export async function compareMoney(a, b, say = console.log, months = 3) {
  let differences = 0;
  for (const [name, sql] of MONEY) {
    let ra, rb;
    try { [ra, rb] = [await a.all(sql), await b.all(sql)]; } catch { continue; }
    const ma = new Map(ra.map((r) => [r.m, Number(r.v || 0)])), mb = new Map(rb.map((r) => [r.m, Number(r.v || 0)]));
    const all = [...new Set([...ma.keys(), ...mb.keys()])].filter(Boolean).sort();
    for (const m of all) {
      const same = Math.abs((ma.get(m) || 0) - (mb.get(m) || 0)) < 0.005;
      if (!same) differences++;
      if (!same || all.indexOf(m) >= all.length - months) say(`  ${m}  ${name.padEnd(17)} ${money(ma.get(m)).padStart(15)} ${money(mb.get(m)).padStart(15)}${same ? "" : "   DIFFERENT"}`);
    }
  }
  return differences;
}

if (import.meta.main) {
  const [x, y] = process.argv.slice(2);
  if (!x || !y) {
    console.log("Usage: bun scripts/compare-databases.js <garage.db or postgres://...> <garage.db or postgres://... or online>");
    process.exit(2);
  }
  const a = await openSide(x), b = await openSide(y);
  console.log(`A: ${a.label}\nB: ${b.label}\n`);
  let n = await compareSides(a, b);
  console.log("\nMoney per month (A, then B), the last 3 months and any that differ:");
  n += await compareMoney(a, b);
  console.log(`\n${n} difference(s).${n ? "" : " The two hold the same records."}`);
  await a.close(); await b.close();
  process.exit(n ? 1 : 0);
}
