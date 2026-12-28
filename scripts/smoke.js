import { rmSync, mkdirSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TEST_DATA = join(ROOT, ".testdata");
const PORT = 8788;
if (process.env.BASE && /:8787(\/|$)/.test(process.env.BASE)) { console.error("Refusing to run against port 8787 (the shop)."); process.exit(1); }
mkdirSync(TEST_DATA, { recursive: true });
mkdirSync(join(TEST_DATA, "old-test-backups"), { recursive: true });
const server = Bun.spawn([process.execPath, "run", "server.js"], {
  cwd: ROOT,
  env: { ...process.env, GARAGE_DATA: ".testdata", PORT: String(PORT), HOST: "127.0.0.1", GARAGE_NO_OPEN: "1" },
  stdout: "ignore",
  stderr: "pipe",
});
let up = false;
// Against a distant database the first start, which builds the tables, takes longer (SMOKE_WAIT seconds).
for (let i = 0; i < Number(process.env.SMOKE_WAIT || 12) * 5 && !up; i++) {
  try { const r = await fetch(`http://127.0.0.1:${PORT}/login`); up = r.status === 200; } catch { }
  if (!up) await Bun.sleep(200);
}
if (!up) { console.error("Test server did not start."); server.kill(); process.exit(1); }
process.on("exit", () => { try { server.kill(); } catch {} });

// Quick end-to-end check of the main pages and the counter flow.
const BASE = "http://127.0.0.1:8788";
let cookie = "";
const results = [];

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

function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  if (!ok) console.log(`FAIL ${name} ${detail}`);
}

// The seed script changes the director's starting password to this one (smoke.js opens Settings,
// which only the director and Support may open). On a fresh test copy the starting password is
// used once and changed here, the same way a real first sign-in works.
const TEST_DIRECTOR_PASSWORD = "seed-director-pass";
let login = await call("/login", { method: "POST", form: [["username", "director"], ["password", TEST_DIRECTOR_PASSWORD]] });
if (login.status !== 303) {
  login = await call("/login", { method: "POST", form: [["username", "director"], ["password", "Garage2026"]] });
  check("starting password leads to the change-password page", login.location === "/password", login.location);
  const blocked = await call("/invoices");
  check("nothing else opens before the password is changed", blocked.status === 303 && blocked.location === "/password", `${blocked.status} ${blocked.location}`);
  const ch = await call("/password", { method: "POST", form: [["current", "Garage2026"], ["new_password", TEST_DIRECTOR_PASSWORD], ["again", TEST_DIRECTOR_PASSWORD]] });
  check("starting password changed", ch.status === 303 && ch.location.startsWith("/?"), ch.location);
}
check("login", login.status === 303, `status ${login.status}`);
if (login.status !== 303) { console.log("Cannot log in; stopping."); process.exit(1); }

const pages = ["/", "/customers", "/customers/new", "/debts", "/quotations", "/quotations/new", "/invoices", "/invoices/new",
  "/release-notes", "/release-notes/new", "/job-cards", "/job-cards/new", "/work-reports", "/work-reports/new",
  "/parts", "/parts/new", "/expenses", "/expenses/new", "/payroll",
  "/reports", "/reports/income", "/reports/vat", "/reports/sales", "/reports/unpaid", "/reports/jobprofit",
  "/reports/expenses", "/reports/statements", "/reports/monthly", "/reports/saved", "/reports/live/weekly", "/reports/live/monthly",
  "/settings", "/password"];
for (const p of pages) {
  const r = await call(p);
  const bad = r.status !== 200 || /Something went wrong/.test(r.text);
  check(`GET ${p}`, !bad, `status ${r.status} ${bad ? r.text.replace(/\s+/g, " ").slice(0, 400) : ""}`);
}

// Customer
const c = await call("/customers/new", { method: "POST", form: [["name", "Sample Customer Ltd"], ["phone", "+254 711 000 000"], ["address", "P.O. Box 111, Nyeri"], ["kra_pin", "P000000001Y"], ["is_business", "1"]] });
check("create customer", c.status === 303, `status ${c.status}`);
const custId = (c.location.match(/\/customers\/(\d+)/) || [])[1] || "1";

// Quotation with two lines, VAT on
const q = await call("/quotations", { method: "POST", form: [
  ["customer_id", custId], ["reg_no", "KXX 123X"], ["make_model", "Toyota Probox, 2016"], ["mileage", "184250"],
  ["doc_date", "2026-12-04"], ["valid_until", "2026-12-18"], ["complaint", "Grinding when braking"],
  ["vat_on", "1"], ["vat_reason", ""],
  ["description", "Replace front brake pads"], ["kind", "labour"], ["qty", "1"], ["price", "3500"], ["vat", "1"],
  ["description", "Front brake pads (set)"], ["kind", "part"], ["qty", "1"], ["price", "4800"], ["vat", "1"],
] });
check("create quotation", q.status === 303, `status ${q.status} ${q.location}`);
const qid = (q.location.match(/\/quotations\/(\d+)/) || [])[1];

if (qid) {
  const qd = await call(`/doc/quotation/${qid}`);
  check("quotation PDF page", qd.status === 200 && qd.text.includes("QUOTATION") || qd.text.includes("Quotation"), qd.text.slice(0, 200));
  check("quotation shows VAT 16%", /VAT at 16%/.test(qd.text));
  check("quotation total 9628", /9,628\.00/.test(qd.text), (qd.text.match(/Total, KES<\/span><b>[^<]+/) || [""])[0]);
}

// Invoice, copied lines
const inv = await call("/invoices", { method: "POST", form: [
  ["customer_id", custId], ["reg_no", "KXX 123X"], ["make_model", "Toyota Probox, 2016"], ["mileage", "184250"],
  ["doc_date", "2026-12-05"], ["due_on", "On collection"], ["parent_id", qid || ""], ["vat_on", "1"],
  ["description", "Replace front brake pads"], ["kind", "labour"], ["qty", "1"], ["price", "3500"], ["vat", "1"],
  ["description", "Front brake pads (set)"], ["kind", "part"], ["qty", "1"], ["price", "4800"], ["vat", "1"],
] });
check("create invoice", inv.status === 303, `status ${inv.status} ${inv.location}`);
const iid = (inv.location.match(/\/invoices\/(\d+)/) || [])[1];

if (iid) {
  const id = await call(`/doc/invoice/${iid}`);
  check("invoice page", id.status === 200 && /INVOICE|Invoice/.test(id.text));
  const pay = await call(`/invoices/${iid}/pay`, { method: "POST", form: [["amount", "5300"], ["method", "mpesa"], ["ref", "SAMPLE0000"], ["pay_date", "2026-12-05"]] });
  check("take payment", pay.status === 303, `status ${pay.status} ${pay.location}`);
  const rid = (pay.location.match(/\/doc\/receipt\/(\d+)/) || [])[1];
  if (rid) {
    const rc = await call(`/doc/receipt/${rid}`);
    check("receipt page", rc.status === 200 && /RECEIPT|Receipt/.test(rc.text));
  }
  const after = await call(`/doc/invoice/${iid}`);
  check("invoice shows balance", /Balance Due/.test(after.text));
  const note = await call(`/invoices/${iid}/note?type=credit`, { method: "POST", form: [
    ["note", "Parts returned unused"], ["description", "Front brake pads returned"], ["kind", "part"], ["qty", "1"], ["price", "4800"], ["vat", "1"]] });
  check("credit note", note.status === 303, `status ${note.status} ${note.location}`);
  const jc = await call("/job-cards", { method: "POST", form: [
    ["customer_id", custId], ["reg_no", "KXX 123X"], ["doc_date", "2026-12-06"], ["invoice_id", iid],
    ["note", "Front pads and disc skim"],
    ["c_desc", "Disc skimming"], ["c_part", ""], ["c_kind", "labour"], ["c_worker", "outside"], ["c_worker_name", "Kamau"],
    ["c_qty", "2"], ["c_cost", "500"], ["c_vat_on", "0"], ["c_paid_from", "mpesa"], ["c_ref", ""]] });
  check("job card", jc.status === 303, `status ${jc.status} ${jc.location}`);
  const jcid = (jc.location.match(/\/job-cards\/(\d+)/) || [])[1];
  if (jcid) {
    const j = await call(`/doc/jobcard/${jcid}`);
    check("job card page", j.status === 200 && /JOB CARD|Job card/.test(j.text));
    const wr = await call("/work-reports", { method: "POST", form: [
      ["customer_id", custId], ["reg_no", "KXX 123X"], ["doc_date", "2026-12-05"], ["jobcard_id", jcid],
      ["mechanic_id", "1"], ["complaint", "Grinding"], ["found", "Pads worn"], ["work_done", "Replaced pads"], ["mech_notes", "Tyres at 3mm"]] });
    check("work report", wr.status === 303, `status ${wr.status} ${wr.location}`);
  }
  const rel = await call("/release-notes", { method: "POST", form: [
    ["customer_id", custId], ["reg_no", "KXX 123X"], ["doc_date", "2026-12-05"], ["invoice_id", iid],
    ["mileage_out", "184262"], ["fuel", "About half"], ["released_to", "Sample Driver"], ["released_phone", "+254 722 000 000"],
    ["items", "Old front brake pads"], ["note", "Road-tested"]] });
  check("release note", rel.status === 303, `status ${rel.status} ${rel.location}`);
}

const p = await call("/parts/new", { method: "POST", form: [["name", "Front brake pads (set)"], ["code", "BP-SMOKE-01"], ["cost", "3100"], ["price", "4800"], ["stock", "10"], ["reorder_level", "2"]] });
check("create part", p.status === 303, `status ${p.status}`);
const e = await call("/expenses/new", { method: "POST", form: [["exp_date", "2026-12-08"], ["category", "Rent"], ["description", "December rent"], ["net", "40000"], ["vat", "6400"], ["method", "mpesa"]] });
check("create expense", e.status === 303, `status ${e.status}`);
for (const p2 of ["/reports/income", "/reports/vat", "/reports/unpaid", "/reports/jobprofit", `/doc/statement/${custId}`]) {
  const r = await call(p2);
  const bad = r.status !== 200 || /Something went wrong/.test(r.text);
  check(`GET ${p2} after data`, !bad, `status ${r.status} ${bad ? r.text.replace(/\s+/g, " ").slice(0, 400) : ""}`);
}

const photo = await call("/api/photo", { method: "POST", json: { data: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==" } });
// Online (Postgres) there is no disk for photos, so the upload is refused in plain words.
const online = !!(process.env.DATABASE_URL || process.env.GARAGE_PG_TEST);
if (online) check("photo upload refused online", photo.status === 400 && /not kept online/.test(photo.text), photo.text.slice(0, 200));
else check("photo upload", photo.status === 200 && /"file"/.test(photo.text), photo.text.slice(0, 200));

const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} checks passed`);
server.kill();
process.exit(passed === results.length ? 0 : 1);
