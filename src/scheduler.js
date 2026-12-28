// Jobs that run by themselves while the server is on (Nairobi time):
//   weekly report   Saturday at 20:00, for Sunday to Saturday of that week
//   monthly report  the 1st at 07:00, for the month before
//   nightly backup  21:00: a copy on the shop computer, or online (Postgres) an email to the garage Gmail.
//                   Not on the Oracle server with SQLite, whose own timer makes it (deploy/setup-server.sh).
// Each run is written in scheduled_runs (job + period, unique), so nothing is ever made twice, and
// anything missed while the computer was off (or asleep, online) is made when it starts again. Periods
// from before the scheduler first ran are not made: it starts from its first start, recorded in Settings.
// The clock is watched in memory. The database is read at start-up, when a job is due, and when
// /cron is called (cron-job.org wakes the program online), so Neon can sleep while nobody works.
// For tests, GARAGE_FAKE_NOW moves the clock (src/lib.js); GARAGE_SCHEDULER=0 turns the timer off.
import { setting, setSetting } from "./db.js";
import * as Q from "./dbx.js";
import * as L from "./lib.js";
import { runBackup } from "./backup.js";
import { makeReport, emailReport, weekPeriod, monthPeriod, prevMonth } from "./reports.js";

const dayOfWeek = (d) => new Date(`${d}T00:00:00Z`).getUTCDay(); // 0 = Sunday, 6 = Saturday
const saturdayOnOrBefore = (d) => L.addDays(d, -((dayOfWeek(d) + 1) % 7));

// The jobs due at `now` ("YYYY-MM-DD HH:MM", Nairobi) that have not run yet, oldest first.
export async function dueJobs(now, started, online = process.env.HTTPS === "1") {
  const today = now.slice(0, 10);
  const jobs = [];
  let sat = saturdayOnOrBefore(today);
  for (let i = 0; i < 8; i++, sat = L.addDays(sat, -7)) {
    const due = `${sat} 20:00`;
    if (due <= now && due > started) jobs.push({ job: "weekly", due, period: weekPeriod(L.addDays(sat, -6)) });
  }
  let ym = today.slice(0, 7);
  for (let i = 0; i < 3; i++, ym = prevMonth(ym)) {
    const due = `${ym}-01 07:00`;
    if (due <= now && due > started) jobs.push({ job: "monthly", due, period: monthPeriod(prevMonth(ym)) });
  }
  if (!online || Q.isPostgres) {
    const day = now.slice(11) >= "21:00" ? today : L.addDays(today, -1);
    const due = `${day} 21:00`;
    if (due <= now && due > started) jobs.push({ job: "backup", due, period: { key: day } });
  }
  const done = new Set((await Q.all("SELECT job, period_key FROM scheduled_runs")).map((r) => `${r.job}|${r.period_key}`));
  return jobs
    .filter((j) => !done.has(`${j.job}|${j.period.key}`))
    .sort((a, b) => a.due.localeCompare(b.due));
}

async function runJob(j, log) {
  // Claim the run first: the unique (job, period) row means a second copy can never start.
  try { await Q.run("INSERT INTO scheduled_runs (job, period_key) VALUES (?,?)", j.job, j.period.key); } catch { return; }
  let ok = 1, note = "";
  try {
    if (j.job === "backup") {
      const r = await runBackup();
      ok = r.ok ? 1 : 0;
      note = r.note;
    } else {
      const id = await makeReport(j.period, { how: "scheduled" });
      note = `report ${id}, email ${await emailReport(id)}`;
    }
  } catch (e) {
    ok = 0;
    note = String(e?.message || e);
    log?.(`scheduled ${j.job} ${j.period.key} failed: ${e?.stack || e}`);
  }
  await Q.run("UPDATE scheduled_runs SET finished_at=datetime('now'), ok=?, note=? WHERE job=? AND period_key=?", ok, String(note).slice(0, 500), j.job, j.period.key);
}

// The next moment a job falls due after `now` ("YYYY-MM-DD HH:MM", Nairobi), worked out without the database.
export function nextDue(now) {
  const today = now.slice(0, 10);
  let sat = L.addDays(today, (6 - dayOfWeek(today) + 7) % 7);
  if (`${sat} 20:00` <= now) sat = L.addDays(sat, 7);
  let first = `${today.slice(0, 7)}-01 07:00`;
  if (first <= now) {
    let [y, m] = today.slice(0, 7).split("-").map(Number);
    m += 1; if (m > 12) { m = 1; y += 1; }
    first = `${y}-${String(m).padStart(2, "0")}-01 07:00`;
  }
  const night = `${today} 21:00` > now ? `${today} 21:00` : `${L.addDays(today, 1)} 21:00`;
  return [`${sat} 20:00`, first, night].sort()[0];
}

let busy = false;
let next = null; // the next due moment; null until the first look at the database
// Makes whatever is due and not made yet. Returns false if another run was still busy or it failed.
export async function tick(log) {
  if (busy) return false;
  busy = true;
  try {
    const { date, time } = L.nowParts();
    const now = `${date} ${time}`;
    let started = await setting("scheduler_started");
    if (!started) { started = now; await setSetting("scheduler_started", now); }
    for (const j of await dueJobs(now, started)) await runJob(j, log);
    next = nextDue(now);
    return true;
  } catch (e) {
    log?.(`scheduler: ${e?.stack || e}`);
    return false;
  } finally {
    busy = false;
  }
}

// Every minute: only the clock, unless a job is due (or the last look failed).
function check(log) {
  const { date, time } = L.nowParts();
  if (next && `${date} ${time}` < next) return;
  tick(log);
}

export function startScheduler(log) {
  if (process.env.GARAGE_SCHEDULER === "0") return;
  setTimeout(() => tick(log), 3000);
  const t = setInterval(() => check(log), 60 * 1000);
  if (t.unref) t.unref();
}
