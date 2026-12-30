// Brings documents exported from Odoo into this system: quotations and sales orders become quotations,
// posted invoices become invoices (linked to their quotation), and what was already paid in Odoo becomes
// a receipt, so the debts page shows what is still owed. Odoo's own numbers are kept (S02456, INV/2026/0364).
// The Odoo exports hold one total per document, not its lines, so each document gets one or two summary
// lines that add up to Odoo's figures. Safe to run again: a document whose number is already here is skipped.
// Reads my-garage/odoo-import.json (made from the Odoo exports; it stays on this computer).
// import-odoo.bat runs this against the online records (online.env).
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const FILE = process.argv[2] || join(ROOT, "my-garage", "odoo-import.json");
if (!existsSync(FILE)) { console.log(`${FILE} is missing.`); process.exit(1); }
const data = JSON.parse(readFileSync(FILE, "utf8"));
if (!process.env.DATABASE_URL && !process.argv.includes("--local")) { console.log("online.env has no DATABASE_URL. Run set-online-db.bat first."); process.exit(1); }

const Q = await import("../src/dbx.js");
const L = await import("../src/lib.js");
const where = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL).host : "this computer's records";
console.log(`Records: ${where}`);
const expenses = data.expenses || [];
console.log(`From Odoo: ${data.orders.length} quotations and sales orders, ${data.invoices.length} invoices and ${expenses.length} expenses (since ${data.window_from}).`);
if (!process.argv.includes("--yes")) {
  const yes = prompt("Type yes and press Enter to bring them in:");
  if (String(yes || "").trim().toLowerCase() !== "yes") { console.log("Nothing was changed."); process.exit(0); }
}

const business = new Set((data.business_customers || []).map((n) => n.toLowerCase()));
const custIds = new Map();
async function customerId(name) {
  const key = name.toLowerCase();
  if (custIds.has(key)) return custIds.get(key);
  let c = await Q.get("SELECT id FROM customers WHERE lower(name) = ? ORDER BY id LIMIT 1", key);
  if (!c) c = await Q.run("INSERT INTO customers (name, is_business, note) VALUES (?,?,?) RETURNING id", name, business.has(key) ? 1 : 0, "Brought in from Odoo");
  custIds.set(key, c.id);
  return c.id;
}
async function vehicleId(reg, custId) {
  if (!reg) return null;
  await Q.run("INSERT INTO vehicles (reg_no, customer_id) VALUES (?,?) ON CONFLICT(reg_no) DO NOTHING", reg, custId);
  return (await Q.get("SELECT id FROM vehicles WHERE reg_no = ?", reg)).id;
}
const existing = async (kind, number) => (await Q.get("SELECT id FROM docs WHERE kind = ? AND number = ?", kind, number))?.id;
const linesFor = (vatNet, noVatNet, total, what) => {
  if (vatNet === undefined) return [{ description: `${what} as recorded in Odoo (Odoo's export gives the total only)`, kind: "labour", qty: 1, unit_price: total, vat_on: 0, vat_reason: "Total from Odoo" }];
  const out = [];
  if (vatNet > 0.004) out.push({ description: `${what} as recorded in Odoo: items with VAT`, kind: "labour", qty: 1, unit_price: vatNet, vat_on: 1 });
  if (noVatNet > 0.004) out.push({ description: `${what} as recorded in Odoo: items without VAT`, kind: "labour", qty: 1, unit_price: noVatNet, vat_on: 0, vat_reason: "As in Odoo" });
  if (!out.length) out.push({ description: `${what} as recorded in Odoo`, kind: "labour", qty: 1, unit_price: 0, vat_on: 0 });
  return out;
};

let made = { quotation: 0, invoice: 0, receipt: 0, expense: 0 }, skipped = 0;
const qIds = new Map();
let step = 0;
const progress = (what) => { step++; if (step % 10 === 0) console.log(`  ${step} of ${data.orders.length + data.invoices.length + expenses.length} done (${what})...`); };
console.log("Working. From this computer each record takes a few seconds, so this can take 10 to 20 minutes.");
for (const o of data.orders) {
  progress("quotations");
  let id = await existing("quotation", o.number);
  if (id) skipped++;
  else {
    const cid = await customerId(o.customer);
    id = await L.createDoc("quotation", {
      number: o.number, doc_date: o.date, customer_id: cid, vehicle_id: await vehicleId(o.reg, cid), status: o.status,
      approved_how: o.status === "approved" ? "Odoo sales order" : "", approved_by: o.status === "approved" ? o.salesperson : "",
      note: `Brought in from Odoo (${o.number}, by ${o.salesperson || "—"}).`, ref: o.number, vat_on: 1,
    }, linesFor(o.vat_net, o.novat_net, o.total, "Work and parts"));
    made.quotation++;
  }
  qIds.set(o.number, id);
}
const owedCheck = [];
for (const v of data.invoices) {
  progress("invoices");
  let id = await existing("invoice", v.number);
  const cid = await customerId(v.customer);
  const isNew = !id;
  if (!isNew) skipped++;
  else id = await L.createDoc("invoice", {
    number: v.number, doc_date: v.date, due_on: v.due_on, customer_id: cid, vehicle_id: await vehicleId(v.reg, cid),
    parent_id: qIds.get(v.order) || null, status: "open", ref: v.order,
    note: `Brought in from Odoo (${v.number}${v.order ? `, order ${v.order}` : ""}, by ${v.salesperson || "—"}).`, vat_on: 1,
  }, linesFor(v.vat_net, v.novat_net, v.odoo_total, "Work and parts"));
  if (isNew) made.invoice++;
  const t = await L.totalsOf("invoice", id);
  // A run that stopped half way may have left an invoice without its Odoo payment: add only what is missing.
  const paid = Math.round((t.balance - v.still_owed) * 100) / 100;
  if (paid > 0.004) {
    const rid = await L.createDoc("receipt", {
      doc_date: v.date, customer_id: cid, vehicle_id: t.doc.vehicle_id, invoice_id: id, status: "cash",
      ref: "Paid in Odoo", approved_by: "Odoo", note: `Payment recorded in Odoo for ${v.number}; the payment date is the invoice date.`, vat_on: 1,
    }, []);
    await Q.run("UPDATE docs SET total = ?, subtotal = ? WHERE id = ? AND kind='receipt'", paid, paid, rid);
    made.receipt++;
  }
  await L.syncInvoiceQuotation(id);
  const after = await L.totalsOf("invoice", id);
  owedCheck.push([v.number, v.still_owed, after.balance, v.odoo_total, after.total]);
}
// Expenses (Odoo's petty cash and bill journal lines; reversed entries were left out with what they reversed).
for (const e of expenses) {
  progress("expenses");
  if (await Q.get("SELECT id FROM expenses WHERE ref = ?", e.ref)) { skipped++; continue; }
  await Q.run("INSERT INTO expenses (exp_date, category, description, net, vat, total, method, ref) VALUES (?,?,?,?,?,?,?,?)",
    e.date, e.category, e.description, e.amount, 0, e.amount, "cash", e.ref);
  made.expense++;
}
const off = owedCheck.filter(([, want, got, ot, nt]) => Math.abs(want - got) > 0.01 || Math.abs(ot - nt) > 0.01);
console.log(`\nAdded ${made.quotation} quotations, ${made.invoice} invoices, ${made.receipt} payments and ${made.expense} expenses. ${skipped} were already here and left alone.`);
const expTotal = (await Q.get("SELECT COALESCE(SUM(total),0) v FROM expenses WHERE ref LIKE 'Odoo %'")).v;
console.log(`Expenses from Odoo now here: KES ${Number(expTotal).toLocaleString("en-KE")} (Odoo: KES ${expenses.reduce((t, e) => t + e.amount, 0).toLocaleString("en-KE")}).`);
const owed = owedCheck.reduce((s, r) => s + r[2], 0);
console.log(`Still owed on the invoices added: KES ${owed.toLocaleString("en-KE", { maximumFractionDigits: 2 })}.`);
if (off.length) { console.log("These differ from Odoo by more than a cent:"); for (const r of off) console.log("  ", r.join("  ")); }
else console.log("Every invoice total and balance matches Odoo.");
process.exit(0);
