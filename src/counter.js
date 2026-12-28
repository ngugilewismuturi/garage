// Front counter: dashboard, customers, quotations, invoices, receipts, notes, release notes.
import { nextDayNumber, setting, PHOTOS_ON } from "./db.js";
import * as Q from "./dbx.js";
import * as L from "./lib.js";
import { layout, table, esc, field, area, sel, customerSelect, lineEditor, vatToggle, statusPill, CHECK_ITEMS, checklistBoxes, roleLabel } from "./views.js";
import { renderDoc } from "./docs.js";
import { isBoss, can } from "./access.js";
import { promisesDueToday } from "./debts.js";
import { weekOf } from "./listkit.js";
import { S, N, flag, go, readLines, upsertVehicle, customers, vehicles, addCustomerCode } from "./util.js";

const show = (p, msg, err) => go(p, msg, err);

/* ---------------- dashboard ---------------- */
const kpi = (label, value, note, icon, tone = "", href = "") => {
  const inner = `<div class="txt"><div class="k">${esc(label)}</div><div class="v">${value}</div><div class="s">${esc(note)}</div></div><div class="ico ${tone}">${icon}</div>`;
  return href ? `<a class="kpi" href="${href}" style="text-decoration:none;color:inherit">${inner}</a>` : `<div class="kpi">${inner}</div>`;
};

const lastDays = (n) => Array.from({ length: n }, (_, i) => L.addDays(L.today(), i - n + 1));

// Sunday to Saturday of the week that has just ended (the same weeks as the director's weekly report).
function lastWeekRange() {
  return weekOf(L.addDays(weekOf(L.today()).from, -1));
}

// Sunday of this week up to today.
function thisWeekRange() {
  return { from: weekOf(L.today()).from, to: L.today() };
}

// What came through the shop between two dates.
async function spanTotals(from, to) {
  return {
    invoices: await Q.get("SELECT COUNT(*) c, COALESCE(SUM(subtotal),0) v FROM docs WHERE kind='invoice' AND voided=0 AND doc_date BETWEEN ? AND ?", from, to),
    quotations: (await Q.get("SELECT COUNT(*) c FROM docs WHERE kind='quotation' AND doc_date BETWEEN ? AND ?", from, to)).c,
    jobs: (await Q.get("SELECT COUNT(*) c FROM docs WHERE kind='jobcard' AND doc_date BETWEEN ? AND ?", from, to)).c,
    reports: (await Q.get("SELECT COUNT(*) c FROM docs WHERE kind='workreport' AND doc_date BETWEEN ? AND ?", from, to)).c,
    cars: (await Q.get("SELECT COUNT(*) c FROM docs WHERE kind='intake' AND doc_date BETWEEN ? AND ?", from, to)).c,
  };
}

function barChart(series) {
  const max = Math.max(1, ...series.map((s) => s.value));
  const base = 124, height = 86, step = 78, left = 34, width = 26;
  const bars = series.map((s, i) => {
    const h = Math.round((s.value / max) * height);
    const x = left + i * step;
    return `<rect class="bar${s.value ? " on" : ""}" x="${x}" y="${base - (h || 1)}" width="${width}" height="${h || 1}" rx="4"/>` +
      `<text class="lbl" x="${x + width / 2}" y="${base + 17}" text-anchor="middle">${esc(s.label)}</text>`;
  }).join("");
  return `<svg class="chart" viewBox="0 0 584 158" role="img">
    <line class="axis" x1="18" y1="${base}" x2="574" y2="${base}"/>
    <line class="axis" x1="18" y1="38" x2="574" y2="38" stroke-dasharray="2 4"/>
    ${bars}</svg>`;
}

function donutChart(parts, centre, caption) {
  const total = parts.reduce((a, p) => a + p.value, 0);
  const C = 2 * Math.PI * 45;
  let off = 0;
  const segs = parts.map((p) => {
    const len = total ? (p.value / total) * C : 0;
    const seg = `<circle class="seg" cx="60" cy="60" r="45" stroke="${p.color}" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-off}" transform="rotate(-90 60 60)"/>`;
    off += len;
    return seg;
  }).join("");
  const legend = parts.map((p) => `<div><span><span class="sw" style="background:${p.color}"></span>${esc(p.label)}</span><b>${p.value}</b></div>`).join("");
  return `<div class="donut-wrap"><svg class="donut" viewBox="0 0 120 120" role="img">
    <circle class="seg" cx="60" cy="60" r="45" stroke="#eef0f7"/>${segs}
    <text x="60" y="57" text-anchor="middle" style="font-size:15px;font-weight:800">${esc(centre)}</text>
    <text x="60" y="71" text-anchor="middle" class="lbl" style="font-size:8px">${esc(caption)}</text>
  </svg><div class="legend">${legend}</div></div>`;
}

async function invoiceSplit() {
  const ym = L.today().slice(0, 7);
  let paid = 0, part = 0, unpaid = 0;
  for (const t of (await L.invoiceMoney("d.voided=0 AND substr(d.doc_date,1,7)=?", [ym])).values()) {
    if (t.balance <= 0.004) paid++;
    else if (t.paid > 0.004) part++;
    else unpaid++;
  }
  return [
    { label: "Paid", value: paid, color: "#1c7c3c" },
    { label: "Part paid", value: part, color: "#3b5bdb" },
    { label: "Unpaid", value: unpaid, color: "#f2b705" },
  ];
}

async function recentTable(rows) {
  if (!rows.length) return `<p class="muted">No papers yet. Create the first one from the buttons above.</p>`;
  const names = new Map();
  for (const d of rows) if (d.customer_id) names.set(d.customer_id, (await L.customer(d.customer_id))?.name || "Individual");
  return table(["Number", "Document", "Date", "Customer", "Amount"], rows.map((d) => [
    { html: `<a href="/doc/${d.kind}/${d.id}">${esc(d.number)}</a>` }, L.DOC_TITLE[d.kind] || d.kind,
    L.longDate(d.doc_date), names.get(d.customer_id) || "Individual", L.fmt(d.total)]));
}

async function dashboard(req, ctx) {
  const user = ctx.user;
  const t = L.today();
  const ym = t.slice(0, 7);
  const days = lastDays(7);
  const boss = isBoss(user);
  const isEngineer = user.role === "mechanic";

  const salesToday = await Q.get("SELECT COALESCE(SUM(subtotal),0) v, COUNT(*) c FROM docs WHERE kind='invoice' AND voided=0 AND doc_date=?", t);
  const monthSales = (await Q.get("SELECT COALESCE(SUM(subtotal),0) v FROM docs WHERE kind='invoice' AND voided=0 AND substr(doc_date,1,7)=?", ym)).v;
  const openQ = (await Q.get(`SELECT COUNT(*) c FROM docs WHERE kind='quotation' AND status <> 'lost'
    AND NOT EXISTS (SELECT 1 FROM docs i WHERE i.kind='invoice' AND i.parent_id = docs.id AND i.voided=0)`)).c;
  const unpaid = [...(await L.invoiceMoney("d.voided=0")).values()].reduce((a, t) => (t.balance > 0.004 ? a + t.balance : a), 0);
  const payToday = await Q.all("SELECT status, COALESCE(SUM(total),0) v FROM docs WHERE kind='receipt' AND voided=0 AND doc_date=? GROUP BY status", t);
  const lowStock = (await Q.get("SELECT COUNT(*) c FROM parts WHERE active=1 AND stock <= reorder_level")).c;
  const pendingCredits = boss ? await Q.get("SELECT COUNT(*) c, COALESCE(SUM(total),0) v FROM docs WHERE kind='credit' AND status='pending'") : { c: 0, v: 0 };
  // A report made by itself shows here until the manager opens it.
  const newReports = boss ? await Q.all("SELECT id, kind, title FROM saved_reports WHERE opened_at IS NULL AND how='scheduled' ORDER BY id DESC LIMIT 3") : [];
  const reportBanner = newReports.map((r) => `<div class="warn">New ${r.kind} report ready: <a href="/reports/saved/${r.id}">${esc(r.title)}</a></div>`).join("");
  const pendingBanner = pendingCredits.c ? `<div class="warn">${pendingCredits.c} credit note(s) worth KES ${L.fmt(pendingCredits.v)} wait for your approval. <a href="/approvals">Open approvals</a></div>` : "";
  const canSeeDebts = boss || user.role === "cashier";
  const promisesToday = canSeeDebts ? await promisesDueToday(t) : [];
  const KIND_WORD = { call: "Phone call", visit: "Visit", message: "Message", promise: "Promise", other: "Other" };
  const promisePanel = canSeeDebts ? `<div class="panel"><div class="ph"><h2>Promises due today</h2><div class="spacer"></div><a href="/debts?filter=followup">Open Debts</a></div>${promisesToday.length ? `<ul class="mini-list">${promisesToday.map((n) => `<li><span><a href="/debts/${n.customer_id}">${esc(n.customer_name)}</a>${n.invoice_number ? ` · ${esc(n.invoice_number)}` : ""}<br><small>${esc(KIND_WORD[n.kind] || n.kind)}${n.promised_on ? ` · promised ${L.longDate(n.promised_on)}` : ""}${n.next_follow_up ? ` · follow up ${L.longDate(n.next_follow_up)}` : ""}${n.note ? ` · ${esc(n.note.slice(0, 90))}` : ""}</small></span><span class="amt">${Number(n.promised_amount) ? `KES ${L.fmt(n.promised_amount)}` : ""}</span></li>`).join("")}</ul>` : `<p class="muted">No promises or follow-ups due today.</p>`}</div>` : "";

  let kpis = "", panels = "", quick = "", weeklyPanel = "", monthPanel = "";

  if (isEngineer) {
    const reports = (await Q.get("SELECT COUNT(*) c FROM docs WHERE kind='workreport' AND substr(doc_date,1,7)=?", ym)).c;
    const worked = (await Q.get("SELECT COUNT(DISTINCT d.id) c FROM docs d JOIN jobcard_costs c ON c.jobcard_id=d.id WHERE d.kind='jobcard' AND c.kind='labour' AND c.worker_id=? AND substr(d.doc_date,1,7)=?", user.id, ym)).c;
    const vehicles = (await Q.get("SELECT COUNT(DISTINCT vehicle_id) c FROM docs WHERE kind='workreport' AND substr(doc_date,1,7)=?", ym)).c;
    const present = (await Q.get("SELECT COUNT(*) c FROM attendance WHERE user_id=? AND present=1 AND substr(day,1,7)=?", user.id, ym)).c;
    const absent = (await Q.get("SELECT COUNT(*) c FROM attendance WHERE user_id=? AND present=0 AND substr(day,1,7)=?", user.id, ym)).c;
    const series = [];
    for (const d of days) series.push({
      label: new Date(`${d}T00:00:00`).toLocaleDateString("en-GB", { weekday: "narrow" }),
      value: (await Q.get("SELECT COUNT(*) c FROM docs WHERE kind='workreport' AND doc_date=?", d)).c,
    });
    const reportsRecent = await Q.all("SELECT * FROM docs WHERE kind='workreport' ORDER BY id DESC LIMIT 6");
    const rrHtml = [];
    for (const d of reportsRecent) {
      const reg = (await L.vehicle(d.vehicle_id))?.reg_no || "—";
      const cname = (await L.customer(d.customer_id))?.name || "Individual";
      const jcNo = (await L.getDoc(d.jobcard_id, "jobcard"))?.number || "";
      rrHtml.push(`<li><span><a href="/work-reports/${d.id}">${esc(d.number)}</a> · ${esc(reg)}<br><small>${esc(cname)} · ${L.longDate(d.doc_date)}</small></span><span class="amt">${esc(jcNo)}</span></li>`);
    }
    kpis = kpi("Work reports this month", reports, "jobs written up and signed", "✔", "g") +
        kpi("Job cards worked on this month", worked, "with your labour on them", "◷", "") +
        kpi("Vehicles worked on", vehicles, "different vehicles", "⛭", "y") +
        kpi("Days present", present, `${absent} day(s) marked absent`, "▦", "r");
    panels = `<div class="two">
      <div class="panel"><div class="ph"><h2>Work reports, last 7 days</h2><div class="spacer"></div><small>${reports} this month</small></div>${barChart(series)}</div>
      <div class="panel"><div class="ph"><h2>My attendance, ${esc(ym)}</h2></div>${donutChart([{ label: "Present", value: present, color: "#1c7c3c" }, { label: "Absent", value: absent, color: "#f2b705" }], String(present), "days present")}</div>
    </div>
    <div class="panel"><div class="ph"><h2>Latest work and incident reports</h2><div class="spacer"></div><a href="/work-reports">All reports</a></div>
      ${reportsRecent.length ? `<ul class="mini-list">${rrHtml.join("")}</ul>` : `<p class="muted">No work reports yet.</p>`}
    </div>`;
    quick = `<a class="gold" href="/work-reports/new">Write a work report</a><a href="/attendance">Log attendance</a><a href="/parts">Find a part</a><a href="/work-reports">My reports</a>`;
  } else if (boss) {
    const jobCosts = (await Q.get("SELECT COALESCE(SUM(c.qty*c.unit_cost),0) v FROM jobcard_costs c JOIN docs j ON j.id=c.jobcard_id WHERE substr(j.doc_date,1,7)=? AND j.kind='jobcard'", ym)).v;
    const staffPay = (await Q.get("SELECT COALESCE(SUM(total - labour),0) v FROM wages WHERE substr(period_end,1,7)=?", ym)).v;
    const expenses = (await Q.get("SELECT COALESCE(SUM(net),0) v FROM expenses WHERE substr(exp_date,1,7)=?", ym)).v;
    const gross = L.r2(monthSales - jobCosts);
    const profit = L.r2(gross - staffPay - expenses);
    const reports = (await Q.get("SELECT COUNT(*) c FROM docs WHERE kind='workreport' AND substr(doc_date,1,7)=?", ym)).c;
    const presentToday = (await Q.get("SELECT COUNT(*) c FROM attendance WHERE day=? AND present=1", t)).c;
    const people = (await Q.get("SELECT COUNT(*) c FROM users WHERE active=1")).c;
    const series = [];
    for (const d of days) series.push({
      label: new Date(`${d}T00:00:00`).toLocaleDateString("en-GB", { weekday: "narrow" }),
      value: (await Q.get("SELECT COALESCE(SUM(subtotal),0) v FROM docs WHERE kind='invoice' AND voided=0 AND doc_date=?", d)).v,
    });
    kpis = kpi("Sales this month", `KES ${L.fmt0(monthSales)}`, "invoiced, without VAT", "₭", "") +
      kpi("Gross profit", `KES ${L.fmt0(gross)}`, "after job costs", "↑", "g") +
      kpi("Money owed to us", `KES ${L.fmt0(unpaid)}`, "on unpaid invoices – open Debts", "!", "y", "/debts") +
      kpi("Open quotations", openQ, "not yet invoiced", "◫", "r");
    const split = await invoiceSplit();
    panels = `<div class="two">
      <div class="panel"><div class="ph"><h2>Sales, last 7 days</h2><div class="spacer"></div><small>without VAT</small></div>${barChart(series)}</div>
      <div class="panel"><div class="ph"><h2>Invoices this month</h2><div class="spacer"></div><a href="/invoices">All invoices</a></div>${donutChart(split, String(split.reduce((a, p) => a + p.value, 0)), "invoices")}</div>
    </div>
    <div class="panel"><div class="ph"><h2>Latest papers</h2><div class="spacer"></div><a href="/invoices">Invoices</a></div>
      ${await recentTable(await Q.all("SELECT * FROM docs WHERE kind IN ('invoice','quotation','receipt') ORDER BY id DESC LIMIT 8"))}
    </div>`;
    const wkNow = thisWeekRange();
    const wkThen = lastWeekRange();
    const now = await spanTotals(wkNow.from, wkNow.to);
    const before = await spanTotals(wkThen.from, wkThen.to);
    const change = before.invoices.v > 0 ? Math.round(((now.invoices.v - before.invoices.v) / before.invoices.v) * 100) : 0;
    const cell = (label, value, note) => `<div><div class="muted" style="font-size:12px">${esc(label)}</div><b style="font-size:19px">${value}</b><br><small>${esc(note)}</small></div>`;
    const monthCars = (await Q.get("SELECT COUNT(*) c FROM docs WHERE kind='intake' AND substr(doc_date,1,7)=?", ym)).c;
    const monthJobs = (await Q.get("SELECT COUNT(*) c FROM docs WHERE kind='jobcard' AND substr(doc_date,1,7)=?", ym)).c;
    weeklyPanel = `<div class="panel"><div class="ph"><h2>This week, ${esc(L.shortDate(wkNow.from))} – ${esc(L.shortDate(wkNow.to))}</h2><div class="spacer"></div><small>Last week: KES ${L.fmt0(before.invoices.v)}</small><a href="/reports/weekly">Weekly report</a></div>
      <div class="grid g4">${cell("Cars registered", now.cars, "at the front desk")}${cell("Sales, without VAT", `KES ${L.fmt0(now.invoices.v)}`, `${now.invoices.c} invoice(s), ${change >= 0 ? "+" : ""}${change}% on last week`)}${cell("Quotations", now.quotations, "prices sent out")}${cell("Job cards", now.jobs, `${now.reports} work report(s)`)}</div></div>`;
    monthPanel = `<div class="panel"><div class="ph"><h2>This month, ${esc(new Date(`${ym}-01T00:00:00`).toLocaleDateString("en-GB", { month: "long", year: "numeric" }))}</h2><div class="spacer"></div><a href="/reports/income">Income statement</a></div>
      <div class="grid g4">${cell("Sales, without VAT", `KES ${L.fmt0(monthSales)}`, "invoiced this month")}${cell("Gross profit", `KES ${L.fmt0(gross)}`, "after job costs")}${cell("Net profit", `KES ${L.fmt0(profit)}`, "after staff pay and running costs")}${cell("Invoices issued", (await Q.get("SELECT COUNT(*) c FROM docs WHERE kind='invoice' AND voided=0 AND substr(doc_date,1,7)=?", ym)).c, `${L.fmt0(expenses)} running costs`)}${cell("Cars registered", monthCars, "this month")}${cell("Job cards", monthJobs, "jobs costed")}${cell("Work reports", reports, "jobs written up")}${cell("Stock to re-order", `${lowStock} part(s)`, "at or below the re-order level")}</div>
      <p class="muted" style="margin:12px 0 0">Job costs KES ${L.fmt0(jobCosts)} · staff pay KES ${L.fmt0(staffPay)} · running costs KES ${L.fmt0(expenses)}</p></div>`;
    quick = `<a class="gold" href="/registrations/new">Register a car</a><a href="/job-cards/new">New job card</a><a href="/reports/weekly">Weekly report</a><a href="/payroll">Payroll</a>${can(user.role, "settings") ? `<a href="/settings">Settings</a>` : ""}`;
  } else if (user.role === "cashier") {
    const openQv = (await Q.get(`SELECT COALESCE(SUM(total),0) v FROM docs WHERE kind='quotation' AND status <> 'lost'
      AND NOT EXISTS (SELECT 1 FROM docs i WHERE i.kind='invoice' AND i.parent_id = docs.id AND i.voided=0)`)).v;
    const payTotal = payToday.reduce((a, p) => a + p.v, 0);
    const series = [];
    for (const d of days) series.push({
      label: new Date(`${d}T00:00:00`).toLocaleDateString("en-GB", { weekday: "narrow" }),
      value: (await Q.get("SELECT COALESCE(SUM(subtotal),0) v FROM docs WHERE kind='invoice' AND voided=0 AND doc_date=?", d)).v,
    });
    const mine = await Q.all("SELECT * FROM docs WHERE kind IN ('quotation','invoice') AND user_id=? ORDER BY id DESC LIMIT 6", user.id);
    const mineHtml = [];
    for (const d of mine) {
      const cname = (await L.customer(d.customer_id))?.name || "Individual";
      mineHtml.push(`<li><span><a href="/${d.kind === "invoice" ? "invoices" : "quotations"}/${d.id}">${esc(d.number)}</a> · ${esc(cname)}<br><small>${L.DOC_TITLE[d.kind]} · ${L.longDate(d.doc_date)}</small></span><span class="amt">${L.fmt(d.total)}</span></li>`);
    }
    kpis = kpi("Open quotations", openQ, `worth KES ${L.fmt0(openQv)}`, "◫", "") +
      kpi("Invoiced today", `KES ${L.fmt0(salesToday.v)}`, `${salesToday.c} invoice(s)`, "₭", "g") +
      kpi("Payments confirmed today", `KES ${L.fmt0(payTotal)}`, `${payToday.length} method(s)`, "✓", "y") +
      kpi("Unpaid invoices", `KES ${L.fmt0(unpaid)}`, "still owed to us – open Debts", "!", "r", "/debts");
    const split = await invoiceSplit();
    panels = `<div class="two">
      <div class="panel"><div class="ph"><h2>Sales, last 7 days</h2><div class="spacer"></div><small>without VAT</small></div>${barChart(series)}</div>
      <div class="panel"><div class="ph"><h2>Invoices this month</h2><div class="spacer"></div><a href="/invoices">All invoices</a></div>${donutChart(split, String(split.reduce((a, p) => a + p.value, 0)), "invoices")}</div>
    </div>
    <div class="panel"><div class="ph"><h2>My latest quotations and invoices</h2><div class="spacer"></div><a href="/quotations">Quotations</a> · <a href="/invoices">Invoices</a></div>
      ${mine.length ? `<ul class="mini-list">${mineHtml.join("")}</ul>` : `<p class="muted">Nothing yet. Start with a quotation or an invoice.</p>`}
    </div>`;
    quick = `<a class="gold" href="/registrations/new">Register a car</a><a href="/invoices">Take a payment</a><a href="/quotations">Quotations</a><a href="/customers">Customers</a><a href="/parts">Parts</a>`;
  } else {
    // Store keeper and support: a dashboard with no money figures.
    kpis = kpi("Signed in as", esc(roleLabel(user.role)), user.name, "◫", "");
    quick = `<a class="gold" href="/parts">Find a part</a><a href="/password">Change my password</a>`
      + (user.role === "storekeeper" ? `<a href="/expenses">Expenses</a><a href="/customers">Customers</a>` : "")
      + (user.role === "maintainer" ? `<a href="/settings">Settings</a>` : "");
    panels = `<div class="panel"><div class="ph"><h2>Your pages</h2></div>
      <p class="muted">Use the menu to open the pages your login is allowed to see. Ask the manager if you need another page.</p></div>`;
  }

  const main = `<div class="kpis">${kpis}</div><div class="quick">${quick}</div>${reportBanner}${pendingBanner}${promisePanel}${weeklyPanel}${monthPanel}${panels}`;
  return new Response(await layout(user, "Dashboard", main, { path: "/" }), { headers: { "content-type": "text/html; charset=utf-8" } });
}

/* ---------------- customers ---------------- */
async function customerForm(req, ctx) {
  const c = ctx.params[0] ? await Q.get("SELECT * FROM customers WHERE id=?", Number(ctx.params[0])) : null;
  const main = `<div class="card"><form method="post" action="${c ? `/customers/${c.id}/edit` : "/customers/new"}">
    <div class="row">${field("name", "Name (leave blank for Individual)", c?.name)}${field("phone", "Phone", c?.phone)}</div>
    <div class="row">${field("email", "Email", c?.email)}${field("kra_pin", "KRA PIN (for businesses)", c?.kra_pin)}</div>
    ${area("address", "Address", c?.address)}
    <div class="row">
      <div class="f"><label><input type="checkbox" name="is_business" id="isBusiness" value="1" ${c?.is_business ? "checked" : ""} style="width:auto" onchange="document.getElementById('orderBox').style.display=this.checked?'':'none'"> Business (KRA PIN prints on documents)</label></div>
      ${field("credit_days", "Credit days (0 for individuals; for example 30 for organisations)", c?.credit_days ?? 0, 'type="number" min="0" step="1"')}
    </div>
    <div id="orderBox" style="display:${c?.is_business ? "" : "none"}">
      <div class="f"><label><input type="checkbox" name="needs_order" value="1" ${c?.needs_order ? "checked" : ""} style="width:auto"> This organisation sends an order (LPO or requisition) before we invoice</label></div>
    </div>
    ${area("note", "Note", c?.note)}
    <div class="actions"><button class="btn gold">${c ? "Save changes" : "Add customer"}</button><a class="btn ghost" href="/customers">Cancel</a></div>
  </form></div>`;
  return new Response(await layout(ctx.user, c ? `Customer: ${c.name}` : "New customer", main), { headers: { "content-type": "text/html; charset=utf-8" } });
}

async function customerShow(req, ctx) {
  const c = await Q.get("SELECT * FROM customers WHERE id=?", Number(ctx.params[0]));
  if (!c) return show("/customers", "", "Customer not found");
  const vs = await Q.all("SELECT * FROM vehicles WHERE customer_id=? ORDER BY reg_no", c.id);
  const docs = await Q.all("SELECT * FROM docs WHERE customer_id=? AND kind IN ('quotation','invoice','receipt','credit','debit','release') ORDER BY id DESC LIMIT 20", c.id);
  // What the customer owes: unpaid balances only, the same as the Customers list and the Debts page.
  const bal = [...(await L.invoiceMoney("d.voided=0 AND d.customer_id=?", [c.id])).values()].reduce((a, t) => (t.balance > 0.004 ? a + t.balance : a), 0);
  const vsRows = [];
  for (const v of vs) {
    const lists = await Q.all("SELECT * FROM docs WHERE kind='checklist' AND vehicle_id=? ORDER BY id DESC LIMIT 1", v.id);
    vsRows.push([v.reg_no, v.make_model, L.fmt(v.mileage).replace(".00", ""),
      { html: lists.length
        ? `<a href="/checklists/${lists[0].id}">${esc(lists[0].number)}</a> · <a href="/checklists/new?vehicle=${v.id}&customer=${c.id}">add</a>`
        : `<a href="/checklists/new?vehicle=${v.id}&customer=${c.id}">Add checklist</a>` }]);
  }
  const main = `<div class="grid g2">
    <div class="card"><h2>Details</h2>
      <p><b>${esc(c.name)}</b><br>${esc(c.address || "").replace(/\n/g, "<br>")}<br>${esc(c.phone || "")}<br>${c.kra_pin ? `KRA PIN ${esc(c.kra_pin)}` : ""}</p>
      <p>Account ${esc(c.code || "—")} · ${c.is_business ? "Organisation" : "Individual"} · Credit days ${Number(c.credit_days) || 0} · Balance owed <b>KES ${L.fmt(bal)}</b></p>
      <div class="actions"><a class="btn ghost sm" href="/customers/${c.id}/edit">Edit</a>
        <a class="btn gold sm" href="/invoices/new?customer=${c.id}">New invoice</a>
        <a class="btn ghost sm" href="/debts/${c.id}">Debts</a></div>
    </div>
    <div class="card"><h2>Statement</h2>
      <p class="muted">Pick what to show and the dates, then open the statement.</p>
      <form method="get" action="/customers/${c.id}/statement" style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end">
        <div class="f"><label for="f_type">Type</label><select id="f_type" name="type">
          <option value="account">Account statement</option>
          <option value="invoices">Invoices</option>
          <option value="receipts">Receipts</option>
          <option value="quotations">Quotations</option>
        </select></div>
        <div class="f"><label>From</label><input type="date" name="from"></div>
        <div class="f"><label>To</label><input type="date" name="to"></div>
        <button class="btn ghost sm" type="submit">Open statement</button>
      </form>
    </div>
    <div class="card"><h2>Vehicles</h2>${table(["Registration", "Make and model", "Mileage", "Checklist"], vsRows)}</div>
  </div>
  <div class="card"><h2>Documents</h2>${table(["Number", "Document", "Date", "Total", ""], docs.map((d) => [
    { html: `<a href="/doc/${d.kind}/${d.id}">${esc(d.number)}</a>` }, L.DOC_TITLE[d.kind], L.longDate(d.doc_date), L.fmt(d.total), ""]))}</div>
  ${await workHistory(c)}`;
  return new Response(await layout(ctx.user, c.name, main), { headers: { "content-type": "text/html; charset=utf-8" } });
}

// One Statement box on the customer page opens the paper for the chosen type and dates.
function customerStatement(req, ctx) {
  const id = Number(ctx.params[0]);
  const type = ctx.url.searchParams.get("type") || "account";
  const from = ctx.url.searchParams.get("from") || "2000-01-01";
  const to = ctx.url.searchParams.get("to") || L.today();
  if (type === "account") return go(`/doc/statement/${id}?from=${from}&to=${to}`);
  const kind = ["invoices", "receipts", "quotations"].includes(type) ? type.slice(0, -1) : "invoice";
  return go(`/doc/collective/${id}?type=${kind}&from=${from}&to=${to}`);
}

// Every repair and service done for one client, so a company account can be reviewed in one place.
async function workHistory(c) {
  const jobs = await Q.all("SELECT * FROM docs WHERE customer_id=? AND kind='jobcard' ORDER BY id DESC LIMIT 100", c.id);
  const reports = await Q.all("SELECT * FROM docs WHERE customer_id=? AND kind='workreport' ORDER BY id DESC LIMIT 100", c.id);
  const invs = await Q.all("SELECT * FROM docs WHERE customer_id=? AND kind='invoice' AND voided=0 ORDER BY id DESC LIMIT 100", c.id);
  const spent = invs.reduce((a, d) => a + d.subtotal, 0);
  const costOf = new Map((await Q.all("SELECT c.jobcard_id, COALESCE(SUM(c.qty*c.unit_cost),0) v FROM jobcard_costs c JOIN docs j ON j.id=c.jobcard_id WHERE j.customer_id=? GROUP BY c.jobcard_id", c.id)).map((r) => [r.jobcard_id, r.v]));
  const invById = new Map((await Q.all("SELECT * FROM docs WHERE kind='invoice' AND customer_id=?", c.id)).map((d) => [d.id, d]));
  const cost = jobs.reduce((a, j) => a + (costOf.get(j.id) || 0), 0);
  const regMap = new Map((await Q.all("SELECT id, reg_no FROM vehicles")).map((v) => [v.id, v.reg_no]));
  const rows = jobs.map((j) => {
    const r = reports.find((x) => x.jobcard_id === j.id);
    const jc = costOf.get(j.id) || 0;
    const inv = invById.get(j.invoice_id) || null;
    return [L.shortDate(j.doc_date), regMap.get(j.vehicle_id) || "—",
      { html: `<a href="/job-cards/${j.id}">${esc(j.number)}</a>` },
      j.note || "—", L.fmt(jc), inv ? L.fmt(inv.subtotal) : "—",
      { html: r ? `<a href="/work-reports/${r.id}">${esc(r.number)}</a>` : `<span class="muted">—</span>` }];
  });
  return `<div class="card"><h2>Work done for this client</h2>
    <p class="muted">${jobs.length} job card(s) · ${reports.length} work report(s) · ${invs.length} invoice(s)</p>
    <div class="grid g3" style="margin-bottom:10px">
      <div><div class="muted" style="font-size:12px">Work billed, without VAT</div><b style="font-size:19px">KES ${L.fmt0(spent)}</b></div>
      <div><div class="muted" style="font-size:12px">Job cost</div><b style="font-size:19px">KES ${L.fmt0(cost)}</b></div>
      <div><div class="muted" style="font-size:12px">Margin</div><b style="font-size:19px">KES ${L.fmt0(spent - cost)}</b></div>
    </div>
    ${rows.length ? table(["Date", "Vehicle", "Job card", "Work done", "Job cost", "Billed", "Work report"], rows) : `<p class="muted">No repair or service recorded for this client yet.</p>`}
    <p class="muted" style="margin-top:10px">The same list is on the printed statement.</p></div>`;
}

/* ---------------- quotations ---------------- */

async function quotationForm(req, ctx) {
  const id = ctx.params[0] ? Number(ctx.params[0]) : 0;
  const d = id ? await L.getDoc(id, "quotation") : null;
  const lines = d ? await L.getLines("quotation", id) : null;
  const custId = Number(ctx.url.searchParams.get("customer")) || d?.customer_id;
  const vehId = Number(ctx.url.searchParams.get("vehicle")) || d?.vehicle_id;
  const intakeId = Number(ctx.url.searchParams.get("intake")) || d?.intake_id || 0;
  const veh = await L.vehicle(vehId) || await L.vehicle(d?.vehicle_id);
  const valid = d?.valid_until || L.addDays(L.today(), Number(L.num((await Q.get("SELECT value FROM settings WHERE key='default_valid_days'"))?.value) || 14));
  const main = `<form method="post" action="${d ? `/quotations/${id}/edit` : "/quotations"}">
    <input type="hidden" name="intake_id" value="${intakeId || ""}">
    <div class="card"><h2>Customer and vehicle</h2>
      ${customerSelect(await customers(), custId, await vehicles(), veh, d?.mileage)}
      <div class="row">${field("doc_date", "Date", d?.doc_date || L.today(), 'type="date" required')}${field("valid_until", "Valid until", valid, 'type="date"')}</div>
      ${area("complaint", "Customer's complaint", d?.complaint)}
    </div>
    <div class="card"><h2>Lines</h2>${await lineEditor(lines)}</div>
    ${await vatToggle(d || {})}
    <div class="card"><h2>Note printed on the quotation</h2>${area("note", "Note (optional)", d?.note)}</div>
    <div class="actions"><button class="btn gold">${d ? "Save changes" : "Create quotation"}</button><a class="btn ghost" href="/quotations">Cancel</a></div>
  </form>`;
  return new Response(await layout(ctx.user, d ? `Edit ${d.number}` : "New quotation", main), { headers: { "content-type": "text/html; charset=utf-8" } });
}

async function saveQuotation(ctx, isNew) {
  const f = await ctx.req.formData();
  const cust = Number(f.get("customer_id")) || null;
  const vid = await upsertVehicle(f, cust);
  const fields = {
    doc_date: S(f, "doc_date"), valid_until: S(f, "valid_until"), customer_id: cust, vehicle_id: vid,
    intake_id: Number(f.get("intake_id")) || null,
    mileage: N(f, "mileage"), complaint: S(f, "complaint"), note: S(f, "note"),
    vat_on: flag(f, "vat_on"), vat_reason: S(f, "vat_reason"), user_id: ctx.user.id, status: "sent",
  };
  const lines = await readLines(f);
  if (isNew) {
    const id = await L.createDoc("quotation", fields, lines);
    await L.log(ctx.user, "quotation", id, "create", null, fields);
    const cq = await L.customer(cust);
    if (cq?.is_business) { await L.ensureOrderRow(await L.getDoc(id, "quotation"), cq); await L.syncQuotationStatus(id); }
    return show(`/quotations/${id}`, "Quotation created.");
  }
  const id = Number(ctx.params[0]);
  const old = await L.getDoc(id, "quotation");
  if (!await L.canEditSoft(ctx.user, old)) return show(`/quotations/${id}`, "", "This month is closed, or you cannot edit this quotation.");
  await L.log(ctx.user, "quotation", id, "edit", { lines: await L.getLines("quotation", id), ...old }, fields);
  await Q.tx(async () => {
    await Q.run(`UPDATE docs SET doc_date=?, valid_until=?, customer_id=?, vehicle_id=?, mileage=?, complaint=?, note=?, vat_on=?, vat_reason=?, updated_at=datetime('now') WHERE id=? AND kind='quotation'`, fields.doc_date, fields.valid_until, cust, vid, fields.mileage, fields.complaint, fields.note, fields.vat_on, fields.vat_reason, id);
    await L.saveLines("quotation", id, lines);
    await L.storeTotals("quotation", id);
  });
  const cq2 = await L.customer(cust);
  if (cq2?.is_business) await L.syncQuotationStatus(id);
  return show(`/quotations/${id}`, "Quotation saved.");
}

async function quotationShow(req, ctx) {
  const id = Number(ctx.params[0]);
  const d = await L.getDoc(id, "quotation");
  if (!d) return show("/quotations", "", "Quotation not found");
  const t = await L.totalsOf("quotation", id);
  const invoices = await Q.all("SELECT * FROM docs WHERE kind='invoice' AND parent_id=? AND voided=0 ORDER BY id", id);
  const intake = d.intake_id ? await L.getDoc(d.intake_id, "intake") : null;
  const cust = await L.customer(d.customer_id);
  const isBiz = !!cust?.is_business;
  let order = null, orderSt = null;
  if (isBiz) { await L.syncQuotationStatus(id); order = await L.ensureOrderRow(d, cust); orderSt = await L.orderStatus(d, order); }
  const main = `<div class="grid g2">
    <div class="card"><h2>${esc(d.number)}</h2>
      <p>${esc((await L.customer(d.customer_id))?.name || "Individual")} · ${esc((await L.vehicle(d.vehicle_id))?.reg_no || "—")}</p>
      ${intake ? `<p>Car code <b>${esc(intake.number)}</b></p>` : ""}
      <p>${L.longDate(d.doc_date)} · valid until ${L.longDate(d.valid_until)}</p>
      <p>Total <b>KES ${L.fmt(t.total)}</b> ${d.vat_on ? "" : `<span class="pill">No VAT: ${esc(d.vat_reason)}</span>`}</p>
      <p>Status: ${statusPill(d.status)} ${d.approved_how ? `<small>Approved ${esc(d.approved_how)}</small>` : ""}</p>
      <div class="actions">
        <a class="btn gold" href="/doc/quotation/${id}">Print / Save PDF</a>
        <a class="btn ghost" href="/quotations/${id}/edit">Edit</a>
        <a class="btn ghost" href="/invoices/new?quotation=${id}">Make an invoice</a>
      </div>
      ${!isBiz && d.status === "sent" ? `<form method="post" action="/quotations/${id}/approve" style="margin-top:14px">
        <div class="row">${sel("approved_how", "Approved how", ["in person", "by phone", "on WhatsApp", "by insurer LPO"], "in person")}
        ${field("approved_by", "Approved by / LPO number", "")}</div>
        <button class="btn">Mark approved</button></form>` : ""}
      ${isBiz ? orderBox(id, order, orderSt, cust, d, t, invoices) : ""}
      ${invoices.length ? `<p><small>Invoices: ${invoices.map((r) => `<a href="/invoices/${r.id}">${esc(r.number)}</a>`).join(", ")}</small></p>` : ""}
    </div>
    <div class="card"><h2>Lines</h2>${table(["Description", "Type", "Qty", "Unit price", "Amount"], t.lines.map((l) => [l.description, l.kind, String(l.qty), L.fmt(l.unit_price), L.fmt(l.amount)]))}
      <p style="margin-top:10px">Subtotal ${L.fmt(t.subtotal)} · VAT ${L.fmt(t.vat)} · <b>Total ${L.fmt(t.total)}</b></p>
    </div>
  </div>`;
  return new Response(await layout(ctx.user, d.number, main), { headers: { "content-type": "text/html; charset=utf-8" } });
}

async function approveQuotation(ctx) {
  const id = Number(ctx.params[0]);
  const d = await L.getDoc(id, "quotation");
  if (!d) return show("/quotations", "", "Quotation not found.");
  const f = await ctx.req.formData();
  await Q.tx(async () => {
    await Q.run("UPDATE docs SET status='approved', approved_how=?, approved_by=? WHERE id=? AND kind='quotation'", S(f, "approved_how"), S(f, "approved_by"), id);
    await L.log(ctx.user, "quotation", id, "approve", { status: d.status }, { how: S(f, "approved_how") });
  });
  return show(`/quotations/${id}`, "Quotation marked approved.");
}

/* ---------------- invoices ---------------- */
async function invoiceForm(req, ctx) {
  const id = Number(ctx.params[0] || 0);
  const d = id ? await L.getDoc(id, "invoice") : null;
  if (id && !d) return show("/invoices", "", "Invoice not found.");
  if (d && !await L.canEditMoney(ctx.user, d)) return show(`/invoices/${id}`, "", "You cannot edit this invoice now. Only the manager account can change an invoice more than 24 hours old.");
  const qid = Number(ctx.url.searchParams.get("quotation")) || d?.parent_id || 0;
  const q = qid ? await L.getDoc(qid, "quotation") : null;
  const order = qid ? await Q.get("SELECT * FROM orders WHERE quotation_id=?", qid) : null;
  const custId = d?.customer_id || Number(ctx.url.searchParams.get("customer")) || q?.customer_id || null;
  const lines = d ? await L.getLines("invoice", id) : q ? await L.getLines("quotation", qid) : null;
  const intakeId = Number(ctx.url.searchParams.get("intake")) || d?.intake_id || q?.intake_id || 0;
  const qOpts = [];
  for (const x of await Q.all("SELECT * FROM docs WHERE kind='quotation' ORDER BY id DESC LIMIT 100")) {
    const qn = (await L.customer(x.customer_id))?.name || "";
    qOpts.push(`<option value="${x.id}"${x.id === qid ? " selected" : ""}>${esc(x.number)} · ${esc(qn)}</option>`);
  }
  const main = `<form method="post" action="${d ? `/invoices/${id}/edit` : "/invoices"}">
    <input type="hidden" name="intake_id" value="${intakeId || ""}">
    <div class="card"><h2>Customer and vehicle</h2>
      ${customerSelect(await customers(), custId, await vehicles(), await L.vehicle(d?.vehicle_id || q?.vehicle_id), d?.mileage)}
      <div class="row">${field("doc_date", "Date", d?.doc_date || L.today(), 'type="date" required')}
      ${field("due_on", "Payment due", d?.due_on || "On collection")}
      ${field("requisition_no", "Requisition No.", d?.requisition_no || order?.requisition_no || "")}
      ${field("order_no", "Your order (LPO) No.", d?.order_no || order?.order_no || "")}
      <div class="f"><label>Quotation</label><select name="parent_id"><option value="">— none —</option>
        ${qOpts.join("")}
      </select></div></div>
      ${area("complaint", "Complaint on the job (prints on the invoice)", d?.complaint || q?.complaint)}
      ${(q && (await L.customer(q.customer_id))?.needs_order && !(order && (order.order_no || ["ordered","invoiced","paid"].includes(order.status))) && isBoss(ctx.user)) ? `<div class="card" style="margin:10px 0"><h3 style="font-size:16px">Continue without an order</h3><p class="muted">This organisation normally sends an order first. Tick to invoice without one and give a reason (logged).</p><label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="continue_without_order" value="1" style="width:auto"> Continue without an order</label><div class="row">${field("continue_reason", "Reason", "")}</div></div>` : ""}
    </div>
    <div class="card"><h2>Lines</h2>${await lineEditor(lines)}</div>
    ${await vatToggle(d || q || {})}
    <div class="card"><h2>Note printed on the invoice</h2>${area("note", "Note (optional)", d?.note)}</div>
    <div class="actions"><button class="btn gold">${d ? "Save invoice" : "Create invoice"}</button>
      <a class="btn ghost" href="${d ? `/invoices/${id}` : "/invoices"}">Cancel</a>
      ${d ? `<a class="btn ghost" href="/release-notes/new?invoice=${id}">Release note</a>` : ""}</div>
  </form>`;
  return new Response(await layout(ctx.user, d ? `Edit ${d.number}` : "New invoice", main), { headers: { "content-type": "text/html; charset=utf-8" } });
}

async function saveInvoice(ctx, isNew) {
  const f = await ctx.req.formData();
  const cust = Number(f.get("customer_id")) || null;
  const back = isNew ? "/invoices/new" : `/invoices/${ctx.params[0]}/edit`;
  if (!cust) return show(back, "", "Choose a customer first.");
  const vid = await upsertVehicle(f, cust);
  const fields = {
    doc_date: S(f, "doc_date"), due_on: S(f, "due_on"), customer_id: cust, vehicle_id: vid, mileage: N(f, "mileage"),
    intake_id: Number(f.get("intake_id")) || null,
    complaint: S(f, "complaint"), note: S(f, "note"), parent_id: Number(f.get("parent_id")) || null,
    vat_on: flag(f, "vat_on"), vat_reason: S(f, "vat_reason"), user_id: ctx.user.id, status: "open",
    requisition_no: S(f, "requisition_no"), order_no: S(f, "order_no"),
  };
  const parentQuote = fields.parent_id ? await L.getDoc(fields.parent_id, "quotation") : null;
  fields.intake_id = Number(f.get("intake_id")) || parentQuote?.intake_id || null;
  const orderRow = parentQuote ? await Q.get("SELECT * FROM orders WHERE quotation_id=?", parentQuote.id) : null;
  if (orderRow) {
    if (!fields.requisition_no) fields.requisition_no = orderRow.requisition_no || "";
    if (!fields.order_no) fields.order_no = orderRow.order_no || "";
  }
  // Stop invoicing a needs_order customer with no order, unless manager continues with a reason.
  const custObj = await L.customer(cust);
  if (isNew && parentQuote && custObj?.is_business && custObj?.needs_order) {
    const hasOrder = !!(orderRow && (orderRow.order_no || ["ordered","invoiced","paid"].includes(orderRow.status)));
    if (!hasOrder) {
      if (!(isBoss(ctx.user) && f.get("continue_without_order") === "1")) {
        return show(back, "", "This organisation sends an order (LPO or requisition) before we invoice. Record the order on the quotation first.");
      }
      const reason = S(f, "continue_reason");
      if (!reason) return show(back, "", "Give a reason for continuing without an order.");
      fields._continue_reason = reason;
    }
  }
  const lines = await readLines(f);
  if (!lines.length) return show(back, "", "Add at least one line.");
  if (await L.monthClosed(fields.doc_date)) return show("/invoices", "", "That month is closed. Use a date in the open month.");
  const id = isNew ? await L.createDoc("invoice", fields, lines) : Number(ctx.params[0]);
  if (!isNew) {
    const old = await L.getDoc(id, "invoice");
    if (!await L.canEditMoney(ctx.user, old)) return show(`/invoices/${id}`, "", "More than 24 hours have passed. Only the manager account can change this invoice.");
    const oldParent = old.parent_id;
    await L.log(ctx.user, "invoice", id, "edit", { lines: await L.getLines("invoice", id), total: old.total }, { lines, total: null });
    await Q.tx(async () => {
      await Q.run(`UPDATE docs SET doc_date=?, due_on=?, customer_id=?, vehicle_id=?, mileage=?, complaint=?, note=?, parent_id=?, vat_on=?, vat_reason=?, requisition_no=?, order_no=?, updated_at=datetime('now') WHERE id=? AND kind='invoice'`, fields.doc_date, fields.due_on, cust, vid, fields.mileage, fields.complaint, fields.note, fields.parent_id, fields.vat_on, fields.vat_reason, fields.requisition_no, fields.order_no, id);
      await L.saveLines("invoice", id, lines);
      await L.storeTotals("invoice", id);
    });
    await L.syncQuotationStatus(oldParent);
    await L.syncQuotationStatus(fields.parent_id);
    await L.syncInvoiceQuotation(id);
  } else {
    await L.log(ctx.user, "invoice", id, "create", null, { number: (await L.getDoc(id, "invoice")).number });
    if (fields._continue_reason) await L.log(ctx.user, "invoice", id, "create_without_order", null, { quotation: parentQuote?.number, reason: fields._continue_reason });
    await L.syncQuotationStatus(fields.parent_id);
    await L.syncInvoiceQuotation(id);
  }
  return show(`/invoices/${id}`, isNew ? "Invoice created." : "Invoice saved. The change is logged.");
}

async function invoiceShow(req, ctx) {
  const id = Number(ctx.params[0]);
  const d = await L.getDoc(id, "invoice");
  if (!d) return show("/invoices", "", "Invoice not found");
  const t = await L.totalsOf("invoice", id);
  const receipts = await Q.all("SELECT * FROM docs WHERE kind='receipt' AND invoice_id=? AND voided=0 ORDER BY id", id);
  const notes = await Q.all("SELECT * FROM docs WHERE kind IN ('credit','debit') AND invoice_id=? AND (voided=0 OR status='pending') ORDER BY id", id);
  const editable = await L.canEditMoney(ctx.user, d);
  const main = `<div class="grid g2">
    <div class="card"><h2>${esc(d.number)} ${statusPill(await L.invoiceStatus(id))}</h2>
      <p>${esc((await L.customer(d.customer_id))?.name || "Individual")} · ${esc((await L.vehicle(d.vehicle_id))?.reg_no || "—")}</p>
      <p>${L.longDate(d.doc_date)} · ${d.vat_on ? `VAT at ${await L.vatRate()}%` : `No VAT: ${esc(d.vat_reason)}`}</p>
      <p>Total <b>KES ${L.fmt(t.total)}</b> · Paid ${L.fmt(t.paid)} · Balance <b>${L.fmt(t.balance)}</b></p>
      ${d.requisition_no || d.order_no ? `<p>${d.order_no ? `Your order (LPO) No. <b>${esc(d.order_no)}</b>` : ""} ${d.requisition_no ? `· Requisition No. <b>${esc(d.requisition_no)}</b>` : ""}</p>` : ""}
      <div class="actions">
        <a class="btn gold" href="/doc/invoice/${id}">Print / Save PDF</a>
        ${editable ? `<a class="btn ghost" href="/invoices/${id}/edit">Edit</a>` : `<span class="pill">Only the manager can edit after 24 hours</span>`}
        <a class="btn ghost" href="/release-notes/new?invoice=${id}">Release note</a>
        <a class="btn ghost" href="/job-cards/new?invoice=${id}">Job card</a>
        ${(isBoss(ctx.user) || ctx.user.role === "cashier") ? `<a class="btn ghost" href="/invoices/${id}/note?type=credit">Credit note</a><a class="btn ghost" href="/invoices/${id}/note?type=debit">Debit note</a>` : ""}
      </div>
      ${d.voided ? `<p><b>This invoice is void.</b></p>` : t.balance > 0.004 ? `
      <hr style="border:none;border-top:1px solid #e2e2e2;margin:14px 0">
      <h3>Confirm a payment</h3>
      <form method="post" action="/invoices/${id}/pay" onsubmit="if(!confirm('Confirm this payment? Make sure the amount and method are right.')) return false; var b=this.querySelector('button'); if(b) b.disabled=true; return true;">
        <div class="row">${field("amount", "Amount", t.balance, 'type="number" step="0.01" required')}${field("pay_date", "Date", L.today(), 'type="date" required')}
        ${sel("method", "Method", ["cash", "mpesa", "card", "bank"], "mpesa", { mpesa: "M-Pesa", bank: "Bank" })}${field("ref", "M-Pesa or bank code", "")}</div>
        <button class="btn">Confirm payment</button>
      </form>` : `<p><b>Paid in full.</b></p>`}
    </div>
    <div class="card"><h2>Lines</h2>${table(["Description", "Type", "Qty", "Unit price", "Amount"], t.lines.map((l) => [l.description, L.KIND_LABEL[l.kind] || l.kind, String(l.qty), L.fmt(l.unit_price), L.fmt(l.amount)]))}
      <p style="margin-top:10px">Subtotal ${L.fmt(t.subtotal)} · VAT ${L.fmt(t.vat)} · <b>Total ${L.fmt(t.total)}</b></p>
      <h3>Payments and notes <a class="btn ghost sm" href="/doc/collective/${d.customer_id}?type=receipt">All payments receipt</a></h3>
      ${receipts.length || notes.length ? table(["Number", "Date", "Amount", ""], [...receipts.map((r) => [{ html: `<a href="/doc/receipt/${r.id}">${esc(r.number)}</a>` }, L.longDate(r.doc_date), `−${L.fmt(r.total)}`,
        isBoss(ctx.user) ? { html: `<form method="post" action="/docs/receipt/${r.id}/void" onsubmit="return confirm('Void this receipt? It keeps its number.')" style="display:inline"><button class="btn danger sm">Void</button></form>` } : ""]),
        ...notes.map((r) => {
          const pending = r.status === "pending";
          const actions = pending
            ? `<span class="pill open">Pending</span> <a class="btn ghost sm" href="/doc/${r.kind}/${r.id}/edit">Edit</a>${isBoss(ctx.user) ? ` <form method="post" action="/approvals/${r.id}/approve" onsubmit="return confirm('Approve this credit note now? It will reduce the invoice.')" style="display:inline"><button class="btn gold sm">Approve</button></form> <form method="post" action="/approvals/${r.id}/reject" onsubmit="return confirm('Reject this credit note?')" style="display:inline"><button class="btn danger sm">Reject</button></form>` : ""}`
            : ((isBoss(ctx.user) || ctx.user.role === "cashier") ? `<a class="btn ghost sm" href="/doc/${r.kind}/${r.id}/edit">Edit</a> <form method="post" action="/docs/${r.kind}/${r.id}/void" onsubmit="return confirm('Void this note? It keeps its number.')" style="display:inline"><button class="btn danger sm">Void</button></form>` : "");
          return [{ html: `<a href="/doc/${r.kind}/${r.id}">${esc(r.number)}</a>` }, L.longDate(r.doc_date), pending ? L.fmt(r.total) : `${r.kind === "credit" ? "−" : "+"}${L.fmt(r.total)}`, { html: actions }];
        })]) : `<p class="muted">None yet.</p>`}
      ${isBoss(ctx.user) && await L.canEditMoney(ctx.user, d) && !d.voided ? `<form method="post" action="/invoices/${id}/void" style="margin-top:10px" onsubmit="return confirm('Void this invoice? It keeps its number and prints as VOID.')"><button class="btn danger sm">Void invoice</button></form>` : ""}
    </div>
  </div>`;
  return new Response(await layout(ctx.user, d.number, main), { headers: { "content-type": "text/html; charset=utf-8" } });
}

async function takePayment(ctx) {
  return (async () => {
    const id = Number(ctx.params[0]);
    const d = await L.getDoc(id, "invoice");
    if (!d) return show("/invoices", "", "Invoice not found.");
    if (d.voided) return show(`/invoices/${id}`, "", "This invoice is void. Take no payment on it.");
    if (!(isBoss(ctx.user) || ctx.user.role === "cashier")) return show(`/invoices/${id}`, "", "Only a director, manager or the sales person can take a payment.");
    const t = await L.totalsOf("invoice", id);
    if (t.balance <= 0.004) return show(`/invoices/${id}`, "", "This invoice is already paid in full. No payment to take.");
    const recent = await Q.get("SELECT id FROM docs WHERE kind='receipt' AND invoice_id=? AND voided=0 AND created_at >= datetime('now','-1 minute')", id);
    if (recent) return show(`/invoices/${id}`, "", "A payment was just recorded on this invoice. Check the list before taking another.");
    const f = await ctx.req.formData();
    const amount = N(f, "amount");
    if (amount <= 0) return show(`/invoices/${id}`, "", "Enter the amount received.");
    const method = S(f, "method") || "mpesa";
    const payDate = S(f, "pay_date") || L.today();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(payDate)) return show(`/invoices/${id}`, "", "Choose the payment date.");
    if (await L.monthClosed(payDate)) return show(`/invoices/${id}`, "", "That month is closed. Use a payment date in the open month.");
    const rid = await Q.tx(async () => {
      const rid = await L.createDoc("receipt", {
        doc_date: payDate, customer_id: d.customer_id, vehicle_id: d.vehicle_id,
        invoice_id: id, status: method, ref: S(f, "ref"), approved_by: ctx.user.name, user_id: ctx.user.id,
        note: "", vat_on: 1,
      }, []);
      await Q.run("UPDATE docs SET total = ?, subtotal = ? WHERE id = ? AND kind='receipt'", amount, amount, rid);
      await L.log(ctx.user, "receipt", rid, "create", null, { invoice: d.number, amount, method });
      return rid;
    });
    await L.syncInvoiceQuotation(id);
    return show(`/doc/receipt/${rid}`, "Payment confirmed.");
  })();
}

async function voidInvoice(ctx) {
  return (async () => {
    const id = Number(ctx.params[0]);
    const d = await L.getDoc(id, "invoice");
    if (!d) return show("/invoices", "", "Invoice not found.");
    if (!isBoss(ctx.user) || await L.monthClosed(d.doc_date)) return show(`/invoices/${id}`, "", "Only a director or manager can void this invoice.");
    await Q.tx(async () => {
      await Q.run("UPDATE docs SET voided = 1, status = 'void' WHERE id = ? AND kind='invoice'", id);
      await L.syncQuotationStatus(d.parent_id);
      await L.log(ctx.user, "invoice", id, "void", { voided: 0 }, { voided: 1 });
    });
    await L.syncInvoiceQuotation(id);
    return show(`/invoices/${id}`, "Invoice voided. It keeps its number.");
  })();
}

async function voidDoc(ctx) {
  return (async () => {
    const kind = ctx.params[0];
    const id = Number(ctx.params[1]);
    const d = await L.getDoc(id, kind);
    if (!d) return show("/invoices", "", "Document not found.");
    const canVoid = kind === "credit" || kind === "debit"
      ? (isBoss(ctx.user) || ctx.user.role === "cashier")
      : isBoss(ctx.user);
    if (!canVoid) return show(`/invoices/${d.invoice_id || ""}`, "", "Only a director or manager can void this.");
    if (await L.monthClosed(d.doc_date)) return show(`/invoices/${d.invoice_id || ""}`, "", "That month is closed.");
    await Q.tx(async () => {
      await Q.run("UPDATE docs SET voided = 1, status = 'void' WHERE id = ? AND kind = ?", id, kind);
      await L.log(ctx.user, kind, id, "void", { voided: 0 }, { voided: 1 });
    });
    return show(d.invoice_id ? `/invoices/${d.invoice_id}` : "/invoices", `${kind} voided. It keeps its number.`);
  })();
}

function noteForm(req, ctx) {
  return (async () => {
    const id = Number(ctx.params[0]);
    const type = (ctx.url.searchParams.get("type") || "credit") === "debit" ? "debit" : "credit";
    const inv = await L.getDoc(id, "invoice");
    if (!inv) return show("/invoices", "", "Invoice not found.");
    if (!(isBoss(ctx.user) || ctx.user.role === "cashier")) return show(`/invoices/${id}`, "", "Only a director, manager or sales person can issue a credit or debit note.");
    const main = `<form method="post" action="/invoices/${id}/note?type=${type}" onsubmit="if(!confirm('Issue this ${type} note now? Check the lines first.')) return false; var b=this.querySelector('button'); if(b) b.disabled=true; return true;">
      <div class="card"><h2>${type === "credit" ? "Credit note" : "Debit note"} on ${esc(inv.number)}</h2>
        <p class="muted">${esc((await L.customer(inv.customer_id))?.name || "")} · invoice total ${L.fmt(inv.total)} · issued ${L.longDate(inv.doc_date)}</p>
        ${area("note", "Reason", type === "credit" ? "Parts returned unused after the invoice was issued." : "")}
        ${await lineEditor([{ qty: 1, vat_on: inv.vat_on }])}
      </div>
      <div class="actions"><button class="btn gold">Issue ${type} note</button><a class="btn ghost" href="/invoices/${id}">Cancel</a></div>
    </form>`;
    return new Response(await layout(ctx.user, "Credit or debit note", main), { headers: { "content-type": "text/html; charset=utf-8" } });
  })();
}

async function createNote(ctx) {
  return (async () => {
    const id = Number(ctx.params[0]);
    const type = (ctx.url.searchParams.get("type") || "credit") === "debit" ? "debit" : "credit";
    const inv = await L.getDoc(id, "invoice");
    if (!inv || !(isBoss(ctx.user) || ctx.user.role === "cashier")) return show(`/invoices/${id}`, "", "Only a director, manager or sales person can issue a note.");
    if (inv.voided) return show(`/invoices/${id}`, "", "This invoice is void. Issue no note on it.");
    const f = await ctx.req.formData();
    const lines = await readLines(f);
    if (!lines.length) return show(`/invoices/${id}/note?type=${type}`, "", "Add at least one line.");
    // Guard against an accidental double submit of the same note.
    const recent = await Q.get("SELECT id FROM docs WHERE kind=? AND invoice_id=? AND voided=0 AND created_at >= datetime('now','-1 minute')", type, id);
    if (recent) return show(`/invoices/${id}`, "", "A note was just issued on this invoice. Check the list before issuing another.");
    const today = L.today();
    if (await L.monthClosed(today)) return show(`/invoices/${id}`, "", "This month is closed.");
    const total = (await L.calcLines(lines, inv.vat_on)).total;
    const limit = Number(await setting("credit_approval_limit") || 0);
    const needsApproval = type === "credit" && !isBoss(ctx.user) && total > limit;
    const nid = await Q.tx(async () => {
      const nid = await L.createDoc(type, {
        doc_date: today, customer_id: inv.customer_id, vehicle_id: inv.vehicle_id, invoice_id: id,
        note: S(f, "note"), vat_on: inv.vat_on, vat_reason: inv.vat_reason,
        approved_by: needsApproval ? "" : (type === "credit" ? (isBoss(ctx.user) ? ctx.user.name : "Auto-approved: under limit") : "Manager account"),
        status: needsApproval ? "pending" : "issued", user_id: ctx.user.id,
      }, lines);
      if (needsApproval) await Q.run("UPDATE docs SET voided=1 WHERE id=? AND kind=?", nid, type);
      await L.log(ctx.user, type, nid, "create", null, { invoice: inv.number, total: (await L.getDoc(nid, type)).total, pending: needsApproval });
      return nid;
    });
    await L.syncInvoiceQuotation(id);
    return show(`/doc/${type}/${nid}`, needsApproval ? "Credit note saved. It waits for the manager to approve it." : `${type === "credit" ? "Credit" : "Debit"} note issued.`);
  })();
}

async function noteEditForm(req, ctx) {
  const kind = ctx.params[0];
  const id = Number(ctx.params[1]);
  const d = await L.getDoc(id, kind);
  if (!d) return show("/invoices", "", "Note not found.");
  if (!(isBoss(ctx.user) || ctx.user.role === "cashier")) return show(d.invoice_id ? `/invoices/${d.invoice_id}` : "/invoices", "", "Only a director, manager or sales person can edit a note.");
  if (await L.monthClosed(d.doc_date)) return show(d.invoice_id ? `/invoices/${d.invoice_id}` : "/invoices", "", "That month is closed.");
  if (d.voided && d.status !== "pending") return show(d.invoice_id ? `/invoices/${d.invoice_id}` : "/invoices", "", "This note is void. It cannot be edited.");
  const lines = await L.getLines(kind, id);
  const title = kind === "credit" ? "Credit note" : "Debit note";
  const inv = await L.getDoc(d.invoice_id, "invoice");
  const main = `<form method="post" action="/doc/${kind}/${id}/edit" onsubmit="if(!confirm('Save changes to this ${title.toLowerCase()}?')) return false; var b=this.querySelector('button'); if(b) b.disabled=true; return true;">
    <div class="card"><h2>Edit ${esc(title)} ${esc(d.number)}</h2>
      <p class="muted">${esc((await L.customer(d.customer_id))?.name || "Individual")}${inv ? ` · on invoice ${esc(inv.number)}` : ""} · issued ${L.longDate(d.doc_date)}</p>
      ${area("note", "Reason", d.note)}
    </div>
    <div class="card"><h2>Lines</h2>${await lineEditor(lines, { vatOn: d.vat_on !== 0 })}</div>
    <div class="actions"><button class="btn gold">Save changes</button><a class="btn ghost" href="/doc/${kind}/${id}">Cancel</a></div>
  </form>`;
  return new Response(await layout(ctx.user, `Edit ${d.number}`, main), { headers: { "content-type": "text/html; charset=utf-8" } });
}

async function saveNote(ctx) {
  const kind = ctx.params[0];
  const id = Number(ctx.params[1]);
  const d = await L.getDoc(id, kind);
  if (!d) return show("/invoices", "", "Note not found.");
  if (!(isBoss(ctx.user) || ctx.user.role === "cashier")) return show(d.invoice_id ? `/invoices/${d.invoice_id}` : "/invoices", "", "Only a director, manager or sales person can edit a note.");
  if (await L.monthClosed(d.doc_date)) return show(d.invoice_id ? `/invoices/${d.invoice_id}` : "/invoices", "", "That month is closed.");
  if (d.voided && d.status !== "pending") return show(d.invoice_id ? `/invoices/${d.invoice_id}` : "/invoices", "", "This note is void. It cannot be edited.");
  const f = await ctx.req.formData();
  const lines = await readLines(f);
  if (!lines.length) return show(`/doc/${kind}/${id}/edit`, "", "Add at least one line.");
  const noteText = S(f, "note");
  const oldLines = await L.getLines(kind, id);
  await Q.tx(async () => {
    await Q.run("UPDATE docs SET note=?, updated_at=datetime('now') WHERE id=? AND kind=?", noteText, id, kind);
    await L.saveLines(kind, id, lines);
    await L.storeTotals(kind, id);
    await L.log(ctx.user, kind, id, "edit", { note: d.note, lines: oldLines }, { note: noteText, lines });
  });
  return show(`/doc/${kind}/${id}`, `${kind === "credit" ? "Credit" : "Debit"} note saved.`);
}

/* ---------------- credit notes waiting for manager approval ---------------- */
async function approvalsPage(req, ctx) {
  if (!isBoss(ctx.user)) return go("/", "", "Only a director or manager can approve credit notes.");
  const limit = Number(await setting("credit_approval_limit") || 0);
  const rows = await Q.all("SELECT c.*, u.name AS made_by FROM docs c LEFT JOIN users u ON u.id=c.user_id WHERE c.kind='credit' AND c.status='pending' ORDER BY c.id");
  const body = [];
  for (const d of rows) {
    const inv = await L.getDoc(d.invoice_id, "invoice");
    body.push([{ html: `<a href="/doc/credit/${d.id}">${esc(d.number)}</a>` }, L.longDate(d.doc_date), esc((await L.customer(d.customer_id))?.name || "Individual"), esc(inv?.number || "—"), L.fmt(d.total), esc(d.made_by || "—"),
      { html: `<form method="post" action="/approvals/${d.id}/approve" onsubmit="return confirm('Approve this credit note? It will reduce the invoice.')" style="display:inline"><button class="btn gold sm">Approve</button></form> <form method="post" action="/approvals/${d.id}/reject" onsubmit="return confirm('Reject this credit note?')" style="display:inline"><button class="btn danger sm">Reject</button></form> <a class="btn ghost sm" href="/doc/credit/${d.id}/edit">Edit</a>` }]);
  }
  const main = `<div class="panel"><div class="ph"><h2>Credit notes waiting for approval</h2></div>
    <p class="muted">A credit note above KES ${L.fmt(limit)} needs a director or manager. It does not change the invoice until you approve it. A limit of 0 means every credit note needs approval. Set the limit in ${can(ctx.user.role, "settings") ? `<a href="/settings">Settings</a>` : "Settings (the director can change it)"}.</p>
    ${rows.length ? table(["Note", "Date", "Customer", "Invoice", "Amount (KES)", "Made by", ""], body) : `<p class="muted">Nothing is waiting.</p>`}</div>`;
  return new Response(await layout(ctx.user, "Approvals", main, { path: "/approvals" }), { headers: { "content-type": "text/html; charset=utf-8" } });
}

async function approveCredit(ctx) {
  return (async () => {
    if (!isBoss(ctx.user)) return go("/approvals", "", "Only a director or manager can approve a credit note.");
    const id = Number(ctx.params[0]);
    const d = await L.getDoc(id, "credit");
    if (!d || d.status !== "pending") return go("/approvals", "", "That credit note is not waiting for approval.");
    if (await L.monthClosed(d.doc_date)) return go("/approvals", "", "That month is closed.");
    const inv = await L.getDoc(d.invoice_id, "invoice");
    if (!inv || inv.voided) return go("/approvals", "", "The invoice is void. Reject this note instead.");
    await Q.tx(async () => {
      await Q.run("UPDATE docs SET voided=0, status='issued', approved_by=?, updated_at=datetime('now') WHERE id=? AND kind='credit'", ctx.user.name, id);
      await L.log(ctx.user, "credit", id, "approve", { status: "pending" }, { status: "issued", total: d.total });
    });
    return go(`/doc/credit/${id}`, "Credit note approved.");
  })();
}

async function rejectCredit(ctx) {
  return (async () => {
    if (!isBoss(ctx.user)) return go("/approvals", "", "Only a director or manager can reject a credit note.");
    const id = Number(ctx.params[0]);
    const d = await L.getDoc(id, "credit");
    if (!d || d.status !== "pending") return go("/approvals", "", "That credit note is not waiting for approval.");
    await Q.run("UPDATE docs SET voided=1, status='void', approved_by=? WHERE id=? AND kind='credit'", ctx.user.name, id);
    await L.log(ctx.user, "credit", id, "reject", { status: "pending" }, { status: "void" });
    return go("/approvals", "Credit note rejected.");
  })();
}

/* ---------------- release notes ---------------- */
async function releaseForm(req, ctx) {
  const invId = Number(ctx.url.searchParams.get("invoice")) || 0;
  const inv = invId ? await L.getDoc(invId, "invoice") : null;
  const bal = inv ? (await L.totalsOf("invoice", inv.id)).balance : 0;
  const invOpts = [];
  for (const x of await Q.all("SELECT * FROM docs WHERE kind='invoice' AND voided=0 ORDER BY id DESC LIMIT 100")) {
    const cn = (await L.customer(x.customer_id))?.name || "";
    invOpts.push(`<option value="${x.id}"${x.id === invId ? " selected" : ""}>${esc(x.number)} · ${esc(cn)}</option>`);
  }
  const main = `<form method="post" action="/release-notes">
    <div class="card"><h2>Vehicle released</h2>
      <div class="row"><div class="f" style="flex:2"><label>Invoice</label><select name="invoice_id"><option value="">— none —</option>
        ${invOpts.join("")}
      </select></div>${field("doc_date", "Date", L.today(), 'type="date" required')}</div>
      ${inv ? `<p class="${bal > 0.004 ? "warn" : "muted"}">Invoice ${esc(inv.number)} has a balance of <b>KES ${L.fmt(Math.max(bal, 0))}</b>${bal > 0.004 ? " still to pay." : " (paid in full)."}</p>` : ""}
      <div class="card" style="margin:10px 0"><h2 style="font-size:17px">Released on credit</h2>
        <p class="muted">Use this only when the car leaves before the invoice is paid in full. Give the reason and who allowed it.</p>
        <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="on_credit" value="1" style="width:16px;height:16px"> Released on credit</label>
        <div class="row">${field("credit_reason", "Reason", "")}${field("credit_allowed_by", "Who allowed it", ctx.user.name)}</div>
      </div>
      ${customerSelect(await customers(), inv?.customer_id, await vehicles(), await L.vehicle(inv?.vehicle_id))}
      <div class="row">${field("mileage_out", "Mileage out (km)", "")}${field("fuel", "Fuel level", "About half")}${field("released_to", "Released to (name)", "")}${field("released_phone", "Phone", "")}</div>
      ${area("items", "Items returned with the vehicle", "Spare wheel and jack, as received.")}
      ${area("note", "Notes", "Road-tested before release.")}
    </div>
    <div class="card"><h2>Car collection checklist</h2>
      <p class="muted">Tick what is in the car now. The ticks print on the release note.</p>
      <div class="row" style="flex-wrap:wrap;gap:18px">${checklistBoxes()}</div>
    </div>
    <div class="actions"><button class="btn gold">Create release note</button><a class="btn ghost" href="/release-notes">Cancel</a></div>
  </form>`;
  return new Response(await layout(ctx.user, "New release note", main), { headers: { "content-type": "text/html; charset=utf-8" } });
}

async function createRelease(ctx) {
  return (async () => {
    const f = await ctx.req.formData();
    const invId = Number(f.get("invoice_id")) || null;
    const inv = invId ? await L.getDoc(invId, "invoice") : null;
    const cust = Number(f.get("customer_id")) || inv?.customer_id || null;
    const vid = await upsertVehicle(f, cust) || inv?.vehicle_id || null;
    const bal = inv ? (await L.totalsOf("invoice", inv.id)).balance : 0;
    const onCredit = f.get("on_credit") === "1";
    const creditReason = S(f, "credit_reason");
    const creditAllowedBy = S(f, "credit_allowed_by");
    if (inv && bal > 0.004) {
      if (!onCredit) return go(`/release-notes/new?invoice=${invId}`, "", `Invoice ${inv.number} has a balance of KES ${L.fmt(bal)}. Tick "Released on credit" and give the reason and who allowed it.`);
      if (!creditReason) return go(`/release-notes/new?invoice=${invId}`, "", "Give the reason for releasing the car on credit.");
      if (!creditAllowedBy) return go(`/release-notes/new?invoice=${invId}`, "", "Say who allowed the release on credit.");
    }
    const onCreditSaved = inv && bal > 0.004 ? 1 : 0;
    const id = await Q.tx(async () => {
      const id = await L.createDoc("release", {
        doc_date: S(f, "doc_date") || L.today(), customer_id: cust, vehicle_id: vid, invoice_id: invId,
        note: S(f, "note"), status: "released", user_id: ctx.user.id, vat_on: 1,
        extra: { mileage_out: S(f, "mileage_out"), fuel: S(f, "fuel"), released_to: S(f, "released_to"), released_phone: S(f, "released_phone"), items: S(f, "items"), checklist: f.getAll("check").map(String),
          released_on_credit: onCreditSaved, credit_reason: onCreditSaved ? creditReason : "", credit_allowed_by: onCreditSaved ? creditAllowedBy : "", balance_at_release: onCreditSaved ? L.r2(bal) : 0 },
      }, []);
      await L.log(ctx.user, "release", id, "create", null, { invoice: inv?.number, on_credit: !!onCreditSaved });
      return id;
    });
    return show(`/doc/release/${id}`, "Release note created.");
  })();
}

/* ---------------- document viewer + photos ---------------- */
async function docView(req, ctx) {
  const kind = ctx.params[0];
  const id = Number(ctx.params[1]);
  if (!["quotation", "invoice", "receipt", "credit", "debit", "release", "workreport", "jobcard", "statement", "checklist", "collective"].includes(kind))
    return new Response("Not found", { status: 404 });
  if (kind !== "statement" && kind !== "collective" && !await L.getDoc(id, kind)) return new Response("Not found", { status: 404 });
  const html = await renderDoc(kind, id, ctx.user, { from: ctx.url.searchParams.get("from"), to: ctx.url.searchParams.get("to"), type: ctx.url.searchParams.get("type") });
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
}

async function searchPage(req, ctx) {
  const url = ctx.url;
  const q = (url.searchParams.get("q") || "").trim();
  const role = ctx.user.role;
  const isFront = can(role, "front");
  const groups = [];
  if (!q) {
    const main = '<div class="card"><h2>Search everything</h2><p class="muted">Type a number, name, number plate, LPO or requisition number.</p></div>';
    return new Response(await layout(ctx.user, "Search", main), { headers: { "content-type": "text/html; charset=utf-8" } });
  }
  const like = "%" + q + "%";
  const nameCache = new Map();
  const custName = async (id) => {
    if (!id) return "";
    if (!nameCache.has(id)) nameCache.set(id, (await L.customer(id))?.name || "");
    return nameCache.get(id);
  };
  const regCache = new Map();
  const regNo = async (id) => {
    if (!id) return "";
    if (!regCache.has(id)) regCache.set(id, (await L.vehicle(id))?.reg_no || "");
    return regCache.get(id);
  };
  // customers
  const custs = await Q.all("SELECT * FROM customers WHERE lower(name) LIKE lower(?) OR phone LIKE ? OR lower(kra_pin) LIKE lower(?) OR id IN (SELECT customer_id FROM vehicles WHERE lower(reg_no) LIKE lower(?)) ORDER BY name LIMIT 25", like, like, like, like);
  if (custs.length) groups.push(["Customers", custs.map((c) => ({ html: '<a href="/customers/' + c.id + '">' + esc(c.name) + '</a> ' + (c.phone || '') }))]);
  // vehicles/registrations
  const regs = await Q.all("SELECT * FROM docs WHERE kind='intake' AND (lower(number) LIKE lower(?) OR vehicle_id IN (SELECT id FROM vehicles WHERE lower(reg_no) LIKE lower(?) OR lower(driver) LIKE lower(?)) OR customer_id IN (SELECT id FROM customers WHERE lower(name) LIKE lower(?))) ORDER BY id DESC LIMIT 25", like, like, like, like);
  if (regs.length) {
    const items = [];
    for (const d of regs) items.push({ html: '<a href="/registrations/' + d.id + '">' + esc(d.number) + '</a> ' + esc(await regNo(d.vehicle_id)) });
    groups.push(["Car registrations", items]);
  }
  // quotations (front only)
  if (isFront) {
    const qs = await Q.all("SELECT * FROM docs WHERE kind='quotation' AND (lower(number) LIKE lower(?) OR customer_id IN (SELECT id FROM customers WHERE lower(name) LIKE lower(?)) OR vehicle_id IN (SELECT id FROM vehicles WHERE lower(reg_no) LIKE lower(?)) OR lower(requisition_no) LIKE lower(?) OR lower(order_no) LIKE lower(?)) ORDER BY id DESC LIMIT 25", like, like, like, like, like);
    if (qs.length) {
      const items = [];
      for (const d of qs) items.push({ html: '<a href="/quotations/' + d.id + '">' + esc(d.number) + '</a> ' + esc(await custName(d.customer_id)) });
      groups.push(["Quotations", items]);
    }
  }
  // invoices (front only)
  if (isFront) {
    const invs = await Q.all("SELECT * FROM docs WHERE kind='invoice' AND (lower(number) LIKE lower(?) OR customer_id IN (SELECT id FROM customers WHERE lower(name) LIKE lower(?)) OR vehicle_id IN (SELECT id FROM vehicles WHERE lower(reg_no) LIKE lower(?)) OR lower(requisition_no) LIKE lower(?) OR lower(order_no) LIKE lower(?)) ORDER BY id DESC LIMIT 25", like, like, like, like, like);
    if (invs.length) {
      const items = [];
      for (const d of invs) items.push({ html: '<a href="/invoices/' + d.id + '">' + esc(d.number) + '</a> ' + esc(await custName(d.customer_id)) });
      groups.push(["Invoices", items]);
    }
  }
  // job cards (director and manager)
  if (isBoss(ctx.user)) {
    const jcs = await Q.all("SELECT * FROM docs WHERE kind='jobcard' AND (lower(number) LIKE lower(?) OR customer_id IN (SELECT id FROM customers WHERE lower(name) LIKE lower(?)) OR vehicle_id IN (SELECT id FROM vehicles WHERE lower(reg_no) LIKE lower(?))) ORDER BY id DESC LIMIT 25", like, like, like);
    if (jcs.length) {
      const items = [];
      for (const d of jcs) items.push({ html: '<a href="/job-cards/' + d.id + '">' + esc(d.number) + '</a> ' + esc(await regNo(d.vehicle_id)) });
      groups.push(["Job cards", items]);
    }
  }
  // work reports
  if (can(role, "workReports")) {
    const wrs = await Q.all("SELECT * FROM docs WHERE kind='workreport' AND (lower(number) LIKE lower(?) OR customer_id IN (SELECT id FROM customers WHERE lower(name) LIKE lower(?)) OR vehicle_id IN (SELECT id FROM vehicles WHERE lower(reg_no) LIKE lower(?))) ORDER BY id DESC LIMIT 25", like, like, like);
    if (wrs.length) {
      const items = [];
      for (const d of wrs) items.push({ html: '<a href="/work-reports/' + d.id + '">' + esc(d.number) + '</a> ' + esc(await regNo(d.vehicle_id)) });
      groups.push(["Work reports", items]);
    }
  }
  // payments/receipts (front only)
  if (isFront) {
    const pays = await Q.all("SELECT * FROM docs WHERE kind='receipt' AND (lower(number) LIKE lower(?) OR customer_id IN (SELECT id FROM customers WHERE lower(name) LIKE lower(?)) OR lower(ref) LIKE lower(?)) ORDER BY id DESC LIMIT 25", like, like, like);
    if (pays.length) {
      const items = [];
      for (const d of pays) items.push({ html: '<a href="/doc/receipt/' + d.id + '">' + esc(d.number) + '</a> ' + esc(await custName(d.customer_id)) });
      groups.push(["Payments", items]);
    }
  }
  let body = "";
  if (!groups.length) body = '<p class="muted">No results.</p>';
  else for (const [title, items] of groups) {
    body += '<div class="card"><h2>' + esc(title) + '</h2>' + table(["Result"], items.map((i) => [i])) + '</div>';
  }
  const main = '<div class="card"><h2>Search everything</h2><form method="get" action="/search" style="display:flex;gap:8px;margin-bottom:12px"><input name="q" value="' + esc(q) + '" placeholder="Search..." style="max-width:420px"><button class="btn ghost">Search</button></form></div>' + body;
  return new Response(await layout(ctx.user, "Search", main), { headers: { "content-type": "text/html; charset=utf-8" } });
}

// A saved filter belongs to one page of this system; anything else goes back to the dashboard.
const listPage = (p) => (/^\/[a-z][a-z0-9-]*$/.test(String(p || "")) ? String(p) : "/");
async function saveSavedFilter(ctx) {
  return (async () => {
    const f = await ctx.req.formData();
    const page = listPage(S(f, "page"));
    const name = S(f, "name").slice(0, 60);
    // Only the list's own choices are kept, as a plain page address.
    const params = new URLSearchParams(S(f, "params").slice(0, 1000));
    params.delete("page"); params.delete("print"); params.delete("msg"); params.delete("err");
    const kept = params.toString();
    if (!name) return go(page + (kept ? "?" + kept : ""), "", "Type a name for the filter first.");
    await Q.run("INSERT INTO saved_filters (user_id, page, name, params) VALUES (?,?,?,?)", ctx.user.id, page, name, kept);
    return go(page + (kept ? "?" + kept : ""), "Filter saved.");
  })();
}
async function deleteSavedFilter(ctx) {
  return (async () => {
    const f = await ctx.req.formData();
    const id = Number(f.get("id"));
    const page = listPage(S(f, "page"));
    await Q.run("DELETE FROM saved_filters WHERE id=? AND user_id=?", id, ctx.user.id);
    return go(page, "Saved filter deleted.");
  })();
}
export const counterRoutes = [
  ["GET", /^\/$/, dashboard],
  ["GET", /^\/search$/, searchPage],
   ["POST", /^\/saved-filters\/save$/, (req, ctx) => saveSavedFilter({ ...ctx, req })],
   ["POST", /^\/saved-filters\/delete$/, (req, ctx) => deleteSavedFilter({ ...ctx, req })],
  ["GET", /^\/customers\/new$/, customerForm],
  ["POST", /^\/customers\/new$/, async (req, ctx) => (async () => {
    const f = await req.formData();
    const info = await Q.run("INSERT INTO customers (name, address, phone, email, kra_pin, is_business, credit_days, needs_order, note) VALUES (?,?,?,?,?,?,?,?,?)", S(f, "name") || "Individual", S(f, "address"), S(f, "phone"), S(f, "email"), S(f, "kra_pin"), flag(f, "is_business"), Math.max(0, Math.floor(Number(f.get("credit_days")) || 0)), (f.get("is_business") ? flag(f, "needs_order") : 0), S(f, "note"));
    const id = Number(info.id);
    await addCustomerCode(id);
    await L.log(ctx.user, "customer", id, "create", null, { name: S(f, "name") || "Individual" });
    return go(`/customers/${id}`, "Customer added.");
  })()],
  ["GET", /^\/customers\/(\d+)\/edit$/, customerForm],
  ["POST", /^\/customers\/(\d+)\/edit$/, async (req, ctx) => (async () => {
    const f = await req.formData(); const id = Number(ctx.params[0]);
    const old = await Q.get("SELECT * FROM customers WHERE id=?", id);
    const creditDays = Math.max(0, Math.floor(Number(f.get("credit_days")) || 0));
    await Q.run("UPDATE customers SET name=?, address=?, phone=?, email=?, kra_pin=?, is_business=?, credit_days=?, needs_order=?, note=? WHERE id=?", S(f, "name") || "Individual", S(f, "address"), S(f, "phone"), S(f, "email"), S(f, "kra_pin"), flag(f, "is_business"), creditDays, (f.get("is_business") ? (f.get("needs_order") ? 1 : 0) : 0), S(f, "note"), id);
    await L.log(ctx.user, "customer", id, "edit", old, { name: S(f, "name"), credit_days: creditDays });
    return go(`/customers/${id}`, "Customer saved.");
  })()],
  ["GET", /^\/customers\/(\d+)$/, customerShow],
  ["GET", /^\/customers\/(\d+)\/statement$/, customerStatement],
  ["GET", /^\/quotations\/new$/, quotationForm],
  ["POST", /^\/quotations$/, (req, ctx) => saveQuotation({ ...ctx, req }, true)],
  ["GET", /^\/quotations\/(\d+)$/, quotationShow],
  ["GET", /^\/quotations\/(\d+)\/edit$/, quotationForm],
  ["POST", /^\/quotations\/(\d+)\/edit$/, (req, ctx) => saveQuotation({ ...ctx, req }, false)],
  ["POST", /^\/quotations\/(\d+)\/approve$/, (req, ctx) => approveQuotation({ ...ctx, req })],
  ["POST", /^\/quotations\/(\d+)\/order$/, (req, ctx) => saveOrder({ ...ctx, req })],
  ["GET", /^\/invoices\/new$/, invoiceForm],
  ["POST", /^\/invoices$/, (req, ctx) => saveInvoice({ ...ctx, req }, true)],
  ["GET", /^\/invoices\/(\d+)$/, invoiceShow],
  ["GET", /^\/invoices\/(\d+)\/edit$/, invoiceForm],
  ["POST", /^\/invoices\/(\d+)\/edit$/, (req, ctx) => saveInvoice({ ...ctx, req }, false)],
  ["POST", /^\/invoices\/(\d+)\/pay$/, (req, ctx) => takePayment({ ...ctx, req })],
  ["POST", /^\/invoices\/(\d+)\/void$/, (req, ctx) => voidInvoice({ ...ctx, req })],
  ["POST", /^\/docs\/(receipt|credit|debit)\/(\d+)\/void$/, (req, ctx) => voidDoc({ ...ctx, req })],
  ["GET", /^\/invoices\/(\d+)\/note$/, noteForm],
  ["POST", /^\/invoices\/(\d+)\/note$/, (req, ctx) => createNote({ ...ctx, req })],
  ["GET", /^\/doc\/(credit|debit)\/(\d+)\/edit$/, noteEditForm],
  ["POST", /^\/doc\/(credit|debit)\/(\d+)\/edit$/, (req, ctx) => saveNote({ ...ctx, req })],
  ["GET", /^\/approvals$/, approvalsPage],
  ["POST", /^\/approvals\/(\d+)\/approve$/, (req, ctx) => approveCredit(ctx)],
  ["POST", /^\/approvals\/(\d+)\/reject$/, (req, ctx) => rejectCredit(ctx)],
  ["GET", /^\/release-notes\/new$/, releaseForm],
  ["POST", /^\/release-notes$/, (req, ctx) => createRelease({ ...ctx, req })],
  ["GET", /^\/doc\/([a-z]+)\/(\d+)$/, docView],
];

function orderBox(id, order, status, cust, d, t, invoices) {
  const inv = invoices && invoices[0];
  const amountDiff = !!(inv && Math.abs(Number(order?.amount || 0) - Number(inv.total || 0)) > 0.004);
  const amountDiffQuote = !!(order?.amount && Math.abs(Number(order.amount) - Number(t?.total || 0)) > 0.004);
  const details = `<p>Status: ${statusPill(status)}
    ${order?.order_no ? ` &middot; LPO <b>${esc(order.order_no)}</b>` : ''}
    ${order?.requisition_no ? ` &middot; Requisition <b>${esc(order.requisition_no)}</b>` : ''}</p>
    ${order?.order_date ? `<p>Order date: ${esc(L.longDate(order.order_date))}</p>` : ''}
    ${order?.amount ? `<p>Amount on order: KES ${L.fmt(order.amount)} ${amountDiffQuote ? '<span class="pill open">Amount differs</span>' : (amountDiff ? '<span class="pill open">differs from invoice total</span>' : '')}</p>` : ''}
    ${order?.ordered_by ? `<p>Ordered by: ${esc(order.ordered_by)}</p>` : ''}
    ${order?.note ? `<p>Note: ${esc(order.note)}</p>` : ''}
    ${order?.photo ? (PHOTOS_ON ? `<p><img src="/photos/${esc(order.photo)}" style="max-width:200px;border-radius:6px"></p>` : `<p class="muted">The photo of the order is kept on the shop computer.</p>`) : ''}`;
  let form = '';
  if (status === 'waiting' || status === 'expired' || status === 'not_ordered') {
    form = `<form method="post" action="/quotations/${id}/order" style="margin-top:14px" id="orderForm${id}">
      <div class="row">
        ${field("requisition_no", "Requisition No.", order?.requisition_no || "")}
        ${field("order_no", "Order (LPO) No.", order?.order_no || "")}
        ${field("order_date", "Order date", order?.order_date || L.today(), 'type="date"')}
        ${field("amount", "Amount on the order", order?.amount || t.total, 'type="number" step="0.01"')}
      </div>
      <div class="row">
        ${field("ordered_by", "Ordered by", order?.ordered_by || "")}
        ${field("note", "Note", order?.note || "")}
      </div>
      ${PHOTOS_ON ? `<div class="f"><label>Photo of the order (optional)</label>
        <input type="file" accept="image/*" id="orderPhotoPick${id}">
        <input type="hidden" name="photo" id="orderPhotoFile${id}" value="${esc(order?.photo || "")}">
        <small class="muted">Shrunk before saving.</small></div>` : `<input type="hidden" name="photo" value="${esc(order?.photo || "")}">`}
      <div class="row">
        <button class="btn gold" name="action" value="ordered">Mark ordered</button>
        <div style="flex:1">${field("reason", "Reason (if not ordered)", order?.reason || "")}</div>
        <button class="btn danger" name="action" value="not_ordered">Not ordered</button>
      </div>
    </form>
    <script>
    (function(){
      var pick = document.getElementById('orderPhotoPick${id}');
      if (!pick) return;
      pick.addEventListener('change', async function(){
        var f = pick.files[0]; if (!f) return;
        try { var name = await uploadPhoto(f); document.getElementById('orderPhotoFile${id}').value = name;
          var img = document.createElement('img'); img.src = '/photos/' + name; img.style.cssText = 'max-width:120px;margin-top:6px;border-radius:6px'; pick.after(img);
        } catch (e) { alert(e.message); }
      });
    })();
    </script>`;
  } else if (status === 'ordered') {
    form = `<form method="post" action="/quotations/${id}/order" style="margin-top:14px">
      <div class="row">
        ${field("requisition_no", "Requisition No.", order?.requisition_no || "")}
        ${field("order_no", "Order (LPO) No.", order?.order_no || "")}
        ${field("order_date", "Order date", order?.order_date || L.today(), 'type="date"')}
        ${field("amount", "Amount on the order", order?.amount || "", 'type="number" step="0.01"')}
      </div>
      <div class="row">
        ${field("ordered_by", "Ordered by", order?.ordered_by || "")}
        ${field("note", "Note", order?.note || "")}
        ${field("reason", "Reason (to mark not ordered)", "")}
      </div>
      <div class="actions">
        <button class="btn gold" name="action" value="ordered">Update order</button>
        <button class="btn danger" name="action" value="not_ordered">Mark not ordered</button>
      </div>
    </form>`;
  }
  const invoiceLinks = (invoices && invoices.length) ? `<p><small>Invoices: ${invoices.map((r) => `<a href="/invoices/${r.id}">${esc(r.number)}</a>`).join(", ")}</small></p>` : '';
  return `<div class="card"><h2>Order</h2>
    ${details}
    ${form}
    ${invoiceLinks}
  </div>`;
}

async function saveOrder(ctx) {
  const id = Number(ctx.params[0]);
  const q = await L.getDoc(id, "quotation");
  if (!q) return show("/quotations", "", "Quotation not found.");
  const cust = await L.customer(q.customer_id);
  if (!cust?.is_business) return show(`/quotations/${id}`, "", "Orders are only for organisation customers.");
  const o = await L.ensureOrderRow(q, cust);
  const f = await ctx.req.formData();
  const action = S(f, "action") || "ordered";
  try {
    await Q.tx(async () => {
      if (action === "not_ordered") {
        const reason = S(f, "reason");
        if (!reason) throw new Error("Give a reason for not ordering.");
        await Q.run("UPDATE orders SET status='not_ordered', reason=?, note=?, user_id=?, updated_at=datetime('now') WHERE id=?", reason, S(f, "note"), ctx.user.id, o.id);
      } else {
        const orderNo = S(f, "order_no");
        if (!orderNo) throw new Error("Enter the LPO or order number.");
        await Q.run(`UPDATE orders SET requisition_no=?, order_no=?, order_date=?, amount=?, ordered_by=?, note=?, photo=?, status='ordered', reason='', user_id=?, updated_at=datetime('now') WHERE id=?`, S(f, "requisition_no"), orderNo, S(f, "order_date") || L.today(), N(f, "amount") || q.total, S(f, "ordered_by"), S(f, "note"), S(f, "photo"), ctx.user.id, o.id);
      }
      await L.log(ctx.user, "order", o.id, action, null, { quotation: q.number, action });
    });
  } catch (e) {
    return show(`/quotations/${id}`, "", e.message);
  }
  await L.syncQuotationStatus(id);
  return show(`/quotations/${id}`, action === "not_ordered" ? "Quotation marked not ordered." : "Order recorded.");
}
