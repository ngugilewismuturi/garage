// Page shell and small UI pieces.
import { setting } from "./db.js";
import { fmt, vatRate, today, longDate } from "./lib.js";
import { ACCESS, roleLabel, can } from "./access.js";
export { ACCESS, roleLabel }; 

// The garage logo for browser tabs, and for the icon when the system is saved as an app on a PC or phone.
// The app's name is the garage's name from Settings (server.js makes the manifest).
export const iconLinks = (garageName) => `<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" href="/public/icon-192.png" type="image/png" sizes="192x192">
<link rel="apple-touch-icon" href="/public/apple-touch-icon.png">
<link rel="manifest" href="/manifest.webmanifest">
<meta name="apple-mobile-web-app-title" content="${esc(garageName || "Garage records")}">
<meta name="theme-color" content="#17181d">`;

// The garage's name in capitals, its first word apart, for example MY <span>GARAGE</span>.
export const nameMark = (garageName) => {
  const [first, ...rest] = String(garageName || "My Garage").toUpperCase().trim().split(/\s+/);
  return `${esc(first)}${rest.length ? ` <span>${esc(rest.join(" "))}</span>` : ""}`;
};

export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export const opt = (values, current, labels = {}) =>
  values.map((v) => `<option value="${esc(v)}"${String(v) === String(current ?? "") ? " selected" : ""}>${esc(labels[v] || v)}</option>`).join("");

// Who sees what. The same rules table (src/access.js) guards the server and builds this menu.
const NAV = [
  { group: "Main", items: [
    ["/", "Dashboard", "dashboard"],
    ["/customers", "Customers", "customers"],
  ] },
  { group: "Front desk", items: [
    ["/registrations", "Car registrations", "registrations"],
    ["/quotations", "Quotations", "quotations"],
    ["/invoices", "Invoices", "invoices"],
    ["/orders", "Orders", "front"],
    ["/release-notes", "Release notes", "releaseNotes"],
  ] },
  { group: "Workshop", items: [
    ["/job-cards", "Job cards", "jobCards"],
    ["/work-reports", "Work reports", "workReports"],
    ["/attendance", "Attendance", "attendance"],
    ["/parts", "Parts", "parts"],
    ["/stock-movements", "Stock movements", "stock"],
  ] },
  { group: "Money", items: [
    ["/payments", "Payments", "payments"],
    ["/debts", "Debts", "debts"],
    ["/expenses", "Expenses", "expenses"],
    ["/petty-cash", "Petty cash", "pettyCash"],
    ["/payroll", "Payroll", "payroll"],
    ["/reports", "Reports", "reports"],
    ["/approvals", "Approvals", "approvals"],
  ] },
  { group: "People", items: [
    ["/employees", "Employees", "employees"],
  ] },
  { group: "Support", items: [
    ["/settings", "Settings", "settings"],
  ] },
]; 

export async function layout(user, title, body, { wide = false, path = "/" } = {}) {
  const garageName = await setting("garage_name");
  const garagePhone = await setting("garage_phone");
  const isOn = (href) => href === "/" ? path === "/" : path === href || path.startsWith(`${href}/`);
  const nav = NAV.map(({ group, items }) => {
    const links = items.filter(([, , key]) => can(user.role, key));
    if (!links.length) return "";
    return `<div class="nav-group"><div class="nav-title">${esc(group)}</div>${links
      .map(([href, label]) => `<a href="${href}" class="${isOn(href) ? "on" : ""}"><span class="dot"></span>${esc(label)}</a>`).join("")}</div>`;
  }).join("");
  const gaps = [garagePhone ? "" : "phone number", (await setting("garage_kra_pin")) ? "" : "KRA PIN"].filter(Boolean);
  // The warning points to Settings, so it shows only to those who can open Settings.
  const missing = can(user.role, "settings") && gaps.length > 0;
  const initials = String(user.name || "?").split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · ${esc(garageName)}</title>
${iconLinks(garageName)}
<link rel="stylesheet" href="/public/app.css">
<style>@media print{.no-print,.side,.top{display:none!important}.main{margin:0!important}body{background:#fff}}</style></head><body class="app">
<aside class="side" id="side">
  <div class="logo-block">
    <img src="/public/logo.webp" alt="">
    <div><div class="lg-name">${nameMark(garageName)}</div><small>Garage records</small></div>
  </div>
  <div class="side-user">
    <div class="avatar">${esc(initials)}</div>
    <div><b>${esc(user.name)}</b><small>${esc(roleLabel(user.role))}</small></div>
  </div>
  <nav>${nav}</nav>
  <div class="side-foot">
    <form method="post" action="/logout"><button class="side-btn">Sign out</button></form>
    <a class="side-btn" href="/password" style="display:block;text-align:center;text-decoration:none;margin-top:6px">Change my password</a>
    <div class="side-note">${esc(garagePhone || garageName)}</div>
  </div>
</aside>
<div class="main">
  <header class="top">
    <button type="button" class="menu-btn" onclick="document.getElementById('side').classList.toggle('open')">☰</button>
    <div class="hello">
      <div class="eyebrow">${esc(title)}</div>
      <h1>Welcome back, ${esc(String(user.name).split(" ")[0])}</h1>
      <div class="muted">${esc(roleLabel(user.role))} · ${esc(longDate(today()))}</div>
    </div>
    <form method="get" action="/search" style="display:flex;gap:6px;align-items:center;margin-right:8px"><input name="q" placeholder="Search…" style="width:160px;padding:6px 8px;border:1px solid #ddd;border-radius:6px"><button class="btn ghost sm" type="submit">Go</button></form>
    <div class="spacer"></div>
    <div class="avatar big">${esc(initials)}</div>
  </header>
  <div class="wrap${wide ? " wide" : ""}">
    ${missing ? `<div class="warn">Set the garage ${esc(gaps.join(" and "))} in <a href="/settings">Settings</a> so ${gaps.length > 1 ? "they print" : "it prints"} on documents.</div>` : ""}
    ${body}
  </div>
</div>
<script>
window.VAT_RATE = ${await vatRate()};
function money(n){return (Number(n)||0).toLocaleString('en-KE',{minimumFractionDigits:2,maximumFractionDigits:2})}
function recalc(){
  const rows=[...document.querySelectorAll('#lines tbody tr')];
  const vatOn = document.querySelector('#docVat') ? document.querySelector('#docVat').checked : true;
  let sub=0, vat=0;
  rows.forEach((tr,i)=>{
    const q=parseFloat(tr.querySelector('.q')?.value)||0;
    const p=parseFloat(tr.querySelector('.p')?.value)||0;
    const amt=Math.round(q*p*100)/100;
    const taxable = vatOn && tr.querySelector('.v')?.value==='1';
    const lv = taxable ? Math.round(amt*VAT_RATE)/100 : 0;
    sub+=amt; vat+=lv;
    const cell=tr.querySelector('.amt'); if(cell) cell.textContent=money(amt);
    tr.querySelector('.idx').textContent=i+1;
  });
  const set=(id,v)=>{const el=document.getElementById(id); if(el) el.textContent=money(v)};
  set('tSub',sub); set('tVat',vat); set('tTot',Math.round((sub+vat)*100)/100);
}
function addLine(data){
  const tpl=document.getElementById('lineTpl'); if(!tpl) return;
  const tr=tpl.content.firstElementChild.cloneNode(true);
  if(data){ if(data.description) tr.querySelector('[name=description]').value=data.description;
    if(data.kind) tr.querySelector('[name=kind]').value=data.kind;
    if(data.qty!=null) tr.querySelector('.q').value=data.qty;
    if(data.price!=null) tr.querySelector('.p').value=data.price; }
  document.querySelector('#lines tbody').appendChild(tr); recalc();
}
document.addEventListener('input',e=>{ if(e.target.closest('#lines')) recalc(); });
document.addEventListener('change',e=>{ if(e.target.id==='docVat'){ recalc(); } });
document.addEventListener('DOMContentLoaded',recalc);
// One photo helper for every upload form: shrink to at most 1600 px and save as JPEG about 0.8.
async function shrinkPhoto(file){
  if(!file || !file.type || file.type.indexOf("image/") !== 0) throw new Error("Only image files can be uploaded.");
  const img = await new Promise((res,rej)=>{const i=new Image();i.onload=()=>res(i);i.onerror=()=>rej(new Error('Choose a photo file.'));i.src=URL.createObjectURL(file)});
  const max=1600, sc=Math.min(1, max/Math.max(img.width,img.height));
  const c=document.createElement('canvas'); c.width=Math.round(img.width*sc); c.height=Math.round(img.height*sc);
  c.getContext('2d').drawImage(img,0,0,c.width,c.height);
  return c.toDataURL('image/jpeg',0.82);
}
async function uploadPhoto(file){
  const data = await shrinkPhoto(file);
  const r = await fetch('/api/photo',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({data})});
  let j = {}; try { j = await r.json(); } catch {}
  if(!r.ok || !j.file) throw new Error(j.error || 'The photo could not be saved. Try again.');
  return j.file;
}
</script>
</body></html>`;
}

export function table(headers, rows, cls = "") {
  return `<div class="table-wrap"><table class="t ${cls}"><thead><tr>${headers.map((h) => `<th class="${/^(KES|Amount|Total|Qty|Ksh)/.test(h) ? "num" : ""}">${esc(h)}</th>`).join("")}</tr></thead>
<tbody>${rows.map((r) => `<tr>${r.map((c, i) => (typeof c === "object" && c !== null && !Array.isArray(c) ? `<td class="${c.cls || ""}">${c.html}</td>` : `<td class="${typeof c === "string" && /^[\d,.\-]+$/.test(c) && i > 0 ? "num" : ""}">${c === null || c === undefined ? "" : esc(c)}</td>`)).join("")}</tr>`).join("")}</tbody></table></div>`;
}

// One status colour for every page. Statuses are saved in lower case, so
// "sent", "Sent" and "SENT" must all give the same pill.
const STATUS_TONE = {
  draft: "draft", sent: "open", open: "open", approved: "approved", invoiced: "approved",
  registered: "approved", checked: "approved", done: "approved", released: "approved",
  paid: "paid", "part paid": "part", part: "part", void: "void", rejected: "void", cancelled: "void",
  unpaid: "open", waiting: "open", "waiting for order": "open", pending: "open", ordered: "part",
  "not ordered": "void", "not taken": "void", overdue: "void", expired: "draft", issued: "approved",
};
export function statusPill(s) {
  const raw = String(s ?? "").trim();
  if (!raw) return "";
  const tone = STATUS_TONE[raw.toLowerCase()] || "";
  const label = raw === raw.toLowerCase() ? raw.replace(/^./, (c) => c.toUpperCase()) : raw;
  return `<span class="pill ${tone}">${esc(label)}</span>`;
}

export const field = (name, label, value = "", attrs = "") =>
  `<div class="f"><label for="f_${name}">${esc(label)}</label><input id="f_${name}" name="${name}" value="${esc(value)}" ${attrs}></div>`;
export const area = (name, label, value = "", attrs = "") =>
  `<div class="f"><label for="f_${name}">${esc(label)}</label><textarea id="f_${name}" name="${name}" ${attrs}>${esc(value)}</textarea></div>`;
export const sel = (name, label, values, current, labels = {}) =>
  `<div class="f"><label for="f_${name}">${esc(label)}</label><select id="f_${name}" name="${name}">${opt(values, current, labels)}</select></div>`;

export function customerSelect(customerList, current, vehicleList = [], currentVehicle = null, vehMileage = 0) {
  return `<div class="row">
  <div class="f" style="flex:2"><label>Customer</label>
    <select name="customer_id"><option value="">— choose —</option>
    ${customerList.map((c) => `<option value="${c.id}"${c.id === Number(current) ? " selected" : ""}>${esc(c.name)}${c.phone ? ` · ${esc(c.phone)}` : ""}</option>`).join("")}
    </select><small><a href="/customers/new" target="_blank">Add a customer</a></small></div>
  <div class="f" style="flex:1"><label>Vehicle (registration)</label>
    <input name="reg_no" list="vehList" value="${esc(currentVehicle?.reg_no || "")}" placeholder="KXX 123X">
    <datalist id="vehList">${vehicleList.map((v) => `<option value="${esc(v.reg_no)}">${esc(v.make_model)}</option>`).join("")}</datalist></div>
  <div class="f" style="flex:1"><label>Make and model</label>
    <input name="make_model" value="${esc(currentVehicle?.make_model || "")}" placeholder="Toyota Probox, 2016"></div>
  <div class="f" style="flex:.6"><label>Mileage (km)</label>
    <input name="mileage" type="number" step="1" value="${esc(currentVehicle?.mileage || vehMileage || "")}"></div>
</div>`;
}

export async function lineEditor(lines, { vatOn = true } = {}) {
  const rate = await vatRate();
  const rowHtml = (l) => `<tr>
  <td class="idx">1</td>
  <td><input name="description" value="${esc(l?.description || "")}" placeholder="What was done or supplied"></td>
  <td style="width:110px"><select name="kind">${opt(["labour", "part", "sublet", "other"], l?.kind || "labour", { labour: "Labour", part: "Part", sublet: "Sublet", other: "Other" })}</select></td>
  <td style="width:80px"><input class="q" name="qty" type="number" step="0.01" value="${l?.qty ?? 1}"></td>
  <td style="width:120px"><input class="p" name="price" type="number" step="0.01" value="${l?.unit_price ?? ""}"></td>
  <td style="width:90px"><select class="v" name="vat">${opt(["1", "0"], String(l ? l.vat_on : 1), { "1": `${rate}%`, "0": "No VAT" })}</select></td>
  <td class="amt" style="width:110px">0.00</td>
  <td style="width:34px"><button type="button" class="del" title="Remove" onclick="this.closest('tr').remove();recalc()">×</button></td>
</tr>`;
  const init = lines?.length ? lines : [{ qty: 1, vat_on: 1 }, { qty: 1, vat_on: 1 }, { qty: 1, vat_on: 1 }];
  return `<table class="lines" id="lines"><thead><tr>
  <th>#</th><th>Description</th><th>Type</th><th>Qty</th><th>Unit price</th><th>VAT</th><th style="text-align:right">Amount</th><th></th>
</tr></thead><tbody>${init.map(rowHtml).join("")}</tbody></table>
<template id="lineTpl">${rowHtml({ qty: 1, vat_on: 1 })}</template>
<div class="actions" style="margin-top:8px"><button type="button" class="btn ghost sm" onclick="addLine()">+ Add line</button></div>
<div class="lines-foot"><div></div><div class="totbox">
  <div><span>Subtotal</span><b>KES <span id="tSub">0.00</span></b></div>
  <div><span>VAT</span><b>KES <span id="tVat">0.00</span></b></div>
  <div class="grand"><span>Total</span><b>KES <span id="tTot">0.00</span></b></div>
</div></div>`;
}

export async function vatToggle(doc = {}) {
  const on = doc.vat_on === 0 ? false : true;
  const rate = await vatRate();
  return `<div class="card" style="margin-bottom:12px">
  <label style="display:flex;gap:8px;align-items:center;font-size:15px"><input type="checkbox" id="docVat" name="vat_on" value="1" ${on ? "checked" : ""} style="width:18px;height:18px"> Charge VAT on this document (${rate}%)</label>
  <small>Prices are typed without VAT. Tick the box below to type them with VAT included; the system takes VAT out.</small>
  <label style="display:flex;gap:8px;align-items:center;margin-top:8px;font-weight:600"><input type="checkbox" name="prices_include_vat" value="1" style="width:16px;height:16px"> Prices I typed include VAT</label>
</div>`;
}

// Vehicle checklist. One list for the screen, the registration, the release note
// and the printed checklist the customer signs.
export const CHECK_ITEMS = [
  ["Documents and keys", ["Logbook or copy", "Insurance sticker", "Service book", "Keys (all)", "Remote or fob", "Spare key", "Locking wheel nuts"]],
  ["Outside the car", ["Number plates", "Windscreen and glass", "Mirrors", "Wipers", "Headlights and fog lights", "Side lights", "Tail lights and brake lights", "Indicators", "Body panels and paint", "Tyres and tread", "Exhaust (muffler)", "Spare wheel", "Jack and wheel spanner"]],
  ["Inside the car", ["Seats and upholstery", "Seat belts", "Floor mats", "Radio or player", "Speakers", "Dashboard lights", "Air conditioning", "Horn", "Windows and switches", "Windscreen washer"]],
  ["Under the bonnet", ["Battery and terminals", "Engine oil level", "Coolant level", "Brake fluid", "Power steering fluid", "Washer fluid", "Belts and hoses"]],
  ["Items in the car", ["Tools and toolkit", "Fire extinguisher", "First aid kit", "Warning triangle", "Phone charger or cables", "Sunglasses and small items"]],
];

// Fuel gauge level, as the workshop pictures show it.
export const FUEL_LEVELS = ["Empty", "Quarter", "Half", "Three quarters", "Full"];

// A checklist line says if the part is there, and, for a part, how it looks.
// Papers and loose items only need present / not present.
export const CONDITION_GROUPS = ["Outside the car", "Inside the car", "Under the bonnet"];
export const CONDITION_LEVELS = ["Good", "Fair", "Poor"];

// The list of items as a table with a Present and a Condition picker.
// The order of the repeated fields is the order of the items below.
export function checklistEditor(items = {}) {
  let i = -1;
  return CHECK_ITEMS.map(([group, list]) => {
    const withCondition = CONDITION_GROUPS.includes(group);
    const rows = list.map((item) => {
      i += 1;
      const saved = items[item] || {};
      const present = saved.present === "No" ? "No" : "Yes";
      const condition = saved.condition || "";
      const html = `<tr><td>${esc(item)}</td>
        <td><select name="present_${i}"><option value="Yes"${present === "Yes" ? " selected" : ""}>Yes</option><option value="No"${present === "No" ? " selected" : ""}>No</option></select>
        <input type="hidden" name="item" value="${esc(item)}"></td>
        ${withCondition ? `<td><select name="cond_${i}">${opt(["", ...CONDITION_LEVELS], condition, { "": "— not checked —" })}</select></td>` : ""}</tr>`;
      return html;
    }).join("");
    return `<div style="flex:1 1 100%"><div class="muted" style="font-weight:700;margin:10px 0 4px">${esc(group)}</div>
      <div class="table-wrap"><table class="t"><thead><tr><th>Item</th><th style="width:110px">Present</th>${withCondition ? `<th style="width:150px">Condition</th>` : ""}</tr></thead>
      <tbody>${rows}</tbody></table></div></div>`;
  }).join("");
}

export function checklistBoxes(checked = []) {
  const on = new Set(checked);
  return CHECK_ITEMS.map(([group, items]) => `<div class="f"><label>${esc(group)}</label>
    ${items.map((it) => `<label style="display:flex;gap:8px;align-items:center;font-weight:400;margin:2px 0"><input type="checkbox" name="check" value="${esc(it)}" ${on.has(it) ? "checked" : ""} style="width:16px;height:16px"> ${esc(it)}</label>`).join("")}
  </div>`).join("");
}
