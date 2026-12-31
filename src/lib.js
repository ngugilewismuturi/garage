// Shared rules: money, VAT, document totals, numbers, locks, audit.
import * as Q from "./dbx.js";
import { setting, nextNumber } from "./db.js";
import { isBoss } from "./access.js";

export const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
export const num = (v) => {
  const n = Number(String(v ?? "").replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? n : 0;
};
export const fmt = (n) =>
  (Number.isFinite(Number(n)) ? Number(n) : 0).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const fmt0 = (n) => (Number.isFinite(Number(n)) ? Number(n) : 0).toLocaleString("en-KE", { maximumFractionDigits: 0 });
export const vatRate = async () => num((await setting("vat_rate")) || 16);
// The clock. Every date the system works out is in Nairobi time, so it stays right on a server set to UTC.
// For tests only, GARAGE_FAKE_NOW (for example 2026-12-19T19:59:00+03:00) starts the clock at that moment.
const FAKE_START = process.env.GARAGE_FAKE_NOW ? Date.parse(process.env.GARAGE_FAKE_NOW) : NaN;
const REAL_START = Date.now();
export const nowMs = () => (Number.isFinite(FAKE_START) ? FAKE_START + (Date.now() - REAL_START) : Date.now());
export const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Nairobi" }).format(new Date(nowMs())); // YYYY-MM-DD Nairobi
// Today's date and the time of day in Nairobi: { date: "YYYY-MM-DD", time: "HH:MM" }.
export function nowParts() {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Nairobi", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(nowMs())).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
export function longDate(d) {
  if (!d) return "";
  const dt = new Date(`${String(d).slice(0, 10)}T00:00:00`);
  if (isNaN(dt)) return d;
  return dt.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}
export function shortDate(d) {
  if (!d) return "";
  const dt = new Date(`${String(d).slice(0, 10)}T00:00:00`);
  return isNaN(dt) ? d : dt.toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "numeric" });
}
// A saved time (SQLite's datetime('now'), which is UTC) shown in Nairobi time.
export function dateTime(d) {
  if (!d) return "";
  const raw = String(d).trim().replace(" ", "T");
  const dt = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(raw) ? raw : `${raw}Z`);
  return isNaN(dt) ? d : dt.toLocaleString("en-GB", { timeZone: "Africa/Nairobi", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}
export function addDays(d, n) {
  const dt = new Date(`${d}T00:00:00`);
  dt.setDate(dt.getDate() + n);
  return dt.toLocaleDateString("en-CA");
}
export const monthOf = (d) => String(d || "").slice(0, 7);

export function words(n) {
  n = Math.round(Number(n) || 0);
  const ones = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
  const tens = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
  const u1000 = (x) => {
    let s = "";
    if (x >= 100) { s += ones[Math.floor(x / 100)] + " hundred"; x %= 100; if (x) s += " and "; }
    if (x >= 20) { s += tens[Math.floor(x / 10)]; x %= 10; if (x) s += "-" + ones[x]; }
    else if (x > 0 || (!s && x === 0)) s += ones[x];
    return s;
  };
  const u = (x) => {
    if (x === 0) return "zero";
    const parts = [];
    const mil = Math.floor(x / 1e6);
    if (mil) parts.push(u1000(mil) + " million");
    x %= 1e6;
    const th = Math.floor(x / 1e3);
    if (th) parts.push(u1000(th) + " thousand");
    x %= 1e3;
    if (x) parts.push(u1000(x));
    return parts.join(" ");
  };
  const s = u(n);
  return s.charAt(0).toUpperCase() + s.slice(1);
}
export function moneyWords(n) {
  const whole = Math.floor(Math.abs(Number(n) || 0));
  const c = Math.round((Math.abs(Number(n) || 0) - whole) * 100);
  return `${words(whole)}${c ? ` shillings and ${words(c)} cents` : " shillings"} only`;
}

/* ---------- documents ---------- */
export const KIND_LABEL = { labour: "Labour", part: "Part", sublet: "Sublet", other: "Other" };
export const DOC_TITLE = {
  quotation: "Quotation", invoice: "Invoice", receipt: "Receipt", credit: "Credit note",
  debit: "Debit note", release: "Release note", workreport: "Work report", jobcard: "Job card",
};

export const getDoc = (id, kind) => Q.get("SELECT * FROM docs WHERE id = ? AND kind = ?", id, kind);
export const getLines = (kind, id) => Q.all("SELECT * FROM lines WHERE doc_kind = ? AND doc_id = ? ORDER BY position, id", kind, id);
export const customer = async (id) => (id ? Q.get("SELECT * FROM customers WHERE id = ?", id) : null);
export const vehicle = async (id) => (id ? Q.get("SELECT * FROM vehicles WHERE id = ?", id) : null);

export async function calcLines(lines, docVatOn) {
  const rate = await vatRate();
  let subtotal = 0, vat = 0;
  const out = lines.map((l) => {
    const amount = r2(num(l.qty) * num(l.unit_price));
    const taxable = !!docVatOn && !!l.vat_on;
    const lineVat = taxable ? r2((amount * rate) / 100) : 0;
    subtotal += amount;
    vat += lineVat;
    return { ...l, amount, lineVat, taxable };
  });
  return { lines: out, subtotal: r2(subtotal), vat: r2(vat), total: r2(subtotal + vat), rate };
}

export async function totalsOf(kind, id) {
  const doc = await getDoc(id, kind);
  if (!doc) return null;
  const t = await calcLines(await getLines(kind, id), doc.vat_on);
  const paid = doc.kind === "invoice" ? await paidOn(id) : 0;
  const credited = doc.kind === "invoice" ? await creditedOn(id) : 0;
  const debited = doc.kind === "invoice" ? await debitedOn(id) : 0;
  const balance = r2(t.total - paid - credited + debited);
  return { ...t, doc, paid, credited, debited, balance };
}

// Many invoices' money in one query instead of totalsOf per invoice: id -> { ...invoice, paid, credited, debited, balance }.
// `where` is SQL about the invoice (alias d) with ? placeholders, for example "d.voided=0 AND d.customer_id=?".
export async function invoiceMoney(where = "1=1", params = []) {
  const rows = await Q.all(`SELECT d.id, d.number, d.doc_date, d.customer_id, d.vehicle_id, d.total, d.subtotal, d.vat, d.voided,
      c.name AS cust_name, v.reg_no, COALESCE(m.paid,0) AS paid, COALESCE(m.credited,0) AS credited, COALESCE(m.debited,0) AS debited
    FROM docs d LEFT JOIN customers c ON c.id=d.customer_id LEFT JOIN vehicles v ON v.id=d.vehicle_id
    LEFT JOIN (SELECT invoice_id, SUM(CASE WHEN kind='receipt' THEN total ELSE 0 END) AS paid,
        SUM(CASE WHEN kind='credit' THEN total ELSE 0 END) AS credited, SUM(CASE WHEN kind='debit' THEN total ELSE 0 END) AS debited
      FROM docs WHERE kind IN ('receipt','credit','debit') AND voided=0 AND invoice_id IS NOT NULL GROUP BY invoice_id) m ON m.invoice_id=d.id
    WHERE d.kind='invoice' AND (${where}) ORDER BY d.doc_date, d.id`, ...params);
  return new Map(rows.map((r) => [r.id, { ...r, paid: r2(r.paid), credited: r2(r.credited), debited: r2(r.debited), balance: r2(r.total - r.paid - r.credited + r.debited) }]));
}
// Whole days from a date to today (Nairobi).
export const daysSince = (d) => Math.max(0, Math.round((Date.parse(`${today()}T00:00:00Z`) - Date.parse(`${String(d).slice(0, 10)}T00:00:00Z`)) / 86400000));

export const paidOn = async (invoiceId) =>
  r2((await Q.get("SELECT COALESCE(SUM(total),0) v FROM docs WHERE kind='receipt' AND invoice_id = ? AND voided = 0", invoiceId)).v);
export const creditedOn = async (invoiceId) =>
  r2((await Q.get("SELECT COALESCE(SUM(total),0) v FROM docs WHERE kind='credit' AND invoice_id = ? AND voided = 0", invoiceId)).v);
export const debitedOn = async (invoiceId) =>
  r2((await Q.get("SELECT COALESCE(SUM(total),0) v FROM docs WHERE kind='debit' AND invoice_id = ? AND voided = 0", invoiceId)).v);

export async function invoiceStatus(invId) {
  const t = await totalsOf("invoice", invId);
  if (!t) return "—";
  if (t.doc.voided) return "Void";
  if (t.balance <= 0.004) return t.total > 0 ? "Paid" : "Open";
  if (t.paid > 0.004) return "Part paid";
  return "Open";
}

export async function saveLines(kind, id, lines) {
  await Q.run("DELETE FROM lines WHERE doc_kind = ? AND doc_id = ?", kind, id);
  let pos = 0;
  for (const l of lines) {
    if (!String(l.description || "").trim()) continue;
    await Q.run("INSERT INTO lines (doc_kind, doc_id, position, description, kind, qty, unit_price, vat_on, vat_reason) VALUES (?,?,?,?,?,?,?,?,?)",
      kind, id, pos, String(l.description).trim(), l.kind || "labour", num(l.qty) || 1, num(l.unit_price), l.vat_on ? 1 : 0, l.vat_reason || "");
    pos += 1;
  }
}

export async function storeTotals(kind, id) {
  const doc = await getDoc(id, kind);
  if (!doc) return;
  const t = await calcLines(await getLines(kind, id), doc.vat_on);
  await Q.run("UPDATE docs SET subtotal = ?, vat = ?, total = ?, updated_at = datetime('now') WHERE id = ? AND kind = ?", t.subtotal, t.vat, t.total, id, kind);
}

export async function createDoc(kind, fields, lines = []) {
  const number = fields.number || await nextNumber(kind);
  return Q.tx(async (q) => {
    const info = await q.run(`INSERT INTO docs (kind, number, rev, doc_date, customer_id, vehicle_id, mileage, complaint, note, ref,
      status, vat_on, vat_reason, approved_how, approved_by, parent_id, invoice_id, jobcard_id, intake_id, valid_until, due_on, requisition_no, order_no, user_id, extra)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`,
      kind, number, fields.rev || 1, fields.doc_date || today(), fields.customer_id || null, fields.vehicle_id || null,
      num(fields.mileage), fields.complaint || "", fields.note || "", fields.ref || "", fields.status || "draft",
      fields.vat_on === 0 ? 0 : 1, fields.vat_reason || "", fields.approved_how || "", fields.approved_by || "",
      fields.parent_id || null, fields.invoice_id || null, fields.jobcard_id || null, fields.intake_id || null,
      fields.valid_until || "", fields.due_on || "", fields.requisition_no || "", fields.order_no || "", fields.user_id || null, JSON.stringify(fields.extra || {}));
    const id = info.id;
    await saveLines(kind, id, lines);
    await storeTotals(kind, id);
    return id;
  });
}

/* ---------- locks ---------- */
export async function monthClosed(dateStr) {
  const r = await Q.get("SELECT ym FROM months WHERE ym = ? AND closed_at IS NOT NULL", monthOf(dateStr));
  return !!r;
}
// Times in the database are UTC (datetime('now')). Read them as UTC, not local time.
export function hoursSince(ts) {
  const t = Date.parse(`${String(ts).replace(" ", "T")}Z`);
  return (Date.now() - t) / 36e5;
}
// Money records: 24 hours for the counter, then only a director or manager.
export async function canEditMoney(user, doc) {
  if (!user) return false;
  if (await monthClosed(doc.doc_date)) return false;
  if (isBoss(user)) return true;
  if (user.role === "maintainer") return false;
  if (hoursSince(doc.created_at) <= 24 && user.role === "cashier") return true;
  return false;
}
export async function canEditSoft(user, doc) {
  if (!user) return false;
  if (await monthClosed(doc.doc_date)) return false;
  return isBoss(user) || user.role === "cashier";
}

// Expenses: the person who saved it can change or delete it for 24 hours, then a director or manager only.
export async function canEditExpense(user, exp) {
  if (!user || !exp) return false;
  if (await monthClosed(exp.exp_date)) return false;
  if (isBoss(user)) return true;
  return exp.user_id === user.id && hoursSince(exp.created_at) <= 24;
}

// An organisation quotation has an order row: waiting, ordered, invoiced, paid, not ordered or expired.
export async function ensureOrderRow(q, c) {
  if (!q || !c || !c.is_business) return null;
  let o = await Q.get("SELECT * FROM orders WHERE quotation_id=?", q.id);
  if (!o) {
    await Q.run("INSERT INTO orders (quotation_id, customer_id, status, user_id) VALUES (?,?,?,?) RETURNING id", q.id, q.customer_id, "waiting", q.user_id || null);
    o = await Q.get("SELECT * FROM orders WHERE quotation_id=?", q.id);
  }
  return o;
}

// The order status follows the invoice: invoiced when a live invoice exists, paid when it is fully paid.
export async function orderStatus(q, o) {
  const live = await Q.get("SELECT * FROM docs WHERE kind='invoice' AND parent_id=? AND voided=0 ORDER BY id DESC LIMIT 1", q.id);
  if (live) {
    const t = await totalsOf("invoice", live.id);
    return t && t.total > 0.004 && t.balance <= 0.004 ? "paid" : "invoiced";
  }
  if (o && o.order_no) return "ordered";
  if (o && o.status === "not_ordered") return "not_ordered";
  if (q.valid_until && String(q.valid_until) < today()) return "expired";
  return "waiting";
}

// A quotation is invoiced when it has a live invoice; when that invoice is voided or unlinked it goes back.
// For an organisation, the order row and the quotation status stay together.
export async function syncQuotationStatus(qid) {
  if (!qid) return;
  const q = await getDoc(qid, "quotation");
  if (!q) return;
  const c = await customer(q.customer_id);
  if (c?.is_business) {
    const o = await ensureOrderRow(q, c);
    const st = await orderStatus(q, o);
    if (o && o.status !== st) await Q.run("UPDATE orders SET status=?, updated_at=datetime('now') WHERE id=?", st, o.id);
    if (q.status !== st) await Q.run("UPDATE docs SET status=?, updated_at=datetime('now') WHERE id=? AND kind='quotation'", st, qid);
    return;
  }
  const live = await Q.get("SELECT * FROM docs WHERE kind='invoice' AND parent_id=? AND voided=0 ORDER BY id DESC LIMIT 1", qid);
  if (live) {
    const t = await totalsOf("invoice", live.id);
    const st = t && t.total > 0.004 && t.balance <= 0.004 ? "paid" : "invoiced";
    if (q.status !== st) await Q.run("UPDATE docs SET status=?, updated_at=datetime('now') WHERE id=? AND kind='quotation'", st, qid);
  } else if (["invoiced", "paid"].includes(q.status)) {
    const back = q.approved_how ? "approved" : "sent";
    await Q.run("UPDATE docs SET status=?, updated_at=datetime('now') WHERE id=? AND kind='quotation'", back, qid);
  }
}

// After a receipt, credit note or write-off changes an invoice balance, keep its quotation status right.
export async function syncInvoiceQuotation(invoiceId) {
  if (!invoiceId) return;
  const inv = await getDoc(invoiceId, "invoice");
  if (inv && inv.parent_id) await syncQuotationStatus(inv.parent_id);
}

// Put stock back when a job card is edited (before its lines are saved again).
export async function restoreJobCardStock(jcId, jcNumber, userId) {
  const rows = await Q.all("SELECT * FROM jobcard_costs WHERE jobcard_id=? AND kind='stock' AND part_id IS NOT NULL", jcId);
  for (const c of rows) {
    if (!c.qty) continue;
    await Q.run("UPDATE parts SET stock = stock + ? WHERE id=?", c.qty, c.part_id);
    await Q.run("INSERT INTO stock_moves (part_id, qty, unit_cost, reason, ref, user_id) VALUES (?,?,?,?,?,?)", c.part_id, c.qty, c.unit_cost, `Returned from ${jcNumber}`, jcNumber, userId || null);
  }
}

// Take a part from stock for a job card line and write the stock movement.
export async function takeStockPart(partId, qty, unitCost, jcNumber, userId) {
  await Q.run("UPDATE parts SET stock = stock - ? WHERE id=?", qty, partId);
  await Q.run("INSERT INTO stock_moves (part_id, qty, unit_cost, reason, ref, user_id) VALUES (?,?,?,?,?,?)", partId, -qty, unitCost, `Used on ${jcNumber}`, jcNumber, userId || null);
}

/* ---------- job card lines ---------- */
// A job card line is one of four kinds: a part from the store, a part bought for the job,
// a consumable, or labour. Labour names a staff member or an outside person.
export const JC_KINDS = ["stock", "bought", "consumable", "labour"];
export const JC_KIND_LABEL = { stock: "Part from the store", bought: "Part bought", consumable: "Consumable", labour: "Labour" };
export const JC_PAID_LABEL = { cash: "Cash", mpesa: "M-Pesa", bank: "Bank", owed: "Owed to the supplier", payroll: "With the month's pay", petty: "Petty cash" };
export const jcWho = (c) => (c.kind === "labour" ? (String(c.worker_name || "").trim() || (c.worker_id ? "Staff" : "Outside")) : "");
// Job costs are qty x unit_cost (without VAT). VAT on receipts is counted apart.
export function jcTotals(costs) {
  const by = { stock: 0, bought: 0, consumable: 0, labour: 0 };
  for (const c of costs) {
    const k = JC_KINDS.includes(c.kind) ? c.kind : "consumable";
    by[k] += (Number(c.qty) || 0) * (Number(c.unit_cost) || 0);
  }
  const parts = r2(by.stock + by.bought), consumables = r2(by.consumable), labour = r2(by.labour);
  const jobCost = r2(parts + consumables + labour);
  const vat = r2(costs.reduce((a, c) => a + (Number(c.vat) || 0), 0));
  return { parts, consumables, labour, jobCost, vat, total: r2(jobCost + vat) };
}

/* ---------- technician pay ---------- */
// Days in a date range, both ends counted.
export const daysBetween = (from, to) => Math.max(1, Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1);
export const monthLast = (ym) => {
  const [y, m] = ym.split("-").map(Number);
  return `${ym}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`;
};
export const isWholeMonth = (from, to) => /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to)
  && from.slice(0, 7) === to.slice(0, 7) && from.slice(8) === "01" && to === monthLast(from.slice(0, 7));
// Salary for a period: the monthly salary for a full calendar month, otherwise in proportion to the month it ends in.
export function salaryFor(user, from, to) {
  const ms = Number(user?.monthly_salary) || 0;
  if (!ms) return 0;
  if (isWholeMonth(from, to)) return r2(ms);
  const dim = Number(monthLast(String(to).slice(0, 7)).slice(8));
  return r2((ms * daysBetween(from, to)) / dim);
}
// The garage's profit for one calendar month before commission:
// sales without VAT - job costs - running expenses without VAT - salaries - standby pay.
export async function garageProfit(ym) {
  const from = `${ym}-01`, to = monthLast(ym);
  const sum = async (sql, ...a) => Number((await Q.get(sql, ...a))?.v) || 0;
  const sales = await sum("SELECT COALESCE(SUM(subtotal),0) v FROM docs WHERE kind='invoice' AND voided=0 AND doc_date BETWEEN ? AND ?", from, to)
    - await sum("SELECT COALESCE(SUM(subtotal),0) v FROM docs WHERE kind='credit' AND voided=0 AND doc_date BETWEEN ? AND ?", from, to)
    + await sum("SELECT COALESCE(SUM(subtotal),0) v FROM docs WHERE kind='debit' AND voided=0 AND doc_date BETWEEN ? AND ?", from, to);
  const jobCosts = await sum("SELECT COALESCE(SUM(c.qty*c.unit_cost),0) v FROM jobcard_costs c JOIN docs j ON j.id=c.jobcard_id WHERE j.kind='jobcard' AND j.doc_date BETWEEN ? AND ?", from, to);
  const expenses = await sum("SELECT COALESCE(SUM(net),0) v FROM expenses WHERE exp_date BETWEEN ? AND ?", from, to);
  const slipped = await sum("SELECT COALESCE(SUM(salary),0) v FROM wages WHERE substr(period_end,1,7)=?", ym);
  const unslipped = await sum(`SELECT COALESCE(SUM(monthly_salary),0) v FROM users WHERE active=1 AND paid=1 AND role<>'maintainer'
    AND monthly_salary>0 AND id NOT IN (SELECT user_id FROM wages WHERE substr(period_end,1,7)=?)`, ym);
  const standby = await sum("SELECT COALESCE(SUM(amount),0) v FROM day_pay WHERE substr(day,1,7)=?", ym);
  return r2(sales - jobCosts - expenses - slipped - unslipped - standby);
}
export const commissionOn = (pct, profit) => (Number(pct) > 0 && profit > 0 ? r2((Number(pct) * profit) / 100) : 0);
// Labour lines with Paid from "With the month's pay" that no payslip has taken yet (or that this payslip already has).
export const labourToPay = (userId, to, wageId = null) => Q.all(`SELECT c.*, j.doc_date, j.number AS jc_number FROM jobcard_costs c JOIN docs j ON j.id=c.jobcard_id
    WHERE j.kind='jobcard' AND c.kind='labour' AND c.worker_id=? AND c.paid_from='payroll'
      AND (c.wage_id IS NULL OR c.wage_id=?) AND j.doc_date <= ?
    ORDER BY j.doc_date, j.id, c.id`, userId, wageId, to);
// Other labour lines for this person in the period: paid at once, or already on another payslip. Kept out of the total.
export const labourAlreadyPaid = (userId, from, to, wageId = null) => Q.all(`SELECT c.*, j.doc_date, j.number AS jc_number FROM jobcard_costs c JOIN docs j ON j.id=c.jobcard_id
    WHERE j.kind='jobcard' AND c.kind='labour' AND c.worker_id=? AND j.doc_date BETWEEN ? AND ?
      AND NOT (c.paid_from='payroll' AND c.wage_id IS NULL)
      AND (c.wage_id IS NULL OR c.wage_id<>?)
    ORDER BY j.doc_date, j.id, c.id`, userId, from, to, wageId);
// What was paid for one unit, VAT included: the job card shows and takes this figure.
export const jcPaidEach = (c) => r2((Number(c.unit_cost) || 0) + (Number(c.qty) ? (Number(c.vat) || 0) / Number(c.qty) : 0));
export const jcLineCost = (c) => r2((Number(c.qty) || 0) * (Number(c.unit_cost) || 0));

/* ---------- audit ---------- */
export async function log(user, table, recordId, action, oldValue, newValue) {
  await Q.run("INSERT INTO audit (user_id, table_name, record_id, action, old_value, new_value) VALUES (?,?,?,?,?,?)",
    user?.id || null, table, recordId || null, action,
    oldValue == null ? null : JSON.stringify(oldValue), newValue == null ? null : JSON.stringify(newValue));
}
