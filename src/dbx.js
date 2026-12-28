// One asynchronous database interface for the whole program.
// With DATABASE_URL set it uses Postgres (Neon) through Bun's built-in SQL client; without it it
// wraps the shop's SQLite database (src/db.js hands its connection over with setSqlite).
//   all(sql, ...params)  rows
//   get(sql, ...params)  one row, or null
//   run(sql, ...params)  { changes, id }
//   exec(sql)            statements with no result
//   tx(async (q) => …)   one transaction; q holds the same four calls
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { ROOT_DIR } from "./paths.js";
import { testDbName } from "./testpg.js";
import { pgText } from "./pgsql.js";

// Tests only: GARAGE_PG_TEST=postgres://user:password@host:port runs the SQLite test scripts
// against Postgres. Each test data folder gets its own database, made fresh when the folder is new.
async function testDatabaseUrl(base) {
  const dataDir = process.env.GARAGE_DATA || join(ROOT_DIR, "data");
  const name = testDbName(dataDir);
  const marker = join(dataDir, `.pg-${name}`);
  if (!existsSync(marker)) {
    const { SQL } = await import("bun");
    const admin = new SQL({ url: `${base}/postgres`, max: 1 });
    await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.unsafe(`CREATE DATABASE ${name}`);
    await admin.close();
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(marker, "");
  }
  return `${base}/${name}`;
}

const TEST_BASE = process.env.GARAGE_PG_TEST || "";
export const DATABASE_URL = process.env.DATABASE_URL || (TEST_BASE ? await testDatabaseUrl(TEST_BASE) : "");
export const isPostgres = !!DATABASE_URL;

let pg = null;
if (isPostgres) {
  const { SQL } = await import("bun");
  // idleTimeout: a connection unused for a minute is closed, so none is left for Neon to cut when it sleeps.
  pg = new SQL({ url: DATABASE_URL, max: 5, bigint: true, idleTimeout: 60 });
}
// The raw client, for the schema set-up and the backup.
export const pgClient = () => pg;

let sqlite = null;
export function setSqlite(d) { sqlite = d; }
async function sqliteDb() {
  if (!sqlite) sqlite = (await import("./db.js")).db;
  return sqlite;
}

// 64-bit integers (COUNT, SUM) arrive as BigInt from Postgres; the pages use plain numbers.
const fixRow = (r) => {
  if (r) for (const k of Object.keys(r)) if (typeof r[k] === "bigint") r[k] = Number(r[k]);
  return r;
};

// ? placeholders become $1, $2, ... and mixed-case labels keep their case (src/pgsql.js).
export const toPg = (text) => pgText(text);

// group_concat on SQLite, string_agg on Postgres. The separator is SQL, for example "', '".
// SQLite joins the rows in the order it reads them; Postgres needs to be told (order, for example "id").
export const concat = (expr, sep = "', '", order = "") => (isPostgres
  ? `string_agg(${expr}, ${sep}${order ? ` ORDER BY ${order}` : ""})`
  : `group_concat(${expr}, ${sep})`);

// SQLite compares a number with a text column happily; Postgres refuses ("text = integer").
// So on Postgres every value goes as text and Postgres reads it as the column's own type.
const norm = (params) => params.map((p) => {
  if (p === undefined || p === null) return null;
  if (typeof p === "boolean") p = p ? 1 : 0;
  if (isPostgres && (typeof p === "number" || typeof p === "bigint")) return String(p);
  return p;
});

// An INSERT gives back its row on Postgres, so run() can report the new id and how many rows went in.
const withReturning = (s) => {
  const t = String(s).trim().replace(/;\s*$/, "");
  return /^insert\s/i.test(t) && !/\breturning\b/i.test(t) ? `${t} RETURNING *` : t;
};

// SQLite: one connection. Every call waits its turn, and a transaction holds the turn to itself,
// so nothing else can slip into the middle of it.
let tail = Promise.resolve();
function locked(task) {
  const p = tail.then(task, task);
  tail = p.then(() => {}, () => {});
  return p;
}
// Set while a transaction is running, so calls inside it (including helpers) use the same one.
// On Postgres it also carries the transaction's connection.
const cur = new AsyncLocalStorage();

const sq = {
  all: (d, s, a) => d.query(s).all(...a).map(fixRow),
  get: (d, s, a) => fixRow(d.query(s).get(...a)),
  run: (d, s, a) => {
    const i = d.query(s).run(...a);
    return { changes: Number(i.changes), id: Number(i.lastInsertRowid) };
  },
  exec: (d, s) => { d.exec(s); },
};

async function pgAll(t, s, a) { return (await t.unsafe(toPg(s), a)).map(fixRow); }
async function pgGet(t, s, a) {
  const rows = await t.unsafe(toPg(s), a);
  return rows && rows.length ? fixRow(rows[0]) : null;
}
async function pgRun(t, s, a) {
  const rows = await t.unsafe(toPg(withReturning(s)), a);
  const first = rows && rows[0];
  const changes = rows && typeof rows.count === "number" ? rows.count : rows ? rows.length : 0;
  return { changes, id: first && first.id != null ? Number(first.id) : 0 };
}
async function pgExec(t, s) { await t.unsafe(s); }

const sqliteQ = (d) => ({
  all: async (s, ...p) => sq.all(d, s, norm(p)),
  get: async (s, ...p) => sq.get(d, s, norm(p)),
  run: async (s, ...p) => sq.run(d, s, norm(p)),
  exec: async (s) => sq.exec(d, s),
});
const pgQ = (t) => ({
  all: async (s, ...p) => pgAll(t, s, norm(p)),
  get: async (s, ...p) => pgGet(t, s, norm(p)),
  run: async (s, ...p) => pgRun(t, s, norm(p)),
  exec: async (s) => pgExec(t, s),
});

// Neon closes connections when it goes to sleep, and the first query on such a connection fails at once.
// A question (all, get) is simply asked again. A change (run, exec) is sent again only when the database
// said it had not done it (57P01-57P03: shutting down) or no connection was ever made.
const DROPPED = new Set(["ERR_POSTGRES_CONNECTION_CLOSED", "ERR_POSTGRES_CONNECTION_FAILED", "ERR_POSTGRES_CONNECTION_TIMEOUT", "ECONNRESET", "ECONNREFUSED"]);
const NOT_SENT = new Set(["ERR_POSTGRES_CONNECTION_FAILED", "ERR_POSTGRES_CONNECTION_TIMEOUT", "ECONNREFUSED"]);
const shutdown = (e) => /^57P0[123]$/.test(String(e?.errno || ""));
const dropped = (e) => DROPPED.has(e?.code) || shutdown(e);
async function again(work, isChange) {
  try { return await work(); }
  catch (e) {
    if (!dropped(e) || (isChange && !shutdown(e) && !NOT_SENT.has(e?.code))) throw e;
    await Bun.sleep(300);
    return work();
  }
}

export async function all(sqlText, ...params) {
  const a = norm(params), inside = cur.getStore();
  if (isPostgres) return inside ? pgAll(inside.pg, sqlText, a) : again(() => pgAll(pg, sqlText, a), false);
  if (inside) return sq.all(inside.db, sqlText, a);
  return locked(async () => sq.all(await sqliteDb(), sqlText, a));
}
export async function get(sqlText, ...params) {
  const a = norm(params), inside = cur.getStore();
  if (isPostgres) return inside ? pgGet(inside.pg, sqlText, a) : again(() => pgGet(pg, sqlText, a), false);
  if (inside) return sq.get(inside.db, sqlText, a);
  return locked(async () => sq.get(await sqliteDb(), sqlText, a));
}
export async function run(sqlText, ...params) {
  const a = norm(params), inside = cur.getStore();
  if (isPostgres) return inside ? pgRun(inside.pg, sqlText, a) : again(() => pgRun(pg, sqlText, a), true);
  if (inside) return sq.run(inside.db, sqlText, a);
  return locked(async () => sq.run(await sqliteDb(), sqlText, a));
}
export async function exec(sqlText) {
  const inside = cur.getStore();
  if (isPostgres) return inside ? pgExec(inside.pg, sqlText) : again(() => pgExec(pg, sqlText), true);
  if (inside) return sq.exec(inside.db, sqlText);
  return locked(async () => sq.exec(await sqliteDb(), sqlText));
}

let spNo = 0;
export async function tx(fn) {
  const inside = cur.getStore();
  if (isPostgres) {
    if (inside) return fn(inside.q);
    // One transaction at a time, as on SQLite (BEGIN IMMEDIATE and the queue above): the program's
    // number series and stock counts were written for that. The lock ends with the transaction.
    let started = false;
    const attempt = () => pg.begin(async (t) => {
      await t.unsafe("SELECT pg_advisory_xact_lock(4210)");
      started = true;
      const q = pgQ(t);
      return cur.run({ pg: t, q }, () => fn(q));
    });
    try { return await attempt(); }
    catch (e) {
      // Nothing in the transaction had run yet, so it can start again on a fresh connection.
      if (started || !dropped(e)) throw e;
      await Bun.sleep(300);
      return attempt();
    }
  }
  if (inside) {
    // A transaction inside a transaction stays in the outer one and marks a savepoint.
    const sp = `sp_${++spNo}`;
    sq.exec(inside.db, `SAVEPOINT ${sp}`);
    try {
      const r = await fn(inside.q);
      sq.exec(inside.db, `RELEASE ${sp}`);
      return r;
    } catch (e) {
      try { sq.exec(inside.db, `ROLLBACK TO ${sp}`); sq.exec(inside.db, `RELEASE ${sp}`); } catch {}
      throw e;
    }
  }
  return locked(async () => {
    const d = await sqliteDb();
    d.exec("BEGIN IMMEDIATE");
    const q = sqliteQ(d);
    try {
      const r = await cur.run({ db: d, q }, () => fn(q));
      d.exec("COMMIT");
      return r;
    } catch (e) {
      try { d.exec("ROLLBACK"); } catch {}
      throw e;
    }
  });
}
