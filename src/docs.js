// Printable A4 documents. One layout for every paper the garage prints:
// a charcoal band with the logo and the document title, a customer / vehicle / amount row,
// a yellow-and-grey table, payment info beside the totals, terms and signatures,
// and a contact footer with round icons. Styles live in public/documents.css.
import { allSettings, PHOTOS_ON } from "./db.js";
import * as Q from "./dbx.js";
import { getDoc, customer, vehicle, totalsOf, vatRate, fmt, longDate, moneyWords, invoiceStatus, today, monthClosed, r2, JC_KIND_LABEL, jcWho, jcTotals } from "./lib.js";
import { CHECK_ITEMS, CONDITION_GROUPS, nameMark } from "./views.js";
import { isBoss } from "./access.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const G = async () => allSettings();
const garageName = async () => (await G()).garage_name || "My Garage";
const extraOf = (d) => {
  try { return JSON.parse(d?.extra || "{}") || {}; } catch { return {}; }
};
const KIND = { labour: "Labour", part: "Part", sublet: "Sublet", other: "Other" };
const METHOD = { cash: "Cash", mpesa: "M-Pesa", card: "Card", bank: "Bank" };
const method = (m) => METHOD[m] || String(m || "cash").replace(/^\w/, (x) => x.toUpperCase());
const km = (n) => `${Number(n).toLocaleString("en-KE", { maximumFractionDigits: 0 })} km`;
const kmText = (s) => (s === undefined || s === null || String(s).trim() === "" ? "" : /^\s*[\d.,]+\s*$/.test(String(s)) ? km(Number(String(s).replace(/,/g, ""))) : `${s} km`);
// "December 2026" when both dates fall in the same month, otherwise nothing.
function monthName(from, to) {
  const a = new Date(`${String(from || "").slice(0, 10)}T00:00:00`), b = new Date(`${String(to || "").slice(0, 10)}T00:00:00`);
  if (isNaN(a) || isNaN(b) || a.getMonth() !== b.getMonth() || a.getFullYear() !== b.getFullYear()) return "";
  return a.toLocaleDateString("en-GB", { month: "long", year: "numeric" });
}
const docNo = (d) => (d ? d.number : "—");

// "Wednesday" and "9th December 2026" for the amount column.
function dayParts(d) {
  const dt = new Date(`${String(d || "").slice(0, 10)}T00:00:00`);
  if (!d || isNaN(dt)) return { wd: "", dt: esc(d || "") };
  const n = dt.getDate();
  const suf = n % 100 >= 11 && n % 100 <= 13 ? "th" : { 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th";
  return {
    wd: dt.toLocaleDateString("en-GB", { weekday: "long" }),
    dt: `${n}<sup>${suf}</sup> ${dt.toLocaleDateString("en-GB", { month: "long" })} ${dt.getFullYear()}`,
  };
}

/* ---------------- shared pieces ---------------- */

const ICON = {
  phone: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.62 10.79c1.44 2.83 3.76 5.14 6.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57.55 0 1 .45 1 1V20c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2z"/></svg>`,
  mail: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 14H4V8l8 5 8-5v10zm-8-7L4 6h16l-8 5z"/></svg>`,
  pin: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5c-1.38 0-2.5-1.12-2.5-2.5s1.12-2.5 2.5-2.5 2.5 1.12 2.5 2.5-1.12 2.5-2.5 2.5z"/></svg>`,
};

// Top band: the emblem with the garage name (from Settings) and its legal line on the left,
// big title and number on the right.
async function band(title, noLabel, number, tags = []) {
  const g = await G();
  const gName = g.garage_name || "My Garage";
  const legal = [gName, g.garage_kra_pin ? `KRA PIN ${g.garage_kra_pin}` : ""].filter(Boolean).map(esc).join(" &nbsp;·&nbsp; ");
  const size = title.length > 12 ? " t-s" : title.length > 9 ? " t-m" : "";
  // The garage's own logo for papers already shows its name; the plain emblem gets the name beside it.
  const ownDocLogo = !!(await Q.get("SELECT name FROM brand_files WHERE name = 'logo-doc'"));
  return `<header class="band">
  <div class="brand">${ownDocLogo
    ? `<img class="logo" src="/brand/logo-doc" alt="${esc(gName)}">`
    : `<div class="mark"><img class="emblem" src="/brand/logo-doc" alt=""><div class="wm">${nameMark(gName)}</div></div>`}<div class="legal">${legal}</div></div>
  <div class="ti">
    <div class="tname${size}">${esc(title)}</div>
    <div class="tno">${esc(noLabel)}<i>:</i><b>${esc(number || "—")}</b></div>
    ${tags.length ? `<div class="tags">${tags.map((t) => `<span class="tag${t.red ? " red" : ""}">${esc(t.text)}</span>`).join("")}</div>` : ""}
  </div>
</header>`;
}

// Label : value rows with the colons lined up. Empty values are left out.
function kv(pairs) {
  const rows = pairs.filter((p) => p && p[1] !== undefined && p[1] !== null && String(p[1]).trim() !== "");
  if (!rows.length) return "";
  return `<div class="kv">${rows.map(([k, v, isHtml]) => `<span class="k">${esc(k)}</span><span class="s">:</span><span class="v">${isHtml ? v : esc(v)}</span>`).join("")}</div>`;
}

// One column of the row under the band. `name` is HTML.
const col = (label, name, rows, cls = "") =>
  `<div class="col${cls ? ` ${cls}` : ""}"><div class="lbl">${esc(label)}</div>${name ? `<div class="nm">${name}</div>` : ""}${kv(rows)}</div>`;

function customerCol(label, c, more = []) {
  c = c || {};
  return col(label, esc(c.name || "Individual"), [
    ["Phone", c.phone],
    ["Email", c.email],
    ["Address", c.address],
    ["KRA PIN", c.is_business ? c.kra_pin || "—" : c.kra_pin],
    ["Account", c.code],
    ...more,
  ]);
}

const vehicleCol = (v, more = []) => {
  v = v || {};
  return col("Vehicle", `<span class="reg">${esc(v.reg_no || "—")}</span>`, [["Make/model", v.make_model], ...more]);
};

// Right-hand column: label, big figure with a rule under it, weekday and date, then references.
function dueCol(label, big, date, refs = [], { money = true } = {}) {
  const { wd, dt } = dayParts(date);
  return `<div class="col due"><div class="lbl">${esc(label)}</div>
    <div class="amt">${money ? `<small>KES</small>${fmt(big)}` : esc(big ?? "—")}</div>
    ${wd ? `<div class="wd">${wd}</div>` : ""}<div class="dt">${dt}</div>${kv(refs)}</div>`;
}

const info = (cols, style = "") => `<section class="info"${style ? ` style="${style}"` : ""}>${cols.join("")}</section>`;

// cols: [heading, classes, width]. "y" = yellow heading, "g" = grey heading, "c" = centred, "n" = number.
function table(cols, rows, empty = "Nothing listed.", cls = "") {
  const head = cols.map(([h, c]) => `<th class="${c}">${esc(h)}</th>`).join("");
  const widths = cols.map(([, , w]) => `<col${w ? ` style="width:${w}"` : ""}>`).join("");
  const tdClass = cols.map(([, c]) => (c || "").split(" ").filter((x) => x !== "y" && x !== "g").join(" "));
  const body = rows.length
    ? rows.map((r) => `<tr>${r.map((cell, i) => `<td${tdClass[i] ? ` class="${tdClass[i]}"` : ""}>${cell ?? ""}</td>`).join("")}</tr>`).join("")
    : `<tr><td colspan="${cols.length}" class="empty">${esc(empty)}</td></tr>`;
  return `<div class="tw${cls ? ` ${cls}` : ""}"><table class="dl"><colgroup>${widths}</colgroup><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

async function linesTable(t) {
  const rate = await vatRate();
  return table(
    [["No.", "y c", "10mm"], ["Description", "y"], ["Type", "y c", "27mm"], ["Unit price", "y n", "27mm"],
      ["Qty", "g c", "13mm"], ["VAT", "g c", "11mm"], ["Amount (KES)", "g n", "32mm"]],
    t.lines.map((l, i) => [i + 1, `<span class="d">${esc(l.description)}</span>`, esc(KIND[l.kind] || l.kind), fmt(l.unit_price),
      Number(l.qty).toLocaleString("en-KE"), l.taxable ? `${rate}%` : "0%", fmt(l.amount)]),
    "No lines on this document.",
  );
}

// Totals: plain rows with rules under them, and yellow/grey boxes for the figures that matter.
function totals(items) {
  return `<div class="tot">${items.filter(Boolean).map((it) => it.box
    ? `<div class="grand"><span>${esc(it.label)}</span><b>${it.value}</b></div>`
    : `<div class="tr"><span>${esc(it.label)}${it.sub ? `<small>${esc(it.sub)}</small>` : ""}</span><b>${it.value}</b></div>`).join("")}</div>`;
}
const summary = (left, items) => `<section class="sumrow"><div class="sumleft">${left || ""}</div>${totals(items)}</section>`;

async function docTotals(t, doc, grandLabel = "Grand Total") {
  const vatOn = doc.vat_on !== 0;
  const rate = await vatRate();
  return [
    { label: "Subtotal", value: fmt(t.subtotal) },
    { label: vatOn ? `VAT at ${rate}%` : "VAT not charged", value: fmt(t.vat) },
    { box: true, label: grandLabel, value: fmt(t.total) },
  ];
}

const vatNote = (doc) => (doc.vat_on === 0 ? note(`<b>No VAT charged on this document.</b>${doc.vat_reason ? ` ${esc(doc.vat_reason)}` : ""}`) : "");
const note = (html) => `<div class="note">${html}</div>`;
const sec = (title, html) => `<section class="sec"><h3>${esc(title)}</h3><div class="sx">${html}</div></section>`;
const text = (s) => esc(s || "—");

// How to pay, for the left side of the totals. Empty until a paybill or bank account is saved in Settings.
async function payInfo(ref) {
  const g = await G();
  if (!g.mpesa_paybill && !g.bank_account) return "";
  return `<h3>Payment Info:</h3>${kv([
    ["M-Pesa Paybill", g.mpesa_paybill],
    ["Account No", g.mpesa_paybill ? ref : ""],
    ["Bank", g.bank_account ? [g.bank_name, g.bank_branch ? `${g.bank_branch} branch` : ""].filter(Boolean).join(", ") || "—" : ""],
    ["Bank Account", g.bank_account],
    ["Reference", g.bank_account && !g.mpesa_paybill ? ref : ""],
  ])}`;
}

// Terms on the left, signature lines on the right. Sits at the bottom of the page.
function closing(title, html, signs = []) {
  const terms = html ? `<div class="terms">${title ? `<h3>${esc(title)}</h3>` : ""}<div class="tt">${html}</div></div>` : `<div class="terms"></div>`;
  const lines = signs.length
    ? `<div class="signs">${signs.map(([b, s]) => `<div class="sig"><b>${esc(b)}</b>${s ? `<span>${esc(s)}</span>` : ""}</div>`).join("")}</div>`
    : "";
  return `<section class="closing">${terms}${lines}</section>`;
}

async function foot(user) {
  const g = await G();
  const several = (s) => String(s || "").split(/\s*[\n,;/]\s*/).filter(Boolean).map(esc).join("<br>") || "—";
  const address = esc(g.garage_address || "—").replace(/\n/g, "<br>");
  return `<footer class="foot">
  <div class="fi"><span class="ic">${ICON.phone}</span><div>${several(g.garage_phone)}</div></div>
  <div class="fi"><span class="ic">${ICON.mail}</span><div>${several(g.garage_email)}</div></div>
  <div class="fi"><span class="ic">${ICON.pin}</span><div>${address}</div></div>
</footer>
<div class="printed">Printed ${esc(new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }))}${user ? ` by ${esc(user.name)}` : ""}</div>`;
}

// Spacing fit. A document that is slightly too long for one A4 page tightens
// its spacing (fit1, then fit2) so it still fits on one page.
const fitScript = `<script>
(function () {
  var s = document.querySelector(".sheet");
  if (!s) return;
  var MM = 96 / 25.4;
  function height() {
    s.style.minHeight = "0";
    var h = s.getBoundingClientRect().height - (parseFloat(getComputedStyle(s).paddingBottom) || 0);
    s.style.minHeight = "";
    return h;
  }
  function fitsA4() {
    return height() <= 282 * MM; // page 1 holds 285 mm; 2 mm bottom padding in print, 1 mm to spare
  }
  function fit() {
    if (window.matchMedia("(max-width: 900px)").matches) return;
    s.classList.remove("fit1", "fit2");
    if (fitsA4()) return;
    var steps = ["fit1", "fit2"];
    for (var i = 0; i < steps.length; i++) {
      s.classList.add(steps[i]);
      if (fitsA4()) return;
      s.classList.remove(steps[i]);
    }
  }
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fit);
  window.addEventListener("load", fit);
  window.addEventListener("beforeprint", fit);
})();
</script>`;

// The page title becomes the suggested file name when saving as PDF.
async function shell(title, body, user) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<link rel="stylesheet" href="/public/documents.css"></head><body>
<div class="toolbar">${toolbarHtml}</div>
<div class="sheet">${body}${await foot(user)}</div>
<div class="toolbar bottom">${toolbarHtml}</div>
${fitScript}
</body></html>`;
}
// A weekly or monthly report on A4 pages, in the same style as the other documents.
// `body` is the report's own HTML; `banner` shows above it on screen only.
export async function reportDoc({ title, label, period, body, banner = "", user }) {
  return (await shell(title, `${await band(label, "Period", period)}${banner ? `<div class="rb">${banner}</div>` : ""}<div class="report">${body}</div>`, user))
    .replace("</head>", `<style>.report .sec .sx{white-space:normal}.report .lead{font-size:10pt;color:#555;margin:4mm 0 0}.report .up{color:#1c7c3c}.report .down{color:#b42318}
.rb{margin:4mm 0 0;padding:3mm 4mm;border:1px solid #e0b100;background:#fff8db;border-radius:2mm;font-size:10pt}.rb form{display:inline;margin-left:3mm}
@media print{.rb{display:none}}</style></head>`);
}
export { table as docTable };
export const toolbarHtml = `<button class="primary" onclick="window.print()">Print</button><button onclick="window.print()">Save PDF</button><button onclick="history.back()">Back</button>`;
const fileTitle = (...parts) => parts.filter(Boolean).join(" - ");

/* ---------------- individual documents ---------------- */

async function quotationDoc(id, user) {
  const d = await getDoc(id, "quotation");
  const t = await totalsOf("quotation", id);
  const c = (await customer(d.customer_id)) || {};
  const v = (await vehicle(d.vehicle_id)) || {};
  const intake = d.intake_id ? await getDoc(d.intake_id, "intake") : null;
  const body = `${await band("Quotation", "Quotation No", docNo(d))}
  ${info([
    customerCol("Quotation to", c),
    vehicleCol(v, [["Mileage in", d.mileage ? km(d.mileage) : ""], ["Complaint", d.complaint]]),
    dueCol("Quotation Total", t.total, d.doc_date, [["Valid until", longDate(d.valid_until)], ["Car code", intake ? intake.number : ""]]),
  ])}
  ${await linesTable(t)}
  ${summary("", await docTotals(t, d))}
  ${vatNote(d)}
  ${d.note ? note(esc(d.note)) : ""}
  ${closing("Terms & Conditions",
    "Prices hold until the date above. Any extra work found during the job is quoted again before it is done. Old parts are returned to the customer unless they ask us to dispose of them.",
    [["Customer Signature", "Name and date"], ["For the garage", `For ${await garageName()}`]])}`;
  return shell(fileTitle("Quotation", docNo(d), c.name), body, user);
}

async function invoiceDoc(id, user) {
  const d = await getDoc(id, "invoice");
  const t = await totalsOf("invoice", id);
  const q = d.parent_id ? await getDoc(d.parent_id, "quotation") : null;
  const jc = d.jobcard_id ? await getDoc(d.jobcard_id, "jobcard") : await Q.get("SELECT * FROM docs WHERE kind='jobcard' AND invoice_id=? ORDER BY id DESC LIMIT 1", id);
  const intake = d.intake_id ? await getDoc(d.intake_id, "intake") : (q?.intake_id ? await getDoc(q.intake_id, "intake") : null);
  const c = (await customer(d.customer_id)) || {};
  const v = (await vehicle(d.vehicle_id)) || {};
  const receipts = await Q.all("SELECT * FROM docs WHERE kind='receipt' AND invoice_id=? AND voided=0 ORDER BY doc_date, id", id);
  const credits = await Q.all("SELECT * FROM docs WHERE kind='credit' AND invoice_id=? AND voided=0 ORDER BY id", id);
  const debits = await Q.all("SELECT * FROM docs WHERE kind='debit' AND invoice_id=? AND voided=0 ORDER BY id", id);
  const moved = receipts.length || credits.length || debits.length;
  const bal = t.balance;
  const credit = bal < -0.004;
  const dueLabel = credit ? "Credit on Account" : moved ? "Balance Due" : "Total Due";
  const after = moved
    ? [
      ...receipts.map((r) => ({ label: `Paid ${r.number}`, sub: longDate(r.doc_date), value: `−${fmt(r.total)}` })),
      ...credits.map((x) => ({ label: `Credit note ${x.number}`, value: `−${fmt(x.total)}` })),
      ...debits.map((x) => ({ label: `Debit note ${x.number}`, value: fmt(x.total) })),
      { box: true, label: credit ? "Credit on Account" : "Balance Due", value: fmt(Math.abs(bal)) },
    ]
    : [];
  const left = credit
    ? `<h3>Payment Info:</h3><p><b>This invoice is paid in full.</b> KES ${fmt(Math.abs(bal))} stays as a credit on the customer's account.</p>`
    : bal <= 0.004 ? `<h3>Payment Info:</h3><p><b>This invoice is paid in full.</b></p>` : await payInfo(d.number);
  const body = `${await band("Invoice", "Invoice No", d.number)}
  ${info([
    customerCol("Invoice to", c),
    vehicleCol(v, [["Mileage in", d.mileage ? km(d.mileage) : ""], ["Complaint", d.complaint]]),
    dueCol(dueLabel, credit ? Math.abs(bal) : Math.max(bal, 0), d.doc_date, [
      ["Quotation", q ? docNo(q) : "—"],
      ["Job card", jc ? jc.number : "—"],
      ["Car code", intake ? intake.number : ""],
      ["Your order (LPO) No.", d.order_no || ""],
      ["Requisition No.", d.requisition_no || ""],
      ["Payment due", d.due_on || "On collection"],
    ]),
  ])}
  ${await linesTable(t)}
  ${summary(left, [...await docTotals(t, d), ...after])}
  ${vatNote(d)}
  ${closing("Terms & Conditions",
    `Goods and services are supplied as listed above. Please quote ${esc(d.number)} with your payment. Payment is due on the date shown. Work and parts are guaranteed as agreed when the vehicle was received. Old parts are returned on request.${d.note ? `<br>${esc(d.note)}` : ""}`,
    [["Authorised Signature", "Signature and stamp"], ["Customer Signature", "Name and date"]])}`;
  return shell(fileTitle("Invoice", d.number, c.name), body, user);
}

async function receiptDoc(id, user) {
  const d = await getDoc(id, "receipt");
  const inv = await getDoc(d.invoice_id, "invoice");
  const c = (await customer(d.customer_id)) || {};
  const v = (await vehicle(d.vehicle_id)) || {};
  const t = inv ? await totalsOf("invoice", inv.id) : null;
  // The work done: the linked work report, or the job card when there is no report yet.
  const jc = inv ? (inv.jobcard_id ? await getDoc(inv.jobcard_id, "jobcard") : await Q.get("SELECT * FROM docs WHERE kind='jobcard' AND invoice_id=? ORDER BY id DESC LIMIT 1", inv.id)) : null;
  const wr = jc ? await Q.get("SELECT * FROM docs WHERE kind='workreport' AND jobcard_id=? ORDER BY id DESC LIMIT 1", jc.id) : null;
  const w = wr
    ? { complaint: wr.complaint || inv?.complaint, found: extraOf(wr).found, done: wr.note, by: wr.approved_by, no: wr.number }
    : jc
      ? { complaint: jc.complaint || inv?.complaint, found: extraOf(jc).found, done: jc.note, by: extraOf(jc).written_by, no: jc.number }
      : { complaint: inv?.complaint, found: "", done: "", by: "", no: "" };
  // Balance as at this payment, not today. A second payment must not change an old
  // receipt. Receipts and notes are counted up to this document's date and number.
  const upTo = async (kind) => (inv ? r2((await Q.get(
    "SELECT COALESCE(SUM(total),0) v FROM docs WHERE kind=? AND invoice_id=? AND voided=0 AND (doc_date < ? OR (doc_date = ? AND id <= ?))",
    kind, inv.id, d.doc_date, d.doc_date, d.id)).v) : 0);
  const invTotal = t ? t.total : 0;
  const balanceAfter = t ? r2(invTotal - await upTo("receipt") - await upTo("credit") + await upTo("debit")) : 0;
  const before = r2(balanceAfter + d.total); // what was left before this payment
  const credit = balanceAfter < -0.004;
  const body = `${await band("Receipt", "Receipt No", d.number)}
  ${info([
    customerCol("Received from", c, [["Vehicle", v.reg_no]]),
    col("Payment", esc(method(d.status)), [["Reference", d.ref || "—"], ["For invoice", inv ? inv.number : "—"], ["Job card", jc ? jc.number : ""], ["Your order (LPO) No.", inv ? (inv.order_no || "—") : "—"], ["Requisition No.", inv ? (inv.requisition_no || "—") : "—"], ["Work report", w.no || "—"], ["Mechanic", w.by || "—"], ["Received by", d.approved_by || "Counter"]]),
    dueCol("Amount Received", d.total, d.doc_date, []),
  ])}
  ${table(
    [["No.", "y c", "10mm"], ["Description", "y"], ["Method", "y c", "22mm"], ["Reference", "g c", "27mm"], ["Amount (KES)", "g n", "30mm"]],
    [[1, `<span class="d">Payment${inv ? ` for invoice ${esc(inv.number)}` : ""}${v.reg_no ? `, ${esc(v.reg_no)}` : ""}</span>`, esc(method(d.status)), esc(d.ref || "—"), fmt(d.total)]],
  )}
  ${t && t.lines.length ? sec("Invoice details (work done)", table(
    [["No.", "y c", "7mm"], ["Work or item", "y"], ["Type", "y c", "16mm"], ["Qty", "g c", "9mm"], ["Unit price (KES)", "g n", "20mm"], ["Amount (KES)", "g n", "22mm"]],
    t.lines.map((l, i) => [i + 1, `<span class="d">${esc(l.description)}</span>`, esc(KIND[l.kind] || l.kind),
      Number(l.qty).toLocaleString("en-KE"), fmt(l.unit_price), fmt(l.amount)]),
  )) : ""}
  ${w.complaint || w.found || w.done ? `<div class="secs">
    ${w.complaint ? sec("Customer's complaint", text(w.complaint)) : ""}
    ${w.found ? sec("What we found", text(w.found)) : ""}
  </div>
  ${w.done ? sec("Work done", text(w.done)) : ""}` : ""}
  ${summary(
    `<h3>Amount in Words:</h3><p class="words">${esc(moneyWords(d.total))}</p>`,
    [
      { label: "Invoice total", value: fmt(invTotal) },
      { label: "Balance before", value: fmt(before) },
      { label: "This payment", value: fmt(d.total) },
      { box: true, label: credit ? "Credit on Account" : "Balance After Payment", value: fmt(Math.abs(balanceAfter)) },
    ],
  )}
  ${closing("Payment Note",
    `${credit
      ? `Invoice ${esc(inv?.number || "")} is paid in full. KES ${fmt(Math.abs(balanceAfter))} stays as a credit on the customer's account.`
      : balanceAfter <= 0.004 ? `Invoice ${esc(inv?.number || "")} is now paid in full.`
      : `Invoice ${esc(inv?.number || "")} has KES ${fmt(balanceAfter)} still to pay.`}${d.note ? ` ${esc(d.note)}` : ""} Thank you for your payment.`,
    [["Received by", `For ${await garageName()}`], ["Customer", "Name and signature"]])}`;
  return shell(fileTitle("Receipt", d.number, c.name), body, user);
}

async function noteDoc(id, user, kind) {
  const d = await getDoc(id, kind);
  const t = await totalsOf(kind, id);
  const inv = await getDoc(d.invoice_id, "invoice");
  const isCredit = kind === "credit";
  const c = (await customer(d.customer_id)) || {};
  const v = (await vehicle(d.vehicle_id || inv?.vehicle_id)) || {};
  const title = isCredit ? "Credit note" : "Debit note";
  const pending = d.status === "pending";
  const body = `${await band(title, isCredit ? "Credit Note No" : "Debit Note No", d.number, pending ? [{ text: "Pending manager approval", red: true }] : d.voided ? [{ text: "Void" }] : [])}
  ${(isBoss(user) || user?.role === "cashier") && (!d.voided || pending) && !(await monthClosed(d.doc_date)) ? `<div class="no-print" style="margin:6px 0 10px"><a class="btn ghost sm" href="/doc/${kind}/${id}/edit">Edit this note</a>${pending && isBoss(user) ? ` <a class="btn gold sm" href="/approvals">Approve it</a>` : ""}</div>` : ""}
  ${info([
    customerCol(isCredit ? "Credit to" : "Debit to", c),
    col("Original Invoice", esc(inv ? inv.number : "—"), [["Dated", inv ? longDate(inv.doc_date) : ""], ["Vehicle", v.reg_no], ["Issued by", d.approved_by || "Manager account"]]),
    dueCol(isCredit ? "Credit Amount" : "Amount Due", t.total, d.doc_date, []),
  ])}
  ${await linesTable(t)}
  ${summary(`<h3>Reason:</h3><p>${text(d.note)}</p>${isCredit ? "" : await payInfo(d.number)}`, await docTotals(t, d, isCredit ? "Total Credit" : "Total Due"))}
  ${vatNote(d)}
  ${closing("Terms & Conditions",
    isCredit
      ? `This credit note lowers invoice ${esc(inv?.number || "")} by KES ${fmt(t.total)}, which is set against the customer's account. The original invoice is not changed.`
      : `This debit note adds KES ${fmt(t.total)} to invoice ${esc(inv?.number || "")}. Please pay it with the invoice balance.`,
    [["Approved by the Manager", `For ${await garageName()}`], ["Customer", "Name and signature"]])}`;
  return shell(fileTitle(title, d.number, c.name), body, user);
}

async function releaseDoc(id, user) {
  const d = await getDoc(id, "release");
  const extra = extraOf(d);
  const inv = await getDoc(d.invoice_id, "invoice");
  const jc = await getDoc(d.jobcard_id, "jobcard");
  const c = (await customer(d.customer_id)) || {};
  const v = (await vehicle(d.vehicle_id)) || {};
  const tags = extra.released_on_credit ? [{ text: "Gate pass" }, { text: "Released on credit", red: true }] : [{ text: "Gate pass" }];
  const body = `${await band("Release note", "Release No", d.number, tags)}
  ${info([
    col("Released to", esc(extra.released_to || c.name || "—"), [["Phone", extra.released_phone || c.phone || "—"], ["On behalf of", c.name || "—"]]),
    col("Vehicle", `<span class="reg">${esc(v.reg_no || d.ref || "—")}</span>`, [["Make/model", v.make_model || "—"], ["Mileage out", kmText(extra.mileage_out) || "—"], ["Fuel level", extra.fuel || "—"]]),
    dueCol("Invoice", inv ? inv.number : "—", d.doc_date, [["Status", inv ? await invoiceStatus(inv.id) : ""], ["Job card", jc ? jc.number : ""]], { money: false }),
  ])}
  <div class="secs">
    ${sec("Items Returned with the Vehicle", text(extra.items || "Spare wheel and jack, as received."))}
    ${sec("Notes", text(d.note))}
  </div>
  ${Array.isArray(extra.checklist) ? table([["Car collection checklist", "y"], ["Ticked", "g c", "18mm"]],
    CHECK_ITEMS.flatMap(([, items]) => items).map((it) => [esc(it), extra.checklist.includes(it) ? "✓" : "☐"])) : ""}
  ${extra.released_on_credit ? note(`<b>Released on credit.</b> Balance on the invoice when released: KES ${fmt(extra.balance_at_release || 0)}. Reason: ${esc(extra.credit_reason || "—")}. Allowed by: ${esc(extra.credit_allowed_by || "—")}.`) : ""}
  ${closing("Handover",
    "The vehicle was handed over in the condition shown above. Please check the vehicle and the items before you leave.",
    [["Collected by", "Name, signature and date"], ["Released by", `For ${await garageName()}`]])}`;
  return shell(fileTitle("Release note", d.number, v.reg_no), body, user);
}

// Vehicle checklist: the car as it came in, the items checked, the damage seen,
// and the line where the customer signs to confirm the condition.
async function checklistDoc(id, user) {
  const d = await getDoc(id, "checklist");
  const extra = extraOf(d);
  const c = (await customer(d.customer_id)) || {};
  const v = (await vehicle(d.vehicle_id)) || {};
  const items = extra.items && typeof extra.items === "object" ? extra.items : {};
  const itemOf = (name) => {
    if (items[name]) return items[name];
    if (Array.isArray(extra.checklist) && extra.checklist.includes(name)) return { present: "Yes", condition: "" };
    return { present: "No", condition: "" };
  };
  const group = ([title, list]) => {
    const withCondition = CONDITION_GROUPS.includes(title);
    const cols = [["Item", "y"], ["Present", "g c", "16mm"]];
    if (withCondition) cols.push(["Condition", "g c", "22mm"]);
    return `<section class="sec"><h3>${esc(title)}</h3>${table(
      cols,
      list.map((it) => {
        const saved = itemOf(it);
        const present = saved.present === "No" ? "No" : "Yes";
        const row = [esc(it), esc(present)];
        if (withCondition) row.push(esc(saved.condition || "—"));
        return row;
      }),
      "No items listed.",
      "chk",
    )}</section>`;
  };
  const body = `${await band("Vehicle checklist", "Checklist No", d.number, [{ text: "Condition on arrival" }])}
  ${info([
    customerCol(extra.organisation ? "Company" : "Customer", c, [["Driver", extra.driver || ""]]),
    col("Vehicle", `<span class="reg">${esc(v.reg_no || d.ref || "—")}</span>`, [
      ["Make/model", v.make_model || "—"], ["Colour", extra.color || v.color], ["Chassis no", extra.chassis],
      ["Mileage", d.mileage ? km(d.mileage) : ""], ["Fuel", extra.fuel],
    ]),
    dueCol("Checked on", longDate(d.doc_date), d.doc_date, [["By", extra.performed_by || "—"]], { money: false }),
  ], "margin-top:6mm")}
  <div class="secs three">${[
    ["Outside the car"],
    ["Inside the car", "Items in the car"],
    ["Documents and keys", "Under the bonnet"],
  ].map((titles) => `<div>${titles.map((t) => group([t, CHECK_ITEMS.find(([name]) => name === t)?.[1] || []])).join("")}</div>`).join("")}</div>
  <div class="secs">
    <div class="sec"><h3>Damage and marks seen</h3><div class="sx">${esc(extra.damage || "None noted.")}</div></div>
    <div class="sec"><h3>Other comments</h3><div class="sx">${esc(extra.comments || "—")}</div></div>
  </div>
  ${closing("Customer confirmation",
    "I confirm that the checklist above shows the condition of my vehicle and the items in it when the vehicle was handed to the garage. Anything not ticked as OK was pointed out to me.",
    [["Checked by", extra.performed_by || ""], ["Customer", "Name, signature and date"]])}`;
  return shell(fileTitle("Vehicle checklist", d.number, v.reg_no), body, user);
}

async function workReportDoc(id, user) {
  const d = await getDoc(id, "workreport");
  const extra = extraOf(d);
  const c = (await customer(d.customer_id)) || {};
  const v = (await vehicle(d.vehicle_id)) || {};
  const mech = d.approved_by;
  const jc = await getDoc(d.jobcard_id, "jobcard");
  const photos = extra.photos || [];
  const body = `${await band("Work report", "Report No", d.number)}
  ${info([
    col("Customer", esc(c.name || "—"), [["Phone", c.phone || "—"], ["Account", c.code]]),
    vehicleCol(v, [["Mileage in", d.mileage ? km(d.mileage) : ""]]),
    dueCol("Job Card", jc ? jc.number : "—", d.doc_date, [["Mechanic", mech || "—"]], { money: false }),
  ])}
  <div class="secs">
    ${sec("Customer's Complaint", text(d.complaint))}
    ${sec("What We Found", text(extra.found))}
  </div>
  ${sec("Work Done", text(d.note))}
  ${photos.length && PHOTOS_ON ? `<section class="sec ph"><h3>Photos</h3><div class="photos">${photos.map((p, i) => `<figure><img src="/photos/${esc(p.file)}" alt=""><figcaption><b>${i + 1}.</b>${esc(p.caption || "")}</figcaption></figure>`).join("")}</div></section>` : ""}
  ${photos.length && !PHOTOS_ON ? sec("Photos", `${photos.length} photo(s), kept on the shop computer: ${esc(photos.map((p, i) => `${i + 1}. ${p.caption || "photo"}`).join("; "))}`) : ""}
  ${sec("Mechanic's Notes", text(extra.mech_notes))}
  ${closing("Note", "Photos are stored on the shop computer only.", [["Mechanic", mech || ""], ["Workshop Supervisor", "Name and signature"]])}`;
  return shell(fileTitle("Work report", d.number, v.reg_no), body, user);
}

async function jobCardDoc(id, user) {
  const d = await getDoc(id, "jobcard");
  const extra = extraOf(d);
  const v = (await vehicle(d.vehicle_id)) || {};
  const c = (await customer(d.customer_id)) || {};
  const costs = await Q.all("SELECT * FROM jobcard_costs WHERE jobcard_id = ? ORDER BY id", id);
  const hours = await Q.all("SELECT h.hours, u.name FROM jobcard_hours h JOIN users u ON u.id = h.user_id WHERE h.jobcard_id = ? ORDER BY h.id", id);
  const t = jcTotals(costs);
  const totalCost = t.jobCost;
  const intake = d.intake_id ? await getDoc(d.intake_id, "intake") : null;
  const inv = d.invoice_id ? await getDoc(d.invoice_id, "invoice") : null;
  const invT = inv ? await totalsOf("invoice", inv.id) : null;
  const totalHours = hours.reduce((a, h) => a + h.hours, 0);
  const body = `${await band("Job card", "Job Card No", d.number, [{ text: "Internal record · not for the customer", red: true }])}
  ${info([
    customerCol("Customer", c),
    vehicleCol(v, [["Mileage in", d.mileage ? km(d.mileage) : ""], ["Complaint", d.complaint]]),
    dueCol("Total Job Cost", totalCost, d.doc_date, [
      ["Car code", intake ? intake.number : ""],
      ["Written by", extra.written_by || user?.name || "—"],
      ["Linked to", [d.ref, inv?.number].filter(Boolean).join(" · ") || "—"],
    ]),
  ])}
  ${sec("Work Done", text(d.note))}
  ${table(
    [["No.", "y c", "9mm"], ["Category", "y", "28mm"], ["Item", "y"], ["Who", "y", "30mm"], ["Qty", "g c", "12mm"], ["Unit cost", "g n", "22mm"], ["VAT", "g n", "18mm"], ["Total (KES)", "g n", "25mm"]],
    costs.map((x, i) => [i + 1, `<span class="d">${esc(JC_KIND_LABEL[x.kind] || "Consumable")}</span>`, `<span class="d">${esc(x.description)}${x.supplier_ref ? ` (${esc(x.supplier_ref)})` : ""}</span>`,
      esc(jcWho(x)), x.qty, fmt(x.unit_cost), x.vat ? fmt(x.vat) : "", fmt(x.qty * x.unit_cost + (x.vat || 0))]),
    "No costs recorded yet.",
  )}
  ${summary(
    hours.length
      ? `<h3>Hours (old way):</h3>${kv([...hours.map((h) => [h.name, `${h.hours.toFixed(1)} h`]), ["Total", `${totalHours.toFixed(1)} h`]])}`
      : "",
    [
      { label: "Parts used", value: fmt(t.parts) },
      { label: "Consumables", value: fmt(t.consumables) },
      { label: "Labour", value: fmt(t.labour) },
      { box: true, label: "Total Job Cost", value: fmt(t.jobCost) },
      { label: "VAT on receipts", value: fmt(t.vat) },
      { box: true, label: "Total with VAT", value: fmt(t.total) },
      invT && { label: `Sale on ${inv.number}`, sub: "without VAT", value: fmt(invT.subtotal) },
      invT && { box: true, label: "Job Profit", value: fmt(invT.subtotal - t.jobCost) },
    ],
  )}
  ${closing("Note", "Labour on this job card is part of its job cost. Salaries, standby pay and commission are counted through payroll.")}`;
  return shell(fileTitle("Job card", d.number, v.reg_no), body, user);
}

async function statementDoc(customerId, from, to, user) {
  const c = await customer(customerId);
  const rows = [];
  // Opening balance from the documents dated before the period:
  // invoices + debit notes − receipts − credit notes.
  const opening = r2((await Q.get(`SELECT COALESCE(SUM(CASE WHEN kind IN ('invoice','debit') THEN total
      WHEN kind IN ('receipt','credit') THEN -total ELSE 0 END),0) v FROM docs
      WHERE customer_id = ? AND voided = 0 AND kind IN ('invoice','debit','receipt','credit') AND doc_date < ?`, customerId, from)).v);
  const docs = await Q.all(`SELECT * FROM docs WHERE customer_id = ? AND voided = 0 AND kind IN ('invoice','receipt','credit','debit')
      AND doc_date BETWEEN ? AND ? ORDER BY doc_date, id`, customerId, from, to);
  let bal = opening;
  rows.push({ date: longDate(from), doc: "", details: "Opening balance", charge: 0, pay: 0, bal });
  for (const d of docs) {
    const isCharge = d.kind === "invoice" || d.kind === "debit";
    const amt = Number(d.total) || 0;
    bal += isCharge ? amt : -amt;
    const v = await vehicle(d.vehicle_id);
    rows.push({
      date: longDate(d.doc_date), doc: d.number,
      details: d.kind === "invoice" ? `Invoice${v ? `, ${v.reg_no}` : ""}${d.order_no ? ` · LPO ${d.order_no}` : ""}` : d.kind === "receipt" ? `Payment, ${method(d.status)}` : `${d.kind === "credit" ? "Credit" : "Debit"} note${d.note ? `: ${d.note.slice(0, 50)}` : ""}`,
      charge: isCharge ? amt : 0, pay: isCharge ? 0 : amt, bal,
    });
  }
  const charges = rows.reduce((a, r) => a + r.charge, 0);
  const pays = rows.reduce((a, r) => a + r.pay, 0);
  const age = (await Q.get("SELECT COALESCE(SUM(total),0) t FROM docs WHERE kind='invoice' AND customer_id=? AND voided=0 AND doc_date < ?", customerId, from))?.t || 0;
  const periodForm = `<div class="no-print" style="margin:6px 0 10px">
    <form method="get" action="/doc/statement/${customerId}" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
      <label>From <input type="date" name="from" value="${from}"></label>
      <label>To <input type="date" name="to" value="${to}"></label>
      <button class="btn ghost sm" type="submit">Apply timeline</button>
    </form></div>`;
  const body = `${periodForm}${await band("Statement", "Account No", c?.code || "—")}
  ${info([
    customerCol("Statement for", c || {}),
    col("Period", esc(monthName(from, to)), [["From", longDate(from)], ["To", longDate(to)], ["Documents", String(docs.length)]]),
    dueCol(bal < -0.004 ? "Credit on Account" : "Balance Due", Math.abs(bal), today(), []),
  ])}
  ${table(
    [["Date", "y", "26mm"], ["Document", "y", "22mm"], ["Details", "y"], ["Charges", "g n", "27mm"], ["Payments", "g n", "27mm"], ["Balance", "g n", "27mm"]],
    rows.map((r) => [esc(r.date), esc(r.doc), `<span class="d">${esc(r.details)}</span>`, r.charge ? fmt(r.charge) : "", r.pay ? fmt(r.pay) : "", fmt(r.bal)]),
  )}
  ${summary(await payInfo(c?.code || `CUS-${customerId}`), [
    { label: "Opening balance", value: fmt(opening) },
    { label: "Charges", value: fmt(charges) },
    { label: "Payments and credits", value: fmt(pays) },
    { box: true, label: "Closing Balance", value: fmt(bal) },
  ])}
  ${closing("Please Check",
    `Please let us know within 14 days if anything on this statement looks wrong. Older balance before ${esc(longDate(from))}: KES ${fmt(age)}.`)}`;
  return shell(fileTitle("Statement", c?.code, c?.name), body, user);
}

// Payslip, printed from Payroll. `w` is a wages row joined with the user's name and role.
// Payslips saved before Phase 10 (v2 = 0) print exactly as they were saved.
export async function payslipDoc(w, user) {
  const no = `PS-${String(w.id).padStart(4, "0")}`;
  const role = String(w.job_title || w.role || "").replace("_", " ");
  if (Number(w.v2) !== 1) {
    const oldBody = `${await band("Payslip", "Payslip No", no)}
  ${info([
    col("Employee", esc(w.name), [["Role", role.replace(/^\w/, (m) => m.toUpperCase())]]),
    col("Pay Period", esc(monthName(w.period_start, w.period_end)), [["From", longDate(w.period_start)], ["To", longDate(w.period_end)], ["Days present", String(w.days)]]),
    dueCol("Net Pay", w.total, w.paid_on || w.period_end, []),
  ])}
  ${table(
    [["No.", "y c", "10mm"], ["Item", "y"], ["Days", "y c", "16mm"], ["Daily rate", "y n", "26mm"], ["Amount (KES)", "g n", "30mm"]],
    [
      [1, `<span class="d">Wages</span>`, esc(w.days), fmt(w.daily_rate), fmt(w.wages)],
      [2, `<span class="d">Commission on jobs</span>`, "", "", fmt(w.commission)],
    ],
  )}
  ${summary(w.note ? `<h3>Note:</h3><p>${esc(w.note)}</p>` : "", [{ box: true, label: "Net Pay", value: fmt(w.total) }])}
  ${closing("Note", "Paid by cash or M-Pesa. Keep this payslip for your records.", [["Paid by", `For ${await garageName()}`], ["Received by", "Name and signature"]])}`;
    return shell(fileTitle("Payslip", no, w.name), oldBody, user);
  }
  const labourLines = await Q.all("SELECT c.*, j.number AS jc_number FROM jobcard_costs c JOIN docs j ON j.id=c.jobcard_id WHERE c.wage_id=? ORDER BY j.doc_date, j.id, c.id", w.id);
  const rows = [
    [1, `<span class="d">Salary</span>`, "", "", fmt(w.salary)],
    [2, `<span class="d">Standby pay</span>`, esc(w.days), fmt(w.daily_rate), fmt(w.wages)],
    [3, `<span class="d">Commission on the garage's profit</span>${Number(w.profit_base) ? `<br><small>Profit before commission: KES ${fmt(w.profit_base)}</small>` : ""}`, "", "", fmt(w.commission)],
  ];
  if (labourLines.length) {
    for (const x of labourLines) rows.push([rows.length + 1, `<span class="d">Labour · ${esc(x.jc_number)}</span>`, esc(x.qty), fmt(x.unit_cost), fmt((Number(x.qty) || 0) * (Number(x.unit_cost) || 0))]);
  } else {
    rows.push([4, `<span class="d">Labour, with the month's pay</span>`, "", "", fmt(w.labour)]);
  }
  const infoHtml = w.note ? `<h3>Note:</h3><p>${esc(w.note)}</p>` : "";
  const paidNote = Number(w.labour_paid) > 0.004 ? `<p class="muted">Labour already paid in the period: KES ${fmt(w.labour_paid)} (not in this payslip).</p>` : "";
  const body = `${await band("Payslip", "Payslip No", no)}
  ${info([
    col("Employee", esc(w.name), [["Role", role.replace(/^\w/, (m) => m.toUpperCase())]]),
    col("Pay Period", esc(monthName(w.period_start, w.period_end)), [["From", longDate(w.period_start)], ["To", longDate(w.period_end)], ["Standby days", String(w.days)]]),
    dueCol("Net Pay", w.total, w.paid_on || w.period_end, []),
  ])}
  ${table(
    [["No.", "y c", "10mm"], ["Item", "y"], ["Qty / days", "y c", "18mm"], ["Rate, unit cost", "y n", "30mm"], ["Amount (KES)", "g n", "30mm"]],
    rows,
  )}
  ${summary(infoHtml + paidNote, [{ box: true, label: "Net Pay", value: fmt(w.total) }])}
  ${closing("Note", "Paid by cash or M-Pesa. Keep this payslip for your records.", [["Paid by", `For ${await garageName()}`], ["Received by", "Name and signature"]])}`;
  return shell(fileTitle("Payslip", no, w.name), body, user);
}

async function collectiveDoc(customerId, user, extra = {}) {
  const type = ["quotation", "receipt"].includes(extra?.type) ? extra.type : "invoice";
  const isQuotation = type === "quotation";
  const isReceipt = type === "receipt";
  const from = extra?.from || "2000-01-01";
  const to = extra?.to || today();
  const c = (await customer(customerId)) || {};
  const vehicles = await Q.all("SELECT * FROM vehicles WHERE customer_id=? ORDER BY reg_no", customerId);
  const docs = await Q.all("SELECT * FROM docs WHERE customer_id=? AND kind=? AND voided=0 AND doc_date BETWEEN ? AND ? ORDER BY doc_date, id", customerId, type, from, to);
  const title = isQuotation ? "Quotation statement" : isReceipt ? "Receipt statement" : "Invoice statement";
  // Every document's totals once, so a later change is never worked out twice.
  const totMap = new Map(), vehMap = new Map(vehicles.map((v) => [v.id, v]));
  for (const d of docs) totMap.set(d.id, await totalsOf(type, d.id));
  const rows = docs.map((d) => {
    const v = vehMap.get(d.vehicle_id);
    const t = totMap.get(d.id);
    if (isQuotation) {
      return [longDate(d.doc_date), docNo(d), esc(v?.reg_no || "—"), fmt(t?.total ?? d.total), esc(String(d.status || "").replace(/^./, (x) => x.toUpperCase()) || "—")];
    }
    const tot = t?.total ?? d.total;
    const paid = t?.paid ?? 0;
    const bal = t?.balance ?? tot;
    return [longDate(d.doc_date), docNo(d), esc(v?.reg_no || "—"), fmt(tot), fmt(paid), fmt(bal)];
  });
  const totalAll = docs.reduce((a, d) => a + (totMap.get(d.id)?.total ?? d.total ?? 0), 0);
  const paidAll = isQuotation ? 0 : docs.reduce((a, d) => a + (totMap.get(d.id)?.paid ?? 0), 0);
  const balAll = isQuotation ? 0 : docs.reduce((a, d) => a + (totMap.get(d.id)?.balance ?? 0), 0);
  const vehicleList = vehicles.map((v) => v.reg_no).join(", ") || "—";
  const periodForm = `<div class="no-print" style="margin:6px 0 10px">
    <form method="get" action="/doc/collective/${customerId}" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
      <input type="hidden" name="type" value="${type}">
      <label>From <input type="date" name="from" value="${from}"></label>
      <label>To <input type="date" name="to" value="${to}"></label>
      <button class="btn ghost sm" type="submit">Apply timeline</button>
    </form></div>`;
  // Collective receipt: every payment with its date, and each invoice with its balance after the payments.
  if (isReceipt) {
    const receiptRows = [];
    for (const d of docs) {
      const inv = await getDoc(d.invoice_id, "invoice");
      receiptRows.push([longDate(d.doc_date), d.number, esc(inv?.number || "—"), esc(method(d.status)), esc(d.ref || "—"), fmt(d.total)]);
    }
    const invs = await Q.all("SELECT * FROM docs WHERE customer_id=? AND kind='invoice' AND voided=0 AND doc_date <= ? ORDER BY doc_date, id", customerId, to);
    // Balance as at the end of the period. A later payment must not change a printed receipt.
    const paidTo = async (invId, kind) => r2((await Q.get(
      "SELECT COALESCE(SUM(total),0) v FROM docs WHERE kind=? AND invoice_id=? AND voided=0 AND doc_date <= ?",
      kind, invId, to)).v);
    const invTotalMap = new Map(), invBalMap = new Map(), invPaidMap = new Map();
    for (const d of invs) {
      const total = (await totalsOf("invoice", d.id))?.total ?? d.total;
      const paid = await paidTo(d.id, "receipt");
      invTotalMap.set(d.id, total);
      invPaidMap.set(d.id, paid);
      invBalMap.set(d.id, r2(total - paid - await paidTo(d.id, "credit") + await paidTo(d.id, "debit")));
    }
    const invRows = invs.map((d) => {
      const v = vehMap.get(d.vehicle_id);
      const total = invTotalMap.get(d.id), paid = invPaidMap.get(d.id), bal = invBalMap.get(d.id);
      return [longDate(d.doc_date), docNo(d), esc(v?.reg_no || "—"), fmt(total), fmt(paid),
        bal < -0.004 ? `${fmt(Math.abs(bal))} Cr` : fmt(bal)];
    });
    const receivedAll = docs.reduce((a, r) => a + (Number(r.total) || 0), 0);
    const invTotal = invs.reduce((a, d) => a + invTotalMap.get(d.id), 0);
    const balAll = invs.reduce((a, d) => a + invBalMap.get(d.id), 0);
    const body = `${periodForm}${await band(title, "Account No", c.code || "—")}
  ${info([
    customerCol("Payments received from", c),
    col("Period", esc(monthName(from, to)), [["From", longDate(from)], ["To", longDate(to)], ["Payments", String(docs.length)], ["Vehicles", vehicleList]]),
    dueCol("Total Received", receivedAll, today(), [["Invoices", String(invs.length)], ["Balance due", fmt(Math.max(balAll, 0))]]),
  ])}
  ${sec("Payments received", table(
    [["Date", "y", "26mm"], ["Receipt", "y", "22mm"], ["For invoice", "y", "22mm"], ["Method", "y c", "20mm"], ["Reference", "g", "26mm"], ["Amount (KES)", "g n", "27mm"]],
    receiptRows, "No payments recorded for this customer in this period.", "rcpt",
  ))}
  ${sec("Invoices and balance after payments", table(
    [["Date", "y", "26mm"], ["Invoice", "y", "22mm"], ["Vehicle", "y", "22mm"], ["Total", "g n", "26mm"], ["Paid", "g n", "26mm"], ["Balance", "g n", "27mm"]],
    invRows, "No invoices recorded for this customer.", "invs",
  ))}
  ${summary(`<h3>Received:</h3><p class="words">${esc(moneyWords(receivedAll))}</p>`,
    [{ label: "Total invoiced", value: fmt(invTotal) }, { label: "Received in period", value: fmt(receivedAll) },
      { box: true, label: balAll < -0.004 ? "Credit on Account" : "Balance due", value: fmt(Math.abs(balAll)) }])}
  ${closing("Note",
    `This receipt statement lists every payment received from this customer in the period shown, with its date. The invoices below show the balance still to pay after those payments.${balAll < -0.004 ? " The customer has a credit on account." : ""}`,
    [["Received by", `For ${await garageName()}`], ["Customer", "Name and signature"]])}`;
    return shell(fileTitle(title, c.code, c.name), body, user);
  }

  const body = `${periodForm}${await band(title, "Account No", c.code || "—")}
  ${info([
    customerCol(title + " for", c),
    col("Vehicles", esc(vehicleList), [["Documents", String(docs.length)], ["Period", `${longDate(from)} to ${longDate(to)}`]]),
    isQuotation
      ? dueCol("Total quoted", totalAll, today(), [])
      : dueCol("Balance due", Math.max(balAll, 0), today(), [["Total invoiced", fmt(totalAll)], ["Paid", fmt(paidAll)]]),
  ])}
  ${isQuotation
    ? table([["Date", "y", "26mm"], ["Document", "y", "22mm"], ["Vehicle", "y", "22mm"], ["Total", "g n", "27mm"], ["Status", "g c", "22mm"]], rows, "No quotations recorded for this customer.")
    : table([["Date", "y", "26mm"], ["Invoice", "y", "22mm"], ["Vehicle", "y", "22mm"], ["Total", "g n", "27mm"], ["Paid", "g n", "27mm"], ["Balance", "g n", "27mm"]], rows, "No invoices recorded for this customer.")}
  ${summary("", isQuotation
    ? [{ box: true, label: "Total quoted", value: fmt(totalAll) }]
    : [{ label: "Total invoiced", value: fmt(totalAll) }, { label: "Paid", value: fmt(paidAll) }, { box: true, label: "Balance due", value: fmt(balAll) }])}
  ${closing("Note", isQuotation
    ? "This statement lists every quotation recorded for this customer across all vehicles. Prices hold until each quotation's validity date."
    : "This statement lists every invoice recorded for this customer across all vehicles. Please quote the invoice number with your payment.")}`;
  return shell(fileTitle(title, c.code, c.name), body, user);
}

export async function renderDoc(kind, id, user, extra = {}) {
  if (kind === "quotation") return quotationDoc(id, user);
  if (kind === "invoice") return invoiceDoc(id, user);
  if (kind === "receipt") return receiptDoc(id, user);
  if (kind === "credit") return noteDoc(id, user, "credit");
  if (kind === "debit") return noteDoc(id, user, "debit");
  if (kind === "release") return releaseDoc(id, user);
  if (kind === "checklist") return checklistDoc(id, user);
  if (kind === "workreport") return workReportDoc(id, user);
  if (kind === "jobcard") return jobCardDoc(id, user);
  if (kind === "statement") return statementDoc(Number(id), extra.from || "2000-01-01", extra.to || today(), user);
  if (kind === "collective") return collectiveDoc(Number(id), user, extra);
  return "Unknown document";
}
