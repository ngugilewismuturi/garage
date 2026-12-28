// Puts the garage's own details and logo pictures into the online records (Neon's production database).
// They come from the my-garage folder on this computer, which is never put in Git:
//   my-garage/details.json   {"garage_name": "...", "garage_address": "...", "garage_phone": "...", ...}
//   my-garage/logo.webp      (or .png / .jpg) for screens and the sign-in page
//   my-garage/logo-doc.webp  (or .png / .jpg) for the dark band of printed papers; it should show the name
// set-online-garage.bat runs this; it reads online.env. Run it again after changing any of them.
import { SQL } from "bun";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const DIR = join(ROOT, "my-garage");
const url = process.env.DATABASE_URL;
if (!url) { console.log("online.env has no DATABASE_URL. Run set-online-db.bat first."); process.exit(1); }
if (!existsSync(DIR)) { console.log("There is no my-garage folder next to this file."); process.exit(1); }

const KEYS = ["garage_name", "garage_address", "garage_phone", "garage_email", "garage_kra_pin", "garage_tagline"];
let details = {};
if (existsSync(join(DIR, "details.json"))) details = JSON.parse(readFileSync(join(DIR, "details.json"), "utf8"));
const TYPES = { webp: "image/webp", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg" };
const picture = (base) => {
  for (const [ext, type] of Object.entries(TYPES)) {
    const f = join(DIR, `${base}.${ext}`);
    if (existsSync(f)) {
      const bytes = readFileSync(f);
      if (bytes.length > 1024 * 1024) { console.log(`${base}.${ext} is over 1 MB: make it smaller first.`); process.exit(1); }
      return { type, data: bytes.toString("base64"), file: `${base}.${ext}`, size: bytes.length };
    }
  }
  return null;
};

const pg = new SQL({ url, max: 1, connectionTimeout: 60 });
const has = async (t) => (await pg.unsafe("SELECT to_regclass($1) AS t", [t]))[0]?.t;
if (!(await has("settings")) || !(await has("brand_files"))) {
  console.log("The online database does not have the newest tables yet. Deploy the newest program on Render, open the website once, then run this again.");
  process.exit(1);
}
console.log(`Online database: ${new URL(url).host}`);
for (const k of KEYS) {
  if (details[k] === undefined) continue;
  await pg.unsafe("INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [k, String(details[k])]);
  console.log(`  ${k.replace("garage_", "").padEnd(8)} ${String(details[k]).split("\n")[0]}${String(details[k]).includes("\n") ? " ..." : ""}`);
}
for (const name of ["logo", "logo-doc"]) {
  const p = picture(name);
  if (!p) { console.log(`  ${name}: no picture in my-garage, the plain emblem stays.`); continue; }
  await pg.unsafe("INSERT INTO brand_files (name, type, data) VALUES ($1, $2, $3) ON CONFLICT (name) DO UPDATE SET type = EXCLUDED.type, data = EXCLUDED.data", [name, p.type, p.data]);
  console.log(`  ${name}: ${p.file} (${Math.round(p.size / 1024)} KB)`);
}
await pg.close();
console.log("\nDone. The website shows these within a few minutes (pictures are kept by browsers for up to 10 minutes).");
