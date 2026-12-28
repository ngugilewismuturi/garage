// The director's weekly and monthly reports: the figures, the A4 page, saved copies and email.
// The scheduler (src/scheduler.js) makes them on Saturday at 20:00 (Sunday to Saturday) and on the
// 1st at 07:00 (the month before). Every copy is kept in saved_reports, so a report never changes
// after it is made; "Make it again" adds a new copy and keeps the old one.
import { setting, allSettings } from "./db.js";
import * as Q from "./dbx.js";
import * as L from "./lib.js";
import { layout, esc, table } from "./views.js";
import { reportDoc, docTable } from "./docs.js";
import { figures } from "./admin.js";
import { carryForDay, dayTotals } from "./petty.js";
import { BALANCE, DUE, quotationStatusSql } from "./lists.js";
import { weekOf, defineList, yesNo } from "./listkit.js";
import { sendMail, mailReady, mailMissing, parseAddresses } from "./mailer.js";
import { go } from "./util.js";
import { isBoss } from "./access.js";

const html = (s) => new Response(s, { headers: { "content-type": "text/html; charset=utf-8" } });
const one = (sql, ...a) => Q.get(sql, ...a);
const all = (sql, ...a) => Q.all(sql, ...a);
const pad = (n) => String(n).padStart(2, "0");
const METHOD = { cash: "Cash", mpesa: "M-Pesa", bank: "Bank", card: "Card" };
const garage = async () => (await allSettings()).garage_name || "My Garage";
async function pettySummary(from, to) {
  const added = (await one("SELECT COALESCE(SUM(amount),0) v FROM petty_cash WHERE voided=0 AND kind='added' AND entry_date BETWEEN ? AND ?", from, to)).v;
  const spent = (await one("SELECT COALESCE(SUM(amount),0) v FROM petty_cash WHERE voided=0 AND kind='spent' AND entry_date BETWEEN ? AND ?", from, to)).v;
  const returned = (await one("SELECT COALESCE(SUM(amount),0) v FROM petty_cash WHERE voided=0 AND kind='returned' AND entry_date BETWEEN ? AND ?", from, to)).v;
  let countedDiff = 0, countedDays = 0;
  let d = from;
  while (d <= to) {
    const c = await one("SELECT counted FROM petty_counts WHERE day=?", d);
    if (c) {
      const carry = await carryForDay(d);
      const t = await dayTotals(d);
      const expected = L.r2(carry + t.added - t.spent - t.returned);
      countedDiff = L.r2(countedDiff + (Number(c.counted) - expected));
      countedDays++;
    }
    d = L.addDays(d, 1);
  }
  return { added: L.r2(added), spent: L.r2(spent), returned: L.r2(returned), countedDiff: L.r2(countedDiff), countedDays };
}

/* ---------------- periods ---------------- */
export function weekPeriod(sunday) {
  return { kind: "weekly", key: sunday, from: sunday, to: L.addDays(sunday, 6) };
}
export function monthPeriod(ym) {
  const [y, m] = ym.split("-").map(Number);
  return { kind: "monthly", key: ym, from: `${ym}-01`, to: `${ym}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}` };
}
export const prevMonth = (ym) => { let [y, m] = ym.split("-").map(Number); m -= 1; if (!m) { m = 12; y -= 1; } return `${y}-${pad(m)}`; };
const monthName = (ym) => new Date(`${ym}-01T00:00:00`).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
const span = (from, to) => `${L.longDate(from)} – ${L.longDate(to)}`;
export const periodTitle = (p) => (p.kind === "weekly" ? `Weekly report, ${span(p.from, p.to)}` : `Monthly report, ${monthName(p.key)}`);

/* ---------------- figures ---------------- */
const count = async (kind, from, to) => (await one("SELECT COUNT(*) n FROM docs WHERE kind=? AND doc_date BETWEEN ? AND ?", kind, from, to)).n;
async function outputVat(from, to) {
  const v = async (kind) => (await one("SELECT COALESCE(SUM(vat),0) v FROM docs WHERE kind=? AND voided=0 AND doc_date BETWEEN ? AND ?", kind, from, to)).v;
  return L.r2((await v("invoice")) - (await v("credit")) + (await v("debit")));
}
async function received(from, to) {
  const rows = (await all("SELECT status AS method, COUNT(*) n, COALESCE(SUM(total),0) v FROM docs WHERE kind='receipt' AND voided=0 AND doc_date BETWEEN ? AND ? GROUP BY status ORDER BY v DESC", from, to))
    .map((r) => ({ method: METHOD[r.method] || r.method || "Cash", n: r.n, v: L.r2(r.v) }));
  return { rows, n: rows.reduce((a, r) => a + r.n, 0), total: L.r2(rows.reduce((a, r) => a + r.v, 0)) };
}
// What customers owed at the end of a day: each invoice's balance, counting only payments and notes dated up to then.
// Overdue follows the Debts page: the due date is before that day.
async function debtsAt(end) {
  const rows = (await all(`SELECT d.id, d.customer_id, d.doc_date, c.name AS cust, ${BALANCE("d", "p")} AS bal, ${DUE("d", "c")} AS due
    FROM docs d LEFT JOIN customers c ON c.id=d.customer_id
    LEFT JOIN (SELECT invoice_id, SUM(CASE WHEN kind='receipt' THEN total ELSE 0 END) AS paid,
        SUM(CASE WHEN kind='credit' THEN total ELSE 0 END) AS credited, SUM(CASE WHEN kind='debit' THEN total ELSE 0 END) AS debited
      FROM docs WHERE kind IN ('receipt','credit','debit') AND voided=0 AND invoice_id IS NOT NULL AND doc_date <= ? GROUP BY invoice_id) p ON p.invoice_id=d.id
    WHERE d.kind='invoice' AND d.voided=0 AND d.doc_date <= ? ORDER BY d.id`, end, end)).filter((r) => r.bal > 0.004);
  const days = (d) => Math.max(0, Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${d}T00:00:00Z`)) / 86400000));
  const buckets = { "0–30 days": 0, "31–60 days": 0, "61–90 days": 0, "Over 90 days": 0 };
  const byCust = new Map();
  let total = 0, overdue = 0;
  for (const r of rows) {
    total += r.bal;
    if (r.due < end) overdue += r.bal;
    const a = days(r.doc_date);
    buckets[a <= 30 ? "0–30 days" : a <= 60 ? "31–60 days" : a <= 90 ? "61–90 days" : "Over 90 days"] += r.bal;
    const name = r.cust || "Individual";
    byCust.set(name, (byCust.get(name) || 0) + r.bal);
  }
  for (const k of Object.keys(buckets)) buckets[k] = L.r2(buckets[k]);
  return { rows, total: L.r2(total), overdue: L.r2(overdue), buckets,
    top: [...byCust.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, v]) => ({ name, v: L.r2(v) })) };
}
async function topCustomers(from, to, limit) {
  return (await all(`SELECT COALESCE(c.name, 'Individual') AS name, COUNT(*) n, COALESCE(SUM(d.subtotal),0) v FROM docs d LEFT JOIN customers c ON c.id=d.customer_id
    WHERE d.kind='invoice' AND d.voided=0 AND d.doc_date BETWEEN ? AND ? GROUP BY d.customer_id, c.name ORDER BY v DESC LIMIT ?`, from, to, limit)).map((r) => ({ ...r, v: L.r2(r.v) }));
}
function liveQuotations() {
  const [sql, args] = quotationStatusSql();
  return { sql, args };
}

// The numbers a week (or any span) is compared on.
async function core(from, to) {
  const f = await figures(from, to);
  const debts = await debtsAt(to);
  return {
    sales: f.sales, vat: await outputVat(from, to), received: (await received(from, to)).total, gross: f.gross, jobCosts: f.jobCosts,
    expenses: f.expenses, staffPay: f.staffPay, net: f.net, cars: await count("intake", from, to), jobcards: await count("jobcard", from, to),
    workreports: await count("workreport", from, to), quotations: await count("quotation", from, to),
    newDebts: L.r2(debts.rows.filter((r) => r.doc_date >= from).reduce((a, r) => a + r.bal, 0)),
    credits: L.r2((await one("SELECT COALESCE(SUM(total),0) v FROM docs WHERE kind='credit' AND voided=0 AND doc_date BETWEEN ? AND ?", from, to)).v),
  };
}

export async function weeklyFigures(from, to) {
  const prev = weekPeriod(L.addDays(from, -7));
  const debts = await debtsAt(to);
  const q = liveQuotations();
  const newDebtRows = debts.rows.filter((r) => r.doc_date >= from);
  return {
    kind: "weekly", from, to, prevFrom: prev.from, prevTo: prev.to,
    now: await core(from, to), before: await core(prev.from, prev.to),
    received: await received(from, to),
    debts: { total: debts.total, overdue: debts.overdue, newN: newDebtRows.length, newV: L.r2(newDebtRows.reduce((a, r) => a + r.bal, 0)) },
    quotes: {
      sent: await one("SELECT COUNT(*) n, COALESCE(SUM(total),0) v FROM docs WHERE kind='quotation' AND doc_date BETWEEN ? AND ?", from, to),
      ordered: await one(`SELECT COUNT(*) n, COALESCE(SUM(CASE WHEN o.amount > 0 THEN o.amount ELSE q.total END),0) v FROM orders o JOIN docs q ON q.id=o.quotation_id
        WHERE COALESCE(o.order_no,'')<>'' AND o.order_date BETWEEN ? AND ?`, from, to),
      invoiced: await one("SELECT COUNT(*) n, COALESCE(SUM(total),0) v FROM docs WHERE kind='invoice' AND voided=0 AND parent_id IS NOT NULL AND doc_date BETWEEN ? AND ?", from, to),
      notTaken: await one(`WITH q AS (${q.sql}) SELECT COUNT(*) n, COALESCE(SUM(q.total),0) v FROM q LEFT JOIN orders o ON o.quotation_id=q.id
        WHERE (q.live_status IN ('expired','sent','approved','draft') AND COALESCE(q.valid_until,'') BETWEEN ? AND ?)
           OR (q.live_status='not_ordered' AND substr(o.updated_at,1,10) BETWEEN ? AND ?)`, ...q.args, from, to, from, to),
    },
    orders: Object.fromEntries((await all(`WITH q AS (${q.sql}) SELECT live_status, COUNT(*) n, COALESCE(SUM(total),0) v FROM q
      WHERE is_business=1 AND live_status IN ('waiting','ordered') GROUP BY live_status`, ...q.args)).map((r) => [r.live_status, { n: r.n, v: r.v }])),
    credits: {
      issued: await one("SELECT COUNT(*) n, COALESCE(SUM(total),0) v FROM docs WHERE kind='credit' AND voided=0 AND doc_date BETWEEN ? AND ?", from, to),
      pending: await one("SELECT COUNT(*) n, COALESCE(SUM(total),0) v FROM docs WHERE kind='credit' AND status='pending'"),
    },
    expensesN: (await one("SELECT COUNT(*) n FROM expenses WHERE exp_date BETWEEN ? AND ?", from, to)).n,
    petty: await pettySummary(from, to),
    reorder: await all("SELECT name, stock, unit, reorder_level FROM parts WHERE active=1 AND stock <= reorder_level ORDER BY (stock - reorder_level), name LIMIT 20"),
    top: await topCustomers(from, to, 5),
  };
}

export async function monthlyFigures(ym) {
  const p = monthPeriod(ym), pp = monthPeriod(prevMonth(ym));
  const f = await figures(p.from, p.to);
  const debts = await debtsAt(p.to);
  const q = liveQuotations();
  const expVat = L.r2((await one("SELECT COALESCE(SUM(vat),0) v FROM expenses WHERE exp_date BETWEEN ? AND ?", p.from, p.to)).v);
  const jcVat = L.r2((await one("SELECT COALESCE(SUM(c.vat),0) v FROM jobcard_costs c JOIN docs j ON j.id=c.jobcard_id WHERE j.kind='jobcard' AND j.doc_date BETWEEN ? AND ?", p.from, p.to)).v);
  const jobs = (await all(`SELECT j.id, j.number, v.reg_no, i.number AS inv_number, CASE WHEN i.id IS NOT NULL AND i.voided=0 THEN i.subtotal END AS sale,
      COALESCE((SELECT SUM(qty*unit_cost) FROM jobcard_costs WHERE jobcard_id=j.id),0) AS cost
    FROM docs j LEFT JOIN vehicles v ON v.id=j.vehicle_id LEFT JOIN docs i ON i.id=j.invoice_id AND i.kind='invoice'
    WHERE j.kind='jobcard' AND j.doc_date BETWEEN ? AND ? ORDER BY j.doc_date, j.id`, p.from, p.to))
    .map((j) => ({ ...j, cost: L.r2(j.cost), profit: j.sale === null ? null : L.r2(j.sale - j.cost) }));
  const invoiced = jobs.filter((j) => j.profit !== null);
  const closed = await one("SELECT closed_at FROM months WHERE ym=? AND closed_at IS NOT NULL", ym);
  return {
    kind: "monthly", ym, from: p.from, to: p.to, prevYm: pp.key,
    income: { sales: f.sales, jobCosts: f.jobCosts, parts: f.parts, consumables: f.consumables, labour: f.labour, gross: f.gross, staffPay: f.staffPay, salaries: f.salaries, standby: f.standby, commission: f.commission, expenses: f.expenses, net: f.net, expRows: f.expRows.map((r) => ({ category: r.category, net: L.r2(r.net) })), dailyUnslip: f.dailyUnslip, labourOwed: f.labourOwed },
    now: await core(p.from, p.to), before: await core(pp.from, pp.to),
    vat: { taxable: L.r2((await one("SELECT COALESCE(SUM(subtotal),0) v FROM docs WHERE kind='invoice' AND voided=0 AND vat_on=1 AND doc_date BETWEEN ? AND ?", p.from, p.to)).v),
      out: await outputVat(p.from, p.to), expVat, jcVat, inVat: L.r2(expVat + jcVat), rate: await L.vatRate() },
    debts: { total: debts.total, overdue: debts.overdue, buckets: debts.buckets, top: debts.top },
    orders: await all(`WITH q AS (${q.sql}) SELECT live_status, COUNT(*) n, COALESCE(SUM(total),0) v FROM q WHERE is_business=1 AND doc_date BETWEEN ? AND ? GROUP BY live_status`, ...q.args, p.from, p.to),
    jobs: { n: jobs.length, invoiced: invoiced.length, sale: L.r2(invoiced.reduce((a, j) => a + j.sale, 0)), cost: L.r2(jobs.reduce((a, j) => a + j.cost, 0)),
      profit: L.r2(invoiced.reduce((a, j) => a + j.profit, 0)), losses: invoiced.filter((j) => j.profit < 0) },
    top: await topCustomers(p.from, p.to, 10),
    counts: { cars: await count("intake", p.from, p.to), checklists: await count("checklist", p.from, p.to), jobcards: jobs.length, workreports: await count("workreport", p.from, p.to), releases: await count("release", p.from, p.to) },
    payroll: { slips: await one("SELECT COUNT(*) n, COALESCE(SUM(total),0) v FROM wages WHERE period_end BETWEEN ? AND ?", p.from, p.to),
      dayPay: await one("SELECT COUNT(*) n, COALESCE(SUM(amount),0) v FROM day_pay WHERE day BETWEEN ? AND ?", p.from, p.to), unslipped: f.dailyUnslip, labourOwed: f.labourOwed },
    closed: !!closed,
    petty: await pettySummary(p.from, p.to),
  };
}

/* ---------------- the A4 page ---------------- */
const kes = (v) => L.fmt(v);
// Green when the change is good news, red when it is not: more sales is good, more costs or debts is not.
function change(now, before, money = true, goodUp = true) {
  const d = L.r2(now - before);
  if (Math.abs(d) < 0.005) return "same";
  const pct = Math.abs(before) > 0.004 ? ` (${d > 0 ? "+" : "−"}${Math.abs(Math.round((d / Math.abs(before)) * 100))}%)` : "";
  const tone = goodUp === null ? "" : (d > 0) === goodUp ? "up" : "down";
  return `<span class="${tone}">${d > 0 ? "▲ +" : "▼ −"}${money ? kes(Math.abs(d)) : Math.abs(d)}${pct}</span>`;
}
const sec = (title, body) => `<section class="sec"><h3>${esc(title)}</h3><div class="sx">${body}</div></section>`;
const tbl = (cols, rows, empty) => docTable(cols, rows, empty);
const N = (h, w) => [h, "y n", w];
const T = (h, w) => [h, "y", w];

function compareTable(rows, labelNow, labelBefore) {
  return tbl([T(""), N(labelNow, "30mm"), N(labelBefore, "30mm"), N("Change", "48mm")],
    rows.map(([label, now, before, money = true, goodUp = true]) => [esc(label), money ? kes(now) : String(now), money ? kes(before) : String(before), change(now, before, money, goodUp)]));
}

export function renderWeekly(x) {
  const n = x.now, b = x.before;
  const glance = compareTable([
    ["Sales, without VAT (after credit notes)", n.sales, b.sales], ["VAT on sales", n.vat, b.vat], ["Money received", n.received, b.received],
    ["Job costs from job cards", n.jobCosts, b.jobCosts, true, null], ["Gross margin (sales − job costs)", n.gross, b.gross],
    ["Running expenses, without VAT", n.expenses, b.expenses, true, false], ["New debts (this week's invoices still unpaid)", n.newDebts, b.newDebts, true, false],
    ["Credit notes issued", n.credits, b.credits, true, false], ["Cars registered", n.cars, b.cars, false], ["Job cards", n.jobcards, b.jobcards, false],
    ["Work reports", n.workreports, b.workreports, false], ["Quotations sent", n.quotations, b.quotations, false],
  ], "This week", "Week before");
  const money = tbl([T("How it was paid"), N("Payments", "26mm"), N("KES", "40mm")], [...x.received.rows.map((r) => [esc(r.method), String(r.n), kes(r.v)]),
    ...(x.received.rows.length ? [["<b>Total</b>", `<b>${x.received.n}</b>`, `<b>${kes(x.received.total)}</b>`]] : [])], "No money received this week.");
  const owe = tbl([T(""), N("KES", "40mm")], [
    ["Total owed at the end of the week", kes(x.debts.total)], ["Of that, overdue", kes(x.debts.overdue)],
    [`New this week (${x.debts.newN} invoice(s))`, kes(x.debts.newV)]]);
  const qrow = (label, r) => [esc(label), String(r.n), kes(r.v)];
  const quotes = tbl([T(""), N("Number", "22mm"), N("KES", "40mm")], [
    qrow("Sent this week", x.quotes.sent), qrow("Ordered this week (organisations, by order date)", x.quotes.ordered),
    qrow("Invoiced this week from a quotation", x.quotes.invoiced), qrow("Not taken (valid-until date passed this week, or marked not ordered)", x.quotes.notTaken)]);
  const ord = (k) => x.orders[k] || { n: 0, v: 0 };
  const orders = tbl([T("Organisations' orders now"), N("Number", "22mm"), N("KES", "40mm")], [
    qrow("Waiting for an order (LPO or requisition)", ord("waiting")), qrow("Ordered but not invoiced yet", ord("ordered"))]);
  const credits = tbl([T(""), N("Number", "22mm"), N("KES", "40mm")], [
    qrow("Issued this week", x.credits.issued), qrow("Waiting for approval now", x.credits.pending)]);
  const reorder = tbl([T("Part"), N("In stock", "26mm"), N("Re-order level", "30mm")],
    x.reorder.map((p) => [esc(p.name), `${p.stock} ${esc(p.unit || "")}`, String(p.reorder_level)]), "No part is at its re-order level.");
  const top = tbl([T("Customer"), N("Invoices", "24mm"), N("Sales, without VAT", "40mm")], x.top.map((c) => [esc(c.name), String(c.n), kes(c.v)]), "No invoice this week.");
  const petty = tbl([T(""), N("KES", "40mm")], [["Money added", kes(x.petty.added)], ["Spent", kes(x.petty.spent)], ["Money returned", kes(x.petty.returned)], ["Counted difference", kes(x.petty.countedDiff)]]);
  return `<p class="lead">Sunday ${esc(L.longDate(x.from))} to Saturday ${esc(L.longDate(x.to))}, compared with the week before (${esc(span(x.prevFrom, x.prevTo))}).</p>
${sec("At a glance", glance)}${sec("Money received by method", money)}${sec("What customers owe", owe)}${sec("Quotations", quotes)}
${sec("Organisations' orders", orders)}${sec("Credit notes", credits)}${sec("Parts to re-order", reorder)}${sec("Top 5 customers", top)}${sec("Petty cash", petty)}
${sec("How these figures are counted", "Sales count invoices on the day they are issued, without VAT, less credit notes and plus debit notes. Job costs come from the job cards. Gross margin is sales less job costs. Money received counts receipts. Debts count invoice balances at the end of Saturday, with payments dated up to then.")}`;
}

export function renderMonthly(x) {
  const i = x.income;
  const sub = (label, v) => [`<span style="padding-left:6mm;color:#666">${esc(label)}</span>`, `<span style="color:#666">−${kes(v)}</span>`];
  const income = tbl([T(""), N("KES", "44mm")], [
    ["Sales, without VAT", kes(i.sales)], ["Job costs from job cards", `−${kes(i.jobCosts)}`],
    sub("Parts", i.parts), sub("Consumables", i.consumables), sub("Labour", i.labour),
    ["<b>Gross profit</b>", `<b>${kes(i.gross)}</b>`],
    ["Staff pay", `−${kes(i.staffPay)}`], sub("Salaries", i.salaries), sub("Standby", i.standby), sub("Commission", i.commission),
    ["Running expenses, without VAT", `−${kes(i.expenses)}`],
    ...i.expRows.map((r) => [`<span style="padding-left:6mm;color:#666">${esc(r.category)}</span>`, `<span style="color:#666">−${kes(r.net)}</span>`]),
    ["<b>Net profit before tax</b>", `<b>${kes(i.net)}</b>`]]);
  const unslip = (i.dailyUnslip > 0.004 ? `<p class="lead">KES ${kes(i.dailyUnslip)} of standby pay was recorded but is not on a payslip yet, so it is not in staff pay above.</p>` : "")
    + (i.labourOwed > 0.004 ? `<p class="lead">Labour owed to staff, not on a payslip yet: KES ${kes(i.labourOwed)}.</p>` : "");
  const n = x.now, b = x.before;
  const vs = compareTable([
    ["Sales, without VAT", n.sales, b.sales], ["Gross profit", n.gross, b.gross], ["Net profit", n.net, b.net], ["Money received", n.received, b.received],
    ["Staff pay", n.staffPay, b.staffPay, true, null], ["Running expenses", n.expenses, b.expenses, true, false], ["Cars registered", n.cars, b.cars, false], ["Job cards", n.jobcards, b.jobcards, false],
  ], monthName(x.ym), monthName(x.prevYm));
  const v = x.vat;
  const vat = tbl([T(""), N("KES", "44mm")], [
    ["Taxable sales, without VAT", kes(v.taxable)], [`VAT charged on sales (${v.rate}%)`, kes(v.out)], ["VAT paid on expenses", `−${kes(v.expVat)}`],
    ["VAT paid on job card receipts", `−${kes(v.jcVat)}`], [`<b>VAT ${v.out - v.inVat >= 0 ? "payable to KRA" : "to claim"}</b>`, `<b>${kes(Math.abs(v.out - v.inVat))}</b>`]]);
  const d = x.debts;
  const debts = tbl([T("Debts at the end of the month"), N("KES", "44mm")], [
    ["Total owed", kes(d.total)], ["Of that, overdue", kes(d.overdue)], ...Object.entries(d.buckets).map(([k, val]) => [`Invoices ${esc(k)} old`, kes(val)])]) +
    (d.top.length ? tbl([T("Owes the most"), N("KES", "44mm")], d.top.map((c) => [esc(c.name), kes(c.v)])) : "");
  const LABEL = { waiting: "Waiting for order", ordered: "Ordered", invoiced: "Invoiced", paid: "Paid", not_ordered: "Not ordered", expired: "Expired" };
  const orders = tbl([T("Organisation quotations made this month"), N("Number", "22mm"), N("KES", "40mm")],
    x.orders.map((r) => [esc(LABEL[r.live_status] || r.live_status), String(r.n), kes(r.v)]), "No organisation quotation this month.");
  const j = x.jobs;
  const jobs = tbl([T(""), N("", "44mm")], [
    ["Job cards", String(j.n)], ["Job cards with an invoice", String(j.invoiced)], ["Sales on those invoices, without VAT", kes(j.sale)],
    ["Job costs (all job cards)", kes(j.cost)], ["<b>Profit on invoiced jobs</b>", `<b>${kes(j.profit)}</b>`]]) +
    (j.losses.length ? tbl([T("Jobs that lost money"), T("Vehicle", "26mm"), N("Sale", "26mm"), N("Cost", "26mm"), N("Loss", "26mm")],
      j.losses.map((l) => [esc(`${l.number}${l.inv_number ? ` (${l.inv_number})` : ""}`), esc(l.reg_no || "—"), kes(l.sale), kes(l.cost), kes(Math.abs(l.profit))])) : `<p class="lead">No invoiced job lost money.</p>`);
  const top = tbl([T("Customer"), N("Invoices", "24mm"), N("Sales, without VAT", "40mm")], x.top.map((c) => [esc(c.name), String(c.n), kes(c.v)]), "No invoice this month.");
  const c = x.counts;
  const cars = tbl([T(""), N("Number", "30mm")], [["Cars registered", String(c.cars)], ["Checklists", String(c.checklists)], ["Job cards", String(c.jobcards)],
    ["Work reports", String(c.workreports)], ["Cars released", String(c.releases)]]);
  const pay = x.payroll;
  const payroll = tbl([T(""), N("Number", "22mm"), N("KES", "40mm")], [
    ["Payslips with a period ending this month", String(pay.slips.n), kes(pay.slips.v)], ["Standby days recorded", String(pay.dayPay.n), kes(pay.dayPay.v)],
    ["Standby pay not on a payslip yet", "", kes(pay.unslipped)], ["Labour owed to staff, not on a payslip yet", "", kes(pay.labourOwed)]]);
  const petty = tbl([T(""), N("KES", "40mm")], [["Money added", kes(x.petty.added)], ["Spent", kes(x.petty.spent)], ["Money returned", kes(x.petty.returned)], ["Counted difference", kes(x.petty.countedDiff)]]);
  const remind = x.closed ? `${esc(monthName(x.ym))} is closed: its figures no longer change.`
    : `<b>${esc(monthName(x.ym))} is not closed yet.</b> When these figures are right, close the month in Reports so its VAT and reports stop changing.`;
  return `<p class="lead">${esc(monthName(x.ym))}, ${esc(span(x.from, x.to))}, compared with ${esc(monthName(x.prevYm))}.</p>
${sec("Income statement", income + unslip)}${sec("Change on last month", vs)}${sec("VAT summary", vat)}${sec("Debts and their age", debts)}
${sec("Orders", orders)}${sec("Job profit", jobs)}${sec("Top customers", top)}${sec("Cars and jobs", cars)}${sec("Payroll", payroll)}${sec("Petty cash", petty)}${sec("Close the month", remind)}`;
}

/* ---------------- saved copies ---------------- */
// A fingerprint of everything a report is made from, so a later change in that period can be shown.
async function sourceStamp(from, to) {
  const money = (await all("SELECT kind, COUNT(*) n, COALESCE(SUM(total),0) t, COALESCE(SUM(voided),0) v FROM docs WHERE kind IN ('invoice','receipt','credit','debit') AND doc_date BETWEEN ? AND ? GROUP BY kind ORDER BY kind", from, to))
    .map((r) => ({ ...r, t: L.r2(r.t) }));
  const other = await all("SELECT kind, COUNT(*) n FROM docs WHERE kind NOT IN ('invoice','receipt','credit','debit') AND doc_date BETWEEN ? AND ? GROUP BY kind ORDER BY kind", from, to);
  const e = await one("SELECT COUNT(*) n, COALESCE(SUM(total),0) t FROM expenses WHERE exp_date BETWEEN ? AND ?", from, to);
  const jc = await one("SELECT COUNT(*) n, COALESCE(SUM(c.qty*c.unit_cost),0) t FROM jobcard_costs c JOIN docs j ON j.id=c.jobcard_id WHERE j.kind='jobcard' AND j.doc_date BETWEEN ? AND ?", from, to);
  const w = await one("SELECT COUNT(*) n, COALESCE(SUM(total),0) t, COALESCE(SUM(salary),0) s, COALESCE(SUM(commission),0) c FROM wages WHERE period_end BETWEEN ? AND ?", from, to);
  return JSON.stringify({
    money, other,
    expenses: { n: e.n, t: L.r2(e.t) },
    jobcosts: { n: jc.n, t: L.r2(jc.t) },
    wages: { n: w.n, t: L.r2(w.t), s: L.r2(w.s), c: L.r2(w.c) },
  });
}

// Makes and keeps one report. how: "scheduled", "made now" or "made again".
export async function makeReport(period, { how = "scheduled", userId = null } = {}) {
  const fig = period.kind === "weekly" ? await weeklyFigures(period.from, period.to) : await monthlyFigures(period.key);
  const body = period.kind === "weekly" ? renderWeekly(fig) : renderMonthly(fig);
  const info = await Q.run(`INSERT INTO saved_reports (kind, period_key, period_from, period_to, title, made_by, how, html, figures, stamp)
    VALUES (?,?,?,?,?,?,?,?,?,?)`, period.kind, period.key, period.from, period.to, periodTitle(period), userId, how, body, JSON.stringify(fig), await sourceStamp(period.from, period.to));
  return Number(info.id);
}
const getReport = (id) => one("SELECT * FROM saved_reports WHERE id=?", id);
export const publicUrl = async () => String(process.env.PUBLIC_URL || (await setting("public_url")) || "").trim().replace(/\/+$/, "");

/* ---------------- email ---------------- */
async function emailBody(r) {
  const x = JSON.parse(r.figures || "{}");
  const n = x.now || {};
  const rows = r.kind === "weekly"
    ? [["Sales, without VAT", n.sales], ["Money received", n.received], ["Gross margin", n.gross], ["New debts this week", n.newDebts], ["Total owed now", x.debts?.total], ["Overdue", x.debts?.overdue],
      ["Cars registered", n.cars, true], ["Job cards", n.jobcards, true], ["Organisations waiting to order", x.orders?.waiting?.n || 0, true]]
    : [["Sales, without VAT", x.income?.sales], ["Gross profit", x.income?.gross], ["Net profit before tax", x.income?.net], ["VAT payable", (x.vat?.out || 0) - (x.vat?.inVat || 0)],
      ["Total owed at month end", x.debts?.total], ["Cars registered", x.counts?.cars, true], ["Job cards", x.counts?.jobcards, true]];
  const url = await publicUrl();
  const link = url ? `${url}/reports/saved/${r.id}` : "";
  const gName = await garage();
  const td = "padding:6px 10px;border-bottom:1px solid #eee;font-family:Arial,sans-serif;font-size:14px";
  const htmlBody = `<div style="font-family:Arial,sans-serif;color:#222;max-width:560px">
<h2 style="margin:0 0 4px;font-size:20px">${esc(r.title)}</h2>
<p style="margin:0 0 14px;color:#666;font-size:13px">${esc(gName)}</p>
<table style="border-collapse:collapse;width:100%">${rows.map(([k, v, plain]) => `<tr><td style="${td}">${esc(k)}</td><td style="${td};text-align:right;font-weight:bold">${plain ? esc(String(v ?? 0)) : `KES ${esc(L.fmt(v || 0))}`}</td></tr>`).join("")}</table>
${link ? `<p style="margin:18px 0"><a href="${esc(link)}" style="background:#f2b705;color:#111;padding:10px 16px;border-radius:6px;text-decoration:none;font-weight:bold">Open the full report</a></p>` : `<p style="color:#666;font-size:13px">Open the full report in the garage system: Reports, then Saved reports.</p>`}
<p style="color:#999;font-size:12px">Sent by the garage system. Sign in to see the full report.</p></div>`;
  const text = `${r.title}\n${gName}\n\n${rows.map(([k, v, plain]) => `${k}: ${plain ? v ?? 0 : `KES ${L.fmt(v || 0)}`}`).join("\n")}\n\n${link ? `Full report: ${link}` : "Full report: Reports, then Saved reports, in the garage system."}\n`;
  return { html: htmlBody, text };
}

// Sends a saved report to the director's addresses in Settings. The report is kept whatever happens.
export async function emailReport(id) {
  const r = await getReport(id);
  if (!r) return "not found";
  const set = async (status, error = "") => await Q.run("UPDATE saved_reports SET email_status=?, email_error=?, emailed_at=CASE WHEN ?='sent' THEN datetime('now') ELSE emailed_at END WHERE id=?", status, error, status, id);
  const to = parseAddresses(await setting("report_emails")).good;
  if (!to.length) { await set("not sent", "No director's email in Settings."); return "not sent"; }
  if (!mailReady()) { await set("not sent", mailMissing()); return "not sent"; }
  try {
    const body = await emailBody(r);
    const gName = await garage();
    await sendMail({ to, subject: `${gName}: ${r.title}`, html: body.html, text: body.text, fromName: gName });
    await set("sent", `To ${to.join(", ")}`);
    return "sent";
  } catch (e) {
    await set("failed", String(e?.message || e).slice(0, 300));
    return "failed";
  }
}

/* ---------------- pages ---------------- */
async function showReport(req, ctx) {
  const r = await getReport(Number(ctx.params[0]));
  if (!r) return go("/reports/saved", "", "That report was not found.");
  if (isBoss(ctx.user) && !r.opened_at) await Q.run("UPDATE saved_reports SET opened_at=datetime('now') WHERE id=?", r.id);
  const changed = (await sourceStamp(r.period_from, r.period_to)) !== r.stamp;
  const later = await one("SELECT id FROM saved_reports WHERE kind=? AND period_key=? AND id>? ORDER BY id DESC LIMIT 1", r.kind, r.period_key, r.id);
  const emailLine = r.email_status === "sent" ? `Emailed ${esc(L.dateTime(r.emailed_at))}. ${esc(r.email_error)}`
    : r.email_status ? `Email ${esc(r.email_status)}: ${esc(r.email_error)}` : "Not emailed.";
  const banner = [
    changed ? `<b>Figures changed after this report was made.</b> Papers in this period were added or changed since ${esc(L.dateTime(r.made_at))}.
      <form method="post" action="/reports/saved/${r.id}/remake"><button>Make it again</button></form> The old copy is kept.` : "",
    later ? `A newer copy of this report exists: <a href="/reports/saved/${later.id}">open it</a>.` : "",
    `Made ${esc(L.dateTime(r.made_at))} (${esc(r.how)}). ${emailLine}
      <form method="post" action="/reports/saved/${r.id}/email"><button>Send by email</button></form> <a href="/reports/saved">All saved reports</a>`,
  ].filter(Boolean).join("<br>");
  const label = r.kind === "weekly" ? "WEEKLY REPORT" : "MONTHLY REPORT";
  const period = r.kind === "weekly" ? `${L.shortDate(r.period_from)} – ${L.shortDate(r.period_to)}` : monthName(r.period_key);
  return html(await reportDoc({ title: `${await garage()} - ${r.title}`, label, period, body: r.html, banner, user: ctx.user }));
}

async function liveReport(req, ctx, kind) {
  const sp = ctx.url.searchParams;
  let p;
  if (kind === "weekly") {
    const from = /^\d{4}-\d{2}-\d{2}$/.test(sp.get("from") || "") ? weekOf(sp.get("from")).from : weekOf(L.today()).from;
    p = weekPeriod(from);
  } else {
    p = monthPeriod(/^\d{4}-\d{2}$/.test(sp.get("month") || "") ? sp.get("month") : prevMonth(L.today().slice(0, 7)));
  }
  const body = kind === "weekly" ? renderWeekly(await weeklyFigures(p.from, p.to)) : renderMonthly(await monthlyFigures(p.key));
  const banner = `Live figures, not saved. Saved copies are in <a href="/reports/saved">Saved reports</a>.`;
  return html(await reportDoc({ title: `${await garage()} - ${periodTitle(p)}`, label: kind === "weekly" ? "WEEKLY REPORT" : "MONTHLY REPORT",
    period: kind === "weekly" ? `${L.shortDate(p.from)} – ${L.shortDate(p.to)}` : monthName(p.key), body, banner, user: ctx.user }));
}

async function overviewPage(req, ctx, kind) {
  const weekly = kind === "weekly";
  const recent = await all("SELECT * FROM saved_reports WHERE kind=? ORDER BY id DESC LIMIT 6", kind);
  const picks = weekly
    ? Array.from({ length: 8 }, (_, i) => weekPeriod(L.addDays(weekOf(L.today()).from, -7 * i)))
    : Array.from({ length: 12 }, (_, i) => { let ym = L.today().slice(0, 7); for (let k = 0; k <= i; k++) ym = prevMonth(ym); return monthPeriod(ym); });
  const to = parseAddresses(await setting("report_emails")).good;
  const main = `<div class="card"><h2>${weekly ? "Weekly report" : "Monthly report"}</h2>
    <p>${weekly ? "Made by itself every <b>Saturday at 20:00</b> for Sunday to Saturday." : "Made by itself on the <b>1st of each month at 07:00</b> for the month before."}
      Each copy is saved, and emailed to ${to.length ? esc(to.join(", ")) : "the director's email once it is set in Settings"}.</p>
    <div class="actions">
      <form method="post" action="/reports/make-${weekly ? "weekly" : "monthly"}-now"><button class="btn gold">${weekly ? "Make this week's report now" : "Make last month's report now"}</button></form>
      <a class="btn ghost" href="/reports/saved?kind=${kind}">Saved ${kind} reports</a><a class="btn ghost" href="/reports">All reports</a></div>
    <p class="muted">${weekly ? "Making it now does not replace the Saturday copy." : "Making it now does not replace the copy made on the 1st."}</p></div>
  <div class="card"><h2>Latest saved</h2>${recent.length ? table(["Report", "Made", "How", "Email"], recent.map((r) => [
    { html: `<a href="/reports/saved/${r.id}">${esc(r.title)}</a>` }, L.dateTime(r.made_at), r.how, r.email_status || "—"])) : `<p class="muted">None yet.</p>`}</div>
  <div class="card"><h2>Look at any ${weekly ? "week" : "month"}</h2><p class="muted">Live figures, not saved.</p>
    <div class="actions" style="flex-wrap:wrap">${picks.map((p) => `<a class="btn ghost sm" href="/reports/live/${kind}?${weekly ? `from=${p.from}` : `month=${p.key}`}">${esc(weekly ? `${L.shortDate(p.from)} – ${L.shortDate(p.to)}` : monthName(p.key))}</a>`).join(" ")}</div></div>`;
  return html(await layout(ctx.user, weekly ? "Weekly report" : "Monthly report", main, { path: "/reports" }));
}

const savedList = defineList({
  path: "/reports/saved", title: "Saved reports", noun: "report(s)", csvName: "saved-reports.csv",
  sql: "SELECT r.id, r.kind, r.period_key, r.period_from, r.period_to, r.title, r.made_at, r.how, r.email_status, r.email_error, r.opened_at, u.name AS made_by_name FROM saved_reports r LEFT JOIN users u ON u.id=r.made_by",
  date: "period_to",
  search: { cols: ["title", "email_error"], placeholder: "Report title or email note" },
  filters: [
    { name: "kind", label: "Report", options: [["weekly", "Weekly", "kind='weekly'"], ["monthly", "Monthly", "kind='monthly'"]] },
    { name: "how", label: "Made", options: [["scheduled", "By itself", "how='scheduled'"], ["now", "Made now", "how='made now'"], ["again", "Made again", "how='made again'"]] },
    { name: "email", label: "Email", options: [["sent", "Sent", "email_status='sent'"], ["notsent", "Not sent", "email_status='not sent'"], ["failed", "Failed", "email_status='failed'"]] },
    { name: "opened", ...yesNo("Opened", "opened_at IS NOT NULL", "opened_at IS NULL", "Opened", "Not opened yet") },
  ],
  order: "id DESC",
  actions: () => `<form method="post" action="/reports/make-weekly-now" style="display:inline"><button class="btn gold">Make this week's report now</button></form>
    <form method="post" action="/reports/make-monthly-now" style="display:inline"><button class="btn ghost">Make last month's report now</button></form>
    <a class="btn ghost" href="/reports/weekly">Weekly report</a><a class="btn ghost" href="/reports/monthly">Monthly report</a>`,
  note: "Weekly reports are made every Saturday at 20:00 and monthly reports on the 1st at 07:00. Every copy is kept.",
  columns: [
    { h: "Report", cell: (r) => ({ html: `<a href="/reports/saved/${r.id}">${esc(r.title)}</a>`, text: r.title }) },
    { h: "Made", cell: (r) => L.dateTime(r.made_at), csv: (r) => r.made_at },
    { h: "How", cell: (r) => (r.how === "scheduled" ? "By itself" : `${r.how}${r.made_by_name ? ` by ${r.made_by_name}` : ""}`) },
    { h: "Email", cell: (r) => (r.email_status ? `${r.email_status}${r.email_status !== "sent" && r.email_error ? `: ${r.email_error}` : ""}` : "—") },
    { h: "Opened", cell: (r) => (r.opened_at ? "Yes" : "Not yet") },
  ],
});

function makeNow(ctx, kind) {
  return (async () => {
    const p = kind === "weekly" ? { ...weekPeriod(weekOf(L.today()).from), to: L.today() } : monthPeriod(prevMonth(L.today().slice(0, 7)));
    const id = await makeReport(p, { how: "made now", userId: ctx.user.id });
    return go(`/reports/saved/${id}`);
  })();
}
function remake(ctx) {
  return (async () => {
    const r = await getReport(Number(ctx.params[0]));
    if (!r) return go("/reports/saved", "", "That report was not found.");
    const id = await makeReport({ kind: r.kind, key: r.period_key, from: r.period_from, to: r.period_to }, { how: "made again", userId: ctx.user.id });
    return go(`/reports/saved/${id}`);
  })();
}
// Sends (or sends again) one saved report. Its page shows whether it went.
async function sendNow(ctx) {
  return (async () => {
    const id = Number(ctx.params[0]);
    await emailReport(id);
    return go(`/reports/saved/${id}`);
  })();
}

export const reportsRoutes = [
  ...savedList.routes,
  ["GET", /^\/reports\/saved\/(\d+)$/, showReport],
  ["POST", /^\/reports\/saved\/(\d+)\/remake$/, (req, ctx) => remake({ ...ctx, req })],
  ["POST", /^\/reports\/saved\/(\d+)\/email$/, (req, ctx) => sendNow({ ...ctx, req })],
  ["POST", /^\/reports\/make-weekly-now$/, (req, ctx) => makeNow({ ...ctx, req }, "weekly")],
  ["POST", /^\/reports\/make-monthly-now$/, (req, ctx) => makeNow({ ...ctx, req }, "monthly")],
  ["GET", /^\/reports\/weekly$/, (req, ctx) => overviewPage(req, ctx, "weekly")],
  ["GET", /^\/reports\/monthly$/, (req, ctx) => overviewPage(req, ctx, "monthly")],
  ["GET", /^\/reports\/live\/weekly$/, (req, ctx) => liveReport(req, ctx, "weekly")],
  ["GET", /^\/reports\/live\/monthly$/, (req, ctx) => liveReport(req, ctx, "monthly")],
];
