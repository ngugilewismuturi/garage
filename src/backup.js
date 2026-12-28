// Nightly backup. On the shop computer: one copy on this computer, one to each USB drive.
// Online (Postgres): every record as one gzipped file, emailed to the garage Gmail (there is no disk
// online to keep it on). scripts/restore-backup.js loads such a file into an empty database.
import { db, schemaDb, setting, setSetting, DATA_DIR, PHOTO_DIR } from "./db.js";
import { mkdirSync, readdirSync, statSync, unlinkSync, copyFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isPostgres, pgClient } from "./dbx.js";
import { describe } from "./pgschema.js";
import { dumpPg, pack } from "./transfer.js";
import { sendMail, mailReady, mailMissing } from "./mailer.js";
import { today } from "./lib.js";

const MAX_EMAIL_BYTES = 15 * 1024 * 1024;

// Settings shows the last note, so a backup that did not go out is seen there too.
async function emailBackup() {
  const r = await makeAndEmail();
  try {
    if (r.ok) await setSetting("last_backup_at", new Date().toISOString().slice(0, 19).replace("T", " "));
    await setSetting("last_backup_note", r.note);
  } catch {}
  return r;
}

async function makeAndEmail() {
  const day = today();
  const name = `garage-backup-${day}.json.gz`;
  let note;
  try {
    const copy = await dumpPg(pgClient(), describe(schemaDb));
    const gz = pack(copy);
    const records = Object.values(copy.tables).reduce((a, t) => a + t.rows.length, 0);
    const size = gz.length < 1024 * 1024 ? `${Math.ceil(gz.length / 1024)} KB` : `${(gz.length / 1048576).toFixed(1)} MB`;
    if (gz.length > MAX_EMAIL_BYTES) return { ok: false, note: `Backup not sent: the file is ${size}, more than email can carry (15 MB).` };
    if (!mailReady()) return { ok: false, note: `Backup not sent. ${mailMissing()}` };
    const gName = (await setting("garage_name")) || "My Garage";
    const text = `The attached file holds every record of the garage system as of ${day} (${records} records). Keep this email. HOSTING.md, "Restoring a backup", shows how to load it.`;
    await sendMail({
      to: process.env.BACKUP_EMAIL || "me", fromName: gName, subject: `${gName}: backup of ${day}`, text,
      html: `<p style="font-family:Arial,sans-serif">${text}</p>`,
      attachments: [{ name, type: "application/gzip", base64: Buffer.from(gz).toString("base64") }],
    });
    note = `Emailed ${name} (${records} records, ${size}) to ${process.env.BACKUP_EMAIL || "the garage Gmail"}.`;
  } catch (e) {
    return { ok: false, note: `Backup failed: ${e.message}` };
  }
  return { ok: true, note };
}

export async function runBackup() {
  if (isPostgres) return emailBackup();
  const base = DATA_DIR;
  // A test copy (GARAGE_DATA set) keeps its own backups inside the test folder.
  // Only the shop database writes to backups/nightly in the app folder.
  const nightly = process.env.GARAGE_DATA ? join(base, "backups", "nightly") : join(base, "..", "backups", "nightly");
  mkdirSync(nightly, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  const file = join(nightly, `garage-${stamp}.db`);
  const notes = [];
  try {
    // Flush the write-ahead log into the main file, then take a consistent snapshot.
    db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    writeFileSync(file, db.serialize());
    notes.push(`Database copy: ${file}`);
  } catch (e) {
    return { ok: false, note: `Backup failed: ${e.message}` };
  }

  // Keep 30 nightly copies.
  const files = readdirSync(nightly).filter((f) => f.endsWith(".db")).sort();
  while (files.length > 30) {
    try { unlinkSync(join(nightly, files.shift())); } catch {}
  }

  // The USB drive that stays plugged in, and the one kept away from the garage.
  for (const key of ["backup_dir", "backup_usb_dir"]) {
    const dir = await setting(key);
    if (!dir) continue;
    try {
      mkdirSync(dir, { recursive: true });
      copyFileSync(file, join(dir, `garage-${stamp}.db`));
      notes.push(`Copied to ${dir}`);
    } catch (e) {
      notes.push(`Could not copy to ${dir}: ${e.message}`);
    }
  }

  // Photos folder, so a restore brings the work report pictures back.
  const photoSrc = PHOTO_DIR;
  const photoDst = await setting("backup_dir");
  if (existsSync(photoSrc) && photoDst) {
    try {
      const target = join(photoDst, "photos");
      mkdirSync(target, { recursive: true });
      for (const f of readdirSync(photoSrc)) {
        const to = join(target, f);
        if (!existsSync(to)) copyFileSync(join(photoSrc, f), to);
      }
      notes.push(`Photos copied to ${target}`);
    } catch (e) { notes.push(`Photos not copied: ${e.message}`); }
  }

  await setSetting("last_backup_at", new Date().toISOString().slice(0, 19).replace("T", " "));
  await setSetting("last_backup_note", notes.join(" | "));
  return { ok: true, note: notes.join(" | "), file };
}

if (import.meta.main) {
  const r = await runBackup();
  console.log(r.ok ? `Backup done.\n${r.note}` : r.note);
  process.exit(r.ok ? 0 : 1);
}
