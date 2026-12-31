// Phase 11 checks: the petty cash book, on an empty test copy (.testdata2) on port 8799.
// Usage: bun scripts/test-petty.js  (or bash scripts/check-petty.sh)
import { rmSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openDatabase } from "../src/testpg.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TEST_DATA = join(ROOT, ".testdata2");
const DATA = join(TEST_DATA, "garage.db");
const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;
if (PORT === 8787) { console.error("Refusing to run against port 8787 (the shop)."); process.exit(1); }

rmSync(TEST_DATA, { recursive: true, force: true });
mkdirSync(TEST_DATA, { recursive: true });
const server = Bun.spawn([process.execPath, "run", "server.js"], {
  cwd: ROOT,
  env: { ...process.env, GARAGE_DATA: ".testdata2", PORT: String(PORT), HOST: "127.0.0.1", GARAGE_NO_OPEN: "1" },
  stdout: "ignore", stderr: "pipe",
});
let up = false;
for (let i = 0; i < 60 && !up; i++) {
  try { const r = await fetch(`${BASE}/login`); up = r.status === 200; } catch { /* waiting */ }
  if (!up) await Bun.sleep(200);
}
if (!up) { console.error("Test server did not start."); server.kill(); process.exit(1); }
process.on("exit", () => { try { server.kill(); } catch {} });

let cookie = "";
async function call(path, { method = "GET", form = null } = {}) {
  const headers = { cookie };
  let body;
  if (form) {
    const p = new URLSearchParams();
    for (const [k, v] of form) p.append(k, v);
    body = p;
    headers["content-type"] = "application/x-www-form-urlencoded";
  }
  const res = await fetch(BASE + path, { method, headers, body, redirect: "manual" });
  const set = res.headers.get("set-cookie");
  if (set) cookie = set.split(";")[0];
  const text = res.status >= 300 && res.status < 400 ? "" : await res.text();
  return { status: res.status, text, location: res.headers.get("location") || "" };
}
async function post(path, form, what) {
  const r = await call(path, { method: "POST", form });
  if (r.status !== 303) throw new Error(`${what} failed: ${r.status} ${r.text.replace(/\s+/g, " ").slice(0, 200)}`);
  return r;
}
function dbq(fn) {
  const d = openDatabase(DATA);
  d.exec("PRAGMA busy_timeout = 5000;");
  try { return fn(d); } finally { d.close(); }
}
let failed = 0;
function check(name, ok, detail = "") {
  if (ok) console.log(`PASS: ${name}`);
  else { console.log(`FAIL: ${name}${detail ? ` (${String(detail).slice(0, 240)})` : ""}`); failed = 1; }
}
const strip = (s) => String(s).replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/−/g, "-").trim();
// The KPI card on the petty cash page: its label and its value.
function kpi(html, label) {
  const re = new RegExp(`<div class="k">${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</div><div class="v">([\\s\\S]*?)</div>`);
  const m = html.match(re);
  return m ? strip(m[1]) : "missing";
}
// The income statement line with this label.
function incomeCell(html, label) {
  const re = new RegExp(`<td[^>]*>\\s*${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*</td><td class="num">([\\s\\S]*?)</td>`);
  const m = html.match(re);
  return m ? strip(m[1]) : "missing";
}
function rowCells(html, needle) {
  const rows = html.match(/<tr>[\s\S]*?<\/tr>/g) || [];
  for (const tr of rows) {
    if (!strip(tr).includes(needle)) continue;
    return [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => strip(m[1]));
  }
  return null;
}
// The VAT summary line with this label.
function vatCell(html, label) {
  const m = html.match(new RegExp(`<td>${label}</td><td class="num">([\\s\\S]*?)<\\/td>`));
  return m ? strip(m[1]) : "missing";
}
// The part of a page after a heading, up to the next panel or card.
function sectionAfter(html, heading) {
  const i = html.indexOf(heading);
  if (i < 0) return "";
  const rest = html.slice(i);
  const j = rest.slice(heading.length).search(/<div class="(panel|card)"/);
  return j < 0 ? rest : rest.slice(0, heading.length + j);
}

const D = "2026-12-10";
const D2 = "2026-12-11";

try {
  // First sign-in with the starting password.
  const login = await call("/login", { method: "POST", form: [["username", "director"], ["password", "Garage2026"]] });
  if (login.location !== "/password") throw new Error(`starting password did not lead to /password: ${login.location}`);
  await post("/password", [["current", "Garage2026"], ["new_password", "seed-director-pass"], ["again", "seed-director-pass"]], "change password");

  /* ---------- people and a job card that already exists ---------- */
  await post("/employees/new", [
    ["name", "Bob Mechanic"], ["username", "bob"], ["password", "pass-1234"], ["access", "mechanic"],
    ["needs_login", "1"], ["paid", "1"], ["monthly_salary", "0"], ["daily_rate", "0"], ["commission_pct", "0"], ["phone", "0700000000"],
  ], "employee B");
  const B = dbq((d) => d.query("SELECT id FROM users WHERE username=?").get("bob")?.id);
  check("staff member B added", !!B);

  const cust = await post("/customers/new", [["name", "Test Customer"], ["phone", "0700000001"], ["is_business", "0"]], "customer");
  const custId = Number((cust.location.match(/\/customers\/(\d+)/) || [])[1]);

  const jr = await post("/job-cards", [
    ["doc_date", D], ["customer_id", String(custId)], ["reg_no", "KDB 200B"], ["note", "Job already on the books"],
    ["c_desc", "Parts bought"], ["c_kind", "bought"], ["c_part", ""], ["c_worker", ""], ["c_worker_name", ""], ["c_qty", "1"], ["c_cost", "2000"], ["c_vat_on", "0"], ["c_paid_from", "cash"], ["c_ref", ""],
  ], "existing job card");
  const jcId = Number((jr.location.match(/\/job-cards\/(\d+)/) || [])[1]);
  const jcNo = dbq((d) => d.query("SELECT number FROM docs WHERE id=?").get(jcId)?.number);
  check("existing job card for KDB 200B", !!jcId && !!jcNo, jcNo);

  /* ---------- the day: money added 5,000; spends 1,160 part, 500 transport, 800 labour; returned 1,000; counted 1,500 ---------- */
  await post("/petty-cash/added", [["day", D], ["amount", "5000"], ["description", "Float from the office"]], "money added");

  await post("/petty-cash/spend", [
    ["day", D], ["entry_date", D], ["spend_for", "part"], ["description", "Brake hose"], ["amount", "1160"],
    ["vat_on", "1"], ["receipt_no", "R-101"], ["reg_no", "KDA 123A"],
  ], "part spend for KDA 123A");
  await post("/petty-cash/spend", [
    ["day", D], ["entry_date", D], ["spend_for", "expense"], ["description", "Transport"], ["amount", "500"],
    ["expense_category", "Transport"], ["receipt_no", ""],
  ], "transport expense spend");
  await post("/petty-cash/spend", [
    ["day", D], ["entry_date", D], ["spend_for", "labour"], ["description", "Labour – suspension"], ["amount", "800"],
    ["worker_id", String(B)], ["jobcard_no", jcNo], ["receipt_no", ""],
  ], "labour spend on the existing job card");
  await post("/petty-cash/returned", [["day", D], ["amount", "1000"], ["description", "To the office"]], "money returned");
  await post("/petty-cash/count", [["day", D], ["counted", "1500"], ["note", "Evening count"]], "cash counted");

  const ids = dbq((d) => {
    const rows = d.query("SELECT * FROM petty_cash ORDER BY id").all();
    const byKind = (k) => rows.find((r) => r.kind === k);
    const spends = rows.filter((r) => r.kind === "spent");
    return {
      added: byKind("added"), returned: byKind("returned"),
      part: spends.find((r) => r.category === "part"), exp: spends.find((r) => r.category === "expense"),
      labour: spends.find((r) => r.category === "labour"),
      veh: d.query("SELECT * FROM vehicles WHERE reg_no=?").get("KDA 123A"),
    };
  });

  // 1. The spends are saved with VAT taken out of the 1,160.
  check("part spend keeps 1,160 with VAT 160 and waits for a job card",
    ids.part && ids.part.amount === 1160 && ids.part.vat === 160 && ids.part.vat_on === 1 && ids.part.jobcard_id === null && ids.part.vehicle_id === ids.veh?.id,
    JSON.stringify(ids.part));

  // 2. The page shows spent 2,460, expected 1,540, 40 short, and carried forward 1,500.
  const pageD = (await call(`/petty-cash?day=${D}`)).text;
  check("petty cash page: added 5,000", kpi(pageD, "Added") === "KES 5,000.00", kpi(pageD, "Added"));
  check("petty cash page: returned 1,000", kpi(pageD, "Returned") === "KES 1,000.00", kpi(pageD, "Returned"));
  check("petty cash page: spent 2,460", kpi(pageD, "Spent") === "KES 2,460.00", kpi(pageD, "Spent"));
  check("petty cash page: expected 1,540", kpi(pageD, "Expected in the box") === "KES 1,540.00", kpi(pageD, "Expected in the box"));
  check("petty cash page: 40 short", /KES -40\.00 \(short\)/.test(kpi(pageD, "Difference")), kpi(pageD, "Difference"));
  check("petty cash page: carried forward 1,500", kpi(pageD, "Carried forward") === "KES 1,500.00", kpi(pageD, "Carried forward"));

  // 3. Expenses shows the 500 with method Petty cash; the existing job card shows the 800 labour from petty cash.
  const expensesHtml = (await call(`/expenses?from=${D}&to=${D}`)).text;
  const expRow = rowCells(expensesHtml, "Transport");
  check("expenses list shows the 500 spend with method Petty cash", expRow && expRow.includes("Petty cash") && expRow.includes("500.00"), JSON.stringify(expRow));
  const expNote = `Change it in the petty cash book PC-${String(ids.exp.id).padStart(4, "0")}`;
  check("expenses list marks the spend read-only with the petty cash number", expensesHtml.includes(expNote));
  check("expenses list has no edit button on the petty cash spend", expRow && !expensesHtml.includes(`/expenses/${ids.exp.expense_id}/edit`), expRow && expRow.join(" | "));

  const jcShow = (await call(`/job-cards/${jcId}`)).text;
  check("existing job card shows the 800 labour from petty cash",
    jcShow.includes("Labour") && jcShow.includes("Labour – suspension") && jcShow.includes(`From petty cash PC-${String(ids.labour.id).padStart(4, "0")}; change it in the petty cash book.`) && jcShow.includes("800.00"),
    jcShow.slice(0, 200));
  const labourLine = dbq((d) => d.query("SELECT * FROM jobcard_costs WHERE petty_id=?").get(ids.labour.id));
  check("job card line is labour, paid from petty cash, 800 at once",
    labourLine && labourLine.kind === "labour" && labourLine.paid_from === "petty" && labourLine.unit_cost === 800 && labourLine.worker_id === B && labourLine.jobcard_id === jcId,
    JSON.stringify(labourLine));

  // 3. Tech pay shows B's 800 as paid at once.
  const tp = (await call(`/reports/tech-pay?from=${D}&to=${D}`)).text;
  const rowB = rowCells(tp, "Bob Mechanic");
  check("tech pay shows B's 800 as labour paid at once", rowB && rowB[1] === "800.00" && rowB[6] === "800.00", JSON.stringify(rowB));
  check("tech pay says B's labour was paid at once from petty cash", /Paid at once \(Petty cash\)/.test(strip(tp)), strip(tp).slice(0, 300));

  // 11.5 The income statement says how much petty cash is waiting for a job card.
  const incomeWaiting = (await call(`/reports/income?from=${D}&to=${D}`)).text;
  check("income statement shows petty cash waiting for a job card: 1,160", incomeWaiting.includes("Petty cash spent on cars, waiting for a job card: KES 1,160.00"), incomeWaiting.slice(0, 200));

  // 4. "Waiting for a job card" lists the 1,160 part.
  const waitingD = sectionAfter(pageD, "Waiting for a job card");
  check("waiting list shows the 1,160 part for KDA 123A",
    waitingD.includes("KDA 123A") && waitingD.includes("Brake hose") && waitingD.includes("1,160.00"), strip(waitingD).slice(0, 300));

  // A new job card for KDA 123A offers it, and saving adds a line of 1,000 plus VAT 160.
  const inv = await post("/invoices", [
    ["customer_id", String(custId)], ["reg_no", "KDA 123A"], ["make_model", "Toyota Hilux"], ["doc_date", D],
    ["due_on", "On collection"], ["vat_on", "1"],
    ["description", "Repairs"], ["kind", "labour"], ["qty", "1"], ["price", "2500"], ["vat", "1"],
  ], "invoice for KDA 123A");
  const invId = Number((inv.location.match(/\/invoices\/(\d+)/) || [])[1]);
  const offer = (await call(`/job-cards/new?invoice=${invId}`)).text;
  const pcNo = `PC-${String(ids.part.id).padStart(4, "0")}`;
  check("new job card for KDA 123A offers the waiting spend",
    offer.includes("Spends waiting for this car (petty cash)") && offer.includes(`${pcNo} · Brake hose · KES 1,160.00`) && offer.includes(`name="petty_wait" value="${ids.part.id}" checked`),
    strip(offer).slice(0, 300));
  const jn = await post("/job-cards", [
    ["doc_date", D], ["invoice_id", String(invId)], ["customer_id", String(custId)], ["reg_no", "KDA 123A"], ["make_model", "Toyota Hilux"], ["note", "Hose and repairs"],
    ["petty_wait_present", "1"], ["petty_wait", String(ids.part.id)],
    ["c_desc", "Repairs"], ["c_kind", "labour"], ["c_part", ""], ["c_worker", "outside"], ["c_worker_name", "Kamau"], ["c_qty", "1"], ["c_cost", "1500"], ["c_vat_on", "0"], ["c_paid_from", "mpesa"], ["c_ref", ""],
  ], "new job card for KDA 123A");
  const newJc = Number((jn.location.match(/\/job-cards\/(\d+)/) || [])[1]);
  const landed = dbq((d) => d.query("SELECT * FROM jobcard_costs WHERE petty_id=?").get(ids.part.id));
  check("saving the job card adds a line of 1,000 plus VAT 160",
    landed && landed.jobcard_id === newJc && landed.kind === "bought" && landed.qty === 1 && landed.unit_cost === 1000 && landed.vat === 160 && landed.vat_on === 1 && landed.paid_from === "petty",
    JSON.stringify(landed));
  check("the landed spend now names its job card", dbq((d) => d.query("SELECT jobcard_id FROM petty_cash WHERE id=?").get(ids.part.id).jobcard_id) === newJc);
  const waitingAfter = sectionAfter((await call(`/petty-cash?day=${D}`)).text, "Waiting for a job card");
  check("the 1,160 part leaves the waiting list", !waitingAfter.includes("Brake hose"), strip(waitingAfter).slice(0, 200));
  const newShow = (await call(`/job-cards/${newJc}`)).text;
  check("new job card shows the line from petty cash", newShow.includes(`From petty cash ${pcNo}; change it in the petty cash book.`) && newShow.includes("1,160.00") && newShow.includes(">160.00"));

  // 5. The next day brings forward 1,500.
  const pageD2 = (await call(`/petty-cash?day=${D2}`)).text;
  check("next day brings forward 1,500", kpi(pageD2, "Brought forward") === "KES 1,500.00", kpi(pageD2, "Brought forward"));
  check("next day starts with expected and carried forward 1,500",
    kpi(pageD2, "Expected in the box") === "KES 1,500.00" && kpi(pageD2, "Carried forward") === "KES 1,500.00",
    `${kpi(pageD2, "Expected in the box")} / ${kpi(pageD2, "Carried forward")}`);

  // 6. Job costs, expenses and input VAT each count every spend exactly once.
  // Job costs for the day: 2,000 + 1,500 from the job cards' own lines, plus 800 labour and 1,000 part from petty cash = 5,300.
  const income = (await call(`/reports/income?from=${D}&to=${D}`)).text;
  check("income statement job costs 5,300 (2,000 + 1,500 on the cards, plus 800 and 1,000 from petty cash once)", incomeCell(income, "Job costs") === "-5,300.00", incomeCell(income, "Job costs"));
  check("income statement running expenses 500", incomeCell(income, "Running expenses") === "-500.00", incomeCell(income, "Running expenses"));
  check("income statement no longer says petty cash is waiting", !/waiting for a job card/.test(income), income.slice(0, 200));
  const vat = (await call(`/reports/vat?from=${D}&to=${D}`)).text;
  check("VAT summary input VAT is 160 once", vatCell(vat, "Total input VAT") === "-160.00", vatCell(vat, "Total input VAT"));
  check("VAT summary VAT paid on job card receipts 160 and on expenses 0",
    vatCell(vat, "VAT paid on job card receipts") === "-160.00" && vatCell(vat, "VAT paid on expenses") === "-0.00",
    `${vatCell(vat, "VAT paid on job card receipts")} / ${vatCell(vat, "VAT paid on expenses")}`);
  const counts = dbq((d) => ({
    partLines: d.query("SELECT COUNT(*) c FROM jobcard_costs WHERE petty_id=?").get(ids.part.id).c,
    labourLines: d.query("SELECT COUNT(*) c FROM jobcard_costs WHERE petty_id=?").get(ids.labour.id).c,
    expRows: d.query("SELECT COUNT(*) c FROM expenses WHERE id=?").get(ids.exp.expense_id).c,
  }));
  check("every spend reaches its job card or expense exactly once", counts.partLines === 1 && counts.labourLines === 1 && counts.expRows === 1, JSON.stringify(counts));

  // Voiding the 500 spend removes it from Expenses.
  await post(`/petty-cash/spend/${ids.exp.id}/void`, [["day", D]], "void the 500 spend");
  const voided = dbq((d) => ({
    spend: d.query("SELECT voided FROM petty_cash WHERE id=?").get(ids.exp.id),
    exp: d.query("SELECT COUNT(*) c FROM expenses WHERE id=?").get(ids.exp.expense_id).c,
  }));
  check("voiding the spend marks it void and removes its expense", voided.spend.voided === 1 && voided.exp === 0, JSON.stringify(voided));
  const expensesAfter = (await call(`/expenses?from=${D}&to=${D}`)).text;
  check("Expenses no longer shows the voided 500", expensesAfter.includes("0 expense(s)") && !expensesAfter.includes("Change it in the petty cash book"), strip(expensesAfter).slice(0, 200));
  const incomeAfter = (await call(`/reports/income?from=${D}&to=${D}`)).text;
  check("voiding the spend leaves job costs 5,300 and running expenses 0",
    incomeCell(incomeAfter, "Job costs") === "-5,300.00" && incomeCell(incomeAfter, "Running expenses") === "-0.00",
    `${incomeCell(incomeAfter, "Job costs")} / ${incomeCell(incomeAfter, "Running expenses")}`);
  const vatAfter = (await call(`/reports/vat?from=${D}&to=${D}`)).text;
  check("voiding the spend leaves input VAT at 160", vatCell(vatAfter, "Total input VAT") === "-160.00", vatAfter.slice(0, 200));
  const pageVoided = (await call(`/petty-cash?day=${D}`)).text;
  check("the day's totals after the void: spent 1,960, expected 2,040, carried forward 1,500",
    kpi(pageVoided, "Spent") === "KES 1,960.00" && kpi(pageVoided, "Expected in the box") === "KES 2,040.00" && kpi(pageVoided, "Carried forward") === "KES 1,500.00",
    `${kpi(pageVoided, "Spent")} / ${kpi(pageVoided, "Expected in the box")} / ${kpi(pageVoided, "Carried forward")}`);
} catch (e) {
  console.error(String(e.message || e));
  console.log("exit fail=1");
  server.kill();
  process.exit(1);
}

server.kill();
console.log(`exit fail=${failed}`);
process.exit(failed);
