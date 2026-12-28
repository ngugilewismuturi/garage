// Phase 10 checks: technician pay, on an empty test copy (.testdata2) on port 8799.
// Usage: bun scripts/test-tech-pay.js  (or bash scripts/check-tech-pay.sh)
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
  else { console.log(`FAIL: ${name}${detail ? ` (${String(detail).slice(0, 200)})` : ""}`); failed = 1; }
}
const strip = (s) => String(s).replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim();
// The table row for one label in the income statement: returns its amount cell text.
function incomeCell(html, label) {
  const re = new RegExp(`<td[^>]*>\\s*${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*</td><td class="num">([^<]*)</td>`);
  const m = html.match(re);
  return m ? strip(m[1]) : "missing";
}
// One table row that contains the given text, as a list of cell texts.
function rowCells(html, needle) {
  const rows = html.match(/<tr>[\s\S]*?<\/tr>/g) || [];
  for (const tr of rows) {
    if (!strip(tr).includes(needle)) continue;
    return [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => strip(m[1]));
  }
  return null;
}

try {
  // First sign-in with the starting password.
  const login = await call("/login", { method: "POST", form: [["username", "director"], ["password", "Garage2026"]] });
  if (login.location !== "/password") throw new Error(`starting password did not lead to /password: ${login.location}`);
  await post("/password", [["current", "Garage2026"], ["new_password", "seed-director-pass"], ["again", "seed-director-pass"]], "change password");

  /* ---------- people: A salary + 5% commission, B standby pay, C neither ---------- */
  async function addEmp(name, username, extra) {
    const vals = new Map([
      ["name", name], ["username", username], ["password", "pass-1234"], ["access", "mechanic"], ["needs_login", "1"],
      ["paid", "1"], ["monthly_salary", "0"], ["daily_rate", "0"], ["commission_pct", "0"], ...extra,
    ]);
    await post("/employees/new", [...vals.entries()], `employee ${name}`);
    return dbq((d) => d.query("SELECT id FROM users WHERE username=?").get(username).id);
  }
  const A = await addEmp("Alice Salary", "alice", [["access", "manager"], ["monthly_salary", "30000"], ["commission_pct", "5"]]);
  const B = await addEmp("Bob Standby", "bob", [["daily_rate", "500"]]);
  const C = await addEmp("Cathy Once", "cathy", []);

  // Employees page shows the pay section and links each person to Tech pay.
  const empHtml = (await call("/employees")).text;
  check("employees page shows monthly salary", /Monthly salary/.test(empHtml));
  check("employees page shows standby pay per day", /Standby pay per day.*days with no work/.test(empHtml));
  check("employees page shows commission of monthly profit", /Commission \(% of the garage&#39;s monthly profit\)/.test(empHtml));
  check("employees page says labour comes from job cards", /Labour comes from job cards\./.test(empHtml));
  check("employees page links a person to Tech pay", empHtml.includes(`/reports/tech-pay?person=${A}`));

  const cust = await post("/customers/new", [["name", "Test Customer"], ["phone", "0700000000"], ["is_business", "0"]], "customer");
  const custId = Number((cust.location.match(/\/customers\/(\d+)/) || [])[1]);

  /* ---------- the month: sales 200,000; job costs 80,000 (labour 15,000); expenses 30,000 ---------- */
  await post("/invoices", [
    ["customer_id", String(custId)], ["reg_no", "KDA 001A"], ["make_model", "Toyota"], ["doc_date", "2026-11-10"],
    ["due_on", "On collection"], ["vat_on", "1"],
    ["description", "Repairs"], ["kind", "labour"], ["qty", "1"], ["price", "200000"], ["vat", "1"],
  ], "invoice");
  const jr1 = await post("/job-cards", [
    ["doc_date", "2026-11-12"], ["customer_id", String(custId)], ["reg_no", "KDA 002B"], ["note", "Job one"],
    ["c_desc", "Parts bought"], ["c_kind", "bought"], ["c_part", ""], ["c_worker", ""], ["c_worker_name", ""], ["c_qty", "1"], ["c_cost", "65000"], ["c_vat_on", "0"], ["c_paid_from", "cash"], ["c_ref", ""],
    ["c_desc", "Labour by Bob"], ["c_kind", "labour"], ["c_part", ""], ["c_worker", String(B)], ["c_worker_name", ""], ["c_qty", "1"], ["c_cost", "9000"], ["c_vat_on", "0"], ["c_paid_from", "payroll"], ["c_ref", ""],
  ], "job card one");
  const jc1 = Number((jr1.location.match(/\/job-cards\/(\d+)/) || [])[1]);
  await post("/job-cards", [
    ["doc_date", "2026-11-14"], ["customer_id", String(custId)], ["reg_no", "KDA 003C"], ["note", "Job two"],
    ["c_desc", "Labour by Cathy"], ["c_kind", "labour"], ["c_part", ""], ["c_worker", String(C)], ["c_worker_name", ""], ["c_qty", "1"], ["c_cost", "6000"], ["c_vat_on", "0"], ["c_paid_from", "mpesa"], ["c_ref", ""],
  ], "job card two");
  await post("/expenses/new", [
    ["exp_date", "2026-11-05"], ["category", "Rent"], ["description", "November rent"], ["net", "30000"],
    ["vat", "0"], ["total_incl", ""], ["method", "cash"], ["ref", ""],
  ], "expense");

  /* ---------- B: 4 standby days at 500 ---------- */
  for (const day of ["2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"])
    await post("/attendance", [["user_id", String(B)], ["day", day], ["present", "standby"], ["note", ""]], "standby day");
  const dp = dbq((d) => ({
    n: d.query("SELECT COUNT(*) c FROM day_pay WHERE user_id=? AND substr(day,1,7)='2026-11'").get(B).c,
    amt: d.query("SELECT COALESCE(SUM(amount),0) v FROM day_pay WHERE user_id=? AND substr(day,1,7)='2026-11'").get(B).v,
    st: d.query("SELECT present, standby FROM attendance WHERE user_id=? AND day='2026-11-03'").get(B),
  }));
  check("standby day makes a day_pay row at the standby rate", dp.n === 4 && dp.amt === 2000, JSON.stringify(dp));
  check("attendance keeps present = 1 and standby = 1", dp.st?.present === 1 && dp.st?.standby === 1, JSON.stringify(dp.st));

  // Present does not create a day_pay row; moving a day away from standby removes its row.
  await post("/attendance", [["user_id", String(B)], ["day", "2026-11-09"], ["present", "1"], ["note", ""]], "present day");
  check("present day makes no day_pay row", dbq((d) => d.query("SELECT COUNT(*) c FROM day_pay WHERE user_id=? AND day='2026-11-09'").get(B).c) === 0);
  await post("/attendance", [["user_id", String(B)], ["day", "2026-11-09"], ["present", "standby"], ["note", ""]], "standby day");
  check("standby on another day adds a row", dbq((d) => d.query("SELECT COUNT(*) c FROM day_pay WHERE user_id=? AND day='2026-11-09'").get(B).c) === 1);
  await post("/attendance", [["user_id", String(B)], ["day", "2026-11-09"], ["present", "1"], ["note", ""]], "present day");
  check("moving a day away from standby removes its row", dbq((d) => d.query("SELECT COUNT(*) c FROM day_pay WHERE user_id=? AND day='2026-11-09'").get(B).c) === 0);
  await post("/attendance", [["user_id", String(B)], ["day", "2026-11-09"], ["present", "0"], ["note", ""]], "absent day");

  // Payroll page has the Standby days panel.
  const payHtml = (await call("/payroll?month=2026-11")).text;
  check("payroll page shows the Standby days panel", /Standby days, 2026-11/.test(payHtml));

  // Before payslips: labour owed to staff is shown on the income statement.
  const incomeBefore = (await call("/reports/income?from=2026-11-01&to=2026-11-30")).text;
  check("income statement shows labour owed before payslips", incomeBefore.includes("Labour owed to staff, not on a payslip yet: KES 9,000.00"), incomeBefore.slice(0, 200));

  /* ---------- payslips ---------- */
  async function runPay(uid, from = "2026-11-01", to = "2026-11-30", extra = []) {
    return post("/payroll/run", [
      ["month", "2026-11"], ["user_id", String(uid)], ["from", from], ["to", to],
      ["salary", ""], ["days", ""], ["daily_rate", ""], ["commission", ""], ["note", ""], ...extra,
    ], "payslip");
  }
  await runPay(A);
  await runPay(B);
  await runPay(C);
  const slips = dbq((d) => ({
    a: d.query("SELECT * FROM wages WHERE user_id=? ORDER BY id DESC LIMIT 1").get(A),
    b: d.query("SELECT * FROM wages WHERE user_id=? ORDER BY id DESC LIMIT 1").get(B),
    c: d.query("SELECT * FROM wages WHERE user_id=? ORDER BY id DESC LIMIT 1").get(C),
    lineB: d.query("SELECT * FROM jobcard_costs WHERE jobcard_id=? AND kind='labour'").get(jc1),
    lineC: d.query("SELECT * FROM jobcard_costs WHERE kind='labour' AND worker_id=?").get(C),
  }));
  check("garage profit before commission is 58,000", slips.a.profit_base === 58000, slips.a.profit_base);
  check("A's commission is 2,900", slips.a.commission === 2900, slips.a.commission);
  check("A's payslip total is 32,900 (salary 30,000 + commission 2,900)", slips.a.total === 32900 && slips.a.salary === 30000, `${slips.a.total} ${slips.a.salary}`);
  check("B's payslip: 4 standby days at 500 = 2,000 plus labour 9,000 = 11,000", slips.b.days === 4 && slips.b.daily_rate === 500 && slips.b.wages === 2000 && slips.b.labour === 9000 && slips.b.total === 11000, JSON.stringify({ days: slips.b.days, rate: slips.b.daily_rate, wages: slips.b.wages, labour: slips.b.labour, total: slips.b.total }));
  check("C's payslip lists 6,000 already paid and nothing to pay", slips.c.labour === 0 && slips.c.labour_paid === 6000 && slips.c.total === 0, JSON.stringify({ labour: slips.c.labour, paid: slips.c.labour_paid, total: slips.c.total }));
  check("B's 9,000 labour line is on B's payslip", slips.lineB.wage_id === slips.b.id, slips.lineB.wage_id);
  check("C's 6,000 labour line is not on a payslip", slips.lineC.wage_id === null, slips.lineC.wage_id);

  // The payslip edit page shows the commission and its base.
  const editA = (await call(`/payroll/payslip/${slips.a.id}/edit`)).text;
  check("payslip shows commission base 5% of KES 58,000 for November", editA.includes("5% of KES 58,000") && /profit for November before commission/.test(strip(editA)), strip(editA).slice(0, 300));
  const printA = (await call(`/payroll/payslip/${slips.a.id}`)).text;
  check("A's payslip prints salary, commission, base and total", /30,000\.00/.test(printA) && /2,900\.00/.test(printA) && /32,900\.00/.test(printA) && /Profit before commission: KES 58,000\.00/.test(printA));
  const editC = (await call(`/payroll/payslip/${slips.c.id}/edit`)).text;
  check("C's payslip edit page lists labour already paid 6,000", editC.includes("Labour already paid: <b>KES 6,000.00</b>") && /JC-/.test(strip(editC)));

  /* ---------- income statement ---------- */
  const income = (await call("/reports/income?from=2026-11-01&to=2026-11-30")).text;
  check("income statement job costs 80,000", incomeCell(income, "Job costs") === "−80,000.00", incomeCell(income, "Job costs"));
  check("income statement job cost parts 65,000 and labour 15,000", incomeCell(income, "Parts") === "−65,000.00" && incomeCell(income, "Labour") === "−15,000.00", `${incomeCell(income, "Parts")} / ${incomeCell(income, "Labour")}`);
  check("income statement staff pay 34,900", incomeCell(income, "Staff pay") === "−34,900.00", incomeCell(income, "Staff pay"));
  check("income statement staff pay shows salaries 30,000, standby 2,000, commission 2,900",
    incomeCell(income, "Salaries") === "−30,000.00" && incomeCell(income, "Standby") === "−2,000.00" && incomeCell(income, "Commission") === "−2,900.00",
    `${incomeCell(income, "Salaries")} / ${incomeCell(income, "Standby")} / ${incomeCell(income, "Commission")}`);
  check("income statement net profit 55,100", incomeCell(income, "Net profit before tax") === "55,100.00", incomeCell(income, "Net profit before tax"));
  check("income statement no longer says wages and commission", !/Wages and commission/.test(income));
  const incomeCsv = await call("/reports/income.csv?from=2026-11-01&to=2026-11-30");
  check("income statement CSV shows job costs 80000, staff pay 34900, net 55100",
    /Job costs,-80000/.test(incomeCsv.text) && /Staff pay,-34900/.test(incomeCsv.text) && /Net profit before tax,55100/.test(incomeCsv.text), incomeCsv.text.slice(0, 400));

  /* ---------- tech pay ---------- */
  const tp = (await call("/reports/tech-pay?from=2026-11-01&to=2026-11-30")).text;
  const rowA = rowCells(tp, "Alice Salary"), rowB = rowCells(tp, "Bob Standby"), rowC = rowCells(tp, "Cathy Once");
  check("tech pay shows A 32,900", rowA && rowA[6] === "32,900.00", JSON.stringify(rowA));
  check("tech pay shows B 11,000 (labour 9,000 with pay + standby 2,000)", rowB && rowB[2] === "9,000.00" && rowB[4] === "2,000.00" && rowB[6] === "11,000.00", JSON.stringify(rowB));
  check("tech pay shows C 6,000 (labour paid at once)", rowC && rowC[1] === "6,000.00" && rowC[6] === "6,000.00", JSON.stringify(rowC));
  const tpText = strip(tp);
  check("tech pay lists each amount with how it was paid",
    tpText.includes("Paid at once (M-Pesa)") && tpText.includes("With the month's pay (PS-") && tpText.includes("Commission on profit of KES 58,000"), tpText.slice(0, 200));
  const tpcsv = await call("/reports/tech-pay.csv?from=2026-11-01&to=2026-11-30");
  const csvLines = tpcsv.text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const head = csvLines.findIndex((l) => l.startsWith("Person,Date,What,Job card or payslip,How it was paid,Amount (KES)"));
  const detail = csvLines.slice(head + 1, csvLines.indexOf("", head));
  const sumBy = (name) => Math.round(detail.filter((l) => l.startsWith(`${name},`)).reduce((a, l) => a + Number(l.split(",").pop()), 0) * 100) / 100;
  check("tech pay CSV has the same rows and totals as the page", head >= 0 && sumBy("Alice Salary") === 32900 && sumBy("Bob Standby") === 11000 && sumBy("Cathy Once") === 6000, `${sumBy("Alice Salary")} ${sumBy("Bob Standby")} ${sumBy("Cathy Once")}`);
  check("tech pay CSV carries the date and the job card or payslip number", detail.some((l) => l.startsWith("Bob Standby,2026-11-12,Labour") && l.includes("JC-")) && detail.some((l) => l.includes("Paid at once (M-Pesa),6000")));
  const tpA = (await call(`/reports/tech-pay?from=2026-11-01&to=2026-11-30&person=${A}`)).text;
  check("tech pay person filter shows only that person's rows", rowCells(tpA, "Alice Salary")?.[6] === "32,900.00" && !rowCells(tpA, "Bob Standby") && !rowCells(tpA, "Cathy Once"));

  /* ---------- a second payslip for B leaves the 9,000 labour out; the line is locked ---------- */
  await runPay(B, "2026-11-01", "2026-11-29", [["days", "0"], ["daily_rate", "0"]]);
  const second = dbq((d) => d.query("SELECT * FROM wages WHERE user_id=? ORDER BY id DESC LIMIT 1").get(B));
  check("a second payslip for B leaves the 9,000 labour out", second.id !== slips.b.id && second.labour === 0, `labour ${second.labour}`);
  check("B's labour line stays on exactly one payslip", dbq((d) => d.query("SELECT COUNT(*) c FROM jobcard_costs WHERE jobcard_id=? AND kind='labour' AND wage_id IS NOT NULL").get(jc1).c) === 1);
  const psNo = `PS-${String(slips.b.id).padStart(4, "0")}`;
  const lockText = `On payslip ${psNo}; change the payslip first.`;
  const jcShow = (await call(`/job-cards/${jc1}`)).text;
  const jcEdit = (await call(`/job-cards/${jc1}/edit`)).text;
  check("job card page locks the labour line with the payslip number", jcShow.includes(lockText), psNo);
  check("job card edit form shows the locked line", jcEdit.includes(lockText));
  // Saving the job card again keeps the locked labour line.
  await post(`/job-cards/${jc1}/edit`, [
    ["doc_date", "2026-11-12"], ["customer_id", String(custId)], ["reg_no", "KDA 002B"], ["note", "Job one edited"],
    ["c_desc", "Parts bought"], ["c_kind", "bought"], ["c_part", ""], ["c_worker", ""], ["c_worker_name", ""], ["c_qty", "1"], ["c_cost", "65000"], ["c_vat_on", "0"], ["c_paid_from", "cash"], ["c_ref", ""],
  ], "edit job card");
  const keptLine = dbq((d) => d.query("SELECT * FROM jobcard_costs WHERE jobcard_id=? AND kind='labour'").get(jc1));
  check("saving the job card keeps the locked labour line", keptLine && keptLine.wage_id === slips.b.id && keptLine.unit_cost === 9000, JSON.stringify(keptLine));

  // Attendance: a day on a payslip keeps its day_pay row when moved away from standby.
  await post("/attendance", [["user_id", String(B)], ["day", "2026-11-03"], ["present", "1"], ["note", ""]], "present on a payslip day");
  check("a standby day on a payslip keeps its row", dbq((d) => d.query("SELECT COUNT(*) c FROM day_pay WHERE user_id=? AND day='2026-11-03'").get(B).c) === 1);
  await post("/attendance", [["user_id", String(B)], ["day", "2026-11-03"], ["present", "standby"], ["note", ""]], "standby again");

  /* ---------- old payslips print and total exactly as before ---------- */
  const oldId = dbq((d) => Number(d.query("INSERT INTO wages (user_id, period_start, period_end, days, daily_rate, wages, commission, total, paid_on, note) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(C, "2026-10-01", "2026-10-31", 3, 1000, 3000, 500, 3500, "2026-10-31", "Old style").lastInsertRowid));
  const oldRow = dbq((d) => d.query("SELECT * FROM wages WHERE id=?").get(oldId));
  const oldPrint = (await call(`/payroll/payslip/${oldId}`)).text;
  check("old payslip keeps its saved total", oldRow.total === 3500 && oldRow.labour === 0 && oldRow.v2 === 0, JSON.stringify({ total: oldRow.total, labour: oldRow.labour, v2: oldRow.v2 }));
  check("old payslip prints as before", /Wages/.test(oldPrint) && /Commission on jobs/.test(oldPrint) && /3,000\.00/.test(oldPrint) && /500\.00/.test(oldPrint) && /3,500\.00/.test(oldPrint) && /Days present/.test(oldPrint));
  const incomeOct = (await call("/reports/income?from=2026-10-01&to=2026-10-31")).text;
  check("old payslip counts as staff pay 3,500 (its total)", incomeCell(incomeOct, "Staff pay") === "−3,500.00", incomeCell(incomeOct, "Staff pay"));
} catch (e) {
  console.error(String(e.message || e));
  console.log(`exit fail=1`);
  server.kill();
  process.exit(1);
}

server.kill();
console.log(`exit fail=${failed}`);
process.exit(failed);
