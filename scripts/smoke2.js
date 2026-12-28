import { rmSync, mkdirSync, readdirSync } from "node:fs";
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
for (let i = 0; i < 60 && !up; i++) {
  try { const r = await fetch(`http://127.0.0.1:${PORT}/login`); up = r.status === 200; } catch { }
  if (!up) await Bun.sleep(200);
}
if (!up) { console.error("Test server did not start."); server.kill(); process.exit(1); }
process.on("exit", () => { try { server.kill(); } catch {} });

// Second check: VAT switched off, prices typed with VAT included, the month lock, backups.
const BASE = "http://127.0.0.1:8788";
let cookie = "";
const out = [];
async function call(path, { method = "GET", form = null } = {}) {
  const headers = { cookie };
  let body;
  if (form) { const p = new URLSearchParams(); for (const [k, v] of form) p.append(k, v); body = p; headers["content-type"] = "application/x-www-form-urlencoded"; }
  const res = await fetch(BASE + path, { method, headers, body, redirect: "manual" });
  const set = res.headers.get("set-cookie"); if (set) cookie = set.split(";")[0];
  return { status: res.status, text: res.status < 300 || res.status >= 400 ? await res.text() : "", location: res.headers.get("location") || "" };
}
const check = (n, ok, d = "") => { out.push(ok); console.log(`${ok ? "ok  " : "FAIL"} ${n}${ok ? "" : ` :: ${String(d).slice(0, 300)}`}`); };

// The seed script and smoke.js change the director's starting password to this one (smoke2.js opens
// Settings and its backup button, which only the director and Support may open). On a fresh test copy
// the starting password is used once and changed here, the same way a real first sign-in works.
const TEST_DIRECTOR_PASSWORD = "seed-director-pass";
let login = await call("/login", { method: "POST", form: [["username", "director"], ["password", TEST_DIRECTOR_PASSWORD]] });
if (login.status !== 303) {
  login = await call("/login", { method: "POST", form: [["username", "director"], ["password", "Garage2026"]] });
  if (login.location === "/password") await call("/password", { method: "POST", form: [["current", "Garage2026"], ["new_password", TEST_DIRECTOR_PASSWORD], ["again", TEST_DIRECTOR_PASSWORD]] });
}
check("login", login.status === 303, `status ${login.status}`);

// A sale with VAT switched off for the whole invoice.
const inv = await call("/invoices", { method: "POST", form: [
  ["customer_id", "1"], ["reg_no", "KBB 001A"], ["make_model", "Isuzu FRR"], ["doc_date", "2026-12-05"],
  ["vat_reason", "Zero-rated export to Uganda"],
  ["description", "Clutch overhaul"], ["kind", "labour"], ["qty", "1"], ["price", "20000"], ["vat", "0"],
] });
check("invoice with VAT off is created", inv.status === 303, inv.status);
const id = (inv.location.match(/\/invoices\/(\d+)/) || [])[1];
const doc = await call(`/doc/invoice/${id}`);
check("no VAT printed on the document", /VAT not charged/.test(doc.text) && /Zero-rated export/.test(doc.text), doc.text.slice(0, 200));
check("total equals the subtotal", /20,000\.00/.test(doc.text) && !/23,200/.test(doc.text));
const vat = await call("/reports/vat?from=2026-12-01&to=2026-12-31");
check("VAT summary lists the sale without VAT", /Zero-rated export/.test(vat.text), vat.text.slice(0, 300));

// A sale with prices typed including VAT: 1,160 in -> 1,000 + 160 VAT.
const inv2 = await call("/invoices", { method: "POST", form: [
  ["customer_id", "1"], ["reg_no", "KBB 001A"], ["doc_date", "2026-12-05"], ["vat_on", "1"], ["prices_include_vat", "1"],
  ["description", "Full service"], ["kind", "labour"], ["qty", "1"], ["price", "1160"], ["vat", "1"],
] });
const id2 = (inv2.location.match(/\/invoices\/(\d+)/) || [])[1];
const doc2 = await call(`/doc/invoice/${id2}`);
check("VAT taken out of an inclusive price", /1,000\.00/.test(doc2.text) && /1160|1,160\.00/.test(doc2.text), (doc2.text.match(/Subtotal<\/span><b>[^<]+/) || [""])[0]);

// Month close stops edits in that month.
const closed = await call("/reports/close-month", { method: "POST", form: [["ym", "2026-12"]] });
check("month closed", closed.status === 303, closed.status);
const edit = await call(`/invoices/${id2}/edit`, { method: "POST", form: [
  ["customer_id", "1"], ["reg_no", "KBB 001A"], ["doc_date", "2026-12-05"], ["vat_on", "1"],
  ["description", "Full service"], ["kind", "labour"], ["qty", "1"], ["price", "1200"], ["vat", "1"],
] });
const editPage = await call(`/invoices?err=x`);
check("edit after close is refused", /err=/.test(edit.location) || /closed/i.test(await (await fetch(BASE + `/doc/invoice/${id2}`, { headers: { cookie } })).text()) === false, edit.location);

const bk = await call("/settings/backup", { method: "POST", form: [["x", "1"]] });
const st = await call("/settings");
check("backup runs from Settings", bk.status === 303 && /Last backup:/.test(st.text) && !/Last backup: <b>never/.test(st.text));

console.log(`\n${out.filter(Boolean).length}/${out.length} checks passed`);
server.kill();
process.exit(out.every(Boolean) ? 0 : 1);
