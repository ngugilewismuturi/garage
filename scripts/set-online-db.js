// Saves the online database's address (Neon's connection string) on this computer, in online.env, after
// checking that it works. set-online-db.bat runs this. online.env stays on this computer: it is never put
// in Git, and only the online .bat files read it, so the shop server here keeps using its own records.
// Render gets the same address on its Environment page (HOSTING.md shows where).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
// Bun 1.2 brought the Postgres client these steps use.
if (!Bun.semver.satisfies(Bun.version, ">=1.2.0")) { console.log(`This needs a newer Bun (this computer has ${Bun.version}). Open a Command Prompt, type  bun upgrade  and press Enter, then try again.`); process.exit(1); }
const { SQL } = await import("bun");

const ROOT = resolve(import.meta.dir, "..");
const FILE = join(ROOT, "online.env");
const shown = (url) => { const u = new URL(url); return `${u.pathname.slice(1) || "(no name)"} on ${u.host}`; };

function ask(question, optional) {
  for (let tries = 0; ; tries++) {
    const raw = prompt(question);
    // The window was closed or the input ended: stop, with nothing saved.
    if (raw === null || tries >= 5) { console.log("\nNothing was saved."); process.exit(1); }
    const text = String(raw).trim().replace(/^["']|["']$/g, "");
    if (!text && optional) return "";
    if (/^postgres(ql)?:\/\/[^\s'"]+@[^\s'"]+\/[^\s'"]+$/.test(text)) {
      const u = new URL(text);
      // Neon only takes connections over TLS.
      if (!u.searchParams.get("sslmode")) u.searchParams.set("sslmode", "require");
      return u.toString();
    }
    console.log("That is not a connection string. It starts with postgresql:// and has no spaces. Copy it again from Neon's Connect button.\n");
  }
}

async function check(url, label) {
  const pg = new SQL({ url, max: 1, connectionTimeout: 60 });
  try {
    const r = (await pg.unsafe("SELECT current_database() AS db, current_setting('server_version') AS v"))[0];
    console.log(`  ${label}: connected to database ${r.db} (Postgres ${r.v}).`);
    const host = new URL(url).host;
    if (!host.includes("eu-central-1")) console.log("  Note: this database is not in Frankfurt (eu-central-1). It works, but each page will be slower.");
    if (host.includes("-pooler")) console.log("  Note: this is the pooled address (-pooler). It works; the direct one (Connection pooling off) is the one HOSTING.md uses.");
    return true;
  } catch (e) {
    console.log(`  ${label}: could not connect: ${e.message}`);
    return false;
  } finally {
    await pg.close();
  }
}

console.log("The online database's connection string is on neon.tech: your project, then Connect.");
console.log("Copy it with the copy button and paste it here (right-click pastes in this window).\n");
let main;
do main = ask("Connection string for the production branch (Neon's main one):"); while (!(await check(main, "production")));
let test = ask("\nConnection string for the test branch (or just press Enter to skip):", true);
while (test && !(await check(test, "test"))) test = ask("Connection string for the test branch (or Enter to skip):", true);
if (test && test === main) { console.log("  That is the same database as main, so it is not saved as the test branch."); test = ""; }

// A $ would otherwise be read as the start of a variable name.
const line = (k, v) => `${k}='${v.replace(/\$/g, "\\$")}'`;
const old = existsSync(FILE) ? readFileSync(FILE, "utf8").split(/\r?\n/) : [];
const kept = (k) => old.find((l) => l.startsWith(`${k}=`));
// Two long random keys for Render: one for cron-job.org's address, one shared with the Google email script.
const newKey = () => Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");
writeFileSync(FILE, [
  "# The online system's secrets. Kept on this computer only: never put them in Git or send them to anyone.",
  "# DATABASE_URL goes on Render's Environment page; CRON_KEY and MAIL_RELAY_KEY too (HOSTING.md, steps 5 and 6).",
  line("DATABASE_URL", main),
  ...(test ? [line("DATABASE_URL_TEST", test)] : []),
  // Letters, digits, - and _ only, so they need no quotes: copy everything after the = sign.
  kept("CRON_KEY") || `CRON_KEY=${newKey()}`,
  kept("MAIL_RELAY_KEY") || `MAIL_RELAY_KEY=${newKey()}`,
  "",
].join("\r\n"));
const saved = `Saved in online.env: production = ${shown(main)}${test ? `, test = ${shown(test)}` : ""}, with the two keys for Render.`;
console.log(`\n${saved}`);
// A note without any password, so the setup can be checked from this folder.
writeFileSync(join(ROOT, "set-online-db.log"), `${new Date().toISOString()} ${saved}\r\n`);
console.log("To copy them later, open online.env with Notepad (right-click it, Open with, Notepad).");
