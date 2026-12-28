// One engine for the list pages.
// - The choices live in the page address, so a filtered list can be reopened, saved, printed or exported.
// - Filters are built in SQL with ? placeholders: typed text never becomes part of the SQL.
// - 50 rows a page with LIMIT/OFFSET; the count and money totals come from the same filters in one query.
// - Print and Export CSV use exactly the rows found, every page of them.
import * as Q from "./dbx.js";
import * as L from "./lib.js";
import { layout, table, esc } from "./views.js";
import { savedFilterBar, csvResponse } from "./filters.js";

export const PAGE_SIZE = 50;
const htmlResponse = (s) => new Response(s, { headers: { "content-type": "text/html; charset=utf-8" } });

// LIKE with the typed text taken literally: "50%" finds "50%", not everything.
export const likeArg = (q) => `%${String(q).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));

// Weeks run Sunday to Saturday, the same as the director's weekly report.
const dayOfWeek = (d) => new Date(`${d}T00:00:00Z`).getUTCDay(); // 0 = Sunday
export function weekOf(d) {
  const from = L.addDays(d, -dayOfWeek(d));
  return { from, to: L.addDays(from, 6) };
}
const pad = (n) => String(n).padStart(2, "0");
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

// Quick date picks, worked out from today's date in Nairobi.
export function quickPicks(t = L.today()) {
  const w = weekOf(t);
  const lw = weekOf(L.addDays(w.from, -1));
  const [y, m] = t.split("-").map(Number);
  const [py, pm] = m === 1 ? [y - 1, 12] : [y, m - 1];
  return [
    ["Today", t, t],
    ["This week", w.from, w.to],
    ["Last week", lw.from, lw.to],
    ["This month", `${y}-${pad(m)}-01`, `${y}-${pad(m)}-${pad(lastDay(y, m))}`],
    ["Last month", `${py}-${pad(pm)}-01`, `${py}-${pad(pm)}-${pad(lastDay(py, pm))}`],
    ["This year", `${y}-01-01`, t],
  ].map(([label, from, to]) => ({ label, from, to }));
}

// Choice lists used by several pages.
export const peopleOptions = async () =>
  (await Q.all("SELECT id, name FROM users WHERE role <> 'maintainer' ORDER BY active DESC, name")).map((u) => [String(u.id), u.name]);
export const TYPE_OPTIONS = (bizCol = "is_business") => [
  ["individual", "Individual", `COALESCE(${bizCol},0)=0`],
  ["organisation", "Organisation", `COALESCE(${bizCol},0)=1`],
];
export const yesNo = (label, yesSql, noSql, yes = "Yes", no = "No") =>
  ({ label, options: [["yes", yes, yesSql], ["no", no, noSql]] });

// A filter is one of:
//   { name, label, options: [[value, label, sql]] }      fixed choices, each with its own condition
//   { name, label, col, options: () => [[value, label]] } a choice compared with one column
//   { name, label, options, where: (value) => [sql, params] } a listed choice with its own SQL and ? values
//   { name, label, type: "range", col }                  two boxes: name_from and name_to
//   { name, label, type: "text", col }                   typed text, matched anywhere in the column
async function optionsOf(f) {
  return typeof f.options === "function" ? await f.options() : (f.options || []);
}

function paramNames(cfg) {
  const names = [];
  if (cfg.search) names.push("q");
  if (cfg.date) names.push("from", "to");
  for (const c of cfg.chips || []) names.push(c.name);
  for (const f of cfg.filters || []) {
    if (f.type === "range") names.push(`${f.name}_from`, `${f.name}_to`);
    else names.push(f.name);
  }
  return names;
}

// The address without page or print, holding only this list's own choices.
function keptParams(cfg, sp) {
  const out = new URLSearchParams();
  for (const n of paramNames(cfg)) {
    const v = sp.get(n);
    if (v !== null && v !== "") out.set(n, v);
  }
  return out;
}

// The address with the list's defaults (for example this month on Expenses) when a choice was never made.
async function effectiveParams(cfg, url) {
  const sp = new URLSearchParams(url.searchParams);
  const defaults = typeof cfg.defaults === "function" ? await cfg.defaults() : cfg.defaults || {};
  for (const [k, v] of Object.entries(defaults)) if (!sp.has(k)) sp.set(k, v);
  return sp;
}

async function buildWhere(cfg, sp) {
  const where = [], params = [], shown = [];
  const q = (sp.get("q") || "").trim();
  if (cfg.search && q) {
    where.push(`(${cfg.search.cols.map((c) => `lower(COALESCE(${c},'')) LIKE lower(?) ESCAPE '\\'`).join(" OR ")})`);
    for (let i = 0; i < cfg.search.cols.length; i++) params.push(likeArg(q));
    shown.push(["Search", q]);
  }
  if (cfg.date) {
    const from = sp.get("from") || "", to = sp.get("to") || "";
    if (isDate(from)) { where.push(`${cfg.date} >= ?`); params.push(from); }
    if (isDate(to)) { where.push(`${cfg.date} <= ?`); params.push(to); }
    if (isDate(from) || isDate(to)) shown.push(["Dates", `${isDate(from) ? L.longDate(from) : "start"} – ${isDate(to) ? L.longDate(to) : "today"}`]);
  }
  const all = [...(cfg.chips || []), ...(cfg.filters || [])];
  for (const f of all) {
    if (f.type === "range") {
      const a = (sp.get(`${f.name}_from`) || "").trim(), b = (sp.get(`${f.name}_to`) || "").trim();
      const an = Number(a), bn = Number(b);
      if (a !== "" && Number.isFinite(an)) { where.push(`${f.col} >= ?`); params.push(an); }
      if (b !== "" && Number.isFinite(bn)) { where.push(`${f.col} <= ?`); params.push(bn); }
      if ((a !== "" && Number.isFinite(an)) || (b !== "" && Number.isFinite(bn)))
        shown.push([f.label, `${a !== "" ? L.fmt(an) : "0"} – ${b !== "" ? L.fmt(bn) : "any"}`]);
      continue;
    }
    const v = (sp.get(f.name) || "").trim();
    if (!v) continue;
    if (f.type === "text") {
      if (f.where) { const [sql, args = []] = f.where(v); where.push(`(${sql})`); params.push(...args); }
      else { where.push(`lower(COALESCE(${f.col},'')) LIKE lower(?) ESCAPE '\\'`); params.push(likeArg(v)); }
      shown.push([f.label, v]);
      continue;
    }
    const opts = await optionsOf(f);
    const hit = opts.find((o) => String(o[0]) === v);
    if (!hit) continue; // an unknown choice is ignored, never put into the SQL
    if (hit.length > 2 && hit[2]) where.push(`(${hit[2]})`);
    else if (f.where) { const [sql, args = []] = f.where(hit[0]); where.push(`(${sql})`); params.push(...args); }
    else if (f.col) { where.push(`${f.col} = ?`); params.push(hit[0]); }
    else continue;
    shown.push([f.label, hit[1]]);
  }
  return { where: where.length ? where.join(" AND ") : "1=1", params, shown };
}

async function control(f, sp) {
  if (f.type === "range") {
    return `<div class="f"><label>${esc(f.label)}</label><div style="display:flex;gap:4px">
      <input type="number" step="any" name="${f.name}_from" value="${esc(sp.get(`${f.name}_from`) || "")}" placeholder="from" style="width:100px">
      <input type="number" step="any" name="${f.name}_to" value="${esc(sp.get(`${f.name}_to`) || "")}" placeholder="to" style="width:100px"></div></div>`;
  }
  if (f.type === "text") {
    return `<div class="f"><label>${esc(f.label)}</label><input name="${f.name}" value="${esc(sp.get(f.name) || "")}" style="max-width:180px"></div>`;
  }
  const cur = sp.get(f.name) || "";
  return `<div class="f"><label>${esc(f.label)}</label><select name="${f.name}"><option value="">${esc(f.all || "All")}</option>${(await optionsOf(f))
    .map((o) => `<option value="${esc(o[0])}"${String(o[0]) === cur ? " selected" : ""}>${esc(o[1])}</option>`).join("")}</select></div>`;
}

const cellText = (v) => (v && typeof v === "object" ? String(v.text ?? String(v.html ?? "").replace(/<[^>]*>/g, "")) : v ?? "");

export function defineList(cfg) {
  const totalsSql = (cfg.totals || []).map((t, i) => `, COALESCE(${t.sql},0) AS t${i}`).join("");

  async function query(url) {
    const sp = await effectiveParams(cfg, url);
    const [baseSql, baseParams = []] = typeof cfg.sql === "function" ? await cfg.sql() : [cfg.sql, []];
    const { where, params, shown } = await buildWhere(cfg, sp);
    const withBase = `WITH base AS (${baseSql})`;
    const run = async (select, more = []) => Q.all(`${withBase} ${select.replace("{where}", () => where)}`, ...baseParams, ...params, ...more);
    return { sp, where, shown, run };
  }

  async function page(req, ctx) {
    const url = ctx.url;
    const { sp, shown, run } = await query(url);
    const printing = sp.get("print") === "1";
    const sums = (await run(`SELECT COUNT(*) AS n${totalsSql} FROM base WHERE {where}`))[0];
    const pages = Math.max(1, Math.ceil(sums.n / PAGE_SIZE));
    const pageNo = Math.min(Math.max(1, Math.floor(Number(sp.get("page")) || 1)), pages);
    const rows = printing
      ? await run(`SELECT * FROM base WHERE {where} ORDER BY ${cfg.order}`)
      : await run(`SELECT * FROM base WHERE {where} ORDER BY ${cfg.order} LIMIT ? OFFSET ?`, [PAGE_SIZE, (pageNo - 1) * PAGE_SIZE]);
    const kept = keptParams(cfg, sp);
    const keptStr = kept.toString();
    const link = (changes) => {
      const u = new URLSearchParams(kept);
      for (const [k, v] of Object.entries(changes)) { if (v === "" || v == null) u.delete(k); else u.set(k, v); }
      const s = u.toString();
      return `${cfg.path}${s ? `?${s}` : ""}`;
    };
    const totalsLine = [`${sums.n} ${cfg.noun}`, ...(cfg.totals || []).map((t, i) => `${t.label} ${L.fmt(sums[`t${i}`])}`)].join(" · ");

    const filterForm = `<form method="get" action="${cfg.path}" class="no-print" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;align-items:flex-end">
      ${(cfg.chips || []).map((c) => sp.get(c.name) ? `<input type="hidden" name="${c.name}" value="${esc(sp.get(c.name))}">` : "").join("")}
      ${cfg.search ? `<div class="f"><label>Search</label><input name="q" value="${esc(sp.get("q") || "")}" placeholder="${esc(cfg.search.placeholder)}" style="min-width:260px;max-width:420px"></div>` : ""}
      ${cfg.date ? `<div class="f"><label>From</label><input type="date" name="from" value="${esc(sp.get("from") || "")}"></div>
      <div class="f"><label>To</label><input type="date" name="to" value="${esc(sp.get("to") || "")}"></div>` : ""}
      ${(await Promise.all((cfg.filters || []).map((f) => control(f, sp)))).join("")}
      <button class="btn ghost">Show</button>
      <a class="btn ghost" href="${cfg.path}">Clear</a>
    </form>`;
    const picks = cfg.date ? `<div class="actions no-print" style="margin-bottom:8px;flex-wrap:wrap">${quickPicks()
      .map((p) => `<a class="btn ${sp.get("from") === p.from && sp.get("to") === p.to ? "gold" : "ghost"} sm" href="${esc(link({ from: p.from, to: p.to }))}">${p.label}</a>`).join(" ")}</div>` : "";
    const chips = (await Promise.all((cfg.chips || []).map(async (c) => `<div class="actions no-print" style="margin-bottom:8px;flex-wrap:wrap"><small class="muted" style="align-self:center">${esc(c.label)}:</small>
      <a class="btn ${!sp.get(c.name) ? "gold" : "ghost"} sm" href="${esc(link({ [c.name]: "" }))}">${esc(c.all || "All")}</a>
      ${(await optionsOf(c)).map((o) => `<a class="btn ${sp.get(c.name) === o[0] ? "gold" : "ghost"} sm" href="${esc(link({ [c.name]: o[0] }))}">${esc(o[1])}</a>`).join(" ")}</div>`))).join("");
    const actions = `<div class="actions no-print" style="margin-bottom:12px;flex-wrap:wrap">${cfg.actions ? await cfg.actions(ctx) : ""}
      <a class="btn ghost" href="${esc(link({ print: "1" }))}" target="_blank" rel="noopener">Print</a>
      <a class="btn ghost" href="${esc(`${cfg.path}.csv${keptStr ? `?${keptStr}` : ""}`)}">Export CSV</a></div>`;
    const saved = await Q.all("SELECT * FROM saved_filters WHERE user_id=? AND page=? ORDER BY id", ctx.user.id, cfg.path);
    const body = await Promise.all(rows.map(async (r) => Promise.all(cfg.columns.map((c) => c.cell(r, ctx)))));
    const printHead = printing ? `<div style="margin-bottom:10px"><h2 style="margin:0 0 4px">${esc(cfg.title)}</h2>
      <div class="muted">${shown.length ? shown.map(([k, v]) => `${esc(k)}: ${esc(v)}`).join(" · ") : "Everything"} · printed ${esc(L.longDate(L.today()))}</div></div>` : "";
    const extra = cfg.after ? await cfg.after(run, ctx) : "";
    const main = `<div class="card">
      ${printing ? printHead : `${actions}${cfg.note ? `<p class="muted no-print">${cfg.note}</p>` : ""}${filterForm}${picks}${chips}`}
      <p class="muted" style="margin:8px 0 0"><b>${esc(totalsLine)}</b></p>
      ${printing ? "" : savedFilterBar(cfg.path, saved, keptStr)}
      ${rows.length ? table(cfg.columns.map((c) => c.h), body) : `<p class="muted">Nothing matches these choices.</p>`}
      ${!printing && pages > 1 ? `<div class="no-print" style="margin-top:10px">${pageLinks(cfg.path, kept, pageNo, pages)}</div>` : ""}
      ${extra}
    </div>${printing ? `<script>window.addEventListener('load', function () { window.print(); });</script>` : ""}`;
    return htmlResponse(await layout(ctx.user, cfg.title, main, { path: cfg.path }));
  }

  async function csv(req, ctx) {
    const { run } = await query(ctx.url);
    const rows = await run(`SELECT * FROM base WHERE {where} ORDER BY ${cfg.order}`);
    const cols = cfg.columns.filter((c) => c.csv !== false);
    const out = [];
    for (const r of rows) {
      const row = [];
      for (const c of cols) row.push(c.csv ? await c.csv(r) : cellText(await c.cell(r, ctx)));
      out.push(row);
    }
    return csvResponse(cfg.csvName, cols.map((c) => c.h || c.csvHead || ""), out);
  }

  return { page, csv, routes: [["GET", new RegExp(`^${cfg.path.replace(/[-/]/g, "\\$&")}$`), page], ["GET", new RegExp(`^${cfg.path.replace(/[-/]/g, "\\$&")}\\.csv$`), csv]] };
}

function pageLinks(path, params, page, pages) {
  const mk = (p) => {
    const u = new URLSearchParams(params);
    if (p > 1) u.set("page", String(p));
    const s = u.toString();
    return `${path}${s ? `?${s}` : ""}`;
  };
  const out = [];
  if (page > 1) out.push(`<a class="btn ghost sm" href="${esc(mk(page - 1))}">Prev</a>`);
  for (let i = 1; i <= pages; i++) {
    if (i === 1 || i === pages || Math.abs(i - page) <= 2) out.push(`<a class="btn ${i === page ? "gold" : "ghost"} sm" href="${esc(mk(i))}">${i}</a>`);
    else if (out[out.length - 1] !== "…") out.push("…");
  }
  if (page < pages) out.push(`<a class="btn ghost sm" href="${esc(mk(page + 1))}">Next</a>`);
  return `Page ${page} of ${pages} · ${out.join(" ")}`;
}
