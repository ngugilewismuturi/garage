// The one-time move of the shop's records to the online database (Postgres on Neon).
//   bun --env-file=online.env scripts/move-to-postgres.js <copy of the shop's garage.db> [--replace] [--yes]
// (move-to-online.bat runs this with shop-copy\garage.db.)
//  1. Works on a copy of the file you give it; that file itself is never changed.
//  2. Brings the copy up to this version of the program, as the shop server would when it starts.
//  3. Checks the copy, then copies every table into Postgres with the same ids, in one go.
//  4. Compares the two record by record and shows the money per month side by side.
// It stops if the online database already holds customers or papers (--replace allows it, to repeat
// a move before anyone works online). Sign-ins are not copied: everyone signs in again online.
import { appendFileSync, copyFileSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Database } from "bun:sqlite";
// Bun 1.2 brought the Postgres client these steps use.
if (!Bun.semver.satisfies(Bun.version, ">=1.2.0")) { console.log(`This needs a newer Bun (this computer has ${Bun.version}). Open a Command Prompt, type  bun upgrade  and press Enter, then try again.`); process.exit(1); }
const { SQL } = await import("bun");

const ROOT = resolve(import.meta.dir, "..");
// Everything shown is also kept in move-to-online.log (no passwords are ever shown).
const LOG = join(ROOT, "move-to-online.log");
writeFileSync(LOG, `${new Date().toISOString()} move to the online database\r\n`);
const show = console.log;
console.log = (...parts) => { show(...parts); appendFileSync(LOG, `${parts.join(" ")}\r\n`); };
const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const replace = args.includes("--replace"), yes = args.includes("--yes");
const stop = (msg) => { console.log(`\n${msg}`); process.exit(1); };

if (!file) stop("Usage: bun --env-file=online.env scripts/move-to-postgres.js <copy of garage.db> [--replace]");
if (!existsSync(file)) stop(`Not found: ${file}\nCopy data\\garage.db from the shop computer into the shop-copy folder first.`);
const url = process.env.DATABASE_URL;
if (!/^postgres(ql)?:\/\//.test(String(url || ""))) stop("The online database is not set: run set-online-db.bat first (it writes online.env).");
const target = `${new URL(url).host}${new URL(url).pathname}`;

// 1. A working copy, with the write-ahead file if the shop server left one.
const work = join(ROOT, ".move-work");
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
copyFileSync(file, join(work, "garage.db"));
for (const ext of ["-wal", "-shm"]) if (existsSync(`${file}${ext}`)) copyFileSync(`${file}${ext}`, join(work, `garage.db${ext}`));
console.log(`Working on a copy of ${file} (${(statSync(file).size / 1048576).toFixed(1)} MB).`);

// 2. The program's own start-up brings the copy's tables up to date. It runs in its own process, in
//    SQLite mode: from a folder with no .env, without DATABASE_URL.
const env = { ...process.env, GARAGE_DATA: work, GARAGE_NO_OPEN: "1" };
delete env.DATABASE_URL; delete env.GARAGE_PG_TEST;
const up = Bun.spawnSync([process.execPath, "-e", `await import(${JSON.stringify(pathToFileURL(join(ROOT, "src", "db.js")).href)}); console.log("up to date");`], { cwd: work, env, stdout: "pipe", stderr: "pipe" });
if (up.exitCode !== 0) stop(`The copy could not be brought up to date:\n${up.stderr.toString().trim()}`);

// 3. Checks on the copy.
const sdb = new Database(join(work, "garage.db"));
sdb.exec("PRAGMA wal_checkpoint(TRUNCATE);");
const integrity = sdb.query("PRAGMA integrity_check").get();
if (Object.values(integrity)[0] !== "ok") stop(`The copy is damaged (${Object.values(integrity)[0]}). Make a new copy from the shop computer with the server stopped.`);
const broken = sdb.query("PRAGMA foreign_key_check").all();
if (broken.length) console.log(`Note: ${broken.length} record(s) point at a record that is not there; those links are left off online and reported below.`);

// Online, a password that may have been seen (must_change = 2) or a starting password is refused, and
// only a director or manager can give someone a new one. Settings opens for the director only, and Support
// (with its starting password) cannot sign in online. So the records must hold a director who can sign in.
const DEFAULTS = ["Garage2026", "Maintainer2026"];
const people = () => sdb.query("SELECT id, name, username, role, must_change, password_hash FROM users WHERE active = 1 AND login = 1 ORDER BY name").all();
const canSignIn = (u) => Number(u.must_change) !== 2 && !DEFAULTS.some((p) => { try { return Bun.password.verifySync(p, u.password_hash); } catch { return false; } });
const who = (list) => list.map((u) => `${u.name} (${u.username})`).join(", ");
if (!people().some((u) => u.role === "director" && canSignIn(u))) {
  // The shop computer's version of the program had no director yet: the owner names one now, as Support
  // would in Settings, and the change log records it.
  const able = people().filter((u) => u.role !== "maintainer" && canSignIn(u));
  if (!able.length) stop(`Nobody in these records could sign in online, so nobody could let the others in.
Sign in on the shop computer with your own login and choose a new password when it asks, then copy garage.db again.`);
  console.log(`\nNobody is a director yet, and Settings opens for the director only. People who can sign in online: ${who(able)}.`);
  const chosen = (args.find((a) => a.startsWith("--director="))?.slice(11)) || String(prompt("Type the sign-in name of the person who should be the director (usually the owner):") || "").trim().toLowerCase();
  const u = able.find((x) => x.username === chosen);
  if (!u) stop(`"${chosen}" is not one of: ${able.map((x) => x.username).join(", ")}. Nothing was copied.`);
  sdb.query("UPDATE users SET role = 'director' WHERE id = ?").run(u.id);
  sdb.query("INSERT INTO audit (user_id, table_name, record_id, action, old_value, new_value) VALUES (NULL, 'users', ?, 'update', ?, ?)")
    .run(u.id, JSON.stringify({ role: u.role }), JSON.stringify({ role: "director", by: "the move to the online system" }));
  console.log(`${u.name} is now the director.`);
}
const bosses = people().filter((u) => ["director", "manager"].includes(u.role) && canSignIn(u));
const waiting = people().filter((u) => u.role !== "maintainer" && !canSignIn(u));
console.log(`Can sign in online straight away: ${who(bosses)}.`);
if (waiting.length) console.log(`Need a new starting password from the director or manager in Employees before they can sign in online: ${who(waiting)}.`);

// The garage's own name and contact details live only in the records (Settings), not in the program.
const details = Object.fromEntries(sdb.query("SELECT key, value FROM settings WHERE key IN ('garage_name','garage_phone','garage_email','garage_address')").all().map((r) => [r.key, String(r.value || "").trim()]));
const missing = [["garage_name", "name"], ["garage_phone", "phone number"], ["garage_email", "email"], ["garage_address", "address"]]
  .filter(([k]) => !details[k] || (k === "garage_name" && details[k] === "My Garage")).map(([, label]) => label);
console.log(missing.length
  ? `Note: Settings has no garage ${missing.join(", ")} yet. The director can type them in Settings online; papers print them from there.`
  : `Garage details in Settings: ${details.garage_name}, ${details.garage_phone}.`);

const { describe, syncPgSchema } = await import("../src/pgschema.js");
const { dumpSqlite, loadPg } = await import("../src/transfer.js");
const copy = dumpSqlite(sdb);
const records = Object.values(copy.tables).reduce((a, t) => a + t.rows.length, 0);
const customers = copy.tables.customers?.rows.length || 0, papers = copy.tables.docs?.rows.length || 0;
console.log(`The copy holds ${records} records: ${customers} customers and ${papers} papers.`);

const pg = new SQL({ url, max: 2, bigint: true, connectionTimeout: 60 });
try { await pg.unsafe("SELECT 1"); }
catch (e) { stop(`Could not reach the online database (${target}): ${e.message}`); }
const hasDocs = (await pg.unsafe("SELECT 1 FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = 'docs'")).length;
if (hasDocs) {
  const held = Number((await pg.unsafe("SELECT (SELECT COUNT(*) FROM customers) + (SELECT COUNT(*) FROM docs) AS n"))[0].n);
  if (held && !replace) stop(`The online database (${target}) already holds ${held} customers and papers. Nothing was copied.\nTo replace them with the shop's records (only before anyone works online), run this again with --replace.`);
  if (held) console.log(`The online database holds ${held} customers and papers; they will be replaced.`);
}
if (!yes) {
  const answer = prompt(`Copy these ${records} records into ${target}? Type YES:`);
  if (String(answer || "").trim() !== "YES") stop("Nothing was copied.");
}

// 4. Tables (without the links first), the records, the counters, then the links.
const d = describe(sdb);
await syncPgSchema(sdb, pg, { foreignKeys: false });
console.log("Copying...");
const r = await loadPg(pg, d, copy, (line) => console.log(`  ${line}`));
for (const n of r.notes) console.log(`Note: ${n}`);
for (const p of r.linkProblems) console.log(`Link left off: ${p}`);
// The program checks its tables again at its next start; this makes that check run in full.
await pg.unsafe("DELETE FROM settings WHERE key = 'schema_print'");
await pg.close();
sdb.close();

// 5. The comparison.
console.log(`\nComparing the copy with the online database:`);
const { openSide, compareSides, compareMoney } = await import("./compare-databases.js");
const a = await openSide(join(work, "garage.db")), b = await openSide(url);
let n = await compareSides(a, b);
console.log("\nMoney per month (shop copy, then online), the last 3 months and any that differ:");
n += await compareMoney(a, b);
await a.close(); await b.close();
console.log(n
  ? `\n${n} difference(s): the move is not right. Nobody should work online yet; send this window's text for checking.`
  : `\nDone: ${r.total} records copied, 0 differences. The online database now holds the shop's records.`);
process.exit(n ? 1 : 0);
