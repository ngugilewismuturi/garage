// Small helpers shared by the page modules.
import * as Q from "./dbx.js";
import { num, r2, vatRate, today } from "./lib.js";

export const S = (f, k, d = "") => String(f.get(k) ?? d).trim();
export const N = (f, k, d = 0) => num(f.get(k) ?? d);
export const flag = (f, k) => (f.get(k) ? 1 : 0);

export function go(path, msg = "", err = "") {
  const q = [];
  if (msg) q.push(`msg=${encodeURIComponent(msg)}`);
  if (err) q.push(`err=${encodeURIComponent(err)}`);
  return new Response(null, { status: 303, headers: { Location: path + (q.length ? (path.includes("?") ? "&" : "?") + q.join("&") : "") } });
}

export async function readLines(f) {
  const desc = f.getAll("description"), kind = f.getAll("kind"), qty = f.getAll("qty"),
    price = f.getAll("price"), vat = f.getAll("vat");
  const includeVat = f.get("prices_include_vat") === "1";
  const rate = await vatRate();
  const out = [];
  desc.forEach((d, i) => {
    if (!String(d || "").trim()) return;
    const on = String(vat[i]) === "1";
    let p = num(price[i]);
    if (includeVat && on && p) p = r2(p / (1 + rate / 100));
    out.push({ description: String(d).trim(), kind: kind[i] || "labour", qty: num(qty[i]) || 1, unit_price: p, vat_on: on ? 1 : 0 });
  });
  return out;
}

export async function upsertVehicle(f, customerId = null) {
  const reg = String(f.get("reg_no") || "").trim().toUpperCase();
  if (!reg) return null;
  const make = String(f.get("make_model") || "").trim();
  const miles = num(f.get("mileage"));
  const cust = customerId || Number(f.get("customer_id")) || null;
  let v = await Q.get("SELECT * FROM vehicles WHERE reg_no = ?", reg);
  if (!v) {
    // Two people saving the same new car at the same moment: the second one gets the first one's record.
    const made = await Q.run("INSERT INTO vehicles (reg_no, make_model, mileage, customer_id) VALUES (?,?,?,?) ON CONFLICT(reg_no) DO NOTHING", reg, make, miles, cust);
    if (made.changes) return made.id;
    v = await Q.get("SELECT * FROM vehicles WHERE reg_no = ?", reg);
  }
  await Q.run("UPDATE vehicles SET make_model = CASE WHEN ? <> '' THEN ? ELSE make_model END, mileage = CASE WHEN ? > 0 THEN ? ELSE mileage END, customer_id = COALESCE(?, customer_id) WHERE id = ?", make, make, miles, miles, cust, v.id);
  return v.id;
}

export const customers = async () => Q.all("SELECT * FROM customers ORDER BY name");
export const vehicles = async () => Q.all("SELECT * FROM vehicles ORDER BY reg_no");
export const partsList = async () => Q.all("SELECT * FROM parts WHERE active = 1 ORDER BY name");
export const usersList = async () => Q.all("SELECT * FROM users WHERE active = 1 ORDER BY name");

export async function addCustomerCode(id) {
  await Q.run("UPDATE customers SET code = ? WHERE id = ? AND (code IS NULL OR code = '')", `CUS-${String(id).padStart(4, "0")}`, id);
}
export const monthStart = () => `${today().slice(0, 7)}-01`;
export const range = (url) => ({
  from: url.searchParams.get("from") || monthStart(),
  to: url.searchParams.get("to") || today(),
});
