// Orders: organisation quotations that need an LPO or requisition before invoicing.
import { setting } from "./db.js";
import * as Q from "./dbx.js";
import * as L from "./lib.js";
import { layout, table, esc, field, sel, statusPill } from "./views.js";
import { S, N, go } from "./util.js";
import { pageNum, paginate, pageLinks, savedFilterBar, csvResponse } from "./filters.js";
import { quickPicks } from "./listkit.js";
import { quotationStatusSql } from "./lists.js";

const show = (p, msg, err) => go(p, msg, err);
const html = (body) => new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });

function daysBetween(a, b) {
  const A = Date.parse(`${String(a || "").slice(0, 10)}T00:00:00Z`);
  const B = Date.parse(`${String(b || "").slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(A) || !Number.isFinite(B)) return 0;
  return Math.round((B - A) / 86400000);
}

async function loadOrders() {
  // Every organisation quotation has an order row (made here once, in one statement).
  await Q.exec(`INSERT INTO orders (quotation_id, customer_id, status, user_id)
    SELECT d.id, d.customer_id, 'waiting', d.user_id FROM docs d JOIN customers c ON c.id=d.customer_id
    WHERE d.kind='quotation' AND c.is_business=1 AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.quotation_id=d.id)`);
  const [qsql, qargs] = quotationStatusSql();
  const rows = await Q.all(`WITH q AS (${qsql})
    SELECT o.*, q.number AS q_number, q.doc_date AS q_date, q.valid_until, q.total AS q_total, q.customer_id AS q_customer_id,
      q.cust_name AS customer_name, q.is_business, q.reg_no, q.live_status, q.saved_status, q.inv_id, q.inv_number, q.inv_total, q.inv_balance
    FROM orders o JOIN q ON q.id = o.quotation_id`, ...qargs);
  const today = L.today();
  // The stored statuses follow the live one (an order turns Expired on its valid-until date, Paid when its invoice is paid).
  const changed = rows.filter((o) => o.is_business && (o.status !== o.live_status || o.saved_status !== o.live_status));
  if (changed.length) {
    await Q.tx(async () => {
      for (const o of changed) {
        await Q.run("UPDATE orders SET status=?, updated_at=datetime('now') WHERE id=?", o.live_status, o.id);
        await Q.run("UPDATE docs SET status=?, updated_at=datetime('now') WHERE id=? AND kind='quotation'", o.live_status, o.quotation_id);
      }
    });
  }
  return rows.filter((o) => o.is_business).map((o) => {
    const inv = o.inv_id ? { id: o.inv_id, number: o.inv_number, total: o.inv_total } : null;
    const balance = inv ? o.inv_balance : null;
    const waitingDays = daysBetween(o.q_date, today);
    const amountDiffInv = inv ? Math.abs(Number(o.amount || 0) - Number(inv.total || 0)) > 0.004 : false;
    const amountDiffQuote = !!(o.amount && Math.abs(Number(o.amount) - Number(o.q_total || 0)) > 0.004);
    return { o: { ...o, status: o.live_status }, inv, balance, status: o.live_status, waitingDays, amountDiff: amountDiffInv || amountDiffQuote, today };
  });
}

function tabOf(status) {
  if (status === "waiting") return "waiting";
  if (status === "ordered") return "ordered";
  if (status === "invoiced") return "invoiced";
  if (status === "paid") return "paid";
  return "notordered";
}

const TABS = [
  ["waiting", "Waiting for order"],
  ["ordered", "Ordered – not invoiced"],
  ["invoiced", "Invoiced – not paid"],
  ["paid", "Paid"],
  ["notordered", "Not ordered or expired"],
  ["all", "All orders"],
];
const STATUS_LABEL = { waiting: "Waiting for order", ordered: "Ordered", invoiced: "Invoiced", paid: "Paid", not_ordered: "Not ordered", expired: "Expired" };
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ""));

// The same choices drive the page, Print and Export CSV.
function choose(sp, all) {
  const tab = TABS.some(([v]) => v === sp.get("tab")) ? sp.get("tab") : "waiting";
  const org = sp.get("org") || "";
  const q = (sp.get("q") || "").trim().toLowerCase();
  const from = isDate(sp.get("from")) ? sp.get("from") : "";
  const to = isDate(sp.get("to")) ? sp.get("to") : "";
  let rows = all;
  if (tab === "notordered") rows = rows.filter((r) => r.status === "not_ordered" || r.status === "expired");
  else if (tab !== "all") rows = rows.filter((r) => r.status === tab);
  if (org) rows = rows.filter((r) => String(r.o.customer_id) === String(org));
  if (from) rows = rows.filter((r) => String(r.o.q_date) >= from);
  if (to) rows = rows.filter((r) => String(r.o.q_date) <= to);
  if (q) {
    rows = rows.filter((r) => {
      const hay = [r.o.q_number, r.o.order_no, r.o.requisition_no, r.o.customer_name, r.o.reg_no, r.o.ordered_by, r.inv?.number].join(" ").toLowerCase();
      return hay.includes(q);
    });
  }
  rows.sort((a, b) => String(b.o.q_date).localeCompare(String(a.o.q_date)) || b.o.quotation_id - a.o.quotation_id);
  const kept = new URLSearchParams();
  for (const [k, v] of [["tab", tab], ["org", org], ["q", q], ["from", from], ["to", to]]) if (v) kept.set(k, v);
  return { rows, tab, org, q, from, to, kept };
}

async function ordersPage(req, ctx) {
  const all = await loadOrders();
  const { rows, tab, org, q, from, to, kept } = choose(ctx.url.searchParams, all);
  const printing = ctx.url.searchParams.get("print") === "1";
  const pg = printing ? { rows, page: 1, totalPages: 1, total: rows.length } : paginate(rows, pageNum(ctx.url));
  const pageRows = pg.rows;
  const orgs = [...new Map(all.map((r) => [r.o.customer_id, r.o.customer_name])).entries()].sort((a, b) => String(a[1]).localeCompare(String(b[1])));
  const link = (changes) => {
    const u = new URLSearchParams(kept);
    for (const [k, v] of Object.entries(changes)) { if (v) u.set(k, v); else u.delete(k); }
    return `/orders?${u.toString()}`;
  };
  const tabLinks = TABS.map(([v, l]) => `<a class="btn ${tab === v ? "gold" : "ghost"} sm" href="${esc(link({ tab: v }))}">${esc(l)}</a>`).join(" ");
  const qp = quickPicks().map((p) => `<a class="btn ${from === p.from && to === p.to ? "gold" : "ghost"} sm" href="${esc(link({ from: p.from, to: p.to }))}">${p.label}</a>`).join(" ");
  const moneyTotal = rows.reduce((a, r) => a + Number(r.o.q_total || r.o.amount || 0), 0);

  let body = "";
  if (tab === "waiting") {
    body = table(["Quotation", "Date", "Organisation", "Vehicle", "Total", "Valid until", "Days waiting", "Flag"], pageRows.map((r) => [
      { html: `<a href="/quotations/${r.o.quotation_id}">${esc(r.o.q_number)}</a>` },
      L.longDate(r.o.q_date), r.o.customer_name || "—", r.o.reg_no || "—", L.fmt(r.o.q_total || r.o.amount),
      L.longDate(r.o.valid_until),
      String(r.waitingDays),
      { html: r.waitingDays > 7 ? '<span class="pill open">Waiting over 7 days</span>' : "" },
    ]));
  } else if (tab === "ordered") {
    body = table(["Quotation", "Organisation", "Vehicle", "LPO No.", "Requisition No.", "Order date", "Amount on order", "Flag"], pageRows.map((r) => [
      { html: `<a href="/quotations/${r.o.quotation_id}">${esc(r.o.q_number)}</a>` },
      r.o.customer_name || "—", r.o.reg_no || "—", r.o.order_no || "—", r.o.requisition_no || "—",
      r.o.order_date ? L.longDate(r.o.order_date) : "—", L.fmt(r.o.amount),
      { html: r.amountDiff ? '<span class="pill open">Amount differs</span>' : "" },
    ]));
  } else if (tab === "invoiced") {
    body = table(["Quotation", "Invoice", "Organisation", "Vehicle", "Balance", "LPO No.", "Flag"], pageRows.map((r) => [
      { html: `<a href="/quotations/${r.o.quotation_id}">${esc(r.o.q_number)}</a>` },
      { html: r.inv ? `<a href="/invoices/${r.inv.id}">${esc(r.inv.number)}</a>` : "—" },
      r.o.customer_name || "—", r.o.reg_no || "—", r.balance != null ? L.fmt(r.balance) : "—",
      r.o.order_no || "—",
      { html: `<a class="btn ghost sm no-print" href="/debts/${r.o.customer_id}">Debts</a>` },
    ]));
  } else if (tab === "notordered") {
    body = table(["Quotation", "Organisation", "Vehicle", "Status", "Reason", "Valid until"], pageRows.map((r) => [
      { html: `<a href="/quotations/${r.o.quotation_id}">${esc(r.o.q_number)}</a>` },
      r.o.customer_name || "—", r.o.reg_no || "—", (r.status === "expired" ? "Expired" : "Not ordered"),
      r.o.reason || "—", L.longDate(r.o.valid_until),
    ]));
  } else {
    body = table(["Quotation", "Date", "Organisation", "Vehicle", "Status", "LPO No.", "Total", "Invoice", "Balance"], pageRows.map((r) => [
      { html: `<a href="/quotations/${r.o.quotation_id}">${esc(r.o.q_number)}</a>` },
      L.longDate(r.o.q_date), r.o.customer_name || "—", r.o.reg_no || "—", { html: statusPill(STATUS_LABEL[r.status] || r.status) },
      r.o.order_no || "—", L.fmt(r.o.q_total || r.o.amount),
      { html: r.inv ? `<a href="/invoices/${r.inv.id}">${esc(r.inv.number)}</a>` : "—" }, r.balance != null ? L.fmt(r.balance) : "—",
    ]));
  }
  if (!rows.length) body = `<p class="muted">Nothing for these choices.</p>`;

  const keptStr = kept.toString();
  const filterBar = `<div class="card no-print">
    <form method="get" action="/orders" style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end">
      <input type="hidden" name="tab" value="${esc(tab)}">
      <div class="f"><label>Organisation</label><select name="org"><option value="">All organisations</option>
        ${orgs.map(([id, name]) => `<option value="${id}"${String(id) === String(org) ? " selected" : ""}>${esc(name)}</option>`).join("")}
      </select></div>
      <div class="f" style="flex:1;min-width:220px"><label>Search</label><input name="q" value="${esc(q)}" placeholder="Quotation, LPO, requisition, invoice or number plate"></div>
      <div class="f"><label>Quotation from</label><input type="date" name="from" value="${esc(from)}"></div>
      <div class="f"><label>To</label><input type="date" name="to" value="${esc(to)}"></div>
      <button class="btn ghost">Show</button>
      <a class="btn ghost" href="/orders?tab=${esc(tab)}">Clear</a>
      <a class="btn ghost" href="${esc(link({ print: "1" }))}" target="_blank" rel="noopener">Print</a>
      <a class="btn ghost" href="/orders.csv?${esc(keptStr)}">Export CSV</a>
    </form>
    <div class="actions" style="margin-top:8px;flex-wrap:wrap">${qp}</div>
    <p class="muted" style="margin:8px 0 0"><b>${pg.total} order(s) · KES ${L.fmt(moneyTotal)}</b></p>
    ${savedFilterBar("/orders", await Q.all("SELECT * FROM saved_filters WHERE user_id=? AND page=? ORDER BY id", ctx.user.id, "/orders"), keptStr)}
  </div>`;

  const main = `${filterBar}<div class="card"><h2>Orders${printing ? ` · ${esc((TABS.find(([v]) => v === tab) || [])[1] || "")}` : ""}</h2>
    <div class="actions no-print" style="margin-bottom:10px;flex-wrap:wrap">${tabLinks}</div>
    ${body}<div class="no-print" style="margin-top:10px">${pageLinks("/orders", kept, pg.page, pg.totalPages)}</div></div>
    ${printing ? `<script>window.addEventListener('load', function () { window.print(); });</script>` : ""}`;
  return html(await layout(ctx.user, "Orders", main, { path: "/orders", wide: true }));
}

async function ordersCsv(req, ctx) {
  const { rows } = choose(ctx.url.searchParams, await loadOrders());
  return csvResponse("orders.csv", ["Quotation", "Quotation date", "Organisation", "Vehicle", "Status", "LPO No.", "Requisition No.", "Order date", "Amount on order", "Quotation total", "Invoice", "Balance", "Valid until", "Reason", "Days waiting"],
    rows.map((r) => [r.o.q_number, r.o.q_date, r.o.customer_name || "", r.o.reg_no || "", STATUS_LABEL[r.status] || r.status, r.o.order_no || "", r.o.requisition_no || "",
      r.o.order_date || "", L.r2(r.o.amount || 0), L.r2(r.o.q_total || 0), r.inv?.number || "", r.balance != null ? L.r2(r.balance) : "", r.o.valid_until || "", r.o.reason || "", r.waitingDays]));
}

export const ordersRoutes = [
  ["GET", /^\/orders$/, ordersPage],
  ["GET", /^\/orders\.csv$/, ordersCsv],
];
