import { basename, dirname } from "node:path";
import { Database } from "bun:sqlite";
import { pgText } from "./pgsql.js";

// Tests only. The check scripts read the database directly with db.query(...).get() and friends,
// which SQLite answers at once. With GARAGE_PG_TEST set they get this stand-in, which asks the
// test Postgres the same questions through psql, so the same checks run against Postgres.
const literal = (v) => {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "boolean") return v ? "1" : "0";
  if (typeof v === "number" || typeof v === "bigint") return String(v);
  return `'${String(v).replace(/'/g, "''")}'`;
};
const inline = (sql, params) => pgText(sql, (n) => literal(params[n - 1])).trim().replace(/;\s*$/, "");

// The test database that belongs to a test data folder (src/dbx.js makes it).
export const testDbName = (dataDir) => `gt_${basename(dataDir).replace(/[^a-z0-9]/gi, "_").toLowerCase()}`;

// Test scripts open the database file with this: SQLite normally, the folder's test Postgres with GARAGE_PG_TEST.
export function openDatabase(file, options) {
  if (process.env.GARAGE_PG_TEST) return syncPg(`${process.env.GARAGE_PG_TEST}/${testDbName(dirname(file))}`);
  return options ? new Database(file, options) : new Database(file);
}

export function syncPg(url) {
  const psql = (text) => {
    const r = Bun.spawnSync(["psql", url, "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-c", text]);
    if (r.exitCode !== 0) throw new Error(r.stderr.toString().trim());
    return r.stdout.toString().trim();
  };
  const rows = (sql, params) => {
    const s = inline(sql, params);
    if (/^(select|with)\b/i.test(s)) return JSON.parse(psql(`SELECT coalesce(json_agg(t), '[]'::json) FROM (${s}) t`) || "[]");
    const ret = /\breturning\b/i.test(s) ? s : `${s} RETURNING *`;
    return JSON.parse(psql(`WITH x AS (${ret}) SELECT coalesce(json_agg(x), '[]'::json) FROM x`) || "[]");
  };
  return {
    query: (sql) => ({
      get: (...p) => rows(sql, p)[0] ?? null,
      all: (...p) => rows(sql, p),
      run: (...p) => { const r = rows(sql, p); return { changes: r.length, lastInsertRowid: r[0]?.id ?? 0 }; },
    }),
    exec: (sql) => { if (!/^\s*pragma\b/i.test(sql)) psql(sql); },
    close: () => {},
  };
}
