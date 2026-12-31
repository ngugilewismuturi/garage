// Checks the simple job card: new lines need only five boxes, and saving an old card again keeps
// its stock link, the technician's pay and its petty cash line, each counted once.
// Usage: bun scripts/seed-test-data.js, then bun scripts/test-jobcard.js. Test copy only.
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { openDatabase } from "../src/testpg.js";
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PORT = 8788, BASE = `http://127.0.0.1:${PORT}`;
const server = Bun.spawn([process.execPath, "run", "server.js"], { cwd: ROOT, stdout: "ignore", stderr: "inherit",
  env: { ...process.env, GARAGE_DATA: ".testdata", PORT: String(PORT), HOST: "127.0.0.1", GARAGE_NO_OPEN: "1" } });
let fail = 0, cookie = "";
const check = (name, ok, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}: ${name}${ok ? "" : ` ${detail}`}`); if (!ok) fail = 1; };
const call = async (path, form) => {
  const res = await fetch(BASE + path, { method: form ? "POST" : "GET", headers: { cookie }, body: form && new URLSearchParams(form), redirect: "manual" });
  cookie = res.headers.get("set-cookie")?.split(";")[0] || cookie;
  return { text: await res.text(), location: res.headers.get("location") || "" };
};
const db = (fn) => { const d = openDatabase(join(ROOT, ".testdata", "garage.db")); try { return fn(d); } finally { d.close(); } };
// Reads the lines of the edit form the way a browser would send them.
const formLines = (page) => [...page.split('id="costTable"')[1].split("</table>")[0].matchAll(/<input\b[^>]*name="(c_[a-z_]+)"[^>]*>/g)]
  .map((m) => [m[1], m[0].match(/value="([^"]*)"/)?.[1] ?? ""]);
try {
  for (let i = 0; i < 100; i++) { try { await fetch(`${BASE}/login`); break; } catch { await Bun.sleep(100); } }
  await call("/login", [["username", "director"], ["password", "seed-director-pass"]]);
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Nairobi" }).format(new Date());
  const head = [["doc_date", day], ["reg_no", "KDA 777J"], ["note", "Job card check"]];
  const blank = await call("/job-cards/new");
  check("the form shows only description, quantity, amount, VAT and total",
    ["Description", "Quantity", "Amount each", "VAT", "Total"].every((h) => blank.text.includes(`>${h}</th>`)) && !/>(Who|Category|From the store|Paid from|Receipt)<\/th>/.test(blank.text));

  const { part, worker } = db((d) => ({ part: d.query("SELECT * FROM parts WHERE stock>=5 ORDER BY id LIMIT 1").get(), worker: d.query("SELECT * FROM users WHERE username='seed_mech1'").get() }));
  // A card with a store part and a technician's labour, as the older form saved it.
  const line = (o) => Object.entries({ c_desc: "", c_kind: "bought", c_part: "", c_worker: "", c_worker_name: "", c_qty: "1", c_cost: "0", c_vat_on: "0", c_paid_from: "cash", c_ref: "", ...o });
  const made = await call("/job-cards", [...head, ...line({ c_desc: "Store part", c_kind: "stock", c_part: String(part.id), c_qty: "2", c_cost: "800", c_ref: "R9" }),
    ...line({ c_desc: "Fitting", c_kind: "labour", c_worker: String(worker.id), c_cost: "2500", c_paid_from: "payroll" }),
    ...line({ c_desc: "Old VAT part", c_cost: "3480", c_vat_on: "1" })]);
  const id = Number(made.location.match(/job-cards\/(\d+)/)?.[1]);
  db((d) => d.query("INSERT INTO jobcard_costs (jobcard_id, description, kind, qty, unit_cost, vat, vat_on, paid_from, petty_id) VALUES (?,?,?,?,?,?,?,?,?)").run(id, "Petty hose", "bought", 1, 1000, 160, 1, "petty", 999999));
  const rows = () => db((d) => d.query("SELECT description, kind, qty, unit_cost, part_id, supplier_ref, vat, worker_id, worker_name, paid_from, petty_id FROM jobcard_costs WHERE jobcard_id=? ORDER BY description").all(id));
  const stock = () => db((d) => d.query("SELECT stock FROM parts WHERE id=?").get(part.id).stock);
  const before = JSON.stringify(rows()), s0 = stock();
  const edit = await call(`/job-cards/${id}/edit`);
  const sent = formLines(edit.text);
  await call(`/job-cards/${id}/edit`, [...head, ...sent]);
  check("saving an old card unchanged keeps every line as it was, petty cash once", JSON.stringify(rows()) === before, `\n${before}\n${JSON.stringify(rows())}`);
  check("and leaves the stock as it was", stock() === s0, `${s0} -> ${stock()}`);

  // A new card with only what the simple form asks for: 2 x 1,160 paid, once with VAT ticked and once not.
  const vatClaim = async () => Number(((await call(`/reports/vat?from=${day}&to=${day}`)).text.match(/VAT paid on job card receipts<\/td><td class="num">[^\d]*([\d,.]+)/)?.[1] || "0").replace(/,/g, ""));
  const v0 = await vatClaim();
  const simple = await call("/job-cards", [...head, ["c_desc", "Brake pads"], ["c_qty", "2"], ["c_cost", "1160"], ["c_vat_on", "1"]]);
  const show = await call(simple.location);
  check("2 x 1,160 with VAT ticked is 2,000 cost, 320 VAT, 2,320 paid", ["1,160.00", "2,000.00", "320.00", "2,320.00"].every((x) => show.text.includes(x)));
  check("the VAT summary claims that 320", Math.abs((await vatClaim()) - v0 - 320) < 0.01, `${v0}`);
  const plain = await call("/job-cards", [...head, ["c_desc", "Brake pads"], ["c_qty", "2"], ["c_cost", "1160"], ["c_vat_on", "0"]]);
  check("without the tick the whole 2,320 is job cost", !(await call(plain.location)).text.includes("VAT to claim") && Math.abs((await vatClaim()) - v0 - 320) < 0.01);
  check("a simple line leaves the stock alone", stock() === s0);
  const print = await call(`/doc/jobcard/${simple.location.match(/job-cards\/(\d+)/)[1]}`);
  check("the print has the same columns", ["Description", "Quantity", "Amount each"].every((h) => print.text.includes(h)) && !print.text.includes(">Who<") && !print.text.includes(">Category<") && print.text.includes("VAT to claim") && print.text.includes("2,320.00"));
  // Labour typed on a payslip is paid once and is not a second cost in the income statement.
  const ym = "2025-03", slip = [["month", ym], ["user_id", String(worker.id)], ["from", "2025-03-03"], ["to", "2025-03-04"], ["salary", "1000"], ["days", "0"], ["daily_rate", "0"], ["commission", "0"], ["note", ""]];
  const wage = () => db((d) => d.query("SELECT * FROM wages WHERE user_id=? AND period_start='2025-03-03'").get(worker.id));
  const income = async () => (await call("/reports/income?from=2025-03-01&to=2025-03-31")).text.replace(/<[^>]+>/g, " ");
  await call("/payroll/run", slip);
  const costBefore = await income();
  await call("/payroll/run", [...slip, ["labour_typed", "3500"]]);
  check("typed labour is added to the payslip total", wage().labour_typed === 3500 && wage().total === 4500, JSON.stringify(wage()));
  check("and changes nothing in the income statement", (await income()) === costBefore);
  await call("/payroll/run", slip);
  check("saving the payslip again with the box blank keeps it", wage().total === 4500);
  const ps = await call(`/payroll/payslip/${wage().id}`);
  check("the printed payslip shows the labour", ps.text.includes("3,500.00") && ps.text.includes("4,500.00"));
  await call(`/payroll/payslip/${wage().id}/edit`, [["from", "2025-03-03"], ["to", "2025-03-04"], ["salary", "1000"], ["days", "0"], ["daily_rate", "0"], ["commission", "0"], ["labour_typed", "2000"], ["paid_on", ""], ["note", ""]]);
  check("the labour can be changed on the payslip", wage().labour_typed === 2000 && wage().total === 3000, JSON.stringify(wage()));
  await call(`/payroll/payslip/${wage().id}/delete`, []);
  db((d) => d.query("DELETE FROM jobcard_costs WHERE petty_id=999999").run());
  if (process.env.SHOT) { console.log(`shots ${id} ${simple.location}`); await Bun.write(process.env.SHOT, cookie); await Bun.sleep(45000); }
} finally { server.kill(); }
process.exit(fail);
