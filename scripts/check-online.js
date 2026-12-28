// Checks this version of the program against the online test database (Neon's test branch) before it is
// used for real: the program's quick test (smoke.js) runs with every record kept in Neon.
// check-online.bat runs this; it reads online.env. The test branch is emptied first, since it only ever
// holds test records. It takes a few minutes, because every page here talks to Frankfurt.
import { SQL } from "bun";
import { appendFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
// Everything shown is also kept in online-check.log (no passwords are ever shown).
const LOG = join(ROOT, "online-check.log");
writeFileSync(LOG, `${new Date().toISOString()} check against the test branch\r\n`);
const say = (text) => { console.log(text); appendFileSync(LOG, `${text}\r\n`); };
const test = process.env.DATABASE_URL_TEST;
if (!test) { say("There is no test branch in online.env. Run set-online-db.bat and paste the test branch's connection string too."); process.exit(1); }
if (test === process.env.DATABASE_URL) { say("The test branch is the same database as main. Nothing was checked."); process.exit(1); }

const pg = new SQL({ url: test, max: 1, connectionTimeout: 60 });
const tables = (await pg.unsafe("SELECT tablename FROM pg_tables WHERE schemaname = current_schema()")).map((r) => r.tablename);
if (tables.includes("docs")) {
  const n = Number((await pg.unsafe("SELECT COUNT(*) AS n FROM docs"))[0].n);
  say(`Emptying the test branch (${tables.length} tables, ${n} papers of test data).`);
}
for (const t of tables) await pg.unsafe(`DROP TABLE IF EXISTS "${t.replace(/"/g, '""')}" CASCADE`);
await pg.close();

say("Running the quick test against the test branch. This takes a few minutes...");
const run = Bun.spawn([process.execPath, "scripts/smoke.js"], {
  cwd: ROOT, env: { ...process.env, DATABASE_URL: test, SMOKE_WAIT: "180", GARAGE_SCHEDULER: "0" }, stdout: "pipe", stderr: "pipe",
});
const keep = async (stream) => { for await (const chunk of stream) { const t = new TextDecoder().decode(chunk); process.stdout.write(t); appendFileSync(LOG, t); } };
await Promise.all([keep(run.stdout), keep(run.stderr)]);
const code = await run.exited;
say(code === 0 ? "\nThe program works with the online database." : "\nSomething did not work: send this window's text for checking. Nothing online is used yet.");
process.exit(code);
