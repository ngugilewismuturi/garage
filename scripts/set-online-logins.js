// Gives the online system (Neon's production database) its two boss sign-ins, director and manager,
// each with a new random starting password that is shown once on this screen and kept nowhere else.
// Each person signs in at the website with it and must choose their own password straight away.
// set-online-logins.bat runs this; it reads online.env. Run it again to give either one a new password.
import { SQL } from "bun";

const url = process.env.DATABASE_URL;
if (!url) { console.log("online.env has no DATABASE_URL. Run set-online-db.bat first."); process.exit(1); }
const pg = new SQL({ url, max: 1, connectionTimeout: 60 });
const one = async (q, ...v) => (await pg.unsafe(q, v))[0];

const hasUsers = await one("SELECT to_regclass('users') AS t");
if (!hasUsers?.t) {
  console.log("The online database has no tables yet. Open the website once (it makes them), then run this again.");
  process.exit(1);
}

// Easy to read aloud and type: no 0/O or 1/l/I.
const ABC = "abcdefghjkmnpqrstuvwxyz23456789";
const fresh = () => {
  const b = crypto.getRandomValues(new Uint8Array(12));
  const s = [...b].map((x) => ABC[x % ABC.length]).join("");
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
};

console.log(`Online database: ${new URL(url).host}`);
console.log("This sets a new starting password for the sign-ins  director  and  manager.");
const yes = prompt("Type yes and press Enter to go on:");
if (String(yes || "").trim().toLowerCase() !== "yes") { console.log("Nothing was changed."); process.exit(0); }

const shown = [];
for (const [username, role, name] of [["director", "director", "Director"], ["manager", "manager", "Manager"]]) {
  const pw = fresh();
  const hash = Bun.password.hashSync(pw);
  const u = await one("SELECT id FROM users WHERE username = $1", username);
  if (u) {
    await pg.unsafe("UPDATE users SET password_hash = $1, role = $2, active = 1, login = 1, must_change = 1 WHERE id = $3", [hash, role, u.id]);
    await pg.unsafe("DELETE FROM sessions WHERE user_id = $1", [u.id]);
  } else {
    await pg.unsafe("INSERT INTO users (name, username, password_hash, role, daily_rate, must_change) VALUES ($1,$2,$3,$4,0,1)", [name, username, hash, role]);
  }
  shown.push([username, pw]);
}
await pg.close();

console.log("\nDone. Sign in at the website with these. Each person must choose their own password at once.\n");
for (const [u, p] of shown) console.log(`   ${u.padEnd(10)} ${p}`);
console.log("\nThese starting passwords are not saved anywhere: write them down now, or run this again later.");
