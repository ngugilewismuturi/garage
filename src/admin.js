// Payroll, reports, month close, settings, users and the corrections list.
import { setting, setSetting, allSettings, DEFAULT_PASSWORDS } from "./db.js";
import * as Q from "./dbx.js";
import * as L from "./lib.js";
import { layout, esc, field, area, sel, table, ACCESS, roleLabel } from "./views.js";
import { isBoss } from "./access.js";
import { S, N, go, usersList, customers, range } from "./util.js";
import { pageNum, paginate, pageLinks, csvResponse, savedFilterBar } from "./filters.js";
import { runBackup } from "./backup.js";
import { weekOf } from "./listkit.js";
import { sendMail, mailReady, mailFrom, mailMissing, viaRelay, parseAddresses } from "./mailer.js";
import { payslipDoc } from "./docs.js";

const html = (s) => new Response(s, { headers: { "content-type": "text/html; charset=utf-8" } });
// The job a person does (free text), shown beside their name. Access is separate.
const jobOf = (u) => u?.job_title || roleLabel(u?.role || "");

/* ---------------- payroll ---------------- */
function daysInMonth(ym) {
  const [y, m] = ym.split("-").map(Number);
  return new Date(y, m, 0).getDate();
}

// Payroll and attendance can be narrowed to one person or one job title. The Person list holds the people
// who belong on that page now, plus anyone with old records there (so a past payslip can still be found).
const PEOPLE_ON = {
  payroll: "(active=1 AND paid=1) OR id IN (SELECT user_id FROM wages) OR id IN (SELECT user_id FROM day_pay)",
  attendance: "active=1 OR id IN (SELECT user_id FROM attendance)",
};
async function peopleFilter(sp, page = "payroll") {
  const person = /^\d+$/.test(sp.get("person") || "") ? sp.get("person") : "";
  const title = String(sp.get("title") || "").trim();
  const people = await Q.all(`SELECT id, name, job_title, role FROM users WHERE role <> 'maintainer' AND (${PEOPLE_ON[page]}) ORDER BY name`);
  const titles = [...new Set(people.map(jobOf).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const keep = (r) => (!person || String(r.user_id ?? r.id) === person) && (!title || jobOf(r) === title);
  const controls = `<div class="f"><label>Person</label><select name="person"><option value="">Everyone</option>${people.map((u) => `<option value="${u.id}"${String(u.id) === person ? " selected" : ""}>${esc(u.name)}</option>`).join("")}</select></div>
    <div class="f"><label>Job title</label><select name="title"><option value="">All job titles</option>${titles.map((t) => `<option value="${esc(t)}"${t === title ? " selected" : ""}>${esc(t)}</option>`).join("")}</select></div>`;
  return { person, title, keep, controls };
}
const printScript = `<script>window.addEventListener('load', function () { window.print(); });</script>`;

async function payslipRows(month, pf) {
  return (await Q.all("SELECT w.*, u.name, u.role, u.job_title FROM wages w JOIN users u ON u.id=w.user_id WHERE substr(w.period_end,1,7)=? ORDER BY w.period_end DESC, w.id DESC", month)).filter(pf.keep);
}

async function payrollPage(req, ctx) {
  const sp = ctx.url.searchParams;
  const month = /^\d{4}-\d{2}$/.test(sp.get("month") || "") ? sp.get("month") : L.today().slice(0, 7);
  const n = daysInMonth(month);
  const pf = await peopleFilter(sp);
  const printing = sp.get("print") === "1";
  const kept = new URLSearchParams({ month, ...(pf.person ? { person: pf.person } : {}), ...(pf.title ? { title: pf.title } : {}) }).toString();
  // Students and interns sign in and mark attendance, but they are not paid.
  const staff = (await usersList()).filter((u) => u.paid && u.role !== "maintainer");
  const wages = await payslipRows(month, pf);
  const totalPaid = wages.reduce((a, w) => a + w.total, 0);
  const rates = Object.fromEntries(staff.map((u) => [u.id, { salary: Number(u.monthly_salary) || 0, rate: Number(u.daily_rate) || 0, pct: Number(u.commission_pct) || 0 }]));
  const dayRows = (await Q.all("SELECT d.*, u.name, u.role, u.job_title FROM day_pay d JOIN users u ON u.id=d.user_id WHERE substr(d.day,1,7)=? ORDER BY d.day, u.name", month)).filter(pf.keep);
  const dayTotal = dayRows.reduce((a, d) => a + d.amount, 0);
  const dayDefault = L.today().slice(0, 7) === month ? L.today() : `${month}-01`;
  const rows = wages.map((w) => [
    { html: `<a href="/payroll/payslip/${w.id}">PS-${String(w.id).padStart(4, "0")}</a>` }, w.name, jobOf(w),
    `${L.shortDate(w.period_start)} – ${L.shortDate(w.period_end)}`, L.fmt(w.salary), String(w.days), L.fmt(w.wages), L.fmt(w.commission), L.fmt(w.labour), L.fmt(w.total),
    { html: `<a class="btn ghost sm no-print" href="/payroll/payslip/${w.id}/edit">Edit</a>` }]);
  const payslipTable = rows.length ? table(["Payslip", "Staff", "Role", "Period", "Salary", "Standby days", "Standby", "Commission", "Labour", "Total", ""], rows) : `<p class="muted">No payslip for these choices.</p>`;
  const dayTable = dayRows.length ? table(["Day", "Person", "Amount (KES)", "Note", ""], dayRows.map((d) => [L.shortDate(d.day), d.name, L.fmt(d.amount), d.note || "—",
      { html: `<form class="no-print" method="post" action="/payroll/day/${d.id}/delete" onsubmit="return confirm('Delete this day for ${esc(d.name).replace(/'/g, "")}?')"><button class="btn ghost sm">Delete</button></form>` }])) : `<p class="muted">No day recorded for these choices.</p>`;
  if (printing) {
    return html(await layout(ctx.user, "Payroll", `<div class="card"><h2>Payroll, ${esc(month)}</h2>
      <p class="muted">${pf.person || pf.title ? "Filtered · " : ""}${wages.length} payslip(s) · KES ${L.fmt(totalPaid)} · ${dayRows.length} day(s) recorded · KES ${L.fmt(dayTotal)} · printed ${esc(L.longDate(L.today()))}</p>
      <h3>Payslips</h3>${payslipTable}<h3>Standby days</h3>${dayTable}</div>${printScript}`, { path: "/payroll" }));
  }
  const main = `<div class="kpis">
    ${kpiBox("Paid out this month", `KES ${L.fmt0(totalPaid)}`, `${wages.length} payslip(s)`, "₭", "g")}
    ${kpiBox("People on payroll", staff.length, "active staff records", "◫", "")}
    ${kpiBox("Attendance this month", (await Q.get("SELECT COUNT(*) c FROM attendance WHERE substr(day,1,7)=? AND present=1", month)).c, "days marked present", "▦", "y")}
    ${kpiBox("Month", esc(month), "pick another month below", "◷", "r")}
  </div>
  <div class="panel"><div class="ph"><h2>Pay someone</h2><div class="spacer"></div><a class="btn ghost sm" href="/employees">Add or remove employees</a></div>
    <form method="post" action="/payroll/run">
      <input type="hidden" name="month" value="${month}">
      <div class="row">
        <div class="f" style="flex:1.4"><label>Person paid</label><select name="user_id" id="pay_user" required>${staff.map((u) => `<option value="${u.id}">${esc(u.name)} · ${esc(jobOf(u))}</option>`).join("")}</select></div>
        ${field("from", "From", `${month}-01`, 'type="date" required')}${field("to", "To", `${month}-${String(n).padStart(2, "0")}`, 'type="date" required')}
      </div>
      <div class="row">${field("salary", "Monthly salary, KES (blank = worked out)", "", 'type="number" step="0.01" min="0"')}
        ${field("days", "Standby days (blank = from attendance)", "", 'type="number" step="0.5" min="0"')}
        ${field("daily_rate", "Standby pay per day, KES", "", 'type="number" step="0.01"')}
        ${field("commission", "Commission, KES (blank = from the garage's profit)", "", 'type="number" step="0.01"')}
        ${field("labour_typed", "Labour, KES", "", 'type="number" step="0.01" min="0"')}
        <div class="f"><label>Total, KES</label><div style="padding:9px 0;font-weight:800;font-size:20px" id="pay_total">0.00</div></div></div>
      ${field("note", "Note on the payslip (optional)", "")}
      <div class="actions"><button class="btn gold">Save payslip</button></div>
    </form>
    <p class="muted" style="margin-top:10px">Leave a box blank to use the amount worked out from the person's pay and the records. Commission is a share of the garage's profit for a full calendar month, before commission. Labour is what this person earned on jobs in the period. Write the same labour as a line on each job card too: the job card counts it as a cost, and the payslip only pays it out, so it is counted once. Labour named to a person on older job cards is added by itself, so leave it out of the box. Each saved payslip can be changed or printed on its own.</p>
  </div>
  <div class="panel"><div class="ph"><h2>Standby days, ${esc(month)}</h2><div class="spacer"></div><small>One row for each day a person came in but had no work.</small></div>
    <form method="post" action="/payroll/day">
      <input type="hidden" name="month" value="${month}">
      <div class="row">
        <div class="f" style="flex:1.3"><label>Person</label><select name="user_id" required>${staff.map((u) => `<option value="${u.id}">${esc(u.name)} · ${esc(jobOf(u))}</option>`).join("")}</select></div>
        ${field("day", "Day", dayDefault, 'type="date" required')}
        ${field("amount", "Standby pay for the day, KES", "", 'type="number" step="0.01" min="0" placeholder="blank = standby rate"')}
        ${field("note", "Note (optional)", "")}
      </div>
      <div class="actions"><button class="btn gold">Record the day</button></div>
    </form>
    <p class="muted" style="margin-top:10px">Attendance marks a day "Came in, no work (standby)" and puts it on this list at the person's standby rate. Change or delete a day here. A blank amount uses the person's standby rate. Standby days recorded: <b>${dayRows.length}</b> · KES <b>${L.fmt0(dayTotal)}</b></p>
    ${dayTable}
  </div>
  <div class="panel"><div class="ph"><h2>Payslips for ${esc(month)}</h2></div>
    <form method="get" action="/payroll" class="no-print" style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;margin-bottom:10px">
      <div class="f"><label>Month</label><input type="month" name="month" value="${month}" style="max-width:170px"></div>
      ${pf.controls}
      <button class="btn ghost">Show</button><a class="btn ghost" href="/payroll">Clear</a>
      <a class="btn ghost" href="/payroll?${esc(kept)}&amp;print=1" target="_blank" rel="noopener">Print</a>
      <a class="btn ghost" href="/payroll.csv?${esc(kept)}">Export CSV</a>
    </form>
    <p class="muted"><b>${wages.length} payslip(s) · KES ${L.fmt(totalPaid)}</b>${pf.person || pf.title ? " (filtered: the standby days list above and the figures at the top follow the same choices)" : ""}</p>
    ${savedFilterBar("/payroll", await Q.all("SELECT * FROM saved_filters WHERE user_id=? AND page=? ORDER BY id", ctx.user.id, "/payroll"), kept)}
    ${payslipTable}
  </div>
  <script>
  const RATES = ${JSON.stringify(rates)};
  const userSel = document.getElementById('pay_user');
  const salBox = document.getElementById('f_salary');
  const daysBox = document.getElementById('f_days');
  const rateBox = document.getElementById('f_daily_rate');
  const commBox = document.getElementById('f_commission');
  const labBox = document.getElementById('f_labour_typed');
  const totalBox = document.getElementById('pay_total');
  if (userSel && daysBox && rateBox && commBox && totalBox) {
    function payFill(){ const r = RATES[userSel.value] || { salary: 0, rate: 0, pct: 0 }; if (salBox) salBox.placeholder = r.salary ? ('blank = ' + r.salary) : ''; if (rateBox.value === '' || rateBox.dataset.auto === '1') { rateBox.value = r.rate; rateBox.dataset.auto = '1'; } payCalc(); }
    function payCalc(){ const r = RATES[userSel.value] || { salary: 0, rate: 0, pct: 0 }; const s = salBox && salBox.value !== '' ? Number(salBox.value) || 0 : r.salary; const d = Number(daysBox.value) || 0; const rt = Number(rateBox.value) || 0; const c = Number(commBox.value) || 0; totalBox.textContent = (s + d * rt + c + (Number(labBox && labBox.value) || 0)).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
    userSel.addEventListener('change', payFill);
    [salBox, daysBox, rateBox, commBox, labBox].forEach((el) => el && el.addEventListener('input', payCalc));
    payFill();
  }
  </script>`;
  return html(await layout(ctx.user, "Payroll", main, { path: ctx.url.pathname }));
}

async function payrollCsv(req, ctx) {
  const sp = ctx.url.searchParams;
  const month = /^\d{4}-\d{2}$/.test(sp.get("month") || "") ? sp.get("month") : L.today().slice(0, 7);
  const rows = await payslipRows(month, await peopleFilter(sp));
  return csvResponse(`payroll-${month}.csv`, ["Payslip", "Staff", "Job title", "Period start", "Period end", "Salary", "Standby days", "Standby rate", "Standby pay", "Commission", "Labour", "Labour already paid", "Total", "Paid on", "Note"],
    rows.map((w) => [`PS-${String(w.id).padStart(4, "0")}`, w.name, jobOf(w), w.period_start, w.period_end, L.r2(w.salary), w.days, L.r2(w.daily_rate), L.r2(w.wages), L.r2(w.commission), L.r2(w.labour), L.r2(w.labour_paid), L.r2(w.total), w.paid_on || "", w.note || ""]));
}

const kpiBox = (label, value, note, icon, tone = "") =>
  `<div class="kpi"><div class="txt"><div class="k">${esc(label)}</div><div class="v">${value}</div><div class="s">${esc(note)}</div></div><div class="ico ${tone}">${icon}</div></div>`;

async function runPayroll(ctx) {
  return (async () => {
    if (!isBoss(ctx.user)) return go("/", "", "Only the director or manager can pay someone.");
    const f = await ctx.req.formData();
    const user = await Q.get("SELECT * FROM users WHERE id=? AND active=1 AND paid=1", Number(f.get("user_id")));
    const from = S(f, "from"), to = S(f, "to");
    const ym = S(f, "month") || from.slice(0, 7);
    if (!user) return go("/payroll", "", "Choose the person being paid. A person marked not paid is not on the payroll.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from) return go(`/payroll?month=${ym}`, "", "Choose the first and last day of the period.");
    if (await L.monthClosed(from) || await L.monthClosed(to)) return go(`/payroll?month=${ym}`, "", "That month is closed.");
    // Standby: the day_pay rows in the period, at the person's standby rate.
    const recs = await Q.all("SELECT * FROM day_pay WHERE user_id=? AND day BETWEEN ? AND ? ORDER BY day, id", user.id, from, to);
    const recorded = L.r2(recs.reduce((a, d) => a + d.amount, 0));
    const givenDays = S(f, "days") !== "", givenRate = S(f, "daily_rate") !== "";
    const days = givenDays ? N(f, "days") : recs.length;
    let rate, standby;
    if (givenRate) { rate = N(f, "daily_rate"); standby = L.r2(days * rate); }
    else if (givenDays) { rate = Number(user.daily_rate) || 0; standby = L.r2(days * rate); }
    else { standby = recorded; rate = days ? L.r2(recorded / days) : (Number(user.daily_rate) || 0); }
    // Salary: the monthly salary for a full calendar month, otherwise in proportion to the month.
    const salary = S(f, "salary") === "" ? L.salaryFor(user, from, to) : N(f, "salary");
    // Commission: a share of the whole garage's profit for a full calendar month, before commission.
    const monthP = L.isWholeMonth(from, to);
    const profitBase = monthP ? await L.garageProfit(from.slice(0, 7)) : 0;
    const commission = S(f, "commission") === "" ? (monthP ? L.commissionOn(user.commission_pct, profitBase) : 0) : N(f, "commission");
    const exists = await Q.get("SELECT id, labour_typed FROM wages WHERE user_id=? AND period_start=? AND period_end=?", user.id, from, to);
    const wageId = exists ? exists.id : 0;
    // Labour to pay: this person's lines with With the month's pay that no payslip has taken yet.
    const lines = await L.labourToPay(user.id, to, wageId || null);
    // Labour typed on the payslip is added to those lines. A blank box keeps what this payslip already had.
    const typed = S(f, "labour_typed") === "" ? Number(exists?.labour_typed) || 0 : N(f, "labour_typed");
    const labour = L.r2(typed + lines.reduce((a, c) => a + L.jcLineCost(c), 0));
    const already = await L.labourAlreadyPaid(user.id, from, to, wageId || null);
    const labourPaid = L.r2(already.reduce((a, c) => a + L.jcLineCost(c), 0));
    const total = L.r2(salary + standby + commission + labour);
    let id;
    if (exists) {
      id = exists.id;
      await Q.run("UPDATE wages SET days=?, daily_rate=?, wages=?, commission=?, salary=?, labour=?, labour_typed=?, labour_paid=?, profit_base=?, total=?, note=?, v2=1 WHERE id=?", days, rate, standby, commission, salary, labour, typed, labourPaid, profitBase, total, S(f, "note"), id);
    } else {
      id = Number((await Q.run("INSERT INTO wages (user_id, period_start, period_end, days, daily_rate, wages, commission, salary, labour, labour_typed, labour_paid, profit_base, total, note, v2) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)", user.id, from, to, days, rate, standby, commission, salary, labour, typed, labourPaid, profitBase, total, S(f, "note"))).id);
    }
    for (const c of lines) if (!c.wage_id) await Q.run("UPDATE jobcard_costs SET wage_id=? WHERE id=?", id, c.id);
    await L.log(ctx.user, "wages", id, exists ? "edit" : "create", null, { user: user.name, from, to, total });
    return go(`/payroll?month=${ym}`, `Payslip saved for ${user.name}.`);
  })();
}

/* Standby days: one row for each day a person on the payroll came in but had no work. */
async function recordDayPay(ctx) {
  return (async () => {
    if (!isBoss(ctx.user)) return go("/payroll", "", "Only the director or manager can record pay.");
    const f = await ctx.req.formData();
    const ym = S(f, "month") || L.today().slice(0, 7);
    const user = await Q.get("SELECT * FROM users WHERE id=? AND active=1 AND paid=1", Number(f.get("user_id")));
    const day = S(f, "day");
    if (!user) return go(`/payroll?month=${ym}`, "", "Choose a person on the payroll.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return go(`/payroll?month=${ym}`, "", "Choose the day.");
    if (await L.monthClosed(day)) return go(`/payroll?month=${ym}`, "", "That month is closed. Ask the director to open it.");
    const amount = S(f, "amount") === "" ? user.daily_rate : N(f, "amount");
    await Q.run("INSERT INTO day_pay (user_id, day, amount, note) VALUES (?,?,?,?) ON CONFLICT(user_id, day) DO UPDATE SET amount=excluded.amount, note=excluded.note", user.id, day, amount, S(f, "note"));
    await L.log(ctx.user, "day_pay", user.id, "record", null, { name: user.name, day, amount });
    return go(`/payroll?month=${day.slice(0, 7)}`, `${user.name}: ${L.fmt(amount)} recorded for ${L.longDate(day)}.`);
  })();
}

async function deleteDayPay(ctx) {
  return (async () => {
    if (!isBoss(ctx.user)) return go("/payroll", "", "Only the director or manager can change pay.");
    const d = await Q.get("SELECT d.*, u.name FROM day_pay d JOIN users u ON u.id=d.user_id WHERE d.id=?", Number(ctx.params[0]));
    if (!d) return go("/payroll", "", "That day was not found.");
    if (await L.monthClosed(d.day)) return go(`/payroll?month=${d.day.slice(0, 7)}`, "", "That month is closed. Ask the director to open it.");
    await Q.run("DELETE FROM day_pay WHERE id=?", d.id);
    await L.log(ctx.user, "day_pay", d.user_id, "delete", { name: d.name, day: d.day, amount: d.amount }, null);
    return go(`/payroll?month=${d.day.slice(0, 7)}`, `Day deleted for ${d.name}.`);
  })();
}

async function payslipEdit(req, ctx) {
  const w = await Q.get("SELECT w.*, u.name, u.role, u.job_title, u.monthly_salary, u.daily_rate AS user_rate, u.commission_pct FROM wages w JOIN users u ON u.id=w.user_id WHERE w.id=?", Number(ctx.params[0]));
  if (!w) return go("/payroll", "", "Payslip not found.");
  const isNew = Number(w.v2) === 1;
  const lines = await L.labourToPay(w.user_id, w.period_end, w.id);
  const already = await L.labourAlreadyPaid(w.user_id, w.period_start, w.period_end, w.id);
  const labour = L.r2(lines.reduce((a, c) => a + L.jcLineCost(c), 0));
  const paidTotal = L.r2(already.reduce((a, c) => a + L.jcLineCost(c), 0));
  const monthP = L.isWholeMonth(w.period_start, w.period_end);
  const monthName = new Date(`${w.period_end.slice(0, 7)}-01T00:00:00`).toLocaleDateString("en-GB", { month: "long" });
  const baseNote = monthP && Number(w.profit_base) && Number(w.commission_pct)
    ? `${w.commission_pct}% of KES ${L.fmt0(w.profit_base)}, the garage's profit for ${monthName} before commission.` : "";
  const total = L.r2((Number(w.salary) || 0) + (Number(w.wages) || 0) + (Number(w.commission) || 0) + (isNew ? labour + (Number(w.labour_typed) || 0) : 0));
  const lineRows = (ls) => ls.length ? table(["Job card", "Day", "Item", "Qty", "Unit cost", "Amount"], ls.map((c) => [c.jc_number, L.shortDate(c.doc_date), c.description, String(c.qty), L.fmt(c.unit_cost), L.fmt(L.jcLineCost(c))])) : `<p class="muted">None.</p>`;
  const main = `<div class="panel"><div class="ph"><h2>PS-${String(w.id).padStart(4, "0")} · ${esc(w.name)}</h2><div class="spacer"></div><a href="/payroll/payslip/${w.id}">Print</a></div>
    ${isNew ? "" : `<div class="warn">This payslip was saved before technician pay. Its figures stay as saved until you change them.</div>`}
    <form method="post" action="/payroll/payslip/${w.id}/edit">
      <div class="row">${field("from", "From", w.period_start, 'type="date" required')}${field("to", "To", w.period_end, 'type="date" required')}
        ${field("salary", "Salary", w.salary, 'type="number" step="0.01"')}${field("days", "Standby days", w.days, 'type="number" step="0.5" min="0"')}
        ${field("daily_rate", "Standby pay per day", w.daily_rate, 'type="number" step="0.01"')}</div>
      <div class="row">${field("commission", "Commission", w.commission, 'type="number" step="0.01"')}${field("labour_typed", "Labour", w.labour_typed, 'type="number" step="0.01" min="0"')}${field("paid_on", "Paid on", w.paid_on, 'type="date"')}</div>
      ${baseNote ? `<p class="muted">Commission: ${esc(baseNote)}</p>` : ""}
      ${field("note", "Note on the payslip", w.note || "")}
      <div class="actions"><button class="btn gold">Save payslip</button><a class="btn ghost" href="/payroll?month=${w.period_end.slice(0, 7)}">Cancel</a>
        <a class="btn ghost" href="/payroll/payslip/${w.id}">Print</a></div>
    </form>
    <form method="post" action="/payroll/payslip/${w.id}/delete" onsubmit="return confirm('Delete this payslip? Its labour goes back to the job cards.')"><button class="btn ghost sm">Delete this payslip</button></form>
    <p class="muted">Total to pay = salary + standby + commission + labour: <b>KES ${L.fmt(total)}</b>. Labour from older job cards on this payslip: KES ${L.fmt(labour)}. Saving changes the period, salary, standby and commission; the labour lines follow the period.</p>
  </div>
  <div class="panel"><div class="ph"><h2>Labour to pay, with the month's pay</h2><div class="spacer"></div><small>Job cards dated on or before ${esc(L.shortDate(w.period_end))}, not on a payslip yet</small></div>
    ${lineRows(lines)}
    <p class="muted">Total labour to pay: <b>KES ${L.fmt(labour)}</b>. These lines are put on this payslip when it is saved.</p>
  </div>
  <div class="panel"><div class="ph"><h2>Labour already paid in the period</h2><div class="spacer"></div><small>For information only, not in the total</small></div>
    ${lineRows(already)}
    <p class="muted">Labour already paid: <b>KES ${L.fmt(paidTotal)}</b>.</p>
  </div>`;
  return html(await layout(ctx.user, "Edit payslip", main, { path: "/payroll" }));
}

async function savePayslip(ctx) {
  return (async () => {
    if (!isBoss(ctx.user)) return go("/payroll", "", "Only the director or manager can change a payslip.");
    const id = Number(ctx.params[0]);
    const w = await Q.get("SELECT * FROM wages WHERE id=?", id);
    if (!w) return go("/payroll", "", "Payslip not found.");
    const f = await ctx.req.formData();
    const from = S(f, "from"), to = S(f, "to");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from) return go(`/payroll/payslip/${id}/edit`, "", "Choose the first and last day of the period.");
    if (await L.monthClosed(w.period_end) || await L.monthClosed(from) || await L.monthClosed(to)) return go(`/payroll/payslip/${id}/edit`, "", "That month is closed.");
    const days = N(f, "days"), rate = N(f, "daily_rate");
    const standby = L.r2(days * rate);
    const salary = N(f, "salary");
    const commission = N(f, "commission");
    const monthP = L.isWholeMonth(from, to);
    const profitBase = monthP ? await L.garageProfit(from.slice(0, 7)) : 0;
    // Lines that left this payslip go back to the job cards; lines in the period come onto it.
    await Q.run("UPDATE jobcard_costs SET wage_id=NULL WHERE wage_id=?", id);
    const lines = await L.labourToPay(w.user_id, to, id);
    const typed = N(f, "labour_typed");
    const labour = L.r2(typed + lines.reduce((a, c) => a + L.jcLineCost(c), 0));
    const already = await L.labourAlreadyPaid(w.user_id, from, to, id);
    const labourPaid = L.r2(already.reduce((a, c) => a + L.jcLineCost(c), 0));
    for (const c of lines) await Q.run("UPDATE jobcard_costs SET wage_id=? WHERE id=?", id, c.id);
    const total = L.r2(salary + standby + commission + labour);
    await Q.run("UPDATE wages SET period_start=?, period_end=?, days=?, daily_rate=?, wages=?, commission=?, salary=?, labour=?, labour_typed=?, labour_paid=?, profit_base=?, total=?, paid_on=?, note=?, v2=1 WHERE id=?", from, to, days, rate, standby, commission, salary, labour, typed, labourPaid, profitBase, total, S(f, "paid_on"), S(f, "note"), id);
    await L.log(ctx.user, "wages", id, "edit", { total: w.total }, { total });
    return go(`/payroll?month=${to.slice(0, 7)}`, "Payslip saved.");
  })();
}

async function deletePayslip(ctx) {
  return (async () => {
    if (!isBoss(ctx.user)) return go("/payroll", "", "Only the director or manager can delete a payslip.");
    const id = Number(ctx.params[0]);
    const w = await Q.get("SELECT * FROM wages WHERE id=?", id);
    if (!w) return go("/payroll", "", "Payslip not found.");
    if (await L.monthClosed(w.period_end)) return go(`/payroll?month=${w.period_end.slice(0, 7)}`, "", "That month is closed.");
    await Q.run("UPDATE jobcard_costs SET wage_id=NULL WHERE wage_id=?", id);
    await Q.run("DELETE FROM wages WHERE id=?", id);
    await L.log(ctx.user, "wages", id, "delete", { user_id: w.user_id, total: w.total }, null);
    return go(`/payroll?month=${w.period_end.slice(0, 7)}`, "Payslip deleted. Its labour is back on the job cards.");
  })();
}

/* ---------------- attendance (the engineer logs it) ---------------- */
// Attendance marks between two dates, narrowed by person, job title and present or absent.
async function attendanceMarks(sp, from, to) {
  const pf = await peopleFilter(sp, "attendance");
  const present = ["1", "0", "standby"].includes(sp.get("present") || "") ? sp.get("present") : "";
  const rows = (await Q.all("SELECT a.*, u.name, u.role, u.job_title FROM attendance a JOIN users u ON u.id=a.user_id WHERE a.day BETWEEN ? AND ? ORDER BY a.day DESC, u.name", from, to))
    .filter(pf.keep).filter((m) => present === "" || (present === "standby" ? !!m.standby : String(m.present) === present && !m.standby));
  return { rows, pf, present };
}

async function attendancePage(req, ctx) {
  const sp = ctx.url.searchParams;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(sp.get("day") || "") ? sp.get("day") : L.today();
  const ym = day.slice(0, 7);
  const editId = Number(sp.get("user")) || 0;
  const staff = await usersList();
  const { rows: marks, pf, present } = await attendanceMarks(sp, day, day);
  const summary = (await Q.all(`SELECT u.id, u.name, u.role, u.job_title, SUM(CASE WHEN a.present=1 AND COALESCE(a.standby,0)=0 THEN 1 ELSE 0 END) present, SUM(CASE WHEN a.present=1 AND COALESCE(a.standby,0)=1 THEN 1 ELSE 0 END) standby, SUM(CASE WHEN a.present=0 THEN 1 ELSE 0 END) absent
      FROM users u LEFT JOIN attendance a ON a.user_id=u.id AND substr(a.day,1,7)=? WHERE u.active=1 AND u.role <> 'maintainer' GROUP BY u.id ORDER BY u.name`, ym)).filter(pf.keep);
  const mark = await Q.get("SELECT * FROM attendance WHERE day=? AND user_id=?", day, editId);
  const kept = new URLSearchParams({ day, ...(pf.person ? { person: pf.person } : {}), ...(pf.title ? { title: pf.title } : {}), ...(present ? { present } : {}) }).toString();
  const monthEnd = `${ym}-${String(daysInMonth(ym)).padStart(2, "0")}`;
  const csvQs = new URLSearchParams({ from: `${ym}-01`, to: monthEnd, ...(pf.person ? { person: pf.person } : {}), ...(pf.title ? { title: pf.title } : {}), ...(present ? { present } : {}) }).toString();
  const marksTable = marks.length ? table(["Person", "Job title", "Attendance", "Note", ""], marks.map((m) => [m.name, jobOf(m), { html: m.standby ? `<span class="pill part">Came in, no work (standby)</span>` : m.present ? `<span class="pill paid">Present</span>` : `<span class="pill void">Absent</span>` }, m.note || "", { html: `<a class="btn ghost sm no-print" href="/attendance?day=${day}&user=${m.user_id}">Change</a>` }])) : `<p class="muted">No one marked for these choices.</p>`;
  const summaryTable = table(["Person", "Job title", "Days present", "Standby days", "Days absent"], summary.map((x) => [x.name, jobOf(x), String(x.present || 0), String(x.standby || 0), String(x.absent || 0)]));
  if (sp.get("print") === "1") {
    return html(await layout(ctx.user, "Attendance", `<div class="card"><h2>Attendance, ${esc(L.longDate(day))}</h2>${marksTable}<h3>This month, ${esc(ym)}</h3>${summaryTable}
      <p class="muted">Printed ${esc(L.longDate(L.today()))}</p></div>${printScript}`, { path: "/attendance" }));
  }
  const main = `<div class="kpis">
    ${kpiBox("Marked on this day", marks.length, "of " + staff.length + " people", "▦", "g")}
    ${kpiBox("Present", marks.filter((m) => m.present).length, "reported for work", "✓", "")}
    ${kpiBox("Absent", marks.filter((m) => !m.present).length, "not at work", "!", "r")}
    ${kpiBox("Day", esc(day), "pick another day below", "◷", "y")}
  </div>
  <div class="panel"><div class="ph"><h2>Mark attendance</h2><div class="spacer"></div><small>One person at a time.</small></div>
    <form method="post" action="/attendance">
      <div class="row">
        <div class="f" style="flex:1.4"><label>Person</label><select name="user_id">${staff.map((u) => `<option value="${u.id}"${u.id === editId ? " selected" : ""}>${esc(u.name)} · ${esc(jobOf(u))}</option>`).join("")}</select></div>
        ${field("day", "Day", day, 'type="date" required')}
        ${sel("present", "Attendance", ["1", "standby", "0"], mark ? (Number(mark.standby) ? "standby" : String(mark.present)) : "1", { "1": "Present", standby: "Came in, no work (standby)", "0": "Absent" })}
      </div>
      ${field("note", "Note (optional)", mark?.note || "")}
      <div class="actions"><button class="btn gold">Save attendance</button><a class="btn ghost" href="/attendance">Clear</a></div>
    </form>
  </div>
  <div class="panel"><div class="ph"><h2>Marked on ${esc(L.longDate(day))}</h2></div>
    <form method="get" action="/attendance" class="no-print" style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;margin-bottom:10px">
      <div class="f"><label>Day</label><input type="date" name="day" value="${day}"></div>
      ${pf.controls}
      <div class="f"><label>Attendance</label><select name="present"><option value="">All</option><option value="1"${present === "1" ? " selected" : ""}>Present</option><option value="standby"${present === "standby" ? " selected" : ""}>Came in, no work (standby)</option><option value="0"${present === "0" ? " selected" : ""}>Absent</option></select></div>
      <button class="btn ghost">Show</button><a class="btn ghost" href="/attendance">Clear</a>
      <a class="btn ghost" href="/attendance?${esc(kept)}&amp;print=1" target="_blank" rel="noopener">Print</a>
      <a class="btn ghost" href="/attendance.csv?${esc(csvQs)}">Export the month as CSV</a>
    </form>
    <div class="actions no-print" style="margin-bottom:8px">${[["Today", L.today()], ["Yesterday", L.addDays(L.today(), -1)]].map(([l, d]) => `<a class="btn ${day === d ? "gold" : "ghost"} sm" href="/attendance?${esc(new URLSearchParams({ ...Object.fromEntries(new URLSearchParams(kept)), day: d }).toString())}">${l}</a>`).join(" ")}</div>
    ${savedFilterBar("/attendance", await Q.all("SELECT * FROM saved_filters WHERE user_id=? AND page=? ORDER BY id", ctx.user.id, "/attendance"), kept)}
    ${marksTable}
  </div>
  <div class="panel"><div class="ph"><h2>This month, ${esc(ym)}</h2></div>
    ${summaryTable}
  </div>`;
  return html(await layout(ctx.user, "Attendance", main, { path: "/attendance" }));
}

async function attendanceCsv(req, ctx) {
  const sp = ctx.url.searchParams;
  const from = /^\d{4}-\d{2}-\d{2}$/.test(sp.get("from") || "") ? sp.get("from") : `${L.today().slice(0, 7)}-01`;
  const to = /^\d{4}-\d{2}-\d{2}$/.test(sp.get("to") || "") ? sp.get("to") : L.today();
  const { rows } = await attendanceMarks(sp, from, to);
  return csvResponse(`attendance-${from}-to-${to}.csv`, ["Day", "Person", "Job title", "Attendance", "Note"],
    rows.map((m) => [m.day, m.name, jobOf(m), m.standby ? "Came in, no work (standby)" : m.present ? "Present" : "Absent", m.note || ""]));
}

async function saveAttendanceEntry(ctx) {
  return (async () => {
    const f = await ctx.req.formData();
    const userId = Number(f.get("user_id"));
    const day = S(f, "day") || L.today();
    if (!userId) return go("/attendance", "", "Choose the person first.");
    const raw = S(f, "present");
    const standby = raw === "standby" || S(f, "standby") === "1" ? 1 : 0;
    const present = raw === "standby" ? 1 : (Number(raw) ? 1 : 0);
    const onStandby = present ? standby : 0;
    await Q.run("INSERT INTO attendance (user_id, day, present, standby, note) VALUES (?,?,?,?,?) ON CONFLICT(user_id, day) DO UPDATE SET present=excluded.present, standby=excluded.standby, note=excluded.note", userId, day, present, onStandby, S(f, "note"));
    // Only a standby day makes a day_pay row, at the person's standby rate. Moving the day away from
    // standby removes its row, unless a payslip covers that day. Old day_pay rows stay.
    const person = await Q.get("SELECT * FROM users WHERE id=?", userId);
    if (!await L.monthClosed(day)) {
      if (onStandby && present && person?.paid)
        await Q.run("INSERT INTO day_pay (user_id, day, amount) VALUES (?,?,?) ON CONFLICT DO NOTHING", userId, day, person.daily_rate);
      else
        await Q.run("DELETE FROM day_pay WHERE user_id=? AND day=? AND NOT EXISTS (SELECT 1 FROM wages w WHERE w.user_id=day_pay.user_id AND day_pay.day BETWEEN w.period_start AND w.period_end)", userId, day);
    }
    await L.log(ctx.user, "attendance", userId, "mark", null, { day, present, standby: onStandby });
    return go(`/attendance?day=${day}`, "Attendance saved.");
  })();
}

async function payslip(req, ctx) {
  const w = await Q.get("SELECT w.*, u.name, u.role, u.job_title FROM wages w JOIN users u ON u.id=w.user_id WHERE w.id=?", Number(ctx.params[0]));
  if (!w) return go("/payroll", "", "Payslip not found.");
  return html(await payslipDoc(w, ctx.user));
}

/* ---------------- reports ---------------- */
export async function figures(from, to) {
  const inv = await Q.all("SELECT * FROM docs WHERE kind='invoice' AND voided=0 AND doc_date BETWEEN ? AND ?", from, to);
  const cn = await Q.all("SELECT * FROM docs WHERE kind='credit' AND voided=0 AND doc_date BETWEEN ? AND ?", from, to);
  const dn = await Q.all("SELECT * FROM docs WHERE kind='debit' AND voided=0 AND doc_date BETWEEN ? AND ?", from, to);
  const sales = L.r2(inv.reduce((a, d) => a + d.subtotal, 0) - cn.reduce((a, d) => a + d.subtotal, 0) + dn.reduce((a, d) => a + d.subtotal, 0));
  // Job costs: parts (store and bought), consumables and labour. Labour is part of the job cost.
  const jc = await Q.get(`SELECT COALESCE(SUM(CASE WHEN c.kind IN ('stock','bought') THEN c.qty*c.unit_cost ELSE 0 END),0) parts,
      COALESCE(SUM(CASE WHEN c.kind='consumable' THEN c.qty*c.unit_cost ELSE 0 END),0) consumables,
      COALESCE(SUM(CASE WHEN c.kind='labour' THEN c.qty*c.unit_cost ELSE 0 END),0) labour,
      COALESCE(SUM(c.qty*c.unit_cost),0) jobCosts FROM jobcard_costs c JOIN docs j ON j.id = c.jobcard_id
      WHERE j.kind='jobcard' AND j.doc_date BETWEEN ? AND ?`, from, to);
  const jobCosts = L.r2(jc.jobCosts), parts = L.r2(jc.parts), consumables = L.r2(jc.consumables), labour = L.r2(jc.labour);
  // Staff pay: salary + standby + commission from payslips. Labour stays in job costs, so it is left out here.
  const w = await Q.get(`SELECT COALESCE(SUM(total - labour),0) staffPay, COALESCE(SUM(salary),0) salaries,
      COALESCE(SUM(wages),0) standby, COALESCE(SUM(commission),0) commission FROM wages WHERE period_end BETWEEN ? AND ?`, from, to);
  const staffPay = L.r2(w.staffPay), salaries = L.r2(w.salaries), standby = L.r2(w.standby), commission = L.r2(w.commission);
  const expRows = await Q.all("SELECT category, COALESCE(SUM(net),0) net FROM expenses WHERE exp_date BETWEEN ? AND ? GROUP BY category", from, to);
  const expenses = L.r2(expRows.reduce((a, r) => a + r.net, 0));
  const gross = L.r2(sales - jobCosts);
  const net = L.r2(gross - staffPay - expenses);
  // Standby pay recorded in the period that no payslip has picked up yet.
  const dailyUnslip = L.r2((await Q.get(`SELECT COALESCE(SUM(d.amount),0) v FROM day_pay d JOIN users u ON u.id=d.user_id
      WHERE u.paid=1 AND d.day BETWEEN ? AND ?
      AND NOT EXISTS (SELECT 1 FROM wages w WHERE w.user_id=d.user_id AND d.day BETWEEN w.period_start AND w.period_end)`, from, to)).v);
  // Labour owed to staff, not on a payslip yet.
  const labourOwed = L.r2((await Q.get(`SELECT COALESCE(SUM(c.qty*c.unit_cost),0) v FROM jobcard_costs c JOIN docs j ON j.id=c.jobcard_id
      WHERE j.kind='jobcard' AND j.doc_date BETWEEN ? AND ? AND c.kind='labour' AND c.worker_id IS NOT NULL AND c.paid_from='payroll' AND c.wage_id IS NULL`, from, to)).v);
  const pettyWaiting = L.r2((await Q.get("SELECT COALESCE(SUM(amount),0) v FROM petty_cash WHERE voided=0 AND jobcard_id IS NULL AND category IN ('part','consumable','labour') AND entry_date BETWEEN ? AND ?", from, to)).v);
  return { inv, cn, dn, sales, jobCosts, parts, consumables, labour, gross, staffPay, salaries, standby, commission, expRows, expenses, net, dailyUnslip, labourOwed, pettyWaiting };
}

async function attendanceReport(req, ctx) {
  const ym = ctx.url.searchParams.get("month") || L.today().slice(0, 7);
  const rows = await Q.all(`SELECT u.id, u.name, u.role, u.job_title,
      SUM(CASE WHEN a.present=1 AND COALESCE(a.standby,0)=0 THEN 1 ELSE 0 END) present,
      SUM(CASE WHEN a.present=1 AND COALESCE(a.standby,0)=1 THEN 1 ELSE 0 END) standby,
      SUM(CASE WHEN a.present=0 THEN 1 ELSE 0 END) absent
      FROM users u LEFT JOIN attendance a ON a.user_id=u.id AND substr(a.day,1,7)=?
      WHERE u.active=1 GROUP BY u.id ORDER BY u.name`, ym);
  const notes = await Q.all("SELECT a.*, u.name FROM attendance a JOIN users u ON u.id=a.user_id WHERE substr(a.day,1,7)=? AND a.note<>'' ORDER BY a.day DESC, a.id", ym);
  const main = `<div class="panel">
    <form method="get" style="display:flex;gap:8px;margin-bottom:10px"><input type="month" name="month" value="${ym}" style="max-width:180px"><button class="btn ghost">Show</button><button type="button" class="btn" onclick="window.print()">Print</button><a class="btn ghost" href="/reports/attendance.csv?month=${ym}">Export CSV</a></form>
    <h2>Attendance for ${esc(ym)}</h2>
    ${table(["Person", "Role", "Days present", "Standby days", "Days absent"], rows.map((r) => [r.name, jobOf(r), String(r.present || 0), String(r.standby || 0), String(r.absent || 0)]))}
    <h3>Notes</h3>
    ${notes.length ? table(["Day", "Person", "Note"], notes.map((n) => [L.longDate(n.day), n.name, n.note || ""])) : `<p class="muted">No notes this month.</p>`}
    <p class="muted">The engineer logs attendance. The manager and director read it here.</p>
  </div>`;
  return html(await layout(ctx.user, "Attendance report", main, { path: "/reports" }));
}

/* ---------------- weekly report ---------------- */
// The week runs Monday to Sunday. The report is ready for the week that has just ended.
// The last weeks, Sunday to Saturday, newest first (the same weeks as the director's weekly report).
function reportWeeks(count = 8) {
  const out = [];
  const lastSunday = L.addDays(weekOf(L.today()).from, -7);
  for (let i = 0; i < count; i++) {
    const from = L.addDays(lastSunday, -7 * i);
    out.push({ from, to: L.addDays(from, 6) });
  }
  return out;
}
async function weekFigures(from, to) {
  const inv = await Q.all("SELECT * FROM docs WHERE kind='invoice' AND voided=0 AND doc_date BETWEEN ? AND ? ORDER BY doc_date, id", from, to);
  const receipts = await Q.all("SELECT * FROM docs WHERE kind='receipt' AND voided=0 AND doc_date BETWEEN ? AND ?", from, to);
  const jobs = await Q.all("SELECT * FROM docs WHERE kind='jobcard' AND doc_date BETWEEN ? AND ? ORDER BY doc_date, id", from, to);
  const reports = await Q.all("SELECT * FROM docs WHERE kind='workreport' AND doc_date BETWEEN ? AND ? ORDER BY doc_date, id", from, to);
  const sales = L.r2(inv.reduce((a, d) => a + d.subtotal, 0));
  const vat = L.r2(inv.reduce((a, d) => a + d.vat, 0));
  const paid = L.r2(receipts.reduce((a, r) => a + r.total, 0));
  let jobCost = 0;
  for (const j of jobs) jobCost += (await Q.get("SELECT COALESCE(SUM(qty*unit_cost),0) v FROM jobcard_costs WHERE jobcard_id=?", j.id)).v;
  jobCost = L.r2(jobCost);
  return { inv, receipts, jobs, reports, sales, vat, paid, jobCost, margin: L.r2(sales - jobCost) };
}

async function reportMenu(req, ctx) {
  const main = `<div class="card"><h2>Reports</h2>
  <p class="muted">Every report can cover any dates and prints or saves as a PDF from the browser.</p>
  ${table(["Report", "How often", "What it answers"], [
    [{ html: `<a href="/reports/income">Income statement</a>` }, "Monthly and yearly", "Did the garage make a profit, and where did the money go?"],
    [{ html: `<a href="/reports/vat">VAT summary</a>` }, "Monthly", "VAT on sales, minus VAT on purchases, and every sale without VAT"],
    [{ html: `<a href="/reports/weekly">Weekly report</a>` }, "Every Saturday at 20:00", "The director's report for Sunday to Saturday, saved and emailed"],
    [{ html: `<a href="/reports/monthly">Monthly report</a>` }, "The 1st at 07:00", "Profit, VAT, debts, orders and job profit for the month before, saved and emailed"],
    [{ html: `<a href="/reports/saved">Saved reports</a>` }, "Any time", "Every weekly and monthly report made so far, as it was made"],
    [{ html: `<a href="/reports/sales">Sales and payments</a>` }, "Daily", "What was invoiced and which payments were confirmed, by method"],
    [{ html: `<a href="/reports/unpaid">Unpaid invoices</a>` }, "Weekly", "Who owes money, and for how long"],
    [{ html: `<a href="/reports/jobprofit">Job profit</a>` }, "Monthly", "Each job's invoice against its job card costs"],
    [{ html: `<a href="/reports/tech-pay">Tech pay</a>` }, "Any dates", "What each person earned: labour, salary, standby and commission"],
    [{ html: `<a href="/reports/attendance">Attendance</a>` }, "Monthly", "Who was at work, and the notes the engineer added"],
    [{ html: `<a href="/reports/expenses">Expenses by category</a>` }, "Monthly", "Where the running costs went"],
    [{ html: `<a href="/reports/statements">Customer statements</a>` }, "Monthly", "Invoices, payments and the balance for each customer"],
    [{ html: `<a href="/audit">Change log</a>` }, "Any time", "Every saved change, newest first, with old and new values in plain words"],
  ])}</div>
  <div class="card"><h2>Close a month</h2>
    <p class="muted">When the figures are right, close the month. Its VAT and reports stop changing. A later mistake is fixed with a credit or debit note in the current month.</p>
    <form method="post" action="/reports/close-month" onsubmit="return confirm('Close this month? Nothing can be posted into it afterwards.')">
      ${field("ym", "Month", L.today().slice(0, 7), 'type="month"')}<button class="btn">Close month</button></form>
    <h3>Closed months</h3>
    ${await (async () => {
      const closed = await Q.all("SELECT m.*, u.name FROM months m LEFT JOIN users u ON u.id=m.closed_by WHERE m.closed_at IS NOT NULL ORDER BY ym DESC");
      if (!closed.length) return `<p class="muted">No month is closed.</p>`;
      const latest = closed[0].ym;
      return table(["Month", "Closed at", "By", ""], closed.map((m) => [m.ym, L.dateTime(m.closed_at), m.name || "",
        { html: m.ym === latest ? (ctx.user.role === "director" ? `<form method="post" action="/reports/reopen-month" style="display:flex;gap:6px;align-items:center" onsubmit="return confirm('Reopen ${m.ym}? The change is logged.')"><input type="hidden" name="ym" value="${m.ym}"><input name="reason" placeholder="Reason for reopening" required style="max-width:200px"><button class="btn ghost sm">Reopen latest month</button></form>` : `<span class="muted">Only the director can reopen a month.</span>`) : `<span class="muted">Only the latest closed month can be reopened</span>` }]));
    })()}
    <p class="muted" style="margin-top:8px">Only the latest closed month can be reopened, with a reason. The reason goes in the change log.</p>
  </div>`;
  return html(await layout(ctx.user, "Reports", main));
}

function dateBar(action, from, to, extra = "", csv = "") {
  return `<form method="get" action="${action}" class="no-print" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
    <input type="date" name="from" value="${from}"><input type="date" name="to" value="${to}">${extra}
    <button class="btn ghost">Show</button><button type="button" class="btn" onclick="window.print()">Print / Save PDF</button>${csv ? `<a class="btn ghost" href="/reports/${csv}.csv?from=${from}&to=${to}">Export CSV</a>` : ""}</form>`;
}

/* ---------------- CSV export for the reports ---------------- */
const csvCell = (v) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
function csvOut(name, rows) {
  const body = "\uFEFF" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
  return new Response(body, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}.csv"` } });
}
async function csvReport(req, ctx, name) {
  if (!isBoss(ctx.user)) return new Response("Not allowed", { status: 403 });
  const { from, to } = range(ctx.url);
  const cname = async (id) => (await L.customer(id))?.name || "Individual";
  const period = [["From", from], ["To", to]];
  let rows = [];
  if (name === "income") {
    const x = await figures(from, to);
    rows = [["Income statement"], ...period, [], ["Line", "Amount (KES)"],
      ["Sales, without VAT", x.sales], ["Job costs", -x.jobCosts],
      ["  Parts", -x.parts], ["  Consumables", -x.consumables], ["  Labour", -x.labour],
      ["Gross profit", x.gross], ["Staff pay", -x.staffPay],
      ["  Salaries", -x.salaries], ["  Standby", -x.standby], ["  Commission", -x.commission],
      ["Running expenses", -x.expenses],
      ...x.expRows.map((r) => [r.category, -r.net]), ["Net profit before tax", x.net]];
    if (x.dailyUnslip > 0.004) rows.push(["Standby pay recorded but not on a payslip yet (not counted in staff pay)", x.dailyUnslip]);
    if (x.labourOwed > 0.004) rows.push(["Labour owed to staff, not on a payslip yet", x.labourOwed]);
    if (x.pettyWaiting > 0.004) rows.push(["Petty cash spent on cars, waiting for a job card", x.pettyWaiting]);
  } else if (name === "vat") {
    const rate = await L.vatRate();
    const outVat = L.r2((await Q.get("SELECT COALESCE(SUM(vat),0) v FROM docs WHERE kind='invoice' AND voided=0 AND doc_date BETWEEN ? AND ?", from, to)).v
      - (await Q.get("SELECT COALESCE(SUM(vat),0) v FROM docs WHERE kind='credit' AND voided=0 AND doc_date BETWEEN ? AND ?", from, to)).v
      + (await Q.get("SELECT COALESCE(SUM(vat),0) v FROM docs WHERE kind='debit' AND voided=0 AND doc_date BETWEEN ? AND ?", from, to)).v);
    const expVat = L.r2((await Q.get("SELECT COALESCE(SUM(vat),0) v FROM expenses WHERE exp_date BETWEEN ? AND ?", from, to)).v);
    const jcVat = L.r2((await Q.get(`SELECT COALESCE(SUM(c.vat),0) v FROM jobcard_costs c JOIN docs j ON j.id=c.jobcard_id
      WHERE j.kind='jobcard' AND j.doc_date BETWEEN ? AND ?`, from, to)).v);
    const inVat = L.r2(expVat + jcVat);
    const taxableBase = L.r2((await Q.get("SELECT COALESCE(SUM(subtotal),0) v FROM docs WHERE kind='invoice' AND voided=0 AND vat_on=1 AND doc_date BETWEEN ? AND ?", from, to)).v);
    rows = [["VAT summary"], ...period, ["Rate (%)", rate], [], ["Line", "Amount (KES)"],
      ["Taxable sales, without VAT", taxableBase], ["VAT charged on sales", outVat],
      ["VAT paid on expenses", -expVat], ["VAT paid on job card receipts", -jcVat], ["Total input VAT", -inVat],
      ["VAT payable (or to claim)", L.r2(outVat - inVat)]];
  } else if (name === "sales") {
    const inv = await Q.all("SELECT * FROM docs WHERE kind='invoice' AND voided=0 AND doc_date BETWEEN ? AND ? ORDER BY doc_date, id", from, to);
    const pays = await Q.all("SELECT * FROM docs WHERE kind='receipt' AND voided=0 AND doc_date BETWEEN ? AND ? ORDER BY doc_date, id", from, to);
    rows = [["Sales and payments"], ...period, [], ["Invoice", "Date", "Customer", "Net", "VAT", "Total", "Balance"]];
    const money = await L.invoiceMoney("d.voided=0 AND d.doc_date BETWEEN ? AND ?", [from, to]);
    for (const d of inv) { const t = money.get(d.id); rows.push([d.number, d.doc_date, await cname(d.customer_id), t.subtotal, t.vat, t.total, t.balance]); }
    rows.push([], ["Payments"], ["Receipt", "Date", "Customer", "Method", "Amount"]);
    for (const p of pays) rows.push([p.number, p.doc_date, await cname(p.customer_id), p.status, p.total]);
  } else if (name === "unpaid") {
    const list = [...(await L.invoiceMoney("d.voided=0")).values()].filter((t) => t.balance > 0.004).map((t) => ({ d: t, t, age: L.daysSince(t.doc_date) }));
    rows = [["Unpaid invoices"], ["Number", "Date", "Customer", "Vehicle", "Total", "Balance", "Days"]];
    for (const x of list.sort((a, b) => b.age - a.age)) rows.push([x.d.number, x.d.doc_date, x.d.cust_name || "Individual", x.d.reg_no || "", x.t.total, x.t.balance, x.age]);
  } else if (name === "jobprofit") {
    const jcs = await Q.all("SELECT * FROM docs WHERE kind='jobcard' AND doc_date BETWEEN ? AND ? ORDER BY doc_date, id", from, to);
    rows = [["Job profit"], ...period, [], ["Job card", "Date", "Vehicle", "Invoice", "Sale", "Cost", "Profit", "Margin %"]];
    for (const jc of await jobProfitRows(from, to)) {
      const { cost, inv, sale } = jc;
      rows.push([jc.number, jc.doc_date, (await L.vehicle(jc.vehicle_id))?.reg_no || "", inv?.number || "", sale, cost, sale - cost, sale ? `${((sale - cost) / sale * 100).toFixed(1)}%` : ""]);
    }
  } else if (name === "expenses") {
    const rs = await Q.all("SELECT category, COALESCE(SUM(net),0) net, COALESCE(SUM(vat),0) vat FROM expenses WHERE exp_date BETWEEN ? AND ? GROUP BY category ORDER BY net DESC", from, to);
    rows = [["Expenses by category"], ...period, [], ["Category", "Net", "VAT", "Total"]];
    for (const r of rs) rows.push([r.category, r.net, r.vat, r.net + r.vat]);
  } else if (name === "attendance") {
    const ym = ctx.url.searchParams.get("month") || L.today().slice(0, 7);
    const rs = await Q.all(`SELECT u.name, u.role, SUM(CASE WHEN a.present=1 AND COALESCE(a.standby,0)=0 THEN 1 ELSE 0 END) present, SUM(CASE WHEN a.present=1 AND COALESCE(a.standby,0)=1 THEN 1 ELSE 0 END) standby, SUM(CASE WHEN a.present=0 THEN 1 ELSE 0 END) absent
      FROM users u LEFT JOIN attendance a ON a.user_id=u.id AND substr(a.day,1,7)=? WHERE u.active=1 GROUP BY u.id ORDER BY u.name`, ym);
    rows = [["Attendance", ym], [], ["Person", "Role", "Days present", "Standby days", "Days absent"]];
    for (const r of rs) rows.push([r.name, r.role, r.present || 0, r.standby || 0, r.absent || 0]);
    return csvOut(`garage-attendance-${ym}`, rows);
  } else if (name === "statements") {
    rows = [["Customer statements"], ["Customer", "Account", "Phone", "Balance"]];
    const owed = await balancesByCustomer();
    for (const c of await customers()) rows.push([c.name, c.code, c.phone, L.r2(owed.get(c.id) || 0)]);
  } else if (name === "weekly") {
    const pick = ctx.url.searchParams.get("from") || "";
    const weeks = reportWeeks(8);
    const wk = weeks.find((w) => w.from === pick) || weeks[0];
    const f = await weekFigures(wk.from, wk.to);
    rows = [["Weekly report"], ["From", wk.from], ["To", wk.to], [], ["Invoices"], ["Number", "Date", "Customer", "Net", "VAT", "Total", "Balance"]];
    const money = await L.invoiceMoney("d.voided=0 AND d.doc_date BETWEEN ? AND ?", [wk.from, wk.to]);
    for (const d of f.inv) { const t = money.get(d.id); rows.push([d.number, d.doc_date, await cname(d.customer_id), t.subtotal, t.vat, t.total, t.balance]); }
    rows.push([], ["Money received"], ["Receipt", "Date", "Customer", "Method", "Amount"]);
    for (const r of f.receipts) rows.push([r.number, r.doc_date, await cname(r.customer_id), r.status, r.total]);
    rows.push([], ["Job cards"], ["Job card", "Date", "Customer", "Vehicle", "Work done", "Job cost"]);
    for (const j of f.jobs) rows.push([j.number, j.doc_date, await cname(j.customer_id), (await L.vehicle(j.vehicle_id))?.reg_no || "", j.note || "", (await Q.get("SELECT COALESCE(SUM(qty*unit_cost),0) v FROM jobcard_costs WHERE jobcard_id=?", j.id)).v]);
    return csvOut(`garage-weekly-${wk.from}`, rows);
  } else {
    return new Response("Not found", { status: 404 });
  }
  return csvOut(`garage-${name}-${from}-to-${to}`, rows);
}

async function incomeReport(req, ctx) {
  const { from, to } = range(ctx.url);
  const x = await figures(from, to);
  const rows = [
    ["Sales, without VAT", L.fmt(x.sales), ""],
    ["Job costs", `−${L.fmt(x.jobCosts)}`, ""],
    ["Parts", `−${L.fmt(x.parts)}`, "muted"],
    ["Consumables", `−${L.fmt(x.consumables)}`, "muted"],
    ["Labour", `−${L.fmt(x.labour)}`, "muted"],
    ["Gross profit", L.fmt(x.gross), "sub"],
    ["Staff pay", `−${L.fmt(x.staffPay)}`, ""],
    ["Salaries", `−${L.fmt(x.salaries)}`, "muted"],
    ["Standby", `−${L.fmt(x.standby)}`, "muted"],
    ["Commission", `−${L.fmt(x.commission)}`, "muted"],
    ["Running expenses", `−${L.fmt(x.expenses)}`, ""],
    ...x.expRows.map((r) => [`  ${r.category}`, `−${L.fmt(r.net)}`, "muted"]),
    ["Net profit before tax", L.fmt(x.net), "total"],
  ];
  const main = `${dateBar("/reports/income", from, to, "", "income")}
  <div class="card"><h2>Income statement, ${L.longDate(from)} to ${L.longDate(to)}</h2>
  <table class="t"><tbody>${rows.map(([k, v, c]) => `<tr class="${c === "total" ? "total-row" : ""}"><td style="${c === "muted" ? "padding-left:26px;color:#777" : ""}">${esc(k)}</td><td class="num">${v}</td></tr>`).join("")}</tbody></table>
  ${x.dailyUnslip > 0.004 ? `<div class="warn" style="margin-top:10px">KES ${L.fmt(x.dailyUnslip)} of standby pay recorded but not on a payslip yet – not counted in staff pay.</div>` : ""}
  ${x.labourOwed > 0.004 ? `<div class="warn" style="margin-top:10px">Labour owed to staff, not on a payslip yet: KES ${L.fmt(x.labourOwed)}.</div>` : ""}
  ${x.pettyWaiting > 0.004 ? `<div class="warn" style="margin-top:10px">Petty cash spent on cars, waiting for a job card: KES ${L.fmt(x.pettyWaiting)}.</div>` : ""}
  <p class="muted" style="margin-top:10px">VAT is not income: sales are counted without VAT. Job costs come from the job cards only, so each part is counted once. Labour on a job card stays in job costs; staff pay is the salary, standby and commission on the payslips. An invoice counts as a sale on the day it is issued, paid or not.</p>
  </div>`;
  return html(await layout(ctx.user, "Income statement", main));
}

async function vatReport(req, ctx) {
  const { from, to } = range(ctx.url);
  const rate = await L.vatRate();
  const outVat = L.r2((await Q.get("SELECT COALESCE(SUM(vat),0) v FROM docs WHERE kind='invoice' AND voided=0 AND doc_date BETWEEN ? AND ?", from, to)).v
    - (await Q.get("SELECT COALESCE(SUM(vat),0) v FROM docs WHERE kind='credit' AND voided=0 AND doc_date BETWEEN ? AND ?", from, to)).v
    + (await Q.get("SELECT COALESCE(SUM(vat),0) v FROM docs WHERE kind='debit' AND voided=0 AND doc_date BETWEEN ? AND ?", from, to)).v);
  const expVat = L.r2((await Q.get("SELECT COALESCE(SUM(vat),0) v FROM expenses WHERE exp_date BETWEEN ? AND ?", from, to)).v);
  const jcVat = L.r2((await Q.get(`SELECT COALESCE(SUM(c.vat),0) v FROM jobcard_costs c JOIN docs j ON j.id=c.jobcard_id
      WHERE j.kind='jobcard' AND j.doc_date BETWEEN ? AND ?`, from, to)).v);
  const inVat = L.r2(expVat + jcVat);
  const zero = await Q.all("SELECT * FROM docs WHERE kind='invoice' AND voided=0 AND vat_on=0 AND doc_date BETWEEN ? AND ? ORDER BY id", from, to);
  const linesNoVat = await Q.all(`SELECT l.*, d.number, d.vat_reason, c.name FROM lines l
      JOIN docs d ON d.id = l.doc_id AND d.kind = 'invoice' LEFT JOIN customers c ON c.id = d.customer_id
      WHERE l.doc_kind='invoice' AND l.vat_on=0 AND d.doc_date BETWEEN ? AND ? ORDER BY l.id`, from, to);
  const taxableBase = L.r2((await Q.get("SELECT COALESCE(SUM(subtotal),0) v FROM docs WHERE kind='invoice' AND voided=0 AND vat_on=1 AND doc_date BETWEEN ? AND ?", from, to)).v);
  const zeroRows = [];
  for (const d of zero) zeroRows.push([d.number, (await L.customer(d.customer_id))?.name || "—", L.fmt(d.subtotal), d.vat_reason || "—"]);
  const main = `${dateBar("/reports/vat", from, to, "", "vat")}
  <div class="card"><h2>VAT summary, ${L.longDate(from)} to ${L.longDate(to)}</h2>
  <table class="t"><tbody>
    <tr><td>Taxable sales, without VAT</td><td class="num">${L.fmt(taxableBase)}</td></tr>
    <tr><td>VAT charged on sales (${rate}%)</td><td class="num">${L.fmt(outVat)}</td></tr>
    <tr><td>VAT paid on expenses</td><td class="num">−${L.fmt(expVat)}</td></tr>
    <tr><td>VAT paid on job card receipts</td><td class="num">−${L.fmt(jcVat)}</td></tr>
    <tr><td>Total input VAT</td><td class="num">−${L.fmt(inVat)}</td></tr>
    <tr class="total-row"><td>VAT ${outVat - inVat >= 0 ? "payable to KRA" : "to claim"}</td><td class="num">${L.fmt(Math.abs(outVat - inVat))}</td></tr>
  </tbody></table>
  <h3>Sales with VAT switched off</h3>
  ${zero.length || linesNoVat.length ? table(["Document", "Customer", "Amount without VAT", "Reason"], [
    ...zeroRows,
    ...linesNoVat.map((l) => [`${l.number} line`, l.name || "—", L.fmt(l.qty * l.unit_price), l.vat_reason || "—"]),
  ]) : `<p class="muted">None in this period.</p>`}
  <p class="muted" style="margin-top:10px">Ask a tax adviser which cases qualify for VAT off. The rate lives in Settings with the date it changed.</p>
  </div>`;
  return html(await layout(ctx.user, "VAT summary", main));
}

async function salesReport(req, ctx) {
  const { from, to } = range(ctx.url);
  const inv = await Q.all("SELECT d.*, c.name AS cust_name FROM docs d LEFT JOIN customers c ON c.id=d.customer_id WHERE d.kind='invoice' AND d.voided=0 AND d.doc_date BETWEEN ? AND ? ORDER BY d.doc_date, d.id", from, to);
  const pays = await Q.all("SELECT * FROM docs WHERE kind='receipt' AND voided=0 AND doc_date BETWEEN ? AND ? ORDER BY doc_date, id", from, to);
  const byDay = {};
  for (const d of inv) { const k = d.doc_date; byDay[k] = byDay[k] || { inv: 0, pay: 0 }; byDay[k].inv += d.subtotal; }
  for (const p of pays) { const k = p.doc_date; byDay[k] = byDay[k] || { inv: 0, pay: 0 }; byDay[k].pay += p.total; }
  const methods = {};
  for (const p of pays) methods[p.status] = (methods[p.status] || 0) + p.total;
  const main = `${dateBar("/reports/sales", from, to, "", "sales")}
  <div class="card"><h2>Sales and payments</h2>
  ${table(["Date", "Invoiced, without VAT", "Payments confirmed"], Object.entries(byDay).sort().map(([d, v]) => [L.longDate(d), L.fmt(v.inv), L.fmt(v.pay)]))}
  <h3>Payments by method</h3>
  ${table(["Method", "Amount"], Object.entries(methods).map(([m, v]) => [m, L.fmt(v)]))}
  <h3>Invoices issued</h3>
  ${table(["Number", "Date", "Customer", "Net", "VAT", "Total"], inv.map((d) => [{ html: `<a href="/invoices/${d.id}">${esc(d.number)}</a>` }, L.longDate(d.doc_date), d.cust_name || "—", L.fmt(d.subtotal), L.fmt(d.vat), L.fmt(d.total)]))}
  </div>`;
  return html(await layout(ctx.user, "Sales and payments", main));
}

async function unpaidReport(req, ctx) {
  const list = [...(await L.invoiceMoney("d.voided=0")).values()].filter((t) => t.balance > 0.004).map((t) => ({ d: t, t, age: L.daysSince(t.doc_date) }));
  const buckets = { "0–30": 0, "31–60": 0, "61–90": 0, "Over 90": 0 };
  for (const x of list) buckets[x.age <= 30 ? "0–30" : x.age <= 60 ? "31–60" : x.age <= 90 ? "61–90" : "Over 90"] += x.t.balance;
  const main = `<div class="card"><h2>Unpaid invoices</h2>
  <p class="no-print"><a class="btn ghost sm" href="/reports/unpaid.csv">Export CSV</a></p>
  ${table(["Number", "Date", "Customer", "Vehicle", "Total", "Balance", "Days"], list.sort((a, b) => b.age - a.age).map((x) => [
    { html: `<a href="/invoices/${x.d.id}">${esc(x.d.number)}</a>` }, L.longDate(x.d.doc_date), x.d.cust_name || "—",
    x.d.reg_no || "—", L.fmt(x.t.total), L.fmt(x.t.balance), String(x.age)]))}
  <h3>How old the money is</h3>
  ${table(["Age", "Amount"], Object.entries(buckets).map(([k, v]) => [`${k} days`, L.fmt(v)]))}
  <p style="margin-top:8px"><b>Total owed: KES ${L.fmt(Object.values(buckets).reduce((a, b) => a + b, 0))}</b></p></div>`;
  return html(await layout(ctx.user, "Unpaid invoices", main));
}

async function jobProfitReport(req, ctx) {
  const { from, to } = range(ctx.url);
  const rows = [];
  for (const jc of await jobProfitRows(from, to)) {
    const { cost, inv, sale } = jc;
    const profit = sale - cost;
    rows.push([{ html: `<a href="/job-cards/${jc.id}">${esc(jc.number)}</a>` }, L.longDate(jc.doc_date), (await L.vehicle(jc.vehicle_id))?.reg_no || "—",
      inv?.number || "—", L.fmt(sale), L.fmt(cost), L.fmt(profit), sale ? `${(profit / sale * 100).toFixed(1)}%` : "—", { html: profit < 0 ? `<span class="pill void">Loss</span>` : "" }]);
  }
  const main = `${dateBar("/reports/jobprofit", from, to, "", "jobprofit")}<div class="card"><h2>Job profit</h2>
  ${table(["Job card", "Date", "Vehicle", "Invoice", "Sale", "Cost", "Profit", "Margin", ""], rows)}</div>`;
  return html(await layout(ctx.user, "Job profit", main));
}

async function expenseReport(req, ctx) {
  const { from, to } = range(ctx.url);
  const rows = await Q.all("SELECT category, COALESCE(SUM(net),0) net, COALESCE(SUM(vat),0) vat FROM expenses WHERE exp_date BETWEEN ? AND ? GROUP BY category ORDER BY net DESC", from, to);
  const main = `${dateBar("/reports/expenses", from, to, "", "expenses")}<div class="card"><h2>Expenses by category</h2>
  ${table(["Category", "Net", "VAT", "Total"], rows.map((r) => [r.category, L.fmt(r.net), L.fmt(r.vat), L.fmt(r.net + r.vat)]))}
  <p style="margin-top:8px"><b>Total net: KES ${L.fmt(rows.reduce((a, r) => a + r.net, 0))}</b></p></div>`;
  return html(await layout(ctx.user, "Expenses by category", main));
}

// Each customer's balance on all their invoices (credit on one invoice counts against another), in one query.
async function balancesByCustomer() {
  const out = new Map();
  for (const t of (await L.invoiceMoney("d.voided=0")).values()) out.set(t.customer_id, (out.get(t.customer_id) || 0) + t.balance);
  return out;
}
// Job cards in a period with their cost and their invoice's sale without VAT, in two queries.
async function jobProfitRows(from, to) {
  const jcs = await Q.all("SELECT * FROM docs WHERE kind='jobcard' AND doc_date BETWEEN ? AND ? ORDER BY doc_date, id", from, to);
  const costs = new Map((await Q.all(`SELECT c.jobcard_id, COALESCE(SUM(c.qty*c.unit_cost),0) v FROM jobcard_costs c JOIN docs j ON j.id=c.jobcard_id
    WHERE j.kind='jobcard' AND j.doc_date BETWEEN ? AND ? GROUP BY c.jobcard_id`, from, to)).map((r) => [r.jobcard_id, r.v]));
  const invs = new Map((await Q.all(`SELECT i.* FROM docs i WHERE i.kind='invoice' AND i.id IN (SELECT invoice_id FROM docs WHERE kind='jobcard' AND doc_date BETWEEN ? AND ?)`, from, to)).map((d) => [d.id, d]));
  return jcs.map((jc) => { const inv = invs.get(jc.invoice_id) || null; return { ...jc, cost: costs.get(jc.id) || 0, inv, sale: inv ? inv.subtotal : 0 }; });
}

async function statementPicker(req, ctx) {
  const owed = await balancesByCustomer();
  const rows = (await customers()).map((c) => {
    const bal = L.r2(owed.get(c.id) || 0);
    return [{ html: `<a href="/doc/statement/${c.id}">${esc(c.name)}</a>` }, esc(c.code), esc(c.phone), L.fmt(bal)];
  });
  return html(await layout(ctx.user, "Customer statements", `<div class="card"><p class="no-print"><a class="btn ghost sm" href="/reports/statements.csv">Export CSV</a></p>${table(["Customer", "Account", "Phone", "Balance"], rows)}</div>`));
}

/* ---------------- tech pay ---------------- */
// What each person earned over any dates: labour from job card lines, and salary, standby and
// commission from payslips. Each shilling is counted once.
async function techPayRows(sp) {
  const from = /^\d{4}-\d{2}-\d{2}$/.test(sp.get("from") || "") ? sp.get("from") : `${L.today().slice(0, 7)}-01`;
  const to = /^\d{4}-\d{2}-\d{2}$/.test(sp.get("to") || "") ? sp.get("to") : L.today();
  const person = /^\d+$/.test(sp.get("person") || "") ? Number(sp.get("person")) : 0;
  const people = [];
  for (const u of await Q.all("SELECT * FROM users WHERE role <> 'maintainer' ORDER BY name")) {
    if (person) { if (u.id === person) people.push(u); continue; }
    if (u.active && u.paid) { people.push(u); continue; }
    const hadWage = await Q.get("SELECT 1 x FROM wages WHERE user_id=? AND period_end BETWEEN ? AND ?", u.id, from, to);
    if (hadWage) { people.push(u); continue; }
    const hadLabour = await Q.get("SELECT 1 x FROM jobcard_costs c JOIN docs j ON j.id=c.jobcard_id WHERE j.kind='jobcard' AND c.kind='labour' AND c.worker_id=? AND j.doc_date BETWEEN ? AND ?", u.id, from, to);
    if (hadLabour) people.push(u);
  }
  const out = [];
  for (const u of people) {
    const labour = await Q.all(`SELECT c.*, j.doc_date, j.number AS jc_number FROM jobcard_costs c JOIN docs j ON j.id=c.jobcard_id
      WHERE j.kind='jobcard' AND c.kind='labour' AND c.worker_id=? AND j.doc_date BETWEEN ? AND ? ORDER BY j.doc_date, j.id, c.id`, u.id, from, to);
    const slips = await Q.all("SELECT * FROM wages WHERE user_id=? AND period_end BETWEEN ? AND ? ORDER BY period_end, id", u.id, from, to);
    const atOnce = L.r2(labour.filter((c) => c.paid_from !== "payroll").reduce((a, c) => a + L.jcLineCost(c), 0));
    const withPay = L.r2(labour.filter((c) => c.paid_from === "payroll").reduce((a, c) => a + L.jcLineCost(c), 0)
      + slips.reduce((a, w) => a + (Number(w.labour_typed) || 0), 0));
    const salary = L.r2(slips.reduce((a, w) => a + (Number(w.salary) || 0), 0));
    const standby = L.r2(slips.reduce((a, w) => a + (Number(w.wages) || 0), 0));
    const commission = L.r2(slips.reduce((a, w) => a + (Number(w.commission) || 0), 0));
    const total = L.r2(atOnce + withPay + salary + standby + commission);
    const rows = [];
    for (const c of labour) {
      const how = c.paid_from === "payroll"
        ? (c.wage_id ? `With the month's pay (PS-${String(c.wage_id).padStart(4, "0")})` : "With the month's pay, not on a payslip yet")
        : `Paid at once (${L.JC_PAID_LABEL[c.paid_from] || c.paid_from || "cash"})`;
      rows.push({ date: c.doc_date, what: `Labour · ${c.description}`, doc: c.jc_number, how, amount: L.jcLineCost(c) });
    }
    for (const w of slips) {
      const ps = `PS-${String(w.id).padStart(4, "0")}`;
      if (Number(w.salary)) rows.push({ date: w.period_end, what: "Salary", doc: ps, how: "Salary", amount: Number(w.salary) });
      if (Number(w.wages)) rows.push({ date: w.period_end, what: `Standby pay, ${w.days} day(s)`, doc: ps, how: "Standby", amount: Number(w.wages) });
      if (Number(w.labour_typed)) rows.push({ date: w.period_end, what: "Labour", doc: ps, how: "With the month's pay", amount: Number(w.labour_typed) });
      if (Number(w.commission)) rows.push({ date: w.period_end, what: `Commission${Number(w.profit_base) ? ` on profit of KES ${L.fmt0(w.profit_base)}` : ""}`, doc: ps, how: "Commission", amount: Number(w.commission) });
    }
    rows.sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.doc).localeCompare(String(b.doc)) || String(a.what).localeCompare(String(b.what)));
    out.push({ u, atOnce, withPay, salary, standby, commission, total, rows });
  }
  return { from, to, person, people: out };
}

async function techPayReport(req, ctx) {
  const sp = ctx.url.searchParams;
  const { from, to, person, people } = await techPayRows(sp);
  const qs = new URLSearchParams({ from, to, ...(person ? { person: String(person) } : {}) }).toString();
  const ym = L.today().slice(0, 7);
  const [yy, mm] = ym.split("-").map(Number);
  const lastYm = mm === 1 ? `${yy - 1}-12` : `${yy}-${String(mm - 1).padStart(2, "0")}`;
  const picks = [["This month", `${ym}-01`, L.monthLast(ym)], ["Last month", `${lastYm}-01`, L.monthLast(lastYm)]];
  const summaryTable = people.length ? table(["Person", "Labour paid at once", "Labour with the month's pay", "Salary", "Standby", "Commission", "Total"], people.map((x) => [x.u.name, L.fmt(x.atOnce), L.fmt(x.withPay), L.fmt(x.salary), L.fmt(x.standby), L.fmt(x.commission), L.fmt(x.total)])) : `<p class="muted">No one matches these choices.</p>`;
  const detail = people.map((x) => `<h3 style="margin-top:14px">${esc(x.u.name)}</h3>${x.rows.length ? table(["Date", "What", "Job card or payslip", "How it was paid", "Amount (KES)"], x.rows.map((r) => [L.longDate(r.date), r.what, r.doc, r.how, L.fmt(r.amount)])) : `<p class="muted">No pay or labour in these dates.</p>`}`).join("");
  const totals = people.reduce((a, x) => ({ atOnce: a.atOnce + x.atOnce, withPay: a.withPay + x.withPay, salary: a.salary + x.salary, standby: a.standby + x.standby, commission: a.commission + x.commission, total: a.total + x.total }), { atOnce: 0, withPay: 0, salary: 0, standby: 0, commission: 0, total: 0 });
  const main = `<div class="panel"><div class="ph"><h2>Tech pay</h2><div class="spacer"></div><a class="btn ghost sm" href="/reports">All reports</a></div>
    <form method="get" action="/reports/tech-pay" class="no-print" style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;margin-bottom:10px">
      <div class="f"><label>From</label><input type="date" name="from" value="${from}"></div>
      <div class="f"><label>To</label><input type="date" name="to" value="${to}"></div>
      <div class="f"><label>Person</label><select name="person"><option value="">Everyone</option>${(await Q.all("SELECT id, name FROM users WHERE role <> 'maintainer' ORDER BY name")).map((u) => `<option value="${u.id}"${u.id === person ? " selected" : ""}>${esc(u.name)}</option>`).join("")}</select></div>
      <button class="btn ghost">Show</button>
      <a class="btn ghost" href="/reports/tech-pay">Clear</a>
      <button type="button" class="btn" onclick="window.print()">Print / Save PDF</button>
      <a class="btn ghost" href="/reports/tech-pay.csv?${esc(qs)}">Export CSV</a>
    </form>
    <div class="actions no-print" style="margin-bottom:8px">${picks.map(([l, a, b]) => `<a class="btn ghost sm" href="/reports/tech-pay?${esc(new URLSearchParams({ from: a, to: b, ...(person ? { person: String(person) } : {}) }).toString())}">${l}</a>`).join(" ")}</div>
    <p class="muted">Labour is what was typed on payslips, plus labour named to a person on older job cards. Payslips also add salary, standby and commission.</p>
    ${summaryTable}
    <h3 style="margin-top:16px">Every amount</h3>
    ${detail}
    ${people.length ? `<p class="muted" style="margin-top:10px">Total for these choices: labour at once KES ${L.fmt(totals.atOnce)} · labour with the month's pay KES ${L.fmt(totals.withPay)} · salary KES ${L.fmt(totals.salary)} · standby KES ${L.fmt(totals.standby)} · commission KES ${L.fmt(totals.commission)} · <b>KES ${L.fmt(totals.total)}</b></p>` : ""}
  </div>`;
  return html(await layout(ctx.user, "Tech pay", main, { path: "/reports" }));
}

async function techPayCsv(req, ctx) {
  if (!isBoss(ctx.user)) return new Response("Not allowed", { status: 403 });
  const { from, to, people } = await techPayRows(ctx.url.searchParams);
  const rows = [["Tech pay"], ["From", from], ["To", to], [], ["Person", "Date", "What", "Job card or payslip", "How it was paid", "Amount (KES)"]];
  for (const x of people) for (const r of x.rows) rows.push([x.u.name, r.date, r.what, r.doc, r.how, r.amount]);
  rows.push([], ["Person", "Labour paid at once", "Labour with the month's pay", "Salary", "Standby", "Commission", "Total"]);
  for (const x of people) rows.push([x.u.name, x.atOnce, x.withPay, x.salary, x.standby, x.commission, x.total]);
  return csvOut(`garage-tech-pay-${from}-to-${to}`, rows);
}

async function closeMonth(ctx) {
  return (async () => {
    const f = await ctx.req.formData();
    const ym = S(f, "ym");
    if (!isBoss(ctx.user)) return go("/reports", "", "Only the director or manager can close a month.");
    const esc2 = await Q.get("SELECT ym FROM months WHERE closed_at IS NOT NULL AND ym > ?", ym);
    if (esc2) return go("/reports", "", `Later month ${esc2.ym} is already closed.`);
    await Q.run("INSERT INTO months (ym, closed_at, closed_by) VALUES (?, datetime('now'), ?) ON CONFLICT(ym) DO UPDATE SET closed_at=excluded.closed_at, closed_by=excluded.closed_by", ym, ctx.user.id);
    await L.log(ctx.user, "months", null, "close", null, { ym });
    return go("/reports", `Month ${ym} is closed.`);
  })();
}

// Reopen the latest closed month, with a reason that is logged.
async function reopenMonth(ctx) {
  return (async () => {
    if (ctx.user.role !== "director") return go("/reports", "", "Only the director can reopen a month.");
    const f = await ctx.req.formData();
    const ym = S(f, "ym"), reason = S(f, "reason");
    if (!/^\d{4}-\d{2}$/.test(ym)) return go("/reports", "", "Choose a month to reopen.");
    const latest = await Q.get("SELECT ym FROM months WHERE closed_at IS NOT NULL ORDER BY ym DESC LIMIT 1");
    if (!latest || latest.ym !== ym) return go("/reports", "", "Only the latest closed month can be reopened.");
    if (!reason) return go("/reports", "", "Give a reason for reopening the month.");
    await Q.run("UPDATE months SET closed_at=NULL, closed_by=NULL WHERE ym=?", ym);
    await L.log(ctx.user, "months", null, "reopen", { ym, closed: 1 }, { ym, closed: 0, reason });
    return go("/reports", `Month ${ym} is open again. The reason is in the change log.`);
  })();
}

/* ---------------- change log ---------------- */
export function auditPlain(raw) {
  if (raw === null || raw === undefined || raw === "") return "—";
  let x = raw;
  if (typeof raw === "string") { try { x = JSON.parse(raw); } catch { return raw; } }
  if (x === null || x === undefined) return "—";
  if (typeof x !== "object") return String(x);
  const parts = [];
  const label = (k) => String(k).replace(/_/g, " ");
  for (const [k, val] of Object.entries(x)) {
    if (val === null || val === undefined || val === "") continue;
    if (Array.isArray(val)) parts.push(`${label(k)}: ${val.length} line(s)`);
    else if (typeof val === "object") parts.push(`${label(k)}: ${JSON.stringify(val)}`);
    else parts.push(`${label(k)}: ${val}`);
  }
  return parts.length ? parts.join("; ") : "—";
}

/* ---------------- employees ---------------- */
// Employees are the people who work in the garage. Access is one of the fixed levels
// in ACCESS (views.js); the job title is free text kept in users.job_title.
const accessLabel = (u) => (u.login ? roleLabel(u.role) : "No login");
// The role values for the director and manager, read from the fixed list in src/access.js.
const DIRECTOR = ACCESS[0][0], MANAGER = ACCESS[1][0];
// Only a director sees the Director choice on the Employees forms.
const accessOptions = (user) => ACCESS.filter(([v]) => v !== DIRECTOR || user?.role === DIRECTOR)
  .map(([v, label]) => `<option value="${v}">${esc(label)}</option>`).join("");
function readAccess(f) {
  const raw = S(f, "access") || S(f, "role");
  const match = ACCESS.find(([v, label]) => raw === v || raw === label);
  return match ? match[0] : "none";
}

// The Employees list can be narrowed: in the garage or not, access, paid or not, job title.
function employeeChoices(sp) {
  const here = ["yes", "no"].includes(sp.get("here")) ? sp.get("here") : "";
  const access = [...ACCESS.map(([v]) => v)].includes(sp.get("access")) ? sp.get("access") : "";
  const paid = ["yes", "no"].includes(sp.get("paid")) ? sp.get("paid") : "";
  const title = String(sp.get("title") || "").trim();
  const keep = (u) => (!here || (here === "yes") === !!u.active)
    && (!access || (u.login ? u.role : "none") === access)
    && (!paid || (paid === "yes") === !!u.paid)
    && (!title || jobOf(u) === title);
  const kept = new URLSearchParams(Object.entries({ here, access, paid, title }).filter(([, v]) => v)).toString();
  return { here, access, paid, title, keep, kept };
}

async function employeesCsv(req, ctx) {
  const ch = employeeChoices(ctx.url.searchParams);
  const staff = (await Q.all("SELECT * FROM users WHERE role <> 'maintainer' ORDER BY active DESC, paid DESC, name")).filter(ch.keep);
  return csvResponse("employees.csv", ["Name", "Job title", "Access", "Sign-in name", "In the garage", "Pay", "Monthly salary", "Standby pay per day", "Commission %", "Phone"],
    staff.map((u) => [u.name, jobOf(u), accessLabel(u), u.login ? u.username : "", u.active ? "Yes" : "No longer here", u.paid ? "On payroll" : "Not paid", L.r2(u.monthly_salary), L.r2(u.daily_rate), u.commission_pct, u.phone || ""]));
}

async function employeesPage(req, ctx) {
  const allStaff = await Q.all("SELECT * FROM users WHERE role <> 'maintainer' ORDER BY active DESC, paid DESC, name");
  const ch = employeeChoices(ctx.url.searchParams);
  const staff = allStaff.filter(ch.keep);
  const titles = [...new Set(allStaff.map(jobOf).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const here = allStaff.filter((u) => u.active).length;
  const onPayroll = allStaff.filter((u) => u.active && u.paid).length;
  const notPaid = allStaff.filter((u) => u.active && !u.paid).length;
  const rows = staff.map((u) => {
    const status = u.active
      ? `<span class="pill paid">Works in the garage</span>`
      : `<span class="pill void">No longer employed in the garage</span>`;
    const stop = !u.active
      ? `<form method="post" action="/employees/${u.id}/restore"><button class="btn ghost sm">Put back</button></form>`
      : `<form method="post" action="/employees/${u.id}/pay"><input type="hidden" name="paid" value="${u.paid ? 0 : 1}"><button class="btn ghost sm">${u.paid ? "Mark not paid" : "Put on payroll"}</button></form>
        <form method="post" action="/employees/${u.id}/remove" onsubmit="return confirm('Mark ${esc(u.name).replace(/'/g, "")} as no longer employed in the garage? Old payslips stay as they are.')"><button class="btn ghost sm">No longer here</button></form>`;
    const pay = !u.active ? `<span class="muted">—</span>` : u.paid ? "On payroll" : `<span class="muted">Not paid</span>`;
    return [{ html: `<a href="/reports/tech-pay?person=${u.id}">${esc(u.name)}</a>` }, jobOf(u), accessLabel(u), u.login ? u.username : "—", { html: status },
      { html: pay }, L.fmt(u.monthly_salary), L.fmt(u.daily_rate), L.fmt(u.commission_pct),
      { html: `<div class="no-print" style="display:flex;gap:4px;flex-wrap:wrap">${stop}</div>` }];
  });
  const listTable = rows.length ? table(["Name", "Job title", "Access", "Sign-in name", "In the garage?", "Pay", "Monthly salary", "Standby pay/day", "Commission %", ""], rows) : `<p class="muted">No employee matches these choices.</p>`;
  if (ctx.url.searchParams.get("print") === "1") {
    return html(await layout(ctx.user, "Employees", `<div class="card"><h2>Employees</h2><p class="muted">${staff.length} person(s) · printed ${esc(L.longDate(L.today()))}</p>${listTable}</div>${printScript}`, { path: "/employees" }));
  }
  const pick = (name, label, opts, cur) => `<div class="f"><label>${label}</label><select name="${name}"><option value="">All</option>${opts.map(([v, l]) => `<option value="${esc(v)}"${v === cur ? " selected" : ""}>${esc(l)}</option>`).join("")}</select></div>`;
  const listFilters = `<form method="get" action="/employees" class="no-print" style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;margin-bottom:10px">
      ${pick("here", "In the garage?", [["yes", "Works in the garage"], ["no", "No longer here"]], ch.here)}
      ${pick("access", "Access", (ctx.user.role === DIRECTOR ? ACCESS : ACCESS.filter(([v]) => v !== DIRECTOR)).map(([v, l]) => [v, l]), ch.access)}
      ${pick("paid", "Pay", [["yes", "On payroll"], ["no", "Not paid"]], ch.paid)}
      ${pick("title", "Job title", titles.map((t) => [t, t]), ch.title)}
      <button class="btn ghost">Show</button><a class="btn ghost" href="/employees">Clear</a>
      <a class="btn ghost" href="/employees?${esc(ch.kept)}${ch.kept ? "&amp;" : ""}print=1" target="_blank" rel="noopener">Print</a>
      <a class="btn ghost" href="/employees.csv${ch.kept ? `?${esc(ch.kept)}` : ""}">Export CSV</a>
    </form>
    <p class="muted"><b>${staff.length} person(s)</b></p>
    ${savedFilterBar("/employees", await Q.all("SELECT * FROM saved_filters WHERE user_id=? AND page=? ORDER BY id", ctx.user.id, "/employees"), ch.kept)}`;
  const main = `<div class="kpis">
    ${kpiBox("Works in the garage", here, "people on the staff list now", "◫", "g")}
    ${kpiBox("On payroll", onPayroll, "show in the payroll picker", "₭", "")}
    ${kpiBox("Not paid", notPaid, "students and interns", "◷", "y")}
    ${kpiBox("No longer here", allStaff.length - here, "kept as records", "⊘", "r")}
  </div>
  <div class="panel"><div class="ph"><h2>Add an employee</h2><div class="spacer"></div><small>Only the people who sign in need a login.</small></div>
    <form method="post" action="/employees/new">
      <div class="row">${field("name", "Full name", "", "required")}${field("phone", "Phone (optional)", "")}</div>
      <div class="row">
        ${field("job_title", "Job title (for example Car wash or Panel beater)", "")}
        <div class="f"><label for="f_access">Access</label><select id="f_access" name="access">${accessOptions(ctx.user)}</select>
          <small>What the person may open. Pick No login for someone who does not use the system.</small></div>
        ${sel("paid", "Pay", ["1", "0"], "1", { "1": "Paid: on the payroll", "0": "Not paid: student or intern" })}</div>
      <div class="row">
        ${field("username", "Sign-in name (only if they sign in)", "")}
        ${field("password", "First password (only if they sign in)", "", 'type="password"')}
        ${field("monthly_salary", "Monthly salary, KES", 0, 'type="number" step="0.01" min="0"')}
        ${field("daily_rate", "Standby pay per day, KES (days with no work)", 0, 'type="number" step="0.01" min="0"')}
        ${field("commission_pct", "Commission (% of the garage's monthly profit)", 0, 'type="number" step="0.01" min="0"')}</div>
      <p class="muted">Labour comes from job cards. Any mix of salary, standby, labour and commission may be set, including none.</p>
      <div class="actions"><button class="btn gold">Add employee</button></div>
    </form>
    <p class="muted" style="margin-top:10px">A person who works in the garage and is marked paid shows in the payroll picker. Someone with No login access is kept as a record only and cannot sign in.</p>
  </div>
  <div class="panel"><div class="ph"><h2>Change job title, access, rate or password</h2><div class="spacer"></div><small>Director or manager</small></div>
    <form method="post" action="/employees/update" id="empEditForm">
      <div class="row">
        <div class="f" style="flex:1.4"><label for="f_employee_id">Person</label><select id="f_employee_id" name="employee_id" required>${allStaff.map((u) => `<option value="${u.id}" data-title="${esc(u.job_title || "")}" data-access="${esc(u.login ? u.role : "none")}" data-salary="${u.monthly_salary}" data-rate="${u.daily_rate}" data-comm="${u.commission_pct}">${esc(u.name)} · ${esc(jobOf(u))}</option>`).join("")}</select></div>
        ${field("job_title", "Job title", "")}
        <div class="f"><label for="f_emp_access">Access</label><select id="f_emp_access" name="access">${accessOptions(ctx.user)}</select></div>
      </div>
      <div class="row">
        ${field("monthly_salary", "Monthly salary, KES", "", 'type="number" step="0.01" min="0"')}
        ${field("daily_rate", "Standby pay per day, KES (days with no work)", "", 'type="number" step="0.01" min="0"')}
        ${field("commission_pct", "Commission (% of the garage's monthly profit)", "", 'type="number" step="0.01" min="0"')}
        <div class="f"><label for="f_emp_password">New password (leave blank to keep the old one)</label><input id="f_emp_password" name="new_password" type="password" autocomplete="new-password"></div>
      </div>
      <p class="muted">Labour comes from job cards.</p>
      <div class="actions"><button class="btn gold">Save changes</button></div>
    </form>
    <script>
    (function () {
      var sel = document.getElementById('f_employee_id');
      if (!sel) return;
      var form = document.getElementById('empEditForm');
      function fill() {
        var o = sel.selectedOptions[0]; if (!o) return;
        form.querySelector('[name=job_title]').value = o.dataset.title || '';
        document.getElementById('f_emp_access').value = o.dataset.access || 'none';
        form.querySelector('[name=monthly_salary]').value = o.dataset.salary || '0';
        form.querySelector('[name=daily_rate]').value = o.dataset.rate || '0';
        form.querySelector('[name=commission_pct]').value = o.dataset.comm || '0';
      }
      sel.addEventListener('change', fill); fill();
    })();
    </script>
  </div>
  <div class="panel"><div class="ph"><h2>Employees</h2><div class="spacer"></div><a href="/payroll">Open payroll</a></div>
    ${listFilters}
    ${listTable}
    <p class="muted" style="margin-top:10px">A person marked <b>no longer employed in the garage</b> stays on the list as a record, cannot sign in and does not show in the payroll picker. Old payslips are kept. A student or intern is marked not paid: they still sign in and mark attendance, but they are not on the payroll. Everyone can change their own password from <b>Change my password</b> in the menu.</p>
  </div>`;
  return html(await layout(ctx.user, "Employees", main, { path: ctx.url.pathname }));
}

async function addEmployee(ctx) {
  return (async () => {
    if (!isBoss(ctx.user)) return go("/employees", "", "Only the director or manager can add employees.");
    const f = await ctx.req.formData();
    const name = S(f, "name");
    const access = S(f, "needs_login") === "0" ? "none" : readAccess(f);
    if (access === "director" && ctx.user.role !== "director") return go("/employees", "", "Only a director can give someone Director access.");
    const needsLogin = access !== "none" ? 1 : 0;
    let username = S(f, "username").toLowerCase();
    if (!name) return go("/employees", "", "The name is needed.");
    if (needsLogin && (!username || !S(f, "password"))) return go("/employees", "", "A person who signs in needs a sign-in name and a password.");
    // A person with no login gets a name no one uses and a password no one knows.
    if (!username) username = `staff${Date.now().toString().slice(-7)}`;
    try {
      const paid = S(f, "paid") === "0" ? 0 : 1;
      const hash = Bun.password.hashSync(needsLogin ? S(f, "password") : crypto.randomUUID());
      const jobTitle = S(f, "job_title") || roleLabel(access);
      const role = needsLogin ? access : "none";
      // The first password comes from the manager, so the person chooses their own at the first sign-in.
      const info = await Q.run("INSERT INTO users (name, username, password_hash, role, job_title, active, paid, login, monthly_salary, daily_rate, commission_pct, phone, must_change) VALUES (?,?,?,?,?,1,?,?,?,?,?,?,?)", name, username, hash, role, jobTitle, paid, needsLogin, N(f, "monthly_salary"), N(f, "daily_rate"), N(f, "commission_pct"), S(f, "phone"), needsLogin);
      await L.log(ctx.user, "users", Number(info.id), "create", null, { name, username, job_title: jobTitle, access: role, paid, login: needsLogin });
      return go("/employees", `${name} added${paid ? " to the payroll" : " (not paid)"}${needsLogin ? "" : ", with no login"}.`);
    } catch { return go("/employees", "", "That sign-in name is already used. Pick another one."); }
  })();
}

// Manager changes a person's job title, access, rate or resets their password here.
async function updateEmployee(ctx) {
  return (async () => {
    if (!isBoss(ctx.user)) return go("/employees", "", "Only the director or manager can change employees.");
    const f = await ctx.req.formData();
    const id = Number(f.get("employee_id"));
    const u = await Q.get("SELECT * FROM users WHERE id=?", id);
    if (!u) return go("/employees", "", "That employee was not found.");
    const access = readAccess(f);
    // Director access stays with the director: only a director changes a director's login or gives Director access.
    if (u.role === "director" && ctx.user.role !== "director") return go("/employees", "", "Only a director can change a director's login.");
    if (access === "director" && ctx.user.role !== "director") return go("/employees", "", "Only a director can give someone Director access.");
    if (u.role === "director" && u.active && access !== "director" && (await Q.get("SELECT COUNT(*) c FROM users WHERE role='director' AND active=1")).c <= 1)
      return go("/employees", "", "One director login must stay. Make another person Director first.");
    const login = access === "none" ? 0 : 1;
    const jobTitle = S(f, "job_title");
    const pw = S(f, "new_password");
    await Q.run("UPDATE users SET job_title=?, role=?, login=?, monthly_salary=?, daily_rate=?, commission_pct=? WHERE id=?", jobTitle, access, login, N(f, "monthly_salary"), N(f, "daily_rate"), N(f, "commission_pct"), id);
    if (pw) {
      // A password set by the manager is a starting password: the person chooses their own at the next sign-in.
      await Q.run("UPDATE users SET password_hash=?, must_change=1 WHERE id=?", Bun.password.hashSync(pw), id);
      await Q.run("DELETE FROM sessions WHERE user_id=?", id);
    }
    if (!login) await Q.run("DELETE FROM sessions WHERE user_id=?", id);
    await L.log(ctx.user, "users", id, "edit", { job_title: u.job_title, role: u.role, login: u.login }, { job_title: jobTitle, role: access, login, password_reset: !!pw });
    return go("/employees", `${u.name} saved.${pw ? " The new password is ready for the next sign-in." : ""}`);
  })();
}

/* ---------------- change my password ---------------- */
async function passwordPage(req, ctx) {
  const forced = !!ctx.user.must_change;
  const main = `<div class="panel" style="max-width:520px"><div class="ph"><h2>${forced ? "Choose your own password" : "Change my password"}</h2></div>
    ${forced ? `<div class="flash">${Number(ctx.user.must_change) === 2 ? "Your password was written in a file that others may have seen." : "You are signed in with a starting password."} Choose your own password before you go on. Use at least 8 letters, numbers or signs.</div>` : ""}
    <form method="post" action="/password">
      <div class="f"><label for="f_current">Current password</label><input id="f_current" name="current" type="password" required autocomplete="current-password"></div>
      <div class="f"><label for="f_new">New password</label><input id="f_new" name="new_password" type="password" required autocomplete="new-password"></div>
      <div class="f"><label for="f_again">Type the new password again</label><input id="f_again" name="again" type="password" required autocomplete="new-password"></div>
      <div class="actions"><button class="btn gold">Save new password</button>${forced ? "" : `<a class="btn ghost" href="/">Cancel</a>`}</div>
    </form></div>`;
  return html(await layout(ctx.user, "Change my password", main));
}
async function savePassword(ctx) {
  return (async () => {
    const f = await ctx.req.formData();
    const current = String(f.get("current") || "");
    const next = String(f.get("new_password") || "");
    const again = String(f.get("again") || "");
    if (!Bun.password.verifySync(current, ctx.user.password_hash)) return go("/password", "", "The current password is not right.");
    if (next.length < 8) return go("/password", "", "Use at least 8 letters, numbers or signs for the new password.");
    if (next !== again) return go("/password", "", "The two new passwords are not the same.");
    if (next === current || DEFAULT_PASSWORDS.includes(next)) return go("/password", "", "Choose a new password, not the old or starting one.");
    await Q.run("UPDATE users SET password_hash=?, must_change=0 WHERE id=?", Bun.password.hashSync(next), ctx.user.id);
    // Every other place this person was signed in is signed out.
    const token = (String(ctx.req.headers.get("cookie") || "").match(/(?:^|;\s*)sid=([^;]+)/) || [])[1] || "";
    await Q.run("DELETE FROM sessions WHERE user_id=? AND token<>?", ctx.user.id, decodeURIComponent(token));
    await L.log(ctx.user, "users", ctx.user.id, "password", null, { name: ctx.user.name });
    return go("/", "Password changed. You are signed out everywhere else.");
  })();
}

// A student or intern stays an employee but is marked not paid, so payroll skips them.
async function setEmployeePaid(ctx) {
  return (async () => {
    if (!isBoss(ctx.user)) return go("/employees", "", "Only the director or manager can change employees.");
    const id = Number(ctx.params[0]);
    const u = await Q.get("SELECT * FROM users WHERE id=?", id);
    if (!u) return go("/employees", "", "That employee was not found.");
    const f = await ctx.req.formData();
    const paid = S(f, "paid") === "1" ? 1 : 0;
    await Q.run("UPDATE users SET paid=? WHERE id=?", paid, id);
    await L.log(ctx.user, "users", id, paid ? "pay" : "no_pay", { paid: u.paid }, { paid, name: u.name });
    return go("/employees", paid ? `${u.name} is on the payroll.` : `${u.name} is now marked not paid.`);
  })();
}

async function removeEmployee(ctx) {
  return (async () => {
    if (!isBoss(ctx.user)) return go("/employees", "", "Only the director or manager can remove employees.");
    const id = Number(ctx.params[0]);
    const u = await Q.get("SELECT * FROM users WHERE id=? AND active=1", id);
    if (!u) return go("/employees", "", "That employee was not found.");
    if (u.id === ctx.user.id) return go("/employees", "", "You cannot remove your own login.");
    if (u.role === "director" && ctx.user.role !== "director") return go("/employees", "", "Only a director can remove a director's login.");
    if (u.role === "director" && (await Q.get("SELECT COUNT(*) c FROM users WHERE role='director' AND active=1")).c <= 1)
      return go("/employees", "", "One director login must stay. Make another person Director first.");
    await Q.run("UPDATE users SET active=0 WHERE id=?", id);
    await Q.run("DELETE FROM sessions WHERE user_id=?", id);
    await L.log(ctx.user, "users", id, "remove", { active: 1 }, { active: 0, name: u.name });
    return go("/employees", `${u.name} is marked as no longer employed in the garage. The record is kept.`);
  })();
}

async function restoreEmployee(ctx) {
  return (async () => {
    if (!isBoss(ctx.user)) return go("/employees", "", "Only the director or manager can change employees.");
    const id = Number(ctx.params[0]);
    const u = await Q.get("SELECT * FROM users WHERE id=? AND active=0", id);
    if (!u) return go("/employees", "", "That employee was not found.");
    await Q.run("UPDATE users SET active=1 WHERE id=?", id);
    await L.log(ctx.user, "users", id, "restore", { active: 0 }, { active: 1, name: u.name });
    return go("/employees", `${u.name} works in the garage again.`);
  })();
}

/* ---------------- settings ---------------- */
async function settingsPage(req, ctx) {
  const s = await allSettings();
  // The logins, so the director or Support can make someone Director (an older database has no director yet).
  const logins = await Q.all("SELECT * FROM users WHERE active=1 AND login=1 AND role <> 'maintainer' ORDER BY role='director' DESC, name");
  const confirmName = (u) => esc(u.name).replace(/'/g, "");
  const directorRows = logins.map((u) => [u.name, u.username, roleLabel(u.role), { html: u.role === "director"
    ? `<form method="post" action="/settings/director" onsubmit="return confirm('Change ${confirmName(u)} from Director to Manager?')"><input type="hidden" name="user_id" value="${u.id}"><input type="hidden" name="access" value="${MANAGER}"><button class="btn ghost sm">Change to Manager</button></form>`
    : `<form method="post" action="/settings/director" onsubmit="return confirm('Make ${confirmName(u)} a Director? A director can change settings and reopen months.')"><input type="hidden" name="user_id" value="${u.id}"><input type="hidden" name="access" value="${DIRECTOR}"><button class="btn gold sm">Make Director</button></form>` }]);
  const directorCard = `<div class="card" id="director"><h2>Who is the director</h2>
    <p class="muted">The director sees and does everything, including Settings and reopening a closed month. A manager does everything else. At least one login must be a Director.</p>
    ${logins.length ? table(["Name", "Sign-in name", "Access", ""], directorRows) : `<p class="muted">No login yet. Add one in Employees.</p>`}
  </div>`;
  const main = `<form method="post" action="/settings"><div class="card"><h2>The garage, printed on every document</h2>
    <div class="row">${field("garage_name", "Name", s.garage_name)}${field("garage_phone", "Phone", s.garage_phone)}${field("garage_kra_pin", "KRA PIN", s.garage_kra_pin)}</div>
    ${area("garage_address", "Address", s.garage_address)}
    <div class="row">${field("garage_email", "Email (optional)", s.garage_email)}${field("garage_tagline", "Tagline", s.garage_tagline)}</div>
  </div>
  <div class="card"><h2>Paying us</h2>
    <div class="row">${field("mpesa_paybill", "M-Pesa paybill or till", s.mpesa_paybill)}${field("bank_name", "Bank", s.bank_name)}${field("bank_branch", "Branch", s.bank_branch)}${field("bank_account", "Account number", s.bank_account)}</div>
  </div>
  <div class="card"><h2>VAT</h2>
    <div class="row">${field("vat_rate", "VAT rate (%)", s.vat_rate, 'type="number" step="0.01"')}${field("default_valid_days", "Quotation valid for (days)", s.default_valid_days, 'type="number"')}${field("credit_approval_limit", "Credit note approval above (KES)", s.credit_approval_limit, 'type="number" step="0.01" min="0"')}</div>
    <p class="muted">A credit note above this value needs a director or manager. 0 means every credit note needs approval.</p>
    <p class="muted">The rate is stored here, not in the program, with the date it changed in the change log.</p>
  </div>
  <div class="card" id="reports"><h2>Director's reports by email</h2>
    ${area("report_emails", "Director's email for reports (one or more, separated by commas)", s.report_emails, 'rows="2"')}
    ${process.env.PUBLIC_URL ? `<p class="muted">Links in the emails open <b>${esc(process.env.PUBLIC_URL)}</b>.</p>` : field("public_url", "Web address of this system, for the link in the email (for example http://garage.netbird.cloud:8787)", s.public_url)}
    <p class="muted">${mailReady() ? `Emails are sent from <b>${esc(mailFrom())}</b>.` : viaRelay() ? "Email is not set up: MAIL_RELAY_KEY is missing on Render, so reports are saved but not emailed. HOSTING.md shows where it goes." : "Email is not set up on this computer, so reports are saved but not emailed. HOSTING-NETBIRD.md, step 4, shows how to give this computer the Gmail address and its app password."}</p>
  </div>
  <div class="actions"><button class="btn gold">Save settings</button></div></form>
  <form method="post" action="/settings/test-email" class="card"><h2>Check the email</h2>
    <p class="muted">Sends a short test email to the director's addresses saved above.</p>
    <button class="btn ghost">Send a test email</button></form>

  ${directorCard}

  <div class="card" id="backup"><h2>Backups</h2>
    <p>Last backup: <b>${s.last_backup_at ? esc(L.dateTime(s.last_backup_at)) : "never"}</b></p>
    <p><small>${esc(s.last_backup_note || "")}</small></p>
    ${Q.isPostgres ? "" : `<form method="post" action="/settings"><div class="row">
      ${field("backup_dir", "USB drive kept plugged in (folder)", s.backup_dir)}${field("backup_usb_dir", "USB drive kept away from the garage (folder)", s.backup_usb_dir)}</div>
      <div class="actions"><button class="btn ghost">Save folders</button></div></form>`}
    <form method="post" action="/settings/backup" style="margin-top:10px"><button class="btn">${Q.isPostgres ? "Email a backup now" : "Run a backup now"}</button></form>
    <p class="muted">${Q.isPostgres
      ? "Every night at 21:00 the system emails a file with every record to the garage Gmail. Keep those emails: HOSTING.md, \"Restoring a backup\", shows how to load one."
      : "The system makes the nightly copy itself at 21:00 while it is running. One copy stays on this computer; one goes to each folder above. HOSTING-NETBIRD.md, step 5, shows how Google Drive keeps a copy away from the shop."}</p>
  </div>`;
  return html(await layout(ctx.user, "Settings", main));
}

async function saveSettings(ctx) {
  return (async () => {
    if (!["director", "maintainer"].includes(ctx.user.role)) return go("/", "", "Only the director or Support can change settings.");
    const f = await ctx.req.formData();
    for (const k of ["garage_name", "garage_phone", "garage_kra_pin", "garage_address", "garage_email", "garage_tagline",
      "mpesa_paybill", "bank_name", "bank_branch", "bank_account", "vat_rate", "default_valid_days", "credit_approval_limit", "backup_dir", "backup_usb_dir"]) {
      if (f.has(k)) await setSetting(k, String(f.get(k)));
    }
    if (f.has("report_emails")) {
      const { good, bad } = parseAddresses(f.get("report_emails"));
      if (bad.length) return go("/settings", "", `These are not email addresses: ${bad.join(", ")}. Nothing was saved.`);
      await setSetting("report_emails", good.join(", "));
    }
    if (f.has("public_url")) {
      const u = String(f.get("public_url") || "").trim().replace(/\/+$/, "");
      if (u && !/^https?:\/\/[^\s/]+/.test(u)) return go("/settings", "", "The web address must start with https://");
      await setSetting("public_url", u);
    }
    if (f.has("vat_rate")) await L.log(ctx.user, "settings", null, "vat_rate", { vat_rate: await setting("vat_rate") }, { vat_rate: String(f.get("vat_rate")) });
    return go("/settings", "Settings saved.");
  })();
}

async function testEmail(ctx) {
  return (async () => {
    const to = parseAddresses(await setting("report_emails")).good;
    if (!to.length) return go("/settings", "", "Save the director's email address first.");
    if (!mailReady()) return go("/settings", "", mailMissing());
    try {
      const name = await setting("garage_name") || "My Garage";
      await sendMail({ to, fromName: name, subject: `${name}: test email`, text: "This is a test email from the garage system. The weekly and monthly reports will come from this address.",
        html: "<p style=\"font-family:Arial,sans-serif\">This is a test email from the garage system. The weekly and monthly reports will come from this address.</p>" });
      return go("/settings", `Test email sent to ${to.join(", ")}.`);
    } catch (e) {
      return go("/settings", "", `The test email was not sent: ${e.message}`);
    }
  })();
}

function manualBackup(ctx) {
  return (async () => {
    const r = await runBackup();
    return go("/settings", r.ok ? "Backup done." : "", r.ok ? "" : r.note);
  })();
}

// Settings: the director or Support makes someone Director, or changes a director to Manager.
// This is how an older database, which has no director yet, gets its first director.
async function setDirector(ctx) {
  return (async () => {
    if (!["director", "maintainer"].includes(ctx.user.role)) return go("/", "", "Only the director or Support can change settings.");
    const f = await ctx.req.formData();
    const u = await Q.get("SELECT * FROM users WHERE id=? AND active=1 AND login=1 AND role <> 'maintainer'", Number(f.get("user_id")));
    if (!u) return go("/settings", "", "That login was not found.");
    const access = S(f, "access") === DIRECTOR ? DIRECTOR : MANAGER;
    if (u.role === access) return go("/settings", `${u.name} is already ${access === DIRECTOR ? "a Director" : "a Manager"}.`);
    if (u.role === DIRECTOR && (await Q.get("SELECT COUNT(*) c FROM users WHERE role='director' AND active=1")).c <= 1)
      return go("/settings", "", "One director login must stay. Make another person Director first.");
    await Q.run("UPDATE users SET role=? WHERE id=?", access, u.id);
    await L.log(ctx.user, "users", u.id, "access", { role: u.role }, { role: access, name: u.name });
    return go("/settings", `${u.name} is now ${access === DIRECTOR ? "a Director" : "a Manager"}.`);
  })();
}

export const adminRoutes = [
  ["GET", /^\/payroll$/, payrollPage],
  ["GET", /^\/payroll\.csv$/, payrollCsv],
  ["POST", /^\/payroll\/run$/, (req, ctx) => runPayroll({ ...ctx, req })],
  ["POST", /^\/payroll\/day$/, (req, ctx) => recordDayPay({ ...ctx, req })],
  ["POST", /^\/payroll\/day\/(\d+)\/delete$/, (req, ctx) => deleteDayPay({ ...ctx, req })],
  ["GET", /^\/payroll\/payslip\/(\d+)$/, payslip],
  ["GET", /^\/payroll\/payslip\/(\d+)\/edit$/, payslipEdit],
  ["POST", /^\/payroll\/payslip\/(\d+)\/edit$/, (req, ctx) => savePayslip({ ...ctx, req })],
  ["POST", /^\/payroll\/payslip\/(\d+)\/delete$/, (req, ctx) => deletePayslip({ ...ctx, req })],
  ["GET", /^\/employees$/, employeesPage],
  ["GET", /^\/employees\.csv$/, employeesCsv],
  ["POST", /^\/employees\/new$/, (req, ctx) => addEmployee({ ...ctx, req })],
  ["POST", /^\/employees\/update$/, (req, ctx) => updateEmployee({ ...ctx, req })],
  ["POST", /^\/employees\/(\d+)\/pay$/, (req, ctx) => setEmployeePaid({ ...ctx, req })],
  ["POST", /^\/employees\/(\d+)\/remove$/, (req, ctx) => removeEmployee({ ...ctx, req })],
  ["POST", /^\/employees\/(\d+)\/restore$/, (req, ctx) => restoreEmployee({ ...ctx, req })],
  ["GET", /^\/attendance$/, attendancePage],
  ["GET", /^\/attendance\.csv$/, attendanceCsv],
  ["POST", /^\/attendance$/, (req, ctx) => saveAttendanceEntry({ ...ctx, req })],
  ["GET", /^\/reports\/tech-pay\.csv$/, techPayCsv],
  ["GET", /^\/reports\/tech-pay$/, techPayReport],
  ["GET", /^\/reports\/([a-z]+)\.csv$/, (req, ctx) => csvReport(req, ctx, ctx.params[0])],
  ["GET", /^\/reports$/, reportMenu],
  ["GET", /^\/reports\/income$/, incomeReport],
  ["GET", /^\/reports\/vat$/, vatReport],
  ["GET", /^\/reports\/attendance$/, attendanceReport],
  ["GET", /^\/reports\/sales$/, salesReport],
  ["GET", /^\/reports\/unpaid$/, unpaidReport],
  ["GET", /^\/reports\/jobprofit$/, jobProfitReport],
  ["GET", /^\/reports\/expenses$/, expenseReport],
  ["GET", /^\/reports\/statements$/, statementPicker],
  ["POST", /^\/reports\/close-month$/, (req, ctx) => closeMonth({ ...ctx, req })],
  ["POST", /^\/reports\/reopen-month$/, (req, ctx) => reopenMonth({ ...ctx, req })],
  ["GET", /^\/settings$/, settingsPage],
  ["POST", /^\/settings$/, (req, ctx) => saveSettings({ ...ctx, req })],
  ["POST", /^\/settings\/test-email$/, (req, ctx) => testEmail({ ...ctx, req })],
  ["POST", /^\/settings\/backup$/, (req, ctx) => manualBackup({ ...ctx, req })],
  ["POST", /^\/settings\/director$/, (req, ctx) => setDirector({ ...ctx, req })],
  ["GET", /^\/password$/, passwordPage],
  ["POST", /^\/password$/, (req, ctx) => savePassword({ ...ctx, req })],
];
