// Fill a throwaway test copy (.testdata) with about 3 months of made-up records,
// using only the web forms. A fixed random seed makes every run the same.
// Usage: bun scripts/seed-test-data.js
// Test logins (test copy only): director / seed-director-pass (the first-run login; its starting
// password is changed on the first run), manager / seed-manager-pass (Manager), seed_mgr / seed-pass-1
// (Director), seed_sales / seed-pass-2 (Sales person), seed_mech1 / seed-pass-3 (Engineer),
// seed_mech2 / seed-pass-4 (Engineer), seed_store / seed-pass-5 (Store keeper).
import { rmSync, mkdirSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openDatabase } from "../src/testpg.js";
import { BRANDS } from "../src/brands.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TEST_DATA = join(ROOT, ".testdata");
const PORT = 8788;
const BASE = `http://127.0.0.1:${PORT}`;
// The first-run director's own password. The first sign-in uses the starting password and must change it.
const TEST_DIRECTOR_PASSWORD = "seed-director-pass";
// The seeded manager login's password.
const TEST_MANAGER_PASSWORD = "seed-manager-pass";

/* ---------- small helpers ---------- */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(20261218);
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const pick = (a) => a[Math.floor(rand() * a.length)];
const int = (a, b) => a + Math.floor(rand() * (b - a + 1));
const chance = (p) => rand() < p;
const today = () => new Date().toLocaleDateString("en-CA");
function addDays(d, n) {
  const dt = new Date(`${d}T00:00:00`);
  dt.setDate(dt.getDate() + n);
  return dt.toLocaleDateString("en-CA");
}
function monthEnd(ym) {
  const [y, m] = ym.split("-").map(Number);
  return `${ym}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`;
}
const monthList = (from, to) => {
  const out = [];
  let [y, m] = from.slice(0, 7).split("-").map(Number);
  const [ty, tm] = to.slice(0, 7).split("-").map(Number);
  while (y < ty || (y === ty && m <= tm)) { out.push(`${y}-${String(m).padStart(2, "0")}`); m++; if (m > 12) { m = 1; y++; } }
  return out;
};

/* ---------- web form client ---------- */
let cookie = "";
async function call(path, { method = "GET", form = null, json = null } = {}) {
  const headers = { cookie };
  let body;
  if (form) {
    const p = new URLSearchParams();
    for (const [k, v] of form) p.append(k, v);
    body = p;
    headers["content-type"] = "application/x-www-form-urlencoded";
  }
  if (json) { body = JSON.stringify(json); headers["content-type"] = "application/json"; }
  const res = await fetch(BASE + path, { method, headers, body, redirect: "manual" });
  const set = res.headers.get("set-cookie");
  if (set) cookie = set.split(";")[0];
  const text = res.status >= 300 && res.status < 400 ? "" : await res.text();
  return { status: res.status, text, location: res.headers.get("location") || "" };
}
const idFrom = (loc) => Number((String(loc).match(/\/(\d+)(?:$|[?/])/) || [])[1] || 0);
async function post(path, form, what) {
  const r = await call(path, { method: "POST", form });
  if (r.status !== 303) throw new Error(`${what} failed: ${r.status} ${r.text.replace(/\s+/g, " ").slice(0, 200)}`);
  return r;
}

/* ---------- start a fresh test server ---------- */
mkdirSync(TEST_DATA, { recursive: true });
// Start clean, but keep old-test-backups (old test copies moved out of backups/nightly).
for (const name of readdirSync(TEST_DATA)) {
  if (name === "old-test-backups") continue;
  rmSync(join(TEST_DATA, name), { recursive: true, force: true });
}
mkdirSync(join(TEST_DATA, "old-test-backups"), { recursive: true });
const server = Bun.spawn([process.execPath, "run", "server.js"], {
  cwd: ROOT,
  env: { ...process.env, GARAGE_DATA: ".testdata", PORT: String(PORT), HOST: "127.0.0.1", GARAGE_NO_OPEN: "1" },
  stdout: "ignore",
  stderr: "pipe",
});
let up = false;
for (let i = 0; i < 60 && !up; i++) {
  try { const r = await fetch(`${BASE}/login`); up = r.status === 200; } catch { /* waiting */ }
  if (!up) await Bun.sleep(200);
}
if (!up) { console.error("Test server did not start."); server.kill(); process.exit(1); }

const counts = { users: 0, parts: 0, customers: 0, cars: 0, quotations: 0, approved: 0, invoices: 0, jobcards: 0, workreports: 0, payments: 0, credits: 0, releases: 0, expenses: 0, attendance: 0, payslips: 0, petty: 0 };
const consumedInvoices = { n: 0 };

try {
  const login = await post("/login", [["username", "director"], ["password", "Garage2026"]], "login");
  if (login.location !== "/password") throw new Error("the starting password did not lead to the change-password page");
  const changed = await post("/password", [["current", "Garage2026"], ["new_password", TEST_DIRECTOR_PASSWORD], ["again", TEST_DIRECTOR_PASSWORD]], "change the starting password");
  if (!changed.location.startsWith("/?")) throw new Error(`changing the starting password failed: ${changed.location}`);

  /* ---------- staff in every role ---------- */
  const staffInput = [
    { name: "Samuel Kariuki", job_title: "Director", role: "director", username: "seed_mgr", password: "seed-pass-1", monthly_salary: 45000, daily_rate: 0, commission_pct: 0, paid: 1, needs_login: 1, phone: "0711000001" },
    { name: "James Mwangi", job_title: "Manager", role: "manager", username: "manager", password: TEST_MANAGER_PASSWORD, monthly_salary: 35000, daily_rate: 0, commission_pct: 0, paid: 1, needs_login: 1, phone: "0711000007" },
    { name: "Grace Wambui", job_title: "Sales person", role: "cashier", username: "seed_sales", password: "seed-pass-2", monthly_salary: 18000, daily_rate: 0, commission_pct: 1, paid: 1, needs_login: 1, phone: "0711000002" },
    { name: "Peter Njoroge", job_title: "Mechanic", role: "mechanic", username: "seed_mech1", password: "seed-pass-3", monthly_salary: 0, daily_rate: 1500, commission_pct: 5, paid: 1, needs_login: 1, phone: "0711000003" },
    { name: "John Mwangi", job_title: "Panel beater", role: "mechanic", username: "seed_mech2", password: "seed-pass-4", monthly_salary: 20000, daily_rate: 0, commission_pct: 0, paid: 1, needs_login: 1, phone: "0711000004" },
    { name: "Mary Atieno", job_title: "Store keeper", role: "storekeeper", username: "seed_store", password: "seed-pass-5", monthly_salary: 16000, daily_rate: 800, commission_pct: 0, paid: 1, needs_login: 1, phone: "0711000005" },
    { name: "Brian Ochieng", job_title: "Car wash", role: "mechanic", username: "", password: "", monthly_salary: 0, daily_rate: 0, commission_pct: 0, paid: 0, needs_login: 0, phone: "0711000006" },
  ];
  for (const u of staffInput) {
    await post("/employees/new", [
      ["name", u.name], ["phone", u.phone], ["job_title", u.job_title], ["role", u.role],
      ["needs_login", String(u.needs_login)], ["username", u.username], ["password", u.password],
      ["paid", String(u.paid)], ["monthly_salary", String(u.monthly_salary)], ["daily_rate", String(u.daily_rate)], ["commission_pct", String(u.commission_pct)],
    ], `employee ${u.name}`);
    counts.users++;
  }
  // Test logins keep their seed passwords, so the checks can sign in as each role without the first-sign-in change.
  { const tdb = openDatabase(join(TEST_DATA, "garage.db")); tdb.exec("PRAGMA busy_timeout = 5000;"); tdb.query("UPDATE users SET must_change=0 WHERE username LIKE 'seed\\_%' ESCAPE '\\' OR username='manager'").run(); tdb.close(); }
  // Read the ids from the payroll picker.
  const payPage = await call("/payroll");
  const staff = staffInput.map((u) => {
    const m = payPage.text.match(new RegExp(`<option value="(\\d+)">${u.name} ·`));
    return { ...u, id: m ? Number(m[1]) : 0 };
  });
  const mechanics = staff.filter((u) => u.role === "mechanic" && u.needs_login === 1);
  const paidStaff = staff.filter((u) => u.paid);
  const presentStaff = staff.filter((u) => u.needs_login === 1);

  /* ---------- 10 parts with stock ---------- */
  const partInput = [
    ["Engine oil 5W-30 (4L)", "OIL-530", 2200, 3200, 120, 6, "Universal", "All models"],
    ["Oil filter", "OF-101", 450, 800, 400, 10, "Universal", "All models"],
    ["Air filter", "AF-202", 850, 1400, 250, 5, "Toyota", "Probox"],
    ["Brake pads front (set)", "BP-303", 3100, 4800, 150, 4, "Toyota", "Probox"],
    ["Brake pads rear (set)", "BP-304", 2700, 4200, 120, 4, "Nissan", "Note"],
    ["Spark plugs (set of 4)", "SP-404", 1200, 2100, 180, 6, "Universal", "All models"],
    ["Clutch kit", "CK-505", 9500, 14500, 80, 2, "Isuzu", "D-MAX"],
    ["Shock absorber", "SA-606", 4200, 6800, 90, 4, "Toyota", "Hilux"],
    ["Wiper blades (pair)", "WB-707", 700, 1200, 250, 8, "Universal", "All models"],
    ["Coolant (5L)", "CO-808", 1500, 2300, 180, 5, "Universal", "All models"],
  ];
  const parts = [];
  for (const [name, code, cost, price, stock, reorder, brand, model] of partInput) {
    const pr = await post("/parts/new", [
      ["name", name], ["code", code], ["unit", "pcs"], ["cost", String(cost)], ["price", String(price)],
      ["stock", String(stock)], ["reorder_level", String(reorder)], ["category", "General parts"], ["brand", brand], ["model", model],
    ], `part ${name}`);
    parts.push({ id: idFrom(pr.location), name, cost, price });
    counts.parts++;
  }

  /* ---------- 8 organisations and new individuals ---------- */
  const orgNames = [
    "Nyeri County Water Ltd", "Mount Kenya Dairy Co-op", "Aberdare Tea Growers", "Batian Transport Ltd",
    "Kieni Hardware Supplies", "Tetemeko Builders Ltd", "Central Highlands Flowers", "Kirinyaga Coffee Union",
  ];
  const orgs = [];
  for (let i = 0; i < orgNames.length; i++) {
    const r = await post("/customers/new", [
      ["name", orgNames[i]], ["phone", `07220000${String(10 + i).padStart(2, "0")}`], ["email", `accounts${i + 1}@example.co.ke`],
      ["kra_pin", `P0000000${String(11 + i)}Y`], ["address", `P.O. Box ${100 + i}, Nyeri`], ["is_business", "1"], ["credit_days", "30"], ["note", "Made-up test account"],
    ], `organisation ${orgNames[i]}`);
    orgs.push({ id: idFrom(r.location), name: orgNames[i], business: true });
    counts.customers++;
  }
  const people = ["James Kamau", "Lucy Muthoni", "David Kariuki", "Anne Njeri", "Joseph Maina", "Rose Wairimu", "Patrick Ndungu", "Esther Wangari", "Simon Gitau", "Caroline Nyambura", "Michael Otieno", "Jane Mueni"];
  const indivs = [];
  for (let i = 0; i < people.length; i++) {
    const r = await post("/customers/new", [
      ["name", people[i]], ["phone", `07001000${String(10 + i).padStart(2, "0")}`], ["email", ""],
      ["kra_pin", ""], ["address", ""], ["credit_days", "0"], ["note", "Made-up test customer"],
    ], `customer ${people[i]}`);
    indivs.push({ id: idFrom(r.location), name: people[i], business: false });
    counts.customers++;
  }
  const allCustomers = [...orgs, ...indivs];

  /* ---------- cars, jobs, payments over about 3 months ---------- */
  const end = today();
  const start = addDays(end, -89);
  const ref = () => `S${int(100000, 999999)}${pick(["A", "B", "C", "K"])}`;
  const labourJobs = [
    ["Full service", 4500], ["Brake pad replacement", 3500], ["Engine diagnostics", 2500],
    ["Suspension repair", 8000], ["Panel beating and spray painting", 15000], ["Clutch replacement", 9000],
    ["Oil and filter change", 2000], ["Wheel alignment and balancing", 3000],
  ];
  const complaints = ["Brakes make noise", "Engine overheating", "Squeaking when driving", "Clutch slipping", "Dented left door", "Routine service", "Car pulls to one side"];
  const colours = ["White", "Silver", "Black", "Grey", "Blue", "Red"];
  const modelPairs = [];
  for (const b of Object.keys(BRANDS)) for (const m of BRANDS[b]) if (m && !/^All models$/i.test(m)) modelPairs.push([b, m]);
  let plateNo = 100;
  const regs = [];
  const nextPlate = () => {
    plateNo++;
    const letters = "ABCDEFGHJK";
    return `K${pick(["DA", "DB", "DC", "DD"])} ${plateNo}${letters[plateNo % letters.length]}`;
  };

  for (let d = start; d <= end; d = addDays(d, 1)) {
    const dow = new Date(`${d}T00:00:00`).getDay(); // 0 = Sunday
    // Attendance Monday to Saturday.
    if (dow !== 0) {
      for (const u of presentStaff) {
        const status = chance(0.9) ? (chance(0.1) ? "standby" : "1") : "0";
        await post("/attendance", [["user_id", String(u.id)], ["day", d], ["present", status], ["note", status === "0" && chance(0.4) ? pick(["Sick", "Excused", "Half day"]) : ""]], "attendance");
        counts.attendance++;
      }
    }
    if (dow === 0) continue;
    // One car most working days, sometimes two, sometimes none.
    const carCount = chance(0.75) ? (chance(0.25) ? 2 : 1) : 0;
    for (let c = 0; c < carCount; c++) {
      const cust = chance(0.35) ? pick(orgs) : pick(indivs);
      const reg = nextPlate();
      const [brand, model] = pick(modelPairs);
      const year = String(int(2008, 2022));
      const mileage = int(35000, 285000);
      const make = `${brand} ${model} ${year}`;
      const driver = cust.business ? pick(["Peter Kamau", "Alice Wanjiru", "Moses Kiptoo", "Daniel Mutua"]) : "";
      await post("/registrations", [
        ["doc_date", d], ["reg_no", reg], ["brand", brand], ["model", model], ["year", year], ["color", pick(colours)],
        ["mileage", String(mileage)], ["customer_type", cust.business ? "company" : "individual"],
        ["customer_id", cust.business ? "" : String(cust.id)], ["company_id", cust.business ? String(cust.id) : ""],
        ["customer_name", ""], ["company_name", ""], ["phone", ""], ["organisation", cust.business ? cust.name : ""],
        ["driver", driver], ["note", pick(complaints)],
      ], "registration");
      counts.cars++;
      regs.push(reg);
      if (chance(0.10)) continue; // small fix only, no quotation

      // Quotation.
      const lineCount = int(1, 3);
      const lines = [];
      for (let i = 0; i < lineCount; i++) {
        if (chance(0.6)) {
          const [desc, price] = pick(labourJobs);
          lines.push({ description: desc, kind: "labour", qty: 1, price: price + int(0, 3) * 500, vat: 1 });
        } else {
          const part = pick(parts);
          lines.push({ description: part.name, kind: "part", qty: int(1, 2), price: part.price, vat: 1 });
        }
      }
      const lineForm = (ls) => ls.flatMap((l) => [["description", l.description], ["kind", l.kind], ["qty", String(l.qty)], ["price", String(l.price)], ["vat", String(l.vat)]]);
      const qr = await post("/quotations", [
        ["customer_id", String(cust.id)], ["reg_no", reg], ["make_model", make], ["mileage", String(mileage)],
        ["doc_date", d], ["valid_until", addDays(d, 14)], ["complaint", pick(complaints)], ["note", ""], ["vat_on", "1"],
        ...lineForm(lines),
      ], "quotation");
      const qid = idFrom(qr.location);
      counts.quotations++;

      // Approval.
      const approved = chance(cust.business ? 0.55 : 0.7);
      if (approved) {
        await post(`/quotations/${qid}/approve`, [
          ["approved_how", pick(["in person", "by phone", "on WhatsApp", "by insurer LPO"])],
          ["approved_by", cust.business ? `LPO ${int(100, 999)}` : pick(["Customer", "Driver"])],
        ], "approval");
        counts.approved++;
      }
      if (!approved || !chance(0.88)) continue;

      // Invoice (usually on the same day or the next few days).
      const iDate = addDays(d, int(0, 2)) > end ? end : addDays(d, int(0, 2));
      const ir = await post("/invoices", [
        ["customer_id", String(cust.id)], ["reg_no", reg], ["make_model", make], ["mileage", String(mileage)],
        ["doc_date", iDate], ["due_on", cust.business ? "14 days" : "On collection"], ["parent_id", String(qid)],
        ["complaint", pick(complaints)], ["note", ""], ["vat_on", "1"], ...lineForm(lines),
      ], "invoice");
      const iid = idFrom(ir.location);
      counts.invoices++;
      let total = 0;
      for (const l of lines) {
        const amt = r2(l.qty * l.price);
        total += amt + (l.vat ? r2((amt * 16) / 100) : 0);
      }
      total = r2(total);
      let credited = 0;

      // Credit note now and then (a part returned or a small reduction).
      if (chance(0.09)) {
        const part = pick(parts);
        const cqty = 1;
        await post(`/invoices/${iid}/note?type=credit`, [
          ["note", pick(["Part returned unused", "Small discount agreed", "Overcharged on the invoice"])],
          ["description", part.name], ["kind", "part"], ["qty", String(cqty)], ["price", String(part.price)], ["vat", "1"],
        ], "credit note");
        credited = r2(part.price * 1.16);
        counts.credits++;
      }

      // Job card with parts from the store, bought parts with and without VAT, consumables,
      // staff labour and outside labour. No hours on new job cards.
      let jcid = 0;
      if (chance(0.82)) {
        const costLines = [];
        const stockCount = int(1, 2);
        for (let i = 0; i < stockCount; i++) {
          const part = pick(parts);
          costLines.push({ desc: part.name, kind: "stock", qty: int(1, 3), cost: part.cost, ref: "", part: part.id, vat_on: 0, worker: "", worker_name: "", paid_from: "cash" });
        }
        const buyQty = int(1, 2), buyCost = int(500, 3500);
        costLines.push({ desc: pick(["Brake pads (set)", "Wheel bearing", "Radiator hose", "Shock absorber"]), kind: "bought", qty: buyQty, cost: buyCost, ref: `R${int(1000, 9999)}`, part: null, vat_on: 1, worker: "", worker_name: "", paid_from: pick(["cash", "mpesa", "owed"]) });
        const buyQty2 = int(1, 2), buyCost2 = int(200, 900);
        costLines.push({ desc: pick(["Welding rods", "Body filler", "Sandpaper", "Rivets"]), kind: "bought", qty: buyQty2, cost: buyCost2, ref: `R${int(1000, 9999)}`, part: null, vat_on: 0, worker: "", worker_name: "", paid_from: "cash" });
        costLines.push({ desc: pick(["Engine oil", "Grease", "Coolant", "Brake fluid", "Cleaner"]), kind: "consumable", qty: int(1, 4), cost: pick([300, 450, 550, 700, 900]), ref: "", part: null, vat_on: chance(0.5) ? 1 : 0, worker: "", worker_name: "", paid_from: "cash" });
        const staffWorker = pick(mechanics);
        costLines.push({ desc: "Labour", kind: "labour", qty: 1, cost: pick([1500, 2000, 2500, 3500]), ref: "", part: null, vat_on: 0, worker: String(staffWorker.id), worker_name: staffWorker.name, paid_from: "payroll" });
        const [outWork, outName] = pick([["Machining", "Kamau"], ["Windscreen fitting", "Otieno"], ["Upholstery repair", "Njeri"], ["Radiator repair", "Kariuki"]]);
        costLines.push({ desc: `${outWork} – ${outName}`, kind: "labour", qty: 1, cost: int(1500, 6500), ref: "", part: null, vat_on: 0, worker: "outside", worker_name: outName, paid_from: pick(["mpesa", "cash"]) });
        const jr = await post("/job-cards", [
          ["doc_date", iDate], ["invoice_id", String(iid)], ["ref", ""], ["customer_id", String(cust.id)],
          ["reg_no", reg], ["make_model", make], ["mileage", String(mileage)], ["note", pick(["Replaced worn parts and serviced the car", "Dismantled, repaired and reassembled", "Diagnosed the fault and fixed it"])],
          ...costLines.flatMap((x) => [["c_desc", x.desc], ["c_part", x.part ? String(x.part) : ""], ["c_kind", x.kind], ["c_worker", x.worker], ["c_worker_name", x.worker_name], ["c_qty", String(x.qty)], ["c_cost", String(x.cost)], ["c_vat_on", String(x.vat_on)], ["c_paid_from", x.paid_from], ["c_ref", x.ref]]),
        ], "job card");
        jcid = idFrom(jr.location);
        counts.jobcards++;

        // Work report with a photo.
        if (chance(0.78)) {
          const ph = await call("/api/photo", { method: "POST", json: { data: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==" } });
          const file = (ph.text.match(/"file"\s*:\s*"([^"]+)"/) || [])[1];
          const form = [
            ["doc_date", iDate], ["jobcard_id", String(jcid)], ["mechanic_id", String(pick(mechanics).id)],
            ["customer_id", String(cust.id)], ["reg_no", reg], ["make_model", make], ["mileage", String(mileage)],
            ["complaint", pick(complaints)], ["found", pick(["Worn brake pads", "Leaking coolant hose", "Worn clutch plate", "Dented panel and scratched paint"])],
            ["work_done", pick(["1. Replaced the worn parts\n2. Road tested the car", "1. Repaired the fault\n2. Checked the car and tested it"])],
            ["mech_notes", pick(["Road tested, all good", "Advised customer to return in 3,000 km", "Tyres at 4 mm"])],
          ];
          if (file) form.push(["photo_file", file], ["photo_caption", "After repair"]);
          await post("/work-reports", form, "work report");
          counts.workreports++;
        }
      }

      // Payment: individuals mostly pay on the day; organisations pay 1 to 6 weeks later or not yet.
      const left = r2(total - credited);
      let payDate = "";
      let amount = 0;
      if (!cust.business) {
        if (chance(0.9)) { payDate = iDate; amount = chance(0.9) ? left : r2(left * 0.6); }
      } else {
        if (chance(0.7)) {
          const lag = int(7, 42);
          const pd = addDays(iDate, lag);
          if (pd <= end) { payDate = pd; amount = chance(0.75) ? left : r2(left * 0.5); }
        }
      }
      if (amount > 0.004 && payDate) {
        const method = cust.business ? pick(["bank", "mpesa"]) : pick(["mpesa", "mpesa", "cash", "cash", "card"]);
        await post(`/invoices/${iid}/pay`, [
          ["amount", String(amount)], ["pay_date", payDate], ["method", method],
          ["ref", method === "cash" ? "" : ref()],
        ], "payment");
        counts.payments++;
        const paidInFull = amount >= left - 0.01;
        // Release note for cars that are paid in full.
        if (paidInFull && chance(0.7)) {
          await post("/release-notes", [
            ["invoice_id", String(iid)], ["doc_date", payDate], ["customer_id", String(cust.id)], ["reg_no", reg],
            ["make_model", make], ["mileage", String(mileage)], ["mileage_out", String(mileage + int(2, 30))],
            ["fuel", pick(["Half", "Quarter", "Three quarters", "Full"])], ["released_to", cust.business ? driver : cust.name],
            ["released_phone", `07${int(10000000, 99999999)}`], ["items", "Spare wheel and jack, as received."],
            ["note", "Road-tested before release."], ["check", "Keys (all)"], ["check", "Spare wheel"], ["check", "Radio or player"],
          ], "release note");
          counts.releases++;
        }
      }
    }
  }

  /* ---------- monthly expenses ---------- */
  for (const ym of monthList(start, end)) {
    const rows = [
      ["02", "Rent", "Monthly garage rent", 40000, 0, "bank", ""],
      ["06", "Electricity and water", "Electricity and water bill", 6500, 1040, "mpesa", `M${int(10000, 99999)}`],
      ["12", "Tools and consumables", "Workshop consumables", 3200, 512, "cash", ""],
      ["18", "Transport", "Parts delivery and transport", 2500, 0, "cash", ""],
      ["24", "Other", "Cleaning and small items", 1800, 288, "cash", ""],
    ];
    for (const [dd, category, description, net, vat, method, rf] of rows) {
      const day = `${ym}-${dd}`;
      if (day < start || day > end) continue;
      await post("/expenses/new", [
        ["exp_date", day], ["category", category], ["description", description], ["net", String(net)],
        ["vat", String(vat)], ["total_incl", ""], ["method", method], ["ref", rf],
      ], "expense");
      counts.expenses++;
    }
  }

  /* ---------- a few weeks of petty cash ---------- */
  const pettyStart = addDays(end, -20) < start ? start : addDays(end, -20);
  let cashFloat = 0;
  let pettyStarted = false;
  for (let d = pettyStart; d <= end; d = addDays(d, 1)) {
    const dow = new Date(`${d}T00:00:00`).getDay();
    if (dow === 0) continue;
    let added = 0, spent = 0, returned = 0, any = false;
    if (!pettyStarted || cashFloat < 1500 || chance(0.15)) {
      const add = int(2, 4) * 1000;
      await post("/petty-cash/added", [["day", d], ["amount", String(add)], ["description", "Float from the office"]], "petty cash float");
      counts.petty++;
      added += add;
      pettyStarted = true;
    }
    if (chance(0.75)) {
      const cat = pick(["Transport", "Tools and consumables", "Other"]);
      const amt = int(2, 6) * 100;
      await post("/petty-cash/spend", [
        ["day", d], ["entry_date", d], ["spend_for", "expense"],
        ["description", pick(["Matatu fare to the parts shop", "Air fresheners and rags", "Small hardware items", "Boda fare for documents"])],
        ["amount", String(amt)], ["expense_category", cat], ["receipt_no", ""],
      ], "petty cash expense");
      counts.petty++;
      spent += amt;
      any = true;
    }
    if (regs.length && chance(0.6)) {
      const isPart = chance(0.7);
      const amt = pick([580, 870, 1160, 1450, 2320]);
      const vatOn = chance(0.75) ? 1 : 0;
      await post("/petty-cash/spend", [
        ["day", d], ["entry_date", d], ["spend_for", isPart ? "part" : "consumable"],
        ["description", isPart ? pick(["Wiper blades", "Fan belt", "Radiator hose", "Headlight bulb", "Clutch cable"]) : pick(["Engine oil (1L)", "Brake fluid", "Coolant (1L)", "Grease"])],
        ["amount", String(amt)], ["vat_on", String(vatOn)], ["receipt_no", `R${int(1000, 9999)}`], ["reg_no", pick(regs)],
      ], "petty cash car spend");
      counts.petty++;
      spent += amt;
      any = true;
    }
    if (any && chance(0.08)) {
      await post("/petty-cash/returned", [["day", d], ["amount", "500"], ["description", "Returned to the office"]], "petty cash returned");
      counts.petty++;
      returned += 500;
    }
    if (any) {
      const expected = cashFloat + added - spent - returned;
      const short = chance(0.3) ? pick([20, 50, 100]) : 0;
      const counted = expected - short;
      await post("/petty-cash/count", [["day", d], ["counted", String(counted)], ["note", short ? "Small difference on counting" : "Counted at the end of the day"]], "petty cash count");
      counts.petty++;
      cashFloat = counted;
    } else {
      cashFloat = cashFloat + added - spent - returned;
    }
  }

  /* ---------- monthly payslips ---------- */
  for (const ym of monthList(start, end)) {
    const from = `${ym}-01` < start ? start : `${ym}-01`;
    const to = monthEnd(ym) > end ? end : monthEnd(ym);
    for (const u of paidStaff) {
      await post("/payroll/run", [
        ["month", ym], ["user_id", String(u.id)], ["from", from], ["to", to],
        ["salary", ""], ["days", ""], ["daily_rate", ""], ["commission", ""], ["note", ""],
      ], "payslip");
      counts.payslips++;
    }
  }
} catch (e) {
  console.error(String(e.message || e));
  server.kill();
  process.exit(1);
}

server.kill();
console.log("Seed data written to .testdata through the web forms.");
for (const [k, v] of Object.entries(counts)) console.log(`  ${k}: ${v}`);
process.exit(0);
