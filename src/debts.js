// Debts: what customers owe, who to call, promises and payments.
import { setting } from "./db.js";
import * as Q from "./dbx.js";
import * as L from "./lib.js";
import { layout, table, esc, field, area, sel, opt } from "./views.js";
import { S, N, go } from "./util.js";
import { pageNum, paginate, pageLinks, savedFilterBar } from "./filters.js";
import { weekOf } from "./listkit.js";
import { isBoss } from "./access.js";

const show = (p, msg, err) => go(p, msg, err);
const html = (body) => new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });

const NOTE_KINDS = [["call", "Phone call"], ["visit", "Visit"], ["message", "Message"], ["promise", "Promise"], ["other", "Other"]];
const NOTE_LABEL = Object.fromEntries(NOTE_KINDS);
const METHOD_LABEL = { cash: "Cash", mpesa: "M-Pesa", bank: "Bank", card: "Card" };

function daysBetween(a, b) {
  const A = Date.parse(`${String(a || "").slice(0, 10)}T00:00:00Z`);
  const B = Date.parse(`${String(b || "").slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(A) || !Number.isFinite(B)) return 0;
  return Math.round((B - A) / 86400000);
}

// Due date: a typed date wins, then "14 days" typed in the due box, then the customer's credit days.
export function dueDateOf(inv, cust) {
  const raw = String(inv.due_on || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const m = raw.match(/^(\d+)\s*day/i);
  if (m) return L.addDays(inv.doc_date, Number(m[1]));
  const cd = Math.max(0, Number(cust?.credit_days) || 0);
  return L.addDays(inv.doc_date, cd);
}

function looksLpo(v) { return /lpo|requisition/i.test(String(v || "")); }
function lpoOf(inv, quote) {
  if (looksLpo(inv.approved_by)) return String(inv.approved_by).trim();
  if (looksLpo(inv.ref)) return String(inv.ref).trim();
  if (quote && looksLpo(quote.approved_by)) return String(quote.approved_by).trim();
  return "";
}

// Sunday to Saturday, the same weeks as the director's weekly report.
function weekRange(today) {
  return weekOf(today);
}

// All customers with their unpaid invoices, balances, age buckets and notes.
async function buildBook(today = L.today()) {
  const customers = await Q.all("SELECT * FROM customers ORDER BY name");
  const sums = new Map();
  for (const r of await Q.all(`SELECT invoice_id,
      SUM(CASE WHEN kind='receipt' THEN total ELSE 0 END) paid,
      SUM(CASE WHEN kind='credit' THEN total ELSE 0 END) credited,
      SUM(CASE WHEN kind='debit' THEN total ELSE 0 END) debited
      FROM docs WHERE kind IN ('receipt','credit','debit') AND invoice_id IS NOT NULL AND voided=0 GROUP BY invoice_id`)) sums.set(r.invoice_id, r);
  const quotes = new Map((await Q.all("SELECT id, approved_by, approved_how FROM docs WHERE kind='quotation'")).map((q) => [q.id, q]));
  const vehReg = new Map((await Q.all("SELECT id, reg_no FROM vehicles")).map((v) => [v.id, v.reg_no]));
  const platesBy = new Map();
  for (const v of await Q.all("SELECT customer_id, reg_no FROM vehicles WHERE customer_id IS NOT NULL")) {
    if (!platesBy.has(v.customer_id)) platesBy.set(v.customer_id, []);
    platesBy.get(v.customer_id).push(v.reg_no);
  }
  const lastPay = new Map((await Q.all("SELECT customer_id, MAX(doc_date) d FROM docs WHERE kind='receipt' AND voided=0 AND customer_id IS NOT NULL GROUP BY customer_id")).map((r) => [r.customer_id, r.d]));
  const notesBy = new Map();
  for (const n of await Q.all("SELECT n.*, u.name AS user_name FROM debt_notes n LEFT JOIN users u ON u.id=n.user_id ORDER BY n.noted_on, n.id")) {
    if (!notesBy.has(n.customer_id)) notesBy.set(n.customer_id, []);
    notesBy.get(n.customer_id).push(n);
  }
  const refsBy = new Map();
  for (const d of await Q.all("SELECT id, number, customer_id, parent_id, ref, approved_by FROM docs WHERE kind='invoice' AND customer_id IS NOT NULL")) {
    const q = d.parent_id ? quotes.get(d.parent_id) : null;
    if (!refsBy.has(d.customer_id)) refsBy.set(d.customer_id, []);
    refsBy.get(d.customer_id).push(d.number, d.ref, d.approved_by, q?.approved_by);
  }
  const rows = new Map(customers.map((c) => [c.id, {
    c, invoices: [], total: 0, overdue: 0, buckets: { "0–30": 0, "31–60": 0, "61–90": 0, "Over 90": 0 },
    oldestAge: 0, lastPayment: lastPay.get(c.id) || "", notes: notesBy.get(c.id) || [],
    plates: (platesBy.get(c.id) || []).join(", "), refs: (refsBy.get(c.id) || []).join(" "),
    owing: false, promise: null, nextFollowUp: "",
  }]));
  for (const inv of await Q.all("SELECT * FROM docs WHERE kind='invoice' AND voided=0 AND customer_id IS NOT NULL ORDER BY doc_date, id")) {
    const row = rows.get(inv.customer_id);
    if (!row) continue;
    const s = sums.get(inv.id) || { paid: 0, credited: 0, debited: 0 };
    const paid = L.r2(s.paid), credited = L.r2(s.credited), debited = L.r2(s.debited);
    const balance = L.r2(Number(inv.total || 0) - paid - credited + debited);
    if (balance <= 0.004) continue;
    const due = dueDateOf(inv, row.c);
    const age = Math.max(0, daysBetween(inv.doc_date, today));
    const od = Math.max(0, daysBetween(due, today));
    row.invoices.push({
      ...inv, paid, credited, debited, balance, due, age, overdue: od,
      reg: vehReg.get(inv.vehicle_id) || "", lpo: lpoOf(inv, inv.parent_id ? quotes.get(inv.parent_id) : null),
    });
    row.owing = true;
    row.total = L.r2(row.total + balance);
    if (od > 0) row.overdue = L.r2(row.overdue + balance);
    if (age > row.oldestAge) row.oldestAge = age;
    const bucket = age <= 30 ? "0–30" : age <= 60 ? "31–60" : age <= 90 ? "61–90" : "Over 90";
    row.buckets[bucket] = L.r2(row.buckets[bucket] + balance);
  }
  for (const row of rows.values()) {
    row.invoices.sort((a, b) => a.doc_date.localeCompare(b.doc_date) || a.id - b.id);
    const newest = [...row.notes].reverse();
    const p = newest.find((n) => n.promised_on || Number(n.promised_amount) > 0.004);
    row.promise = p ? { on: p.promised_on || "", amount: Number(p.promised_amount) || 0 } : null;
    const f = newest.find((n) => n.next_follow_up);
    row.nextFollowUp = f ? f.next_follow_up : "";
  }
  return { rows: [...rows.values()], customers };
}

export async function promisesDueToday(today = L.today()) {
  return await Q.all(`SELECT n.*, c.name AS customer_name, c.phone AS customer_phone, d.number AS invoice_number
    FROM debt_notes n JOIN customers c ON c.id=n.customer_id LEFT JOIN docs d ON d.id=n.invoice_id
    WHERE n.promised_on = ? OR n.next_follow_up = ? ORDER BY n.id DESC LIMIT 50`, today, today);
}

function applyFilters(book, p, today) {
  const filter = p.get("filter") || "all";
  const q = (p.get("q") || "").trim().toLowerCase();
  const sort = p.get("sort") === "age" ? "age" : "amount";
  const { from: ws, to: we } = weekRange(today);
  let rows = book.rows.filter((r) => r.owing);
  if (filter === "individuals") rows = rows.filter((r) => !r.c.is_business);
  else if (filter === "organisations") rows = rows.filter((r) => !!r.c.is_business);
  else if (filter === "overdue") rows = rows.filter((r) => r.overdue > 0.004);
  else if (filter === "promised") rows = rows.filter((r) => r.notes.some((n) => n.promised_on && n.promised_on >= ws && n.promised_on <= we));
  else if (filter === "followup") rows = rows.filter((r) => r.nextFollowUp === today || r.notes.some((n) => n.next_follow_up === today));
  if (q) {
    rows = rows.filter((r) => {
      const hay = [r.c.name, r.c.phone, r.c.code, r.plates, r.refs, ...r.invoices.flatMap((i) => [i.number, i.ref, i.approved_by, i.lpo, i.reg])].join(" ").toLowerCase();
      return hay.includes(q);
    });
  }
  rows.sort((a, b) => sort === "age"
    ? (b.oldestAge - a.oldestAge || b.total - a.total || a.c.name.localeCompare(b.c.name))
    : (b.total - a.total || b.oldestAge - a.oldestAge || a.c.name.localeCompare(b.c.name)));
  return { rows, filter, q, sort };
}

function promiseLabel(r) {
  if (!r.promise) return "—";
  return `${r.promise.on ? L.longDate(r.promise.on) : "—"}${r.promise.amount ? ` · KES ${L.fmt(r.promise.amount)}` : ""}`;
}

const FILTERS = [["all", "All"], ["individuals", "Individuals"], ["organisations", "Organisations"], ["overdue", "Overdue"], ["promised", "Promised this week"], ["followup", "Follow up today"]];

async function debtsPage(req, ctx) {
  const today = L.today();
  const book = await buildBook(today);
  const { rows, filter, q, sort } = applyFilters(book, ctx.url.searchParams, today);
  const page = pageNum(ctx.url);
  // Print shows every customer found, not only the 50 on screen.
  const printing = ctx.url.searchParams.get("print") === "1";
  const pg = printing ? { rows, page: 1, totalPages: 1, total: rows.length } : paginate(rows, page);
  const pageRows = pg.rows;
  const totals = {
    total: rows.reduce((a, r) => a + r.total, 0), overdue: rows.reduce((a, r) => a + r.overdue, 0),
    oldest: rows.reduce((a, r) => Math.max(a, r.oldestAge), 0),
    b1: rows.reduce((a, r) => a + r.buckets["0–30"], 0), b2: rows.reduce((a, r) => a + r.buckets["31–60"], 0),
    b3: rows.reduce((a, r) => a + r.buckets["61–90"], 0), b4: rows.reduce((a, r) => a + r.buckets["Over 90"], 0),
  };
  const csvQs = new URLSearchParams({ filter, q, sort }).toString();
  const filterBar = `<div class="card no-print">
    <form method="get" action="/debts" style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end">
      <div class="f"><label for="f_filter">Show</label><select id="f_filter" name="filter">${FILTERS.map(([v, l]) => `<option value="${v}"${v === filter ? " selected" : ""}>${esc(l)}</option>`).join("")}</select></div>
      <div class="f" style="flex:1;min-width:220px"><label for="f_q">Search</label><input id="f_q" name="q" value="${esc(q)}" placeholder="Name, phone, number plate, invoice or LPO number"></div>
      <div class="f"><label for="f_sort">Sort</label><select id="f_sort" name="sort"><option value="amount"${sort === "amount" ? " selected" : ""}>Amount owed (highest first)</option><option value="age"${sort === "age" ? " selected" : ""}>Oldest unpaid invoice first</option></select></div>
      <button class="btn ghost">Show</button>
      <a class="btn" href="/debts?${esc(csvQs)}&amp;print=1" target="_blank" rel="noopener">Print</a>
      <a class="btn ghost" href="/debts.csv?${esc(csvQs)}">Export CSV</a>
      <a class="btn ghost" href="/debts">Clear filters</a>
    </form>
    <p class="muted" style="margin:8px 0 0"><b>${pg.total} customer(s) owe money · Total owed KES ${L.fmt(totals.total)} · Overdue KES ${L.fmt(totals.overdue)}</b></p>
    ${savedFilterBar("/debts", await Q.all("SELECT * FROM saved_filters WHERE user_id=? AND page=? ORDER BY id", ctx.user.id, "/debts"), csvQs)}
    <div class="no-print" style="margin-top:10px">${pageLinks("/debts", ctx.url.searchParams, pg.page, pg.totalPages)}</div>
  </div>`;
  const body = pageRows.map((r) => [
    { html: `<a href="/debts/${r.c.id}">${esc(r.c.name)}</a>` }, r.c.is_business ? "Organisation" : "Individual", esc(r.c.phone || "—"),
    L.fmt(r.total), L.fmt(r.overdue), String(r.oldestAge), L.fmt(r.buckets["0–30"]), L.fmt(r.buckets["31–60"]), L.fmt(r.buckets["61–90"]), L.fmt(r.buckets["Over 90"]),
    r.lastPayment ? L.longDate(r.lastPayment) : "—", esc(promiseLabel(r)), r.nextFollowUp ? L.longDate(r.nextFollowUp) : "—",
  ]);
  if (rows.length) body.push([
    { html: "<b>Totals</b>" }, "",
    { html: `<b>${rows.length} customer(s)</b>` }, { html: `<b>${L.fmt(totals.total)}</b>` }, { html: `<b>${L.fmt(totals.overdue)}</b>` },
    String(totals.oldest), { html: `<b>${L.fmt(totals.b1)}</b>` }, { html: `<b>${L.fmt(totals.b2)}</b>` }, { html: `<b>${L.fmt(totals.b3)}</b>` }, { html: `<b>${L.fmt(totals.b4)}</b>` },
    "", "", "",
  ]);
  const main = `${filterBar}<div class="card"><h2>Debts – money customers owe the garage</h2>
    <p class="muted">Amounts are invoice balances and include VAT. Age buckets count days from the invoice date. An invoice is overdue after its due date or after the invoice date plus the customer's credit days.</p>
    ${rows.length ? table(["Customer", "Type", "Phone", "Total owed", "Overdue", "Oldest invoice (days)", "0–30 days", "31–60 days", "61–90 days", "Over 90 days", "Last payment", "Promise", "Next follow-up"], body) : `<p class="muted">No customer owes money for these choices.</p>`}
  </div>`;
  return html(await layout(ctx.user, "Debts", `${main}${printing ? `<script>window.addEventListener('load', function () { window.print(); });</script>` : ""}`, { path: "/debts", wide: true }));
}

async function debtsCsv(req, ctx) {
  const today = L.today();
  const { rows } = applyFilters(await buildBook(today), ctx.url.searchParams, today);
  const cell = (v) => { const s = String(v ?? ""); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const out = [[
    "Customer", "Type", "Phone", "Total owed", "Overdue", "Oldest invoice days", "0-30 days", "31-60 days", "61-90 days", "Over 90 days",
    "Last payment", "Promise date", "Promise amount", "Next follow-up",
  ]];
  for (const r of rows) out.push([
    r.c.name, r.c.is_business ? "Organisation" : "Individual", r.c.phone || "", r.total, r.overdue, r.oldestAge,
    r.buckets["0–30"], r.buckets["31–60"], r.buckets["61–90"], r.buckets["Over 90"],
    r.lastPayment || "", r.promise?.on || "", r.promise?.amount || 0, r.nextFollowUp || "",
  ]);
  const total = rows.reduce((a, r) => a + r.total, 0), overdue = rows.reduce((a, r) => a + r.overdue, 0);
  out.push(["TOTAL", `${rows.length} customer(s)`, "", total, overdue, "", "", "", "", "", "", "", "", ""]);
  const csv = "\uFEFF" + out.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
  return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="debts.csv"' } });
}

function whatsappPhone(raw) {
  let d = String(raw || "").replace(/\D/g, "");
  if (!d) return "";
  if (d.startsWith("254")) return d;
  if (d.startsWith("0")) return `254${d.slice(1)}`;
  if (d.length === 9 && (d.startsWith("7") || d.startsWith("1"))) return `254${d}`;
  return d;
}

async function debtCustomerPage(req, ctx) {
  const id = Number(ctx.params[0]);
  const today = L.today();
  const book = await buildBook(today);
  const row = book.rows.find((r) => r.c.id === id);
  if (!row) return show("/debts", "", "Customer not found.");
  const c = row.c;
  const invNumbers = new Map((await Q.all("SELECT id, number FROM docs WHERE kind='invoice' AND customer_id=?", c.id)).map((x) => [x.id, x.number]));
  const payments = await Q.all(`SELECT r.*, i.number AS inv_number FROM docs r LEFT JOIN docs i ON i.id=r.invoice_id
    WHERE r.kind='receipt' AND r.voided=0 AND r.customer_id=? ORDER BY r.doc_date DESC, r.id DESC LIMIT 100`, c.id);
  const isManager = isBoss(ctx.user);
  const formatter = (n) => L.fmt(n);

  const wa = whatsappPhone(c.phone);
  let waMsg = `Hello ${c.name}, this is ${(await setting("garage_name")) || "the garage"}. Your account has an unpaid balance of KES ${L.fmt(row.total)}`;
  if (row.invoices.length) waMsg += ` on invoice(s) ${row.invoices.map((i) => i.number).join(", ")}`;
  waMsg += ". Kindly arrange payment. Thank you.";
  const waLink = wa ? `<a class="btn ghost sm" target="_blank" rel="noopener" href="https://wa.me/${esc(wa)}?text=${encodeURIComponent(waMsg)}">WhatsApp reminder</a>` : `<span class="pill">No phone for WhatsApp</span>`;

  const actions = `<div class="actions">
    <a class="btn ghost sm" href="/debts">Back to Debts</a>
    <a class="btn ghost sm" href="/doc/statement/${c.id}?from=2000-01-01&to=${today}" target="_blank">Print statement</a>
    ${waLink}
    ${isManager && row.owing ? `<form method="post" action="/debts/${c.id}/writeoff" onsubmit="return confirm('Write off KES ${esc(L.fmt(row.total))} as bad debt? A credit note will be issued for each unpaid invoice.')" style="display:inline"><input type="hidden" name="all" value="1"><button class="btn danger sm">Write off balance</button></form>` : ""}
  </div>`;

  const invRows = row.invoices.map((inv) => [
    { html: `<input type="checkbox" name="inv" value="${inv.id}" form="debtPayForm" title="Tick to pay this invoice">` },
    { html: `<a href="/invoices/${inv.id}">${esc(inv.number)}</a>` },
    L.longDate(inv.doc_date), L.longDate(inv.due), formatter(inv.total), formatter(inv.paid), formatter(inv.credited), formatter(inv.balance),
    String(inv.overdue), esc(inv.lpo || "—"),
    { html: isManager ? `<form method="post" action="/debts/${c.id}/writeoff" onsubmit="return confirm('Write off KES ${esc(L.fmt(inv.balance))} on ${esc(inv.number)} as bad debt?')" style="display:inline"><input type="hidden" name="invoice_id" value="${inv.id}"><button class="btn danger sm">Write off</button></form>` : "" },
  ]);
  const invoicesHtml = row.invoices.length
    ? table(["", "Number", "Date", "Due", "Total", "Paid", "Credited", "Balance", "Days overdue", "LPO number", ""], invRows)
    : `<p class="muted">No unpaid invoices.</p>`;

  const payCard = row.invoices.length ? `<div class="card"><h2>Record a payment</h2>
    <p class="muted">One amount is spread over the unpaid invoices, oldest first. Tick invoices above to pay only those. Each invoice gets its own receipt with the same reference.</p>
    <form method="post" action="/debts/${c.id}/pay" id="debtPayForm" onsubmit="if(!confirm('Record this payment?')) return false; var b=this.querySelector('button'); if(b) b.disabled=true; return true;">
      <div class="row">
        ${field("amount", "Amount received (KES)", L.r2(row.total), 'type="number" step="0.01" min="0.01" required')}
        ${field("pay_date", "Date", today, 'type="date" required')}
        ${sel("method", "Method", ["mpesa", "cash", "bank", "card"], "mpesa", METHOD_LABEL)}
        ${field("ref", "Bank or M-Pesa reference", "")}
      </div>
      <button class="btn gold">Record payment</button>
    </form></div>` : "";

  const paymentsHtml = payments.length ? table(["Number", "Date", "Invoice", "Method", "Reference", "Amount"], payments.map((p) => [
    { html: `<a href="/doc/receipt/${p.id}">${esc(p.number)}</a>` }, L.longDate(p.doc_date),
    p.inv_number ? { html: `<a href="/invoices/${p.invoice_id}">${esc(p.inv_number)}</a>` } : "—",
    METHOD_LABEL[p.status] || p.status || "—", p.ref || "—", L.fmt(p.total),
  ])) : `<p class="muted">No payments recorded yet.</p>`;

  const noteRows = [...row.notes].reverse().map((n) => [
    L.longDate(n.noted_on), n.user_name || "—", n.invoice_id ? (invNumbers.get(n.invoice_id) || `#${n.invoice_id}`) : "—",
    esc(NOTE_LABEL[n.kind] || n.kind), esc(n.note || "—"),
    n.promised_on ? L.longDate(n.promised_on) : "—", Number(n.promised_amount) ? L.fmt(n.promised_amount) : "—",
    n.next_follow_up ? L.longDate(n.next_follow_up) : "—",
  ]);
  const noteForm = `<div class="card"><h2>Add a note or promise</h2>
    <form method="post" action="/debts/${c.id}/notes">
      <div class="row">
        ${field("noted_on", "Date", today, 'type="date"')}
        ${sel("kind", "Kind", NOTE_KINDS.map(([v]) => v), "call", NOTE_LABEL)}
        <div class="f"><label for="f_invoice_id">Invoice (optional)</label><select id="f_invoice_id" name="invoice_id"><option value="">— none —</option>
          ${row.invoices.map((i) => `<option value="${i.id}">${esc(i.number)} · balance KES ${L.fmt(i.balance)}</option>`).join("")}</select></div>
      </div>
      ${area("note", "Note", "", 'placeholder="What was said or agreed"')}
      <div class="row">
        ${field("promised_on", "Promised date", "", 'type="date"')}
        ${field("promised_amount", "Promised amount (KES)", "", 'type="number" step="0.01" min="0"')}
        ${field("next_follow_up", "Next follow-up date", "", 'type="date"')}
      </div>
      <button class="btn gold">Save note</button>
    </form></div>`;

  const main = `<div class="card"><h2>${esc(c.name)}</h2>
    <p>${c.is_business ? "Organisation" : "Individual"} · ${esc(c.phone || "—")} · Credit days ${Number(c.credit_days) || 0}</p>
    <p>Total owed <b>KES ${L.fmt(row.total)}</b> · Overdue <b>KES ${L.fmt(row.overdue)}</b>${row.oldestAge ? ` · Oldest unpaid invoice ${row.oldestAge} day(s)` : ""}</p>
    ${row.promise ? `<p>Promise: <b>${esc(promiseLabel(row))}</b>${row.nextFollowUp ? ` · Next follow-up: <b>${esc(L.longDate(row.nextFollowUp))}</b>` : ""}</p>` : row.nextFollowUp ? `<p>Next follow-up: <b>${esc(L.longDate(row.nextFollowUp))}</b></p>` : ""}
    ${actions}
  </div>
  <div class="card"><h2>Unpaid invoices</h2>${invoicesHtml}</div>
  ${payCard}
  <div class="card"><h2>Payments</h2>${paymentsHtml}</div>
  ${noteForm}
  <div class="card"><h2>Notes log</h2>${noteRows.length ? table(["When", "Who", "Invoice", "Kind", "Note", "Promised date", "Promised amount", "Next follow-up"], noteRows) : `<p class="muted">No notes yet.</p>`}</div>`;
  return html(await layout(ctx.user, `Debts: ${c.name}`, main, { path: "/debts", wide: true }));
}

async function addDebtNote(ctx) {
  return (async () => {
    const cid = Number(ctx.params[0]);
    const c = await Q.get("SELECT * FROM customers WHERE id=?", cid);
    if (!c) return show("/debts", "", "Customer not found.");
    const f = await ctx.req.formData();
    const kind = S(f, "kind") || "call";
    const notedOn = S(f, "noted_on") || L.today();
    const promisedOn = S(f, "promised_on");
    const next = S(f, "next_follow_up");
    const note = S(f, "note");
    const promisedAmount = N(f, "promised_amount");
    const dateOk = (d) => !d || /^\d{4}-\d{2}-\d{2}$/.test(d);
    if (!NOTE_KIND_SET.has(kind)) return show(`/debts/${cid}`, "", "Choose the kind of note.");
    if (!dateOk(notedOn) || !dateOk(promisedOn) || !dateOk(next)) return show(`/debts/${cid}`, "", "Choose a valid date.");
    if (!note && !promisedOn && !promisedAmount && !next) return show(`/debts/${cid}`, "", "Add a note, a promise or a follow-up date.");
    let invoiceId = Number(f.get("invoice_id")) || null;
    if (invoiceId) {
      const inv = await L.getDoc(invoiceId, "invoice");
      if (!inv || inv.customer_id !== cid) return show(`/debts/${cid}`, "", "That invoice does not belong to this customer.");
    }
    const info = await Q.run("INSERT INTO debt_notes (customer_id, invoice_id, noted_on, user_id, kind, note, promised_on, promised_amount, next_follow_up) VALUES (?,?,?,?,?,?,?,?,?)", cid, invoiceId, notedOn, ctx.user.id, kind, note, promisedOn, promisedAmount, next);
    const nid = Number(info.id);
    await L.log(ctx.user, "debt_notes", nid, "create", null, { customer: c.name, kind, note, promised_on: promisedOn, promised_amount: promisedAmount, next_follow_up: next, invoice_id: invoiceId });
    return show(`/debts/${cid}`, "Note saved.");
  })();
}

async function recordDebtPayment(ctx) {
  return (async () => {
    const cid = Number(ctx.params[0]);
    const c = await Q.get("SELECT * FROM customers WHERE id=?", cid);
    if (!c) return show("/debts", "", "Customer not found.");
    if (!(isBoss(ctx.user) || ctx.user.role === "cashier")) return show(`/debts/${cid}`, "", "Only a director, manager or the sales person can record a payment.");
    const f = await ctx.req.formData();
    const amount = N(f, "amount");
    if (amount <= 0) return show(`/debts/${cid}`, "", "Enter the amount received.");
    const payDate = S(f, "pay_date") || L.today();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(payDate)) return show(`/debts/${cid}`, "", "Choose the payment date.");
    if (await L.monthClosed(payDate)) return show(`/debts/${cid}`, "", "That month is closed. Use a payment date in the open month.");
    const method = ["cash", "mpesa", "bank", "card"].includes(S(f, "method")) ? S(f, "method") : "mpesa";
    const ref = S(f, "ref");
    const ticked = new Set(f.getAll("inv").map(Number).filter(Boolean));
    const book = await buildBook(L.today());
    const row = book.rows.find((r) => r.c.id === cid);
    const unpaid = row ? row.invoices : [];
    if (!unpaid.length) return show(`/debts/${cid}`, "", "This customer has no unpaid invoices.");
    const chosen = ticked.size ? unpaid.filter((i) => ticked.has(i.id)) : unpaid;
    if (!chosen.length) return show(`/debts/${cid}`, "", "Tick at least one unpaid invoice of this customer.");
    const available = L.r2(chosen.reduce((a, i) => a + i.balance, 0));
    if (amount > available + 0.004) return show(`/debts/${cid}`, "", `The amount is more than the unpaid balance (KES ${L.fmt(available)}).`);
    let remaining = amount;
    let made = 0;
    const allocations = [];
    try {
      await Q.tx(async () => {
        for (const inv of chosen) {
          if (remaining <= 0.004) break;
          const pay = L.r2(Math.min(remaining, inv.balance));
          if (pay <= 0.004) continue;
          const dup = await Q.get("SELECT id FROM docs WHERE kind='receipt' AND invoice_id=? AND total=? AND COALESCE(ref,'')=? AND voided=0 AND created_at >= datetime('now','-1 minute')", inv.id, pay, ref);
          if (dup) throw new Error("A payment with this reference was just recorded on one of these invoices.");
          const rid = await L.createDoc("receipt", {
            doc_date: payDate, customer_id: c.id, vehicle_id: inv.vehicle_id, invoice_id: inv.id,
            status: method, ref, approved_by: ctx.user.name, user_id: ctx.user.id,
            note: chosen.length > 1 ? `Part of KES ${L.fmt(amount)} paid on account` : "", vat_on: 1,
          }, []);
          await Q.run("UPDATE docs SET total = ?, subtotal = ? WHERE id = ? AND kind='receipt'", pay, pay, rid);
          await L.log(ctx.user, "receipt", rid, "create", null, { invoice: inv.number, amount: pay, method, ref, spread: chosen.length > 1 });
          await L.syncInvoiceQuotation(inv.id);
          allocations.push({ inv, pay, rid });
          remaining = L.r2(remaining - pay);
          made++;
        }
      });
    } catch (e) { return show(`/debts/${cid}`, "", e.message); }
    return show(`/debts/${cid}`, `Payment recorded: ${made} receipt(s)${ref ? ` with reference ${ref}` : ""}.`);
  })();
}

async function writeOffDebt(ctx) {
  return (async () => {
    if (!isBoss(ctx.user)) return show(`/debts/${ctx.params[0]}`, "", "Only a director or manager can write off a debt.");
    const cid = Number(ctx.params[0]);
    const c = await Q.get("SELECT * FROM customers WHERE id=?", cid);
    if (!c) return show("/debts", "", "Customer not found.");
    const f = await ctx.req.formData();
    const all = f.get("all") === "1";
    const invoiceId = Number(f.get("invoice_id")) || 0;
    const today = L.today();
    if (await L.monthClosed(today)) return show(`/debts/${cid}`, "", "This month is closed.");
    const row = (await buildBook(today)).rows.find((r) => r.c.id === cid);
    const unpaid = row ? row.invoices : [];
    let targets = [];
    if (all) targets = unpaid;
    else {
      const inv = unpaid.find((i) => i.id === invoiceId);
      if (!inv) return show(`/debts/${cid}`, "", "That invoice has no unpaid balance.");
      targets = [inv];
    }
    if (!targets.length) return show(`/debts/${cid}`, "", "There is no unpaid balance to write off.");
    let count = 0, total = 0;
    await Q.tx(async () => {
      for (const inv of targets) {
        if (inv.balance <= 0.004) continue;
        const nid = await L.createDoc("credit", {
          doc_date: today, customer_id: c.id, vehicle_id: inv.vehicle_id, invoice_id: inv.id,
          note: "Bad debt written off", vat_on: 0, vat_reason: "Bad debt written off",
          approved_by: ctx.user.name, status: "issued", user_id: ctx.user.id,
        }, [{ description: "Bad debt written off", kind: "other", qty: 1, unit_price: inv.balance, vat_on: 0 }]);
        await L.log(ctx.user, "credit", nid, "create", null, { invoice: inv.number, total: inv.balance, write_off: true, note: "Bad debt written off" });
        await L.syncInvoiceQuotation(inv.id);
        count++; total = L.r2(total + inv.balance);
      }
    });
    return show(`/debts/${cid}`, `${count} credit note(s) issued: Bad debt written off (KES ${L.fmt(total)}).`);
  })();
}

const NOTE_KIND_SET = new Set(NOTE_KINDS.map(([v]) => v));

export const debtRoutes = [
  ["GET", /^\/debts$/, debtsPage],
  ["GET", /^\/debts\.csv$/, debtsCsv],
  ["GET", /^\/debts\/(\d+)$/, debtCustomerPage],
  ["POST", /^\/debts\/(\d+)\/notes$/, (req, ctx) => addDebtNote({ ...ctx, req })],
  ["POST", /^\/debts\/(\d+)\/pay$/, (req, ctx) => recordDebtPayment({ ...ctx, req })],
  ["POST", /^\/debts\/(\d+)\/writeoff$/, (req, ctx) => writeOffDebt({ ...ctx, req })],
];
