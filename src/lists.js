// The list pages, each one a definition for the list engine (src/listkit.js).
// Every list: search, dates with quick picks, its own filters, count and totals, Print, Export CSV,
// 50 rows a page and saved filters. Money figures follow the same rules as the invoice page and Debts.
import * as Q from "./dbx.js";
import * as L from "./lib.js";
import { esc, statusPill } from "./views.js";
import { BRANDS } from "./brands.js";
import { defineList, TYPE_OPTIONS, yesNo, peopleOptions, likeArg } from "./listkit.js";
import { auditPlain } from "./admin.js";
import { isBoss, can } from "./access.js";

/* ---------------- shared SQL pieces ---------------- */

// Receipts, credit notes and debit notes per invoice, counted once. Void ones do not count.
export const MONEY = `LEFT JOIN (SELECT invoice_id,
    SUM(CASE WHEN kind='receipt' THEN total ELSE 0 END) AS paid,
    SUM(CASE WHEN kind='credit' THEN total ELSE 0 END) AS credited,
    SUM(CASE WHEN kind='debit' THEN total ELSE 0 END) AS debited
  FROM docs WHERE kind IN ('receipt','credit','debit') AND voided=0 AND invoice_id IS NOT NULL GROUP BY invoice_id)`;
export const BALANCE = (d, m) => `(${d}.total - COALESCE(${m}.paid,0) - COALESCE(${m}.credited,0) + COALESCE(${m}.debited,0))`;
// The due date, as on the Debts page: a typed date, then "14 days" typed in the due box, then the customer's credit days.
// SQLite and Postgres say the same thing in their own words.
export const DUE = (d, c) => Q.isPostgres ? `CASE
  WHEN trim(COALESCE(${d}.due_on,'')) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN trim(${d}.due_on)
  WHEN trim(COALESCE(${d}.due_on,'')) ~ '^[0-9]' AND lower(ltrim(trim(${d}.due_on), '0123456789 ')) LIKE 'day%'
    THEN to_char(${d}.doc_date::date + CAST(substring(trim(${d}.due_on) from '^[0-9]+') AS INTEGER), 'YYYY-MM-DD')
  ELSE to_char(${d}.doc_date::date + CAST(GREATEST(0, COALESCE(${c}.credit_days,0)) AS INTEGER), 'YYYY-MM-DD') END` : `CASE
  WHEN trim(COALESCE(${d}.due_on,'')) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' THEN trim(${d}.due_on)
  WHEN trim(COALESCE(${d}.due_on,'')) GLOB '[0-9]*' AND lower(ltrim(trim(${d}.due_on), '0123456789 ')) LIKE 'day%'
    THEN date(${d}.doc_date, '+' || CAST(trim(${d}.due_on) AS INTEGER) || ' days')
  ELSE date(${d}.doc_date, '+' || MAX(0, COALESCE(${c}.credit_days,0)) || ' days') END`;
// A value kept in a document's extra details (JSON text), such as "$.brand". Postgres reads it as text.
const jsonKey = (path) => path.replace(/^\$\./, "");
const json = (col, path) => Q.isPostgres
  ? `(CASE WHEN ${col} IS JSON OBJECT THEN (${col}::jsonb ->> '${jsonKey(path)}') END)`
  : `(CASE WHEN json_valid(${col}) THEN json_extract(${col}, '${path}') END)`;
// A yes/no kept in the extra details, for CASE WHEN … THEN 1.
const jsonTrue = (col, path) => Q.isPostgres
  ? `(CASE WHEN ${col} IS JSON OBJECT THEN (${col}::jsonb ->> '${jsonKey(path)}') IN ('true', '1') ELSE false END)`
  : json(col, path);
// How many items a list in the extra details holds (the photos of a work report).
const jsonCount = (col, path) => Q.isPostgres
  ? `(CASE WHEN ${col} IS JSON OBJECT THEN CASE WHEN jsonb_typeof(${col}::jsonb -> '${jsonKey(path)}') = 'array' THEN jsonb_array_length(${col}::jsonb -> '${jsonKey(path)}') END END)`
  : `json_array_length(${json(col, path)})`;

const distinct = (sql) => async () => (await Q.all(sql)).map((r) => [String(r.v), String(r.v)]);
const customerOptions = (where = "1=1") => async () =>
  (await Q.all(`SELECT id, name FROM customers WHERE ${where} ORDER BY name`)).map((c) => [String(c.id), c.name]);
const link = (href, text) => ({ html: `<a href="${href}">${esc(text)}</a>`, text });
const pill = (label) => ({ html: statusPill(label), text: label });
const dash = (v) => (v === null || v === undefined || v === "" ? "—" : v);
const METHOD = { cash: "Cash", mpesa: "M-Pesa", bank: "Bank", card: "Card", petty: "Petty cash" };

/* ---------------- car registrations ---------------- */
const registrations = defineList({
  path: "/registrations", title: "Car registrations", noun: "registration(s)", csvName: "registrations.csv",
  sql: `SELECT x.*, CASE WHEN COALESCE(x.ctype,'')<>'' THEN CASE WHEN x.ctype='company' THEN 1 ELSE 0 END ELSE x.cust_business END AS is_org FROM (
    SELECT d.id, d.number, d.doc_date, d.customer_id, d.vehicle_id,
      c.name AS cust_name, c.phone AS cust_phone, COALESCE(c.is_business,0) AS cust_business,
      v.reg_no, v.make_model,
      COALESCE(NULLIF(${json("d.extra", "$.brand")},''), v.brand, '') AS brand,
      COALESCE(NULLIF(${json("d.extra", "$.model")},''), v.model, '') AS model,
      COALESCE(NULLIF(CAST(${json("d.extra", "$.year")} AS TEXT),''), v.year, '') AS year,
      COALESCE(NULLIF(${json("d.extra", "$.color")},''), v.color, '') AS color,
      COALESCE(NULLIF(${json("d.extra", "$.driver")},''), v.driver, '') AS driver,
      ${json("d.extra", "$.customer_type")} AS ctype,
      CASE WHEN EXISTS (SELECT 1 FROM docs k WHERE k.kind='checklist' AND k.vehicle_id=d.vehicle_id AND k.doc_date >= d.doc_date
        AND k.doc_date < COALESCE((SELECT MIN(n.doc_date) FROM docs n WHERE n.kind='intake' AND n.vehicle_id=d.vehicle_id AND n.doc_date > d.doc_date), '9999-12-31'))
        THEN 1 ELSE 0 END AS has_checklist,
      CASE WHEN EXISTS (SELECT 1 FROM docs q WHERE q.kind='quotation' AND q.intake_id=d.id) THEN 1 ELSE 0 END AS has_quote
    FROM docs d LEFT JOIN customers c ON c.id=d.customer_id LEFT JOIN vehicles v ON v.id=d.vehicle_id
    WHERE d.kind='intake') x`,
  date: "doc_date",
  search: { cols: ["number", "reg_no", "cust_name", "cust_phone", "driver", "make_model"], placeholder: "Registration number, code, customer, phone or driver" },
  filters: [
    { name: "type", label: "Type", options: TYPE_OPTIONS("is_org") },
    { name: "customer", label: "Customer", col: "customer_id", options: customerOptions("id IN (SELECT customer_id FROM docs WHERE kind='intake')") },
    { name: "brand", label: "Brand", col: "brand", options: distinct("SELECT DISTINCT brand v FROM vehicles WHERE COALESCE(brand,'')<>'' ORDER BY brand") },
    { name: "model", label: "Model", col: "model", options: distinct("SELECT DISTINCT model v FROM vehicles WHERE COALESCE(model,'')<>'' ORDER BY model") },
    { name: "year", label: "Year", col: "year", options: distinct("SELECT DISTINCT year v FROM vehicles WHERE COALESCE(year,'')<>'' ORDER BY year DESC") },
    { name: "color", label: "Colour", col: "color", options: distinct("SELECT DISTINCT color v FROM vehicles WHERE COALESCE(color,'')<>'' ORDER BY color") },
    { name: "driver", label: "Driver", type: "text", col: "driver" },
    { name: "checklist", ...yesNo("Checklist", "has_checklist=1", "has_checklist=0", "With checklist", "Without checklist") },
    { name: "quote", ...yesNo("Quotation", "has_quote=1", "has_quote=0", "With quotation", "Without quotation") },
  ],
  order: "id DESC",
  actions: () => `<a class="btn gold" href="/registrations/new">Register a car</a><a class="btn ghost" href="/quotations">Quotations</a>`,
  columns: [
    { h: "Number", cell: (r) => link(`/registrations/${r.id}`, r.number) },
    { h: "Date", cell: (r) => L.longDate(r.doc_date), csv: (r) => r.doc_date },
    { h: "Registration", cell: (r) => dash(r.reg_no) },
    { h: "Brand and model", cell: (r) => dash([r.brand, r.model, r.year].filter(Boolean).join(" ") || r.make_model) },
    { h: "Colour", cell: (r) => dash(r.color) },
    { h: "Customer", cell: (r) => r.cust_name || "Individual" },
    { h: "Driver", cell: (r) => dash(r.driver) },
    { h: "Checklist", cell: (r) => (r.has_checklist ? "Yes" : "No") },
    { h: "Quotation", cell: (r) => (r.has_quote ? "Yes" : "No") },
    { h: "", cell: (r, ctx) => ({ html: can(ctx?.user?.role, "front") ? `<a href="/registrations/${r.id}/edit">Correct</a>` : "" }), csv: false },
  ],
});

/* ---------------- checklists ---------------- */
const checklists = defineList({
  path: "/checklists", title: "Checklists", noun: "checklist(s)", csvName: "checklists.csv",
  sql: `SELECT d.id, d.number, d.doc_date, d.customer_id, c.name AS cust_name, c.phone AS cust_phone, v.reg_no,
      COALESCE(${json("d.extra", "$.performed_by")}, '') AS checked_by
    FROM docs d LEFT JOIN customers c ON c.id=d.customer_id LEFT JOIN vehicles v ON v.id=d.vehicle_id WHERE d.kind='checklist'`,
  date: "doc_date",
  search: { cols: ["number", "reg_no", "cust_name", "cust_phone", "checked_by"], placeholder: "Checklist number, number plate or customer" },
  filters: [
    { name: "customer", label: "Customer", col: "customer_id", options: customerOptions("id IN (SELECT customer_id FROM docs WHERE kind='checklist')") },
    { name: "plate", label: "Number plate", type: "text", col: "reg_no" },
    { name: "by", label: "Checked by", col: "checked_by",
      options: distinct(`SELECT DISTINCT ${json("extra", "$.performed_by")} v FROM docs WHERE kind='checklist' AND COALESCE(${json("extra", "$.performed_by")},'')<>'' ORDER BY v`) },
  ],
  order: "id DESC",
  actions: () => `<a class="btn gold" href="/checklists/new">New checklist</a><a class="btn ghost" href="/registrations">Registrations</a>`,
  columns: [
    { h: "Number", cell: (r) => link(`/checklists/${r.id}`, r.number) },
    { h: "Date", cell: (r) => L.longDate(r.doc_date), csv: (r) => r.doc_date },
    { h: "Registration", cell: (r) => dash(r.reg_no) },
    { h: "Customer", cell: (r) => r.cust_name || "Individual" },
    { h: "Checked by", cell: (r) => dash(r.checked_by) },
    { h: "", cell: (r) => ({ html: `<a href="/checklists/${r.id}/edit">Edit</a>` }), csv: false },
  ],
});

/* ---------------- customers ---------------- */
const customersList = defineList({
  path: "/customers", title: "Customers", noun: "customer(s)", csvName: "customers.csv",
  sql: () => [`SELECT c.id, c.code, c.name, c.phone, c.email, c.kra_pin, COALESCE(c.is_business,0) AS is_business, COALESCE(c.needs_order,0) AS needs_order,
      (SELECT ${Q.concat("reg_no", undefined, "id")} FROM vehicles WHERE customer_id=c.id) AS plates,
      COALESCE(b.owed,0) AS owed, COALESCE(b.overdue_n,0) AS overdue_n
    FROM customers c
    LEFT JOIN (SELECT x.customer_id, SUM(CASE WHEN x.bal > 0.004 THEN x.bal ELSE 0 END) AS owed,
        SUM(CASE WHEN x.bal > 0.004 AND x.due < ? THEN 1 ELSE 0 END) AS overdue_n
      FROM (SELECT d.customer_id, ${BALANCE("d", "m")} AS bal, ${DUE("d", "c2")} AS due
        FROM docs d LEFT JOIN customers c2 ON c2.id=d.customer_id ${MONEY} m ON m.invoice_id=d.id
        WHERE d.kind='invoice' AND d.voided=0) x GROUP BY x.customer_id) b ON b.customer_id=c.id`, [L.today()]],
  search: { cols: ["name", "phone", "kra_pin", "plates", "code", "email"], placeholder: "Name, phone, KRA PIN, account or number plate" },
  filters: [
    { name: "type", label: "Type", options: TYPE_OPTIONS("is_business") },
    { name: "orders", ...yesNo("Sends orders", "needs_order=1", "needs_order=0", "Sends orders (LPO)", "No orders needed") },
    { name: "owes", ...yesNo("Owes money", "owed > 0.004", "owed <= 0.004", "Owes money", "Owes nothing") },
    { name: "overdue", ...yesNo("Overdue", "overdue_n > 0", "overdue_n = 0", "Has overdue invoices", "Nothing overdue") },
  ],
  totals: [{ label: "owed KES", sql: "SUM(owed)" }],
  order: "lower(name), id",
  actions: () => `<a class="btn gold" href="/customers/new">New customer</a>`,
  columns: [
    { h: "Name", cell: (r) => link(`/customers/${r.id}`, r.name) },
    { h: "Account", cell: (r) => r.code || "" },
    { h: "Type", cell: (r) => (r.is_business ? "Organisation" : "Individual") },
    { h: "Phone", cell: (r) => r.phone || "" },
    { h: "Vehicles", cell: (r) => r.plates || "" },
    { h: "KRA PIN", cell: (r) => r.kra_pin || "" },
    { h: "Owes", cell: (r) => L.fmt(r.owed), csv: (r) => L.r2(r.owed) },
  ],
});

/* ---------------- quotations ---------------- */
// Every quotation with its live status: an organisation quotation turns Expired on its valid-until date
// without anyone opening it, and Paid when its invoice is paid. The weekly and monthly reports use it too.
export const quotationStatusSql = () => [`SELECT x.*, CASE
        WHEN x.inv_id IS NOT NULL THEN CASE WHEN x.inv_total > 0.004 AND x.inv_balance <= 0.004 THEN 'paid' ELSE 'invoiced' END
        WHEN x.is_business = 1 THEN CASE
          WHEN COALESCE(x.o_order_no,'')<>'' THEN 'ordered'
          WHEN x.o_status = 'not_ordered' THEN 'not_ordered'
          WHEN COALESCE(x.valid_until,'')<>'' AND x.valid_until < ? THEN 'expired'
          ELSE 'waiting' END
        WHEN x.saved_status IN ('invoiced','paid') THEN CASE WHEN COALESCE(x.approved_how,'')<>'' THEN 'approved' ELSE 'sent' END
        ELSE x.saved_status END AS live_status,
      CASE WHEN COALESCE(x.valid_until,'')<>'' AND x.valid_until < ? THEN 1 ELSE 0 END AS valid_passed
    FROM (SELECT d.id, d.number, d.doc_date, d.customer_id, d.total, d.vat_on, d.user_id, d.valid_until, d.approved_how,
        d.status AS saved_status, d.order_no, d.requisition_no,
        c.name AS cust_name, c.phone AS cust_phone, COALESCE(c.is_business,0) AS is_business, v.reg_no, u.name AS made_by,
        o.order_no AS o_order_no, o.requisition_no AS o_req_no, o.status AS o_status,
        inv.id AS inv_id, inv.number AS inv_number, inv.total AS inv_total, ${BALANCE("inv", "m")} AS inv_balance
      FROM docs d
      LEFT JOIN customers c ON c.id=d.customer_id
      LEFT JOIN vehicles v ON v.id=d.vehicle_id
      LEFT JOIN users u ON u.id=d.user_id
      LEFT JOIN orders o ON o.quotation_id=d.id
      LEFT JOIN (SELECT parent_id, MAX(id) AS id FROM docs WHERE kind='invoice' AND voided=0 AND parent_id IS NOT NULL GROUP BY parent_id) li ON li.parent_id=d.id
      LEFT JOIN docs inv ON inv.id=li.id
      ${MONEY} m ON m.invoice_id=inv.id
      WHERE d.kind='quotation') x`, [L.today(), L.today()]];

export const Q_STATUS = { sent: "Sent", approved: "Approved", draft: "Draft", waiting: "Waiting for order", ordered: "Ordered", not_ordered: "Not ordered", expired: "Expired", invoiced: "Invoiced", paid: "Paid" };
const quotations = defineList({
  path: "/quotations", title: "Quotations", noun: "quotation(s)", csvName: "quotations.csv",
  sql: quotationStatusSql,
  date: "doc_date",
  search: { cols: ["number", "cust_name", "cust_phone", "reg_no", "order_no", "requisition_no", "o_order_no", "o_req_no", "inv_number"],
    placeholder: "Quotation number, customer, phone, number plate, LPO or requisition number" },
  chips: [{ name: "orgswitch", label: "Organisation orders", all: "All quotations", options: [
    ["all", "All organisations", "is_business=1"],
    ["ordered", "Ordered", "is_business=1 AND live_status IN ('ordered','invoiced','paid')"],
    ["notordered", "Not ordered", "is_business=1 AND live_status IN ('waiting','not_ordered','expired')"],
  ] }],
  filters: [
    { name: "status", label: "Status", options: Object.entries(Q_STATUS).map(([k, v]) => [k, v, `live_status='${k}'`]) },
    { name: "type", label: "Type", options: TYPE_OPTIONS("is_business") },
    { name: "org", label: "Organisation", col: "customer_id", options: customerOptions("is_business=1") },
    { name: "by", label: "Made by", col: "user_id", options: peopleOptions },
    { name: "amount", label: "Amount (KES)", type: "range", col: "total" },
    { name: "vat", label: "VAT", options: [["on", "VAT on", "vat_on=1"], ["off", "VAT off", "vat_on=0"]] },
    { name: "valid", ...yesNo("Valid until", "valid_passed=1", "valid_passed=0", "Date passed", "Still valid") },
  ],
  totals: [{ label: "KES", sql: "SUM(total)" }],
  order: "id DESC",
  actions: () => `<a class="btn gold" href="/quotations/new">New quotation</a><a class="btn ghost" href="/registrations">Registrations</a><a class="btn ghost" href="/orders">Orders</a>`,
  columns: [
    { h: "Number", cell: (r) => link(`/quotations/${r.id}`, r.number) },
    { h: "Date", cell: (r) => L.longDate(r.doc_date), csv: (r) => r.doc_date },
    { h: "Customer", cell: (r) => r.cust_name || "Individual" },
    { h: "Type", cell: (r) => (r.is_business ? "Organisation" : "Individual") },
    { h: "Vehicle", cell: (r) => dash(r.reg_no) },
    { h: "LPO", cell: (r) => dash(r.o_order_no || r.order_no) },
    { h: "Total", cell: (r) => L.fmt(r.total), csv: (r) => L.r2(r.total) },
    { h: "Valid until", cell: (r) => (r.valid_until ? L.longDate(r.valid_until) : "—"), csv: (r) => r.valid_until || "" },
    { h: "Status", cell: (r) => pill(Q_STATUS[r.live_status] || r.live_status || "") },
  ],
});

/* ---------------- invoices ---------------- */
const I_STATUS = { paid: "Paid", part: "Part paid", unpaid: "Unpaid", void: "Void" };
const invoices = defineList({
  path: "/invoices", title: "Invoices", noun: "invoice(s)", csvName: "invoices.csv",
  sql: () => [`SELECT x.*,
      CASE WHEN x.voided=1 THEN 'void' WHEN x.balance <= 0.004 AND x.total > 0 THEN 'paid' WHEN x.paid > 0.004 THEN 'part' ELSE 'unpaid' END AS status,
      CASE WHEN x.voided=0 AND x.balance > 0.004 AND x.due < ? THEN 1 ELSE 0 END AS overdue
    FROM (SELECT d.id, d.number, d.doc_date, d.customer_id, d.total, d.subtotal, d.vat_on, d.voided, d.user_id, d.order_no, d.requisition_no,
        c.name AS cust_name, c.phone AS cust_phone, COALESCE(c.is_business,0) AS is_business, v.reg_no, u.name AS made_by,
        COALESCE(m.paid,0) AS paid,
        CASE WHEN d.voided=1 THEN 0 ELSE ${BALANCE("d", "m")} END AS balance,
        ${DUE("d", "c")} AS due,
        CASE WHEN COALESCE(d.order_no,'')<>'' OR EXISTS (SELECT 1 FROM orders o WHERE o.quotation_id=d.parent_id AND COALESCE(o.order_no,'')<>'') THEN 1 ELSE 0 END AS from_order,
        CASE WHEN COALESCE(d.jobcard_id,0)>0 OR EXISTS (SELECT 1 FROM docs j WHERE j.invoice_id=d.id AND j.kind='jobcard') THEN 1 ELSE 0 END AS has_jobcard,
        CASE WHEN EXISTS (SELECT 1 FROM docs r WHERE r.invoice_id=d.id AND r.kind='release') THEN 1 ELSE 0 END AS released
      FROM docs d
      LEFT JOIN customers c ON c.id=d.customer_id
      LEFT JOIN vehicles v ON v.id=d.vehicle_id
      LEFT JOIN users u ON u.id=d.user_id
      ${MONEY} m ON m.invoice_id=d.id
      WHERE d.kind='invoice') x`, [L.today()]],
  date: "doc_date",
  search: { cols: ["number", "cust_name", "cust_phone", "reg_no", "order_no", "requisition_no"], placeholder: "Invoice number, customer, phone, number plate, LPO or requisition number" },
  filters: [
    { name: "status", label: "Status", options: [
      ["paid", "Paid", "status='paid'"], ["part", "Part paid", "status='part'"], ["unpaid", "Unpaid (nothing paid)", "status='unpaid'"],
      ["owes", "Owes money (part paid + unpaid)", "voided=0 AND balance > 0.004"], ["void", "Void", "status='void'"]] },
    { name: "overdue", ...yesNo("Overdue", "overdue=1", "overdue=0", "Overdue", "Not overdue") },
    { name: "type", label: "Type", options: TYPE_OPTIONS("is_business") },
    { name: "customer", label: "Customer", col: "customer_id", options: customerOptions("id IN (SELECT customer_id FROM docs WHERE kind='invoice')") },
    { name: "ordered", ...yesNo("From an order", "from_order=1", "from_order=0", "From an ordered quotation", "Not from an order") },
    { name: "by", label: "Made by", col: "user_id", options: peopleOptions },
    { name: "amount", label: "Amount (KES)", type: "range", col: "total" },
    { name: "vat", label: "VAT", options: [["on", "VAT on", "vat_on=1"], ["off", "VAT off", "vat_on=0"]] },
    { name: "jobcard", ...yesNo("Job card", "has_jobcard=1", "has_jobcard=0", "With job card", "Without job card") },
    { name: "released", ...yesNo("Car released", "released=1", "released=0", "Released", "Not released") },
  ],
  totals: [{ label: "KES", sql: "SUM(CASE WHEN voided=0 THEN total ELSE 0 END)" }, { label: "balance KES", sql: "SUM(balance)" }],
  order: "id DESC",
  actions: () => `<a class="btn gold" href="/invoices/new">New invoice</a><a class="btn ghost" href="/quotations">Quotations</a><a class="btn ghost" href="/payments">Payments</a><a class="btn ghost" href="/credit-debit-notes">Credit and debit notes</a>`,
  note: "Totals leave out void invoices. Unpaid means nothing has been paid yet; Owes money adds the part-paid ones and matches the Debts page.",
  columns: [
    { h: "Number", cell: (r) => link(`/invoices/${r.id}`, r.number) },
    { h: "Date", cell: (r) => L.longDate(r.doc_date), csv: (r) => r.doc_date },
    { h: "Customer", cell: (r) => r.cust_name || "Individual" },
    { h: "Type", cell: (r) => (r.is_business ? "Organisation" : "Individual") },
    { h: "Vehicle", cell: (r) => dash(r.reg_no) },
    { h: "LPO", cell: (r) => dash(r.order_no) },
    { h: "Total", cell: (r) => L.fmt(r.total), csv: (r) => L.r2(r.total) },
    { h: "Balance", cell: (r) => L.fmt(r.balance), csv: (r) => L.r2(r.balance) },
    { h: "Due", cell: (r) => (r.voided ? "—" : L.longDate(r.due)), csv: (r) => (r.voided ? "" : r.due) },
    { h: "Status", cell: (r) => (r.overdue ? { html: `${statusPill(I_STATUS[r.status])} <span class="pill void">Overdue</span>`, text: `${I_STATUS[r.status]}, overdue` } : pill(I_STATUS[r.status])) },
  ],
});

/* ---------------- payments ---------------- */
const payments = defineList({
  path: "/payments", title: "Payments", noun: "payment(s)", csvName: "payments.csv",
  sql: `SELECT d.id, d.number, d.doc_date, d.total, d.status AS method, d.ref, d.voided, d.user_id, d.invoice_id, d.customer_id,
      c.name AS cust_name, c.phone AS cust_phone, i.number AS inv_number, u.name AS taken_by
    FROM docs d LEFT JOIN customers c ON c.id=d.customer_id LEFT JOIN docs i ON i.id=d.invoice_id AND i.kind='invoice'
    LEFT JOIN users u ON u.id=d.user_id WHERE d.kind='receipt'`,
  date: "doc_date",
  search: { cols: ["number", "cust_name", "cust_phone", "ref", "inv_number"], placeholder: "Receipt number, customer, phone, M-Pesa or bank reference, invoice" },
  filters: [
    { name: "method", label: "Method", col: "method", options: Object.entries(METHOD) },
    { name: "by", label: "Taken by", col: "user_id", options: peopleOptions },
    { name: "amount", label: "Amount (KES)", type: "range", col: "total" },
    { name: "void", ...yesNo("Void", "voided=1", "voided=0", "Void only", "Valid only") },
  ],
  totals: [{ label: "KES", sql: "SUM(CASE WHEN voided=0 THEN total ELSE 0 END)" }],
  order: "id DESC",
  actions: () => `<a class="btn ghost" href="/invoices">Invoices</a><a class="btn ghost" href="/credit-debit-notes">Credit and debit notes</a>`,
  note: "Totals leave out void receipts.",
  columns: [
    { h: "Number", cell: (r) => link(`/doc/receipt/${r.id}`, r.number) },
    { h: "Date", cell: (r) => L.longDate(r.doc_date), csv: (r) => r.doc_date },
    { h: "Customer", cell: (r) => r.cust_name || "Individual" },
    { h: "Invoice", cell: (r) => (r.inv_number ? link(`/invoices/${r.invoice_id}`, r.inv_number) : "—") },
    { h: "Amount", cell: (r) => L.fmt(r.total), csv: (r) => L.r2(r.total) },
    { h: "Method", cell: (r) => METHOD[r.method] || r.method || "" },
    { h: "Reference", cell: (r) => r.ref || "" },
    { h: "Taken by", cell: (r) => dash(r.taken_by) },
    { h: "Status", cell: (r) => (r.voided ? pill("Void") : "Valid") },
  ],
});

/* ---------------- credit and debit notes ---------------- */
const N_STATUS = { issued: "Issued", pending: "Waiting for approval", void: "Void" };
const notes = defineList({
  path: "/credit-debit-notes", title: "Credit and debit notes", noun: "note(s)", csvName: "credit-debit-notes.csv",
  sql: `SELECT d.id, d.kind, d.number, d.doc_date, d.total, d.user_id, d.invoice_id, d.customer_id, d.note,
      CASE WHEN d.status='pending' THEN 'pending' WHEN d.voided=1 THEN 'void' ELSE 'issued' END AS note_status,
      c.name AS cust_name, c.phone AS cust_phone, i.number AS inv_number, u.name AS made_by
    FROM docs d LEFT JOIN customers c ON c.id=d.customer_id LEFT JOIN docs i ON i.id=d.invoice_id AND i.kind='invoice'
    LEFT JOIN users u ON u.id=d.user_id WHERE d.kind IN ('credit','debit')`,
  date: "doc_date",
  search: { cols: ["number", "cust_name", "cust_phone", "inv_number", "note"], placeholder: "Note number, customer, phone, invoice or reason" },
  filters: [
    { name: "type", label: "Type", options: [["credit", "Credit note", "kind='credit'"], ["debit", "Debit note", "kind='debit'"]] },
    { name: "status", label: "Status", options: Object.entries(N_STATUS).map(([k, v]) => [k, v, `note_status='${k}'`]) },
    { name: "customer", label: "Customer", col: "customer_id", options: customerOptions("id IN (SELECT customer_id FROM docs WHERE kind IN ('credit','debit'))") },
    { name: "by", label: "Made by", col: "user_id", options: peopleOptions },
  ],
  totals: [{ label: "issued KES", sql: "SUM(CASE WHEN note_status='issued' THEN total ELSE 0 END)" }],
  order: "id DESC",
  actions: () => `<a class="btn ghost" href="/invoices">Invoices</a><a class="btn ghost" href="/payments">Payments</a>`,
  note: "A credit or debit note is made from its invoice. The total counts issued notes only.",
  columns: [
    { h: "Number", cell: (r) => link(`/doc/${r.kind}/${r.id}`, r.number) },
    { h: "Date", cell: (r) => L.longDate(r.doc_date), csv: (r) => r.doc_date },
    { h: "Type", cell: (r) => (r.kind === "credit" ? "Credit note" : "Debit note") },
    { h: "Customer", cell: (r) => r.cust_name || "Individual" },
    { h: "Invoice", cell: (r) => (r.inv_number ? link(`/invoices/${r.invoice_id}`, r.inv_number) : "—") },
    { h: "Total", cell: (r) => L.fmt(r.total), csv: (r) => L.r2(r.total) },
    { h: "Status", cell: (r) => pill(N_STATUS[r.note_status]) },
    { h: "Made by", cell: (r) => dash(r.made_by) },
  ],
});

/* ---------------- release notes ---------------- */
const releases = defineList({
  path: "/release-notes", title: "Release notes", noun: "release note(s)", csvName: "release-notes.csv",
  sql: `SELECT d.id, d.number, d.doc_date, d.customer_id, d.invoice_id, COALESCE(v.reg_no, d.ref) AS reg_no,
      c.name AS cust_name, c.phone AS cust_phone, i.number AS inv_number,
      CASE WHEN ${jsonTrue("d.extra", "$.released_on_credit")} THEN 1 ELSE 0 END AS on_credit
    FROM docs d LEFT JOIN customers c ON c.id=d.customer_id LEFT JOIN vehicles v ON v.id=d.vehicle_id
    LEFT JOIN docs i ON i.id=d.invoice_id AND i.kind='invoice' WHERE d.kind='release'`,
  date: "doc_date",
  search: { cols: ["number", "reg_no", "cust_name", "cust_phone", "inv_number"], placeholder: "Release number, number plate, customer or invoice" },
  filters: [
    { name: "credit", ...yesNo("Released on credit", "on_credit=1", "on_credit=0", "On credit", "Fully paid") },
    { name: "customer", label: "Customer", col: "customer_id", options: customerOptions("id IN (SELECT customer_id FROM docs WHERE kind='release')") },
  ],
  order: "id DESC",
  actions: () => `<a class="btn gold" href="/release-notes/new">New release note</a>`,
  columns: [
    { h: "Number", cell: (r) => link(`/doc/release/${r.id}`, r.number) },
    { h: "Date", cell: (r) => L.longDate(r.doc_date), csv: (r) => r.doc_date },
    { h: "Vehicle", cell: (r) => dash(r.reg_no) },
    { h: "Customer", cell: (r) => r.cust_name || "Individual" },
    { h: "Invoice", cell: (r) => (r.inv_number ? link(`/invoices/${r.invoice_id}`, r.inv_number) : "—") },
    { h: "On credit", cell: (r) => (r.on_credit ? { html: `<span class="pill open">On credit</span>`, text: "On credit" } : "") },
  ],
});

/* ---------------- job cards ---------------- */
const COST_KINDS = [["stock", "Part from the store"], ["bought", "Part bought"], ["consumable", "Consumable"], ["labour", "Labour"]];
const jobCards = defineList({
  path: "/job-cards", title: "Job cards", noun: "job card(s)", csvName: "job-cards.csv",
  sql: `SELECT d.id, d.number, d.doc_date, d.customer_id, d.invoice_id, c.name AS cust_name, c.phone AS cust_phone, v.reg_no,
      i.number AS inv_number, COALESCE(k.cost,0) AS job_cost,
      CASE WHEN i.id IS NOT NULL AND i.voided=0 THEN i.subtotal END AS sale,
      CASE WHEN i.id IS NOT NULL AND i.voided=0 THEN i.subtotal - COALESCE(k.cost,0) END AS profit,
      (SELECT ${Q.concat("x.n", undefined, "x.n")} FROM (
        SELECT COALESCE(NULLIF(TRIM(k.worker_name),''), u.name, 'Outside') AS n FROM jobcard_costs k LEFT JOIN users u ON u.id=k.worker_id WHERE k.jobcard_id=d.id AND k.kind='labour'
        UNION
        SELECT u2.name AS n FROM jobcard_hours h JOIN users u2 ON u2.id=h.user_id WHERE h.jobcard_id=d.id
      ) x) AS mechanics,
      CASE WHEN EXISTS (SELECT 1 FROM docs w WHERE w.jobcard_id=d.id AND w.kind='workreport') THEN 1 ELSE 0 END AS has_report
    FROM docs d LEFT JOIN customers c ON c.id=d.customer_id LEFT JOIN vehicles v ON v.id=d.vehicle_id
    LEFT JOIN docs i ON i.id=d.invoice_id AND i.kind='invoice'
    LEFT JOIN (SELECT jobcard_id, SUM(qty*unit_cost) AS cost FROM jobcard_costs GROUP BY jobcard_id) k ON k.jobcard_id=d.id
    WHERE d.kind='jobcard'`,
  date: "doc_date",
  search: { cols: ["number", "cust_name", "cust_phone", "reg_no", "inv_number", "mechanics"], placeholder: "Job card number, customer, number plate, invoice or labour by" },
  filters: [
    { name: "customer", label: "Customer", col: "customer_id", options: customerOptions("id IN (SELECT customer_id FROM docs WHERE kind='jobcard')") },
    { name: "mechanic", label: "Labour by", options: peopleOptions, where: (v) => ["(EXISTS (SELECT 1 FROM jobcard_costs k WHERE k.jobcard_id=base.id AND k.kind='labour' AND k.worker_id=?) OR EXISTS (SELECT 1 FROM jobcard_hours h WHERE h.jobcard_id=base.id AND h.user_id=?))", [Number(v), Number(v)]] },
    { name: "invoice", ...yesNo("Invoice", "COALESCE(invoice_id,0)>0", "COALESCE(invoice_id,0)=0", "With invoice", "Without invoice") },
    { name: "report", ...yesNo("Work report", "has_report=1", "has_report=0", "With work report", "Without work report") },
    { name: "cost", label: "Cost kind", options: COST_KINDS, where: (v) => ["EXISTS (SELECT 1 FROM jobcard_costs k WHERE k.jobcard_id=base.id AND k.kind=?)", [v]] },
    { name: "jobcost", label: "Job cost (KES)", type: "range", col: "job_cost" },
    { name: "result", label: "Result", options: [["profit", "Profit", "profit IS NOT NULL AND profit >= 0"], ["loss", "Loss", "profit IS NOT NULL AND profit < 0"]] },
  ],
  totals: [{ label: "job cost KES", sql: "SUM(job_cost)" }, { label: "profit KES", sql: "SUM(profit)" }],
  order: "id DESC",
  actions: () => `<a class="btn gold" href="/job-cards/new">New job card</a>`,
  note: "Profit = the invoice without VAT minus the job cost. A job card without an invoice shows no profit.",
  columns: [
    { h: "Number", cell: (r) => link(`/job-cards/${r.id}`, r.number) },
    { h: "Date", cell: (r) => L.longDate(r.doc_date), csv: (r) => r.doc_date },
    { h: "Vehicle", cell: (r) => dash(r.reg_no) },
    { h: "Customer", cell: (r) => r.cust_name || "Individual" },
    { h: "Mechanics", cell: (r) => dash(r.mechanics) },
    { h: "Invoice", cell: (r) => (r.inv_number ? link(`/invoices/${r.invoice_id}`, r.inv_number) : "—") },
    { h: "Job cost", cell: (r) => L.fmt(r.job_cost), csv: (r) => L.r2(r.job_cost) },
    { h: "Profit", cell: (r) => (r.profit === null ? "—" : r.profit < 0 ? { html: `<span style="color:#b42318">${L.fmt(r.profit)}</span>`, text: String(L.r2(r.profit)) } : L.fmt(r.profit)),
      csv: (r) => (r.profit === null ? "" : L.r2(r.profit)) },
  ],
});

/* ---------------- work reports ---------------- */
const workReports = defineList({
  path: "/work-reports", title: "Work reports", noun: "work report(s)", csvName: "work-reports.csv",
  sql: `SELECT d.id, d.number, d.doc_date, d.customer_id, d.jobcard_id, COALESCE(d.approved_by,'') AS mechanic, v.reg_no,
      c.name AS cust_name, j.number AS jc_number,
      COALESCE(${jsonCount("d.extra", "$.photos")}, 0) AS photos
    FROM docs d LEFT JOIN customers c ON c.id=d.customer_id LEFT JOIN vehicles v ON v.id=d.vehicle_id
    LEFT JOIN docs j ON j.id=d.jobcard_id AND j.kind='jobcard' WHERE d.kind='workreport'`,
  date: "doc_date",
  search: { cols: ["number", "reg_no", "cust_name", "mechanic", "jc_number"], placeholder: "Report number, number plate, customer, mechanic or job card" },
  filters: [
    { name: "mechanic", label: "Mechanic", col: "mechanic", options: distinct("SELECT DISTINCT approved_by v FROM docs WHERE kind='workreport' AND COALESCE(approved_by,'')<>'' ORDER BY approved_by") },
    { name: "photos", ...yesNo("Photos", "photos > 0", "photos = 0", "With photos", "Without photos") },
    { name: "jobcard", ...yesNo("Job card", "COALESCE(jobcard_id,0)>0", "COALESCE(jobcard_id,0)=0", "With job card", "Without job card") },
  ],
  order: "id DESC",
  actions: () => `<a class="btn gold" href="/work-reports/new">New work report</a>`,
  columns: [
    { h: "Number", cell: (r) => link(`/work-reports/${r.id}`, r.number) },
    { h: "Date", cell: (r) => L.longDate(r.doc_date), csv: (r) => r.doc_date },
    { h: "Vehicle", cell: (r) => dash(r.reg_no) },
    { h: "Mechanic", cell: (r) => dash(r.mechanic) },
    { h: "Job card", cell: (r, ctx) => (r.jc_number ? (isBoss(ctx?.user) ? link(`/job-cards/${r.jobcard_id}`, r.jc_number) : r.jc_number) : "—") },
    { h: "Photos", cell: (r) => String(r.photos) },
  ],
});

/* ---------------- parts ---------------- */
const canEditParts = (u) => can(u?.role, "partsEdit");
const parts = defineList({
  path: "/parts", title: "Parts", noun: "part(s)", csvName: "parts.csv",
  sql: "SELECT * FROM parts WHERE active=1",
  search: { cols: ["name", "code", "category", "brand", "model"], placeholder: "Part name, code, category, brand or model" },
  filters: [
    { name: "category", label: "Category", col: "category", options: distinct("SELECT DISTINCT category v FROM parts WHERE active=1 AND COALESCE(category,'')<>'' ORDER BY category") },
    { name: "brand", label: "Brand", options: () => ["Universal", ...Object.keys(BRANDS).sort((a, b) => a.localeCompare(b))].map((b) => [b, b]),
      where: (v) => (v === "Universal" ? ["COALESCE(brand,'') IN ('','Universal')", []] : ["brand = ?", [v]]) },
    { name: "model", label: "Model", options: distinct("SELECT DISTINCT model v FROM parts WHERE active=1 AND COALESCE(model,'')<>'' ORDER BY model"),
      where: (v) => (v === "All models" ? ["COALESCE(model,'') IN ('','All models')", []] : ["model = ?", [v]]) },
    { name: "stock", label: "Stock", options: [["reorder", "At or below re-order level", "stock <= reorder_level"], ["out", "Out of stock", "stock <= 0"], ["in", "In stock", "stock > 0"]] },
  ],
  totals: [{ label: "stock at cost KES", sql: "SUM(stock*cost)" }],
  order: "lower(category), lower(name), id",
  actions: (ctx) => `${canEditParts(ctx.user) ? `<a class="btn gold" href="/parts/new">Add a part</a><a class="btn ghost" href="/stock-movements">Stock movements</a>` : `<small class="muted">You can search. Only a director, manager, sales person or store keeper can change parts.</small>`}`,
  columns: [
    { h: "Part", cell: (r) => link(`/parts/${r.id}`, r.name) },
    { h: "Code", cell: (r) => r.code || "" },
    { h: "Category", cell: (r) => dash(r.category) },
    { h: "Brand", cell: (r) => r.brand || "Universal" },
    { h: "Model", cell: (r) => r.model || "All models" },
    { h: "Price", cell: (r) => L.fmt(r.price), csv: (r) => L.r2(r.price) },
    { h: "Available", cell: (r) => `${r.stock} ${r.unit || ""}`.trim(), csv: (r) => r.stock },
    { h: "Re-order level", cell: (r) => String(r.reorder_level), csv: (r) => r.reorder_level },
    { h: "", cell: (r) => (r.stock <= r.reorder_level ? { html: `<span class="pill open">Re-order</span>`, text: "Re-order" } : "") },
  ],
});

/* ---------------- stock movements ---------------- */
const stockMoves = defineList({
  path: "/stock-movements", title: "Stock movements", noun: "movement(s)", csvName: "stock-movements.csv",
  sql: `SELECT m.id, m.part_id, m.moved_at, substr(m.moved_at,1,10) AS day, m.qty, m.unit_cost, m.reason, m.ref, m.user_id,
      p.name AS part_name, u.name AS user_name
    FROM stock_moves m LEFT JOIN parts p ON p.id=m.part_id LEFT JOIN users u ON u.id=m.user_id`,
  date: "day",
  search: { cols: ["part_name", "reason", "ref"], placeholder: "Part, reason or reference (job card, bill)" },
  filters: [
    { name: "part", label: "Part", col: "part_id", options: async () => (await Q.all("SELECT id, name FROM parts ORDER BY name")).map((p) => [String(p.id), p.name]) },
    { name: "reason", label: "Reason", col: "reason", options: distinct("SELECT DISTINCT reason v FROM stock_moves WHERE COALESCE(reason,'')<>'' ORDER BY reason") },
    { name: "way", label: "In or out", options: [["in", "Into stock", "qty > 0"], ["out", "Out of stock", "qty < 0"]] },
  ],
  order: "id DESC",
  actions: () => `<a class="btn ghost" href="/parts">Parts</a>`,
  columns: [
    { h: "Date", cell: (r) => L.dateTime(r.moved_at), csv: (r) => r.moved_at },
    { h: "Part", cell: (r) => (r.part_name ? link(`/parts/${r.part_id}`, r.part_name) : "—") },
    { h: "Qty", cell: (r) => String(r.qty), csv: (r) => r.qty },
    { h: "Unit cost", cell: (r) => L.fmt(r.unit_cost), csv: (r) => L.r2(r.unit_cost) },
    { h: "Reason", cell: (r) => r.reason || "" },
    { h: "Ref", cell: (r) => r.ref || "" },
    { h: "By", cell: (r) => dash(r.user_name) },
  ],
});

/* ---------------- expenses ---------------- */
const EXP_CATS = ["Rent", "Electricity and water", "Tools and consumables", "Transport", "Other"];
const expenses = defineList({
  path: "/expenses", title: "Expenses", noun: "expense(s)", csvName: "expenses.csv",
  sql: "SELECT e.*, u.name AS entered_by FROM expenses e LEFT JOIN users u ON u.id=e.user_id",
  date: "exp_date",
  defaults: () => ({ from: `${L.today().slice(0, 7)}-01`, to: L.today() }),
  search: { cols: ["description", "ref", "category"], placeholder: "Description, receipt number or category" },
  filters: [
    { name: "category", label: "Category", col: "category",
      options: async () => [...new Set([...EXP_CATS, ...(await Q.all("SELECT DISTINCT category v FROM expenses WHERE COALESCE(category,'')<>'' ORDER BY category")).map((r) => r.v)])].map((c) => [c, c]) },
    { name: "method", label: "Paid by", col: "method", options: Object.entries(METHOD) },
    { name: "amount", label: "Total (KES)", type: "range", col: "total" },
    { name: "by", label: "Entered by", col: "user_id", options: peopleOptions },
  ],
  totals: [{ label: "net KES", sql: "SUM(net)" }, { label: "VAT KES", sql: "SUM(vat)" }, { label: "total KES", sql: "SUM(total)" }],
  order: "exp_date DESC, id DESC",
  actions: () => `<a class="btn gold" href="/expenses/new">Add expense</a>`,
  note: "Parts and materials for a job go on the job card, not here. With no dates chosen this shows the current month.",
  columns: [
    { h: "Date", cell: (r) => L.longDate(r.exp_date), csv: (r) => r.exp_date },
    { h: "Category", cell: (r) => r.category },
    { h: "Description", cell: (r) => r.description },
    { h: "Net", cell: (r) => L.fmt(r.net), csv: (r) => L.r2(r.net) },
    { h: "VAT", cell: (r) => L.fmt(r.vat), csv: (r) => L.r2(r.vat) },
    { h: "Total", cell: (r) => L.fmt(r.total), csv: (r) => L.r2(r.total) },
    { h: "Paid by", cell: (r) => METHOD[r.method] || r.method || "Cash" },
    { h: "Receipt no.", cell: (r) => r.ref || "" },
    { h: "Entered by", cell: (r) => dash(r.entered_by) },
    { h: "", csv: false, cell: async (r, ctx) => {
      if (r.method === "petty") {
        const pc = await Q.get("SELECT id FROM petty_cash WHERE expense_id=?", r.id);
        const num = pc ? `PC-${String(pc.id).padStart(4, "0")}` : "petty cash";
        return { html: `<span class="muted">Change it in the petty cash book ${esc(num)}</span>` };
      }
      return { html: (await L.canEditExpense(ctx.user, r)) ? `<div style="display:flex;gap:4px"><a class="btn ghost sm" href="/expenses/${r.id}/edit">Edit</a><form method="post" action="/expenses/${r.id}/delete" onsubmit="return confirm('Delete this expense? The change is logged.')"><button class="btn danger sm">Delete</button></form></div>` : "" };
    } },
  ],
  after: async (run) => {
    const by = await run("SELECT method, SUM(total) AS v FROM base WHERE {where} GROUP BY method ORDER BY v DESC");
    if (!by.length) return "";
    return `<h3 style="margin-top:14px">Paid by</h3><div class="table-wrap"><table class="t"><thead><tr><th>How it was paid</th><th class="num">Total paid (with VAT)</th></tr></thead><tbody>
      ${by.map((b) => `<tr><td>${esc(METHOD[b.method] || b.method || "Cash")}</td><td class="num">${L.fmt(b.v)}</td></tr>`).join("")}</tbody></table></div>`;
  },
});

/* ---------------- change log ---------------- */
const ACTION_WORD = { create: "Created", edit: "Edited", delete: "Deleted", void: "Voided", approve: "Approved", reject: "Rejected", close: "Closed", reopen: "Reopened", password: "Changed password", mark: "Marked", record: "Recorded", pay: "Put on payroll", no_pay: "Marked not paid", remove: "Left the garage", restore: "Put back" };
const audit = defineList({
  path: "/audit", title: "Change log", noun: "change(s)", csvName: "change-log.csv",
  sql: "SELECT a.*, substr(a.at,1,10) AS day, u.name AS user_name FROM audit a LEFT JOIN users u ON u.id=a.user_id",
  date: "day",
  filters: [
    { name: "user", label: "Person", col: "user_id", options: async () => (await Q.all("SELECT id, name FROM users ORDER BY name")).map((u) => [String(u.id), u.name]) },
    { name: "table", label: "Record type", col: "table_name", options: distinct("SELECT DISTINCT table_name v FROM audit WHERE COALESCE(table_name,'')<>'' ORDER BY table_name") },
    { name: "action", label: "What", col: "action", options: async () => (await Q.all("SELECT DISTINCT action v FROM audit WHERE COALESCE(action,'')<>'' ORDER BY action")).map((r) => [r.v, ACTION_WORD[r.v] || String(r.v).replace(/_/g, " ")]) },
    { name: "record", label: "Record number or text", type: "text",
      where: (v) => (/^\d+$/.test(v) ? ["record_id = ?", [Number(v)]] : ["(lower(CAST(record_id AS TEXT)) LIKE lower(?) ESCAPE '\\' OR lower(COALESCE(old_value,'')) LIKE lower(?) ESCAPE '\\' OR lower(COALESCE(new_value,'')) LIKE lower(?) ESCAPE '\\')", [likeArg(v), likeArg(v), likeArg(v)]]) },
  ],
  order: "id DESC",
  actions: () => `<a class="btn ghost" href="/reports">Back to reports</a>`,
  note: "Newest first. Every change to money, stock and staff records is kept here.",
  columns: [
    { h: "When", cell: (r) => L.dateTime(r.at), csv: (r) => r.at },
    { h: "Who", cell: (r) => r.user_name || "System" },
    { h: "Record", cell: (r) => `${r.table_name || "—"}${r.record_id ? ` #${r.record_id}` : ""}` },
    { h: "What", cell: (r) => ACTION_WORD[r.action] || String(r.action || "").replace(/_/g, " ") },
    { h: "Old value", cell: (r) => auditPlain(r.old_value) },
    { h: "New value", cell: (r) => auditPlain(r.new_value) },
  ],
});

export const listRoutes = [registrations, checklists, customersList, quotations, invoices, payments, notes, releases, jobCards, workReports, parts, stockMoves, expenses, audit]
  .flatMap((l) => l.routes);
