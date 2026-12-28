// Car registration (the first paper for every car) and the vehicle checklist.
import { nextDayNumber } from "./db.js";
import * as Q from "./dbx.js";
import * as L from "./lib.js";
import { layout, table, esc, field, area, statusPill, checklistEditor, CHECK_ITEMS, FUEL_LEVELS, CONDITION_GROUPS } from "./views.js";
import { BRANDS } from "./brands.js";
import { S, N, go, customers, vehicles, addCustomerCode, upsertVehicle } from "./util.js";
import { can } from "./access.js";

const show = (p, msg, err) => go(p, msg, err);
const canChange = (user) => can(user.role, "front");

/* ---------------- registration list ---------------- */


/* ---------------- registration form ---------------- */

// One form for a new car and for correcting a saved one. The code never changes.
async function registrationFormPage({ action, doc, veh, extra = {}, custId, submitLabel }, ctx) {
  const brands = Object.keys(BRANDS).sort((a, b) => a.localeCompare(b));
  const brand = extra.brand || veh?.brand || "Toyota";
  const model = extra.model || veh?.model || "";
  const year = extra.year || veh?.year || "";
  const color = extra.color || veh?.color || "";
  const known = Object.prototype.hasOwnProperty.call(BRANDS, brand);
  const modelList = BRANDS[brand] || [];
  const cur = await L.customer(custId);
  const isCompany = extra.customer_type ? extra.customer_type === "company" : !!cur?.is_business;
  const list = await customers();
  const opts = (rows, pick) => rows.map((c) => `<option value="${c.id}"${c.id === Number(pick) ? " selected" : ""}>${esc(c.name)}${c.phone ? ` · ${esc(c.phone)}` : ""}</option>`).join("");
  const brandsHtml = brands.map((b) => `<option value="${esc(b)}"${b === brand ? " selected" : ""}>${esc(b)}</option>`).join("");
  const modelsHtml = modelList.length ? `<option value="">— choose model —</option>${modelList.map((m) => `<option value="${esc(m)}"${m === model ? " selected" : ""}>${esc(m)}</option>`).join("")}` : "";
  const otherBrand = brand && !known;
  const otherModel = model && !modelList.includes(model);
  const main = `<form method="post" action="${esc(action)}">
    <div class="card"><h2>Car and customer</h2>
      <p class="muted">${doc
        ? `Code ${esc(doc.number)} stays with this car. Correct a wrong number plate, customer or car detail here.`
        : "The car gets a code for today, like CR-20261210-01: the date, then its place among the cars that came in that day. The code follows the job."}</p>
      <div class="row">
        ${doc ? `<div class="f"><label>Code</label><input value="${esc(doc.number)}" disabled></div>` : field("doc_date", "Date received", L.today(), 'type="date" required')}
        ${field("reg_no", "Registration number", veh?.reg_no || "", 'required placeholder="KDA 123X"')}
      </div>
      <div class="row">
        <div class="f" style="flex:1.2"><label for="f_brand">Brand</label><select id="f_brand" name="brand">${brandsHtml}<option value="__other"${otherBrand ? " selected" : ""}>Other brand</option></select></div>
        <div class="f" id="brandOther" style="display:${otherBrand ? "" : "none"}"><label for="f_brand_other">Type the brand</label><input id="f_brand_other" name="brand_other" value="${esc(otherBrand ? brand : "")}"></div>
        <div class="f" style="flex:1.2"><label for="f_model">Model</label><select id="f_model" name="model" required>${modelsHtml}<option value="__other"${otherModel ? " selected" : ""}>Other model</option></select></div>
        <div class="f" id="modelOther" style="display:${otherModel ? "" : "none"}"><label for="f_model_other">Type the model</label><input id="f_model_other" name="model_other" value="${esc(otherModel ? model : "")}"></div>
      </div>
      <div class="row">${field("year", "Year of make", year, 'placeholder="2016"')}${field("color", "Colour", color)}${field("mileage", "Mileage in (km)", veh?.mileage || "", 'type="number" step="1"')}</div>
    </div>
    <div class="card"><h2>Who is the car for?</h2>
      <p class="muted">Choose individual or company, then pick a name on record or type a new one. A name is not required; a car with no name is a walk-in.</p>
      <div class="row">
        <div class="f" style="flex:0 0 200px"><label>Customer type</label>
          <label style="display:flex;gap:8px;align-items:center;font-weight:400"><input type="radio" name="customer_type" value="individual"${isCompany ? "" : " checked"} style="width:16px;height:16px"> Individual</label>
          <label style="display:flex;gap:8px;align-items:center;font-weight:400"><input type="radio" name="customer_type" value="company"${isCompany ? " checked" : ""} style="width:16px;height:16px"> Company</label>
        </div>
        <div class="f" style="flex:2"><label for="f_customer_id">Individual on record</label>
          <select id="f_customer_id" name="customer_id"><option value="">— none —</option>${opts(list.filter((c) => !c.is_business), isCompany ? "" : custId)}</select>
          <small>Leave blank for a walk-in.</small></div>
        <div class="f" style="flex:2"><label for="f_company_id">Company on record</label>
          <select id="f_company_id" name="company_id"><option value="">— none —</option>${opts(list.filter((c) => c.is_business), isCompany ? custId : "")}</select></div>
      </div>
      <div class="row" id="blockIndividual" style="display:${isCompany ? "none" : ""}">
        ${field("customer_name", "New individual name (optional)", "")}
        ${field("phone", "Phone", isCompany ? "" : cur?.phone || "")}
      </div>
      <div class="row" id="blockCompany" style="display:${isCompany ? "" : "none"}">
        ${field("company_name", "New company name (optional)", "")}
        ${field("organisation", "Organisation", extra.organisation || veh?.organisation || "")}
        ${field("driver", "Driver's name", extra.driver || veh?.driver || "")}
      </div>
      <p class="muted"><a href="/customers/new" target="_blank">Add a customer with phone, KRA PIN and address</a>.</p>
      ${area("note", "Notes", doc?.note || "")}
    </div>
    <div class="actions"><button class="btn gold">${esc(submitLabel)}</button><a class="btn ghost" href="${doc ? `/registrations/${doc.id}` : "/registrations"}">Cancel</a></div>
  </form>
  <script>
  const MODELS = ${JSON.stringify(BRANDS)};
  const brandSel = document.getElementById('f_brand');
  const modelSel = document.getElementById('f_model');
  const otherBrand = document.getElementById('brandOther');
  const otherModel = document.getElementById('modelOther');
  function toggleModel() { otherModel.style.display = modelSel.value === '__other' ? '' : 'none'; }
  function fillModels(keep) {
    const list = MODELS[brandSel.value] || [];
    let html = list.map(function (m) { return '<option value="' + m + '">' + m + '</option>'; }).join('') + '<option value="__other">Other model</option>';
    if (!keep) html = '<option value="">— choose model —</option>' + html;
    modelSel.innerHTML = html;
    if (keep) modelSel.value = keep;
    if (!list.length && !keep) modelSel.value = '__other';
    toggleModel();
  }
  const keepModel = ${JSON.stringify(model)};
  brandSel.addEventListener('change', function () { otherBrand.style.display = brandSel.value === '__other' ? '' : 'none'; fillModels(); });
  modelSel.addEventListener('change', toggleModel);
  fillModels(keepModel);
  const radios = document.querySelectorAll('input[name=customer_type]');
  function toggleType() {
    const company = document.querySelector('input[name=customer_type]:checked').value === 'company';
    document.getElementById('blockIndividual').style.display = company ? 'none' : '';
    document.getElementById('blockCompany').style.display = company ? '' : 'none';
  }
  radios.forEach(function (r) { r.addEventListener('change', toggleType); });
  toggleType();
  </script>`;
  return main;
}

async function registrationForm(req, ctx) {
  const main = await registrationFormPage({ action: "/registrations", submitLabel: "Register the car" }, ctx);
  return new Response(await layout(ctx.user, "Register a car", main), { headers: { "content-type": "text/html; charset=utf-8" } });
}

async function registrationEdit(req, ctx) {
  const id = Number(ctx.params[0]);
  const d = await L.getDoc(id, "intake");
  if (!d) return show("/registrations", "", "Registration not found.");
  if (!canChange(ctx.user)) return show(`/registrations/${id}`, "", "Your login cannot change a registration.");
  let extra = {};
  try { extra = JSON.parse(d.extra || "{}") || {}; } catch { extra = {}; }
  const main = `<div class="card"><h2>Correct this registration</h2>
    <p class="muted">This fixes the saved paper. It does not make a new code and it does not touch a quotation or invoice already made for this car.</p></div>
    ${await registrationFormPage({ action: `/registrations/${id}/edit`, doc: d, veh: await L.vehicle(d.vehicle_id), extra, custId: d.customer_id, submitLabel: "Save the correction" }, ctx)}`;
  return new Response(await layout(ctx.user, `Correct ${d.number}`, main), { headers: { "content-type": "text/html; charset=utf-8" } });
}

/* ---------------- registration page ---------------- */

async function registrationShow(req, ctx) {
  const d = await L.getDoc(Number(ctx.params[0]), "intake");
  if (!d) return show("/registrations", "", "Registration not found.");
  const c = (await L.customer(d.customer_id)) || {};
  const v = (await L.vehicle(d.vehicle_id)) || {};
  let extra = {};
  try { extra = JSON.parse(d.extra || "{}") || {}; } catch { extra = {}; }
  const quotes = await Q.all("SELECT * FROM docs WHERE kind='quotation' AND vehicle_id=? ORDER BY id DESC LIMIT 10", d.vehicle_id || 0);
  const lists = await Q.all("SELECT * FROM docs WHERE kind='checklist' AND vehicle_id=? ORDER BY id DESC LIMIT 10", d.vehicle_id || 0);
  const row = (k, val) => `<tr><td class="muted">${esc(k)}</td><td>${esc(val || "—")}</td></tr>`;
  const main = `<div class="grid g2">
    <div class="card"><h2>${esc(d.number)}</h2>
      <p><b>${esc(v.reg_no || "—")}</b> · ${esc(v.make_model || "—")}</p>
      <p>${esc(c.name || "Individual")}${extra.organisation ? ` · ${esc(extra.organisation)}` : ""}</p>
      <p>Received ${L.longDate(d.doc_date)}${extra.driver ? ` · Driver: ${esc(extra.driver)}` : ""}</p>
      <div class="actions">
        <a class="btn gold" href="/quotations/new?customer=${d.customer_id || ""}&vehicle=${d.vehicle_id || ""}&intake=${d.id}">Make a quotation</a>
        ${canChange(ctx.user) ? `<a class="btn ghost" href="/registrations/${d.id}/edit">Correct details</a>` : ""}
        <a class="btn ghost" href="/checklists/new?vehicle=${d.vehicle_id || ""}&customer=${d.customer_id || ""}">${lists.length ? "Another checklist" : "Add a checklist"}</a>
        <a class="btn ghost" href="/registrations/new">Register another car</a>
      </div>
      <p class="muted" style="margin-top:12px">Step 1: register the car. Step 2: quotation. Step 3: invoice. The code stays with this job.</p>
    </div>
    <div class="card"><h2>Car details</h2><table class="t"><tbody>
      ${row("Brand", extra.brand)}${row("Model", extra.model)}${row("Year", extra.year)}${row("Colour", extra.color)}
      ${row("Customer type", extra.customer_type === "company" ? "Company" : "Individual")}
      ${row("Organisation", extra.organisation)}${row("Driver", extra.driver)}${row("Mileage in", d.mileage ? `${L.fmt0(d.mileage)} km` : "")}${row("Notes", d.note)}
    </tbody></table></div>
  </div>
  <div class="grid g2">
    <div class="card"><h2>Checklists</h2>
      ${lists.length ? `<p class="muted">Each checklist is printed and signed by the customer.</p><ul>${lists.map((x) => `<li><a href="/checklists/${x.id}">${esc(x.number)}</a> · ${L.longDate(x.doc_date)}</li>`).join("")}</ul>` : `<p class="muted">No checklist yet. Use <b>Add a checklist</b> above. That is fine for a small fix.</p>`}
    </div>
    <div class="card"><h2>Quotations for this car</h2>${quotes.length ? table(["Number", "Date", "Total", "Status"], quotes.map((x) => [{ html: `<a href="/quotations/${x.id}">${esc(x.number)}</a>` }, L.longDate(x.doc_date), L.fmt(x.total), { html: statusPill(x.status) }])) : `<p class="muted">No quotation yet.</p>`}</div>
  </div>`;
  return new Response(await layout(ctx.user, d.number, main), { headers: { "content-type": "text/html; charset=utf-8" } });
}

/* ---------------- saving ---------------- */

// Read the car and customer fields the same way for a new car and for a correction.
function readRegistration(f) {
  const type = S(f, "customer_type") === "company" ? "company" : "individual";
  const brand = S(f, "brand") === "__other" ? S(f, "brand_other").trim() : S(f, "brand");
  const model = S(f, "model") === "__other" ? S(f, "model_other").trim() : S(f, "model");
  return {
    type,
    reg: S(f, "reg_no").toUpperCase().replace(/\s+/g, " ").trim(),
    brand, model,
    year: S(f, "year").trim(),
    color: S(f, "color").trim(),
    mileage: N(f, "mileage"),
    driver: type === "company" ? S(f, "driver") : "",
    organisation: S(f, "organisation"),
    note: S(f, "note"),
    phone: S(f, "phone"),
    pick: Number(f.get(type === "company" ? "company_id" : "customer_id")) || 0,
    newName: type === "company" ? S(f, "company_name") : S(f, "customer_name"),
  };
}

// A name on record, a new name, or a walk-in. Returns the customer id.
async function resolveCustomer(r) {
  if (r.newName) {
    const info = await Q.run("INSERT INTO customers (name, phone, is_business, note) VALUES (?,?,?,?)", r.newName, r.phone, r.type === "company" ? 1 : 0, "Added at car registration");
    const id = Number(info.id);
    await addCustomerCode(id);
    return id;
  }
  if (r.pick) return r.pick;
  let walk = await Q.get("SELECT * FROM customers WHERE name='Individual' ORDER BY id LIMIT 1");
  if (!walk) {
    const info = await Q.run("INSERT INTO customers (name) VALUES ('Individual')");
    await addCustomerCode(Number(info.id));
    walk = { id: Number(info.id) };
  }
  return walk.id;
}

async function saveRegistration(ctx) {
  return (async () => {
    const f = await ctx.req.formData();
    const docDate = S(f, "doc_date") || L.today();
    const r = readRegistration(f);
    if (!r.reg) return show("/registrations/new", "", "Enter the car registration number.");
    const id = await Q.tx(async () => {
      const cust = await resolveCustomer(r);
      const organisation = r.type === "company" ? r.organisation || r.newName || (await L.customer(cust))?.name || "" : "";
      const make = [r.brand, r.model, r.year].filter(Boolean).join(" ");
      const old = await Q.get("SELECT * FROM vehicles WHERE reg_no=?", r.reg);
      let vid;
      if (old) {
        await Q.run("UPDATE vehicles SET brand=?, model=?, year=?, color=?, organisation=?, driver=?, make_model=CASE WHEN ?<>'' THEN ? ELSE make_model END, mileage=CASE WHEN ? > 0 THEN ? ELSE mileage END, customer_id=? WHERE id=?", r.brand, r.model, r.year, r.color, organisation, r.driver, make, make, r.mileage, r.mileage, cust, old.id);
        vid = old.id;
      } else {
        const info = await Q.run("INSERT INTO vehicles (reg_no, make_model, mileage, customer_id, brand, model, year, color, organisation, driver) VALUES (?,?,?,?,?,?,?,?,?,?)", r.reg, make, r.mileage, cust, r.brand, r.model, r.year, r.color, organisation, r.driver);
        vid = Number(info.id);
      }
      const id = await L.createDoc("intake", {
        number: await nextDayNumber("intake", "CR", docDate), doc_date: docDate, customer_id: cust, vehicle_id: vid,
        mileage: r.mileage, note: r.note, status: "registered", user_id: ctx.user.id,
        extra: { brand: r.brand, model: r.model, year: r.year, color: r.color, organisation, driver: r.driver, customer_type: r.type },
      }, []);
      await L.log(ctx.user, "intake", id, "create", null, { number: (await L.getDoc(id, "intake")).number, reg_no: r.reg });
      return id;
    });
    return show(`/registrations/${id}`, "Car registered. The code follows this job.");
  })();
}

async function saveRegistrationEdit(ctx) {
  return (async () => {
    const id = Number(ctx.params[0]);
    const d = await L.getDoc(id, "intake");
    if (!d) return show("/registrations", "", "Registration not found.");
    if (!canChange(ctx.user)) return show(`/registrations/${id}`, "", "Your login cannot change a registration.");
    const f = await ctx.req.formData();
    const r = readRegistration(f);
    if (!r.reg) return show(`/registrations/${id}/edit`, "", "Enter the car registration number.");
    const clash = await Q.get("SELECT * FROM vehicles WHERE reg_no=?", r.reg);
    if (clash && clash.id !== d.vehicle_id) return show(`/registrations/${id}/edit`, "", `Another car already uses ${r.reg}.`);
    let extra = {};
    try { extra = JSON.parse(d.extra || "{}") || {}; } catch { extra = {}; }
    const oldV = (await L.vehicle(d.vehicle_id)) || {};
    await Q.tx(async () => {
      const cust = await resolveCustomer(r);
      const organisation = r.type === "company" ? r.organisation || r.newName || (await L.customer(cust))?.name || "" : "";
      const make = [r.brand, r.model, r.year].filter(Boolean).join(" ") || (await L.vehicle(d.vehicle_id))?.make_model || "";
      if (d.vehicle_id) {
        await Q.run("UPDATE vehicles SET reg_no=?, brand=?, model=?, year=?, color=?, organisation=?, driver=?, make_model=?, mileage=CASE WHEN ? > 0 THEN ? ELSE mileage END, customer_id=? WHERE id=?", r.reg, r.brand, r.model, r.year, r.color, organisation, r.driver, make, r.mileage, r.mileage, cust, d.vehicle_id);
      }
      const newExtra = { ...extra, brand: r.brand, model: r.model, year: r.year, color: r.color, organisation, driver: r.driver, customer_type: r.type };
      await Q.run("UPDATE docs SET customer_id=?, mileage=?, note=?, extra=?, updated_at=datetime('now') WHERE id=? AND kind='intake'", cust, r.mileage, r.note, JSON.stringify(newExtra), id);
      await L.log(ctx.user, "intake", id, "edit",
        { reg_no: oldV.reg_no, make_model: oldV.make_model, customer_id: d.customer_id, note: d.note },
        { reg_no: r.reg, make_model: make, customer_id: cust, note: r.note });
    });
    return show(`/registrations/${id}`, "Registration corrected. The code did not change.");
  })();
}

/* ---------------- vehicle checklist ---------------- */

// A saved checklist keeps one line for each item: is it there, and how does it look.
function itemsOf(d) {
  const extra = extraOf(d);
  if (extra.items && typeof extra.items === "object") return extra.items;
  const items = {};
  for (const name of Array.isArray(extra.checklist) ? extra.checklist : []) items[name] = { present: "Yes", condition: "" };
  return items;
}

function extraOf(d) {
  try { return JSON.parse(d?.extra || "{}") || {}; } catch { return {}; }
}

function readItems(f) {
  const items = {};
  f.getAll("item").map(String).forEach((name, i) => {
    const present = S(f, `present_${i}`) === "No" ? "No" : "Yes";
    const condition = S(f, `cond_${i}`);
    items[name] = { present, condition: ["Good", "Fair", "Poor"].includes(condition) ? condition : "" };
  });
  return items;
}

async function checklistPage({ action, d, v, extra = {}, submitLabel }, ctx) {
  const items = d ? itemsOf(d) : {};
  const vid = d?.vehicle_id || v?.id || 0;
  const custId = d?.customer_id || v?.customer_id || 0;
  const custList = await customers();
  const vehicleList = await vehicles();
  const fuel = extra.fuel || "Half";
  const main = `<form method="post" action="${esc(action)}">
    <input type="hidden" name="vehicle_id" value="${vid || ""}">
    <div class="card"><h2>${d ? `Checklist ${esc(d.number)}` : "The car"}</h2>
      <p class="muted">Mark each item present or not present. For a part, also pick its condition. The printed page shows both, and the customer signs it.</p>
      <div class="row">${field("doc_date", "Date checked", d?.doc_date || L.today(), 'type="date" required')}
        ${field("reg_no", "Registration number", v?.reg_no || "", 'required list="chkCars" placeholder="KDA 123X"')}</div>
      <datalist id="chkCars">${vehicleList.map((x) => `<option value="${esc(x.reg_no)}">${esc(x.make_model)}</option>`).join("")}</datalist>
      <div class="row">${field("make_model", "Make and model", v?.make_model || "")}${field("color", "Colour", v?.color || "")}${field("chassis", "Chassis or VIN", extra.chassis || "")}</div>
      <div class="row">${field("mileage", "Mileage (km)", d?.mileage || v?.mileage || "", 'type="number" step="1"')}
        <div class="f"><label for="f_fuel">Fuel level</label><select id="f_fuel" name="fuel">${FUEL_LEVELS.map((x) => `<option value="${esc(x)}"${x === fuel ? " selected" : ""}>${esc(x)}</option>`).join("")}</select></div>
        <div class="f" style="flex:2"><label for="f_customer_id">Customer</label>
          <select id="f_customer_id" name="customer_id"><option value="">— walk-in —</option>${custList.map((c) => `<option value="${c.id}"${c.id === Number(custId) ? " selected" : ""}>${esc(c.name)}${c.phone ? ` · ${esc(c.phone)}` : ""}</option>`).join("")}</select></div>
      </div>
    </div>
    <div class="card"><h2>What is in the car</h2>${checklistEditor(items)}</div>
    <div class="card"><h2>Damage, marks and comments</h2>
      ${area("damage", "Damage, scratches, dents or missing items", extra.damage || "", 'placeholder="Left front door: small dent. Rear tyre: worn."')}
      ${area("comments", "Other comments", extra.comments || "")}
      ${field("performed_by", "Checked by", extra.performed_by || ctx.user.name)}
    </div>
    <div class="actions"><button class="btn gold">${esc(submitLabel)}</button>
      <a class="btn ghost" href="${d ? `/checklists/${d.id}` : "/checklists"}">Cancel</a></div>
  </form>`;
  return new Response(await layout(ctx.user, d ? `Edit ${d.number}` : "Vehicle checklist", main), { headers: { "content-type": "text/html; charset=utf-8" } });
}

async function checklistForm(req, ctx) {
  const vid = Number(ctx.url.searchParams.get("vehicle")) || 0;
  return await checklistPage({ action: "/checklists", v: (await L.vehicle(vid)) || {} }, ctx);
}

async function checklistEdit(req, ctx) {
  const d = await L.getDoc(Number(ctx.params[0]), "checklist");
  if (!d) return show("/checklists", "", "Checklist not found.");
  if (!canChange(ctx.user)) return show(`/checklists/${d.id}`, "", "Your login cannot change a checklist.");
  return await checklistPage({ action: `/checklists/${d.id}/edit`, d, v: (await L.vehicle(d.vehicle_id)) || {}, extra: extraOf(d), submitLabel: "Save the checklist" }, ctx);
}

async function saveChecklist(ctx) {
  return (async () => {
    const f = await ctx.req.formData();
    const docDate = S(f, "doc_date") || L.today();
    let cust = Number(f.get("customer_id")) || 0;
    let vid = Number(f.get("vehicle_id")) || 0;
    if (!vid) vid = await upsertVehicle(f, cust);
    if (!vid) return show("/checklists/new", "", "Enter the car registration number.");
    if (!cust) cust = (await L.vehicle(vid))?.customer_id || 0;
    if (cust) await Q.run("UPDATE vehicles SET customer_id=? WHERE id=? AND (customer_id IS NULL OR customer_id=0)", cust, vid);
    const items = readItems(f);
    const extra = {
      items,
      fuel: S(f, "fuel"),
      color: S(f, "color"),
      chassis: S(f, "chassis"),
      damage: S(f, "damage"),
      comments: S(f, "comments"),
      performed_by: S(f, "performed_by") || ctx.user.name,
    };
    const mileage = N(f, "mileage");
    const id = await Q.tx(async () => {
      const id = await L.createDoc("checklist", {
        number: await nextDayNumber("checklist", "CL", docDate), doc_date: docDate, customer_id: cust || null, vehicle_id: vid,
        mileage, note: S(f, "comments"), status: "checked", user_id: ctx.user.id, extra,
      }, []);
      await L.log(ctx.user, "checklist", id, "create", null, { vehicle_id: vid, items: Object.keys(items).length });
      return id;
    });
    return show(`/checklists/${id}`, "Checklist saved. Print it for the customer to sign.");
  })();
}

async function saveChecklistEdit(ctx) {
  return (async () => {
    const id = Number(ctx.params[0]);
    const d = await L.getDoc(id, "checklist");
    if (!d) return show("/checklists", "", "Checklist not found.");
    if (!canChange(ctx.user)) return show(`/checklists/${id}`, "", "Your login cannot change a checklist.");
    const f = await ctx.req.formData();
    const docDate = S(f, "doc_date") || d.doc_date || L.today();
    let cust = Number(f.get("customer_id")) || d.customer_id || 0;
    let vid = d.vehicle_id || 0;
    const reg = S(f, "reg_no").toUpperCase().replace(/\s+/g, " ").trim();
    if (reg) {
      const clash = await Q.get("SELECT * FROM vehicles WHERE reg_no=?", reg);
      if (clash && clash.id !== vid) return show(`/checklists/${id}/edit`, "", `Another car already uses ${reg}.`);
    }
    if (!vid) vid = await upsertVehicle(f, cust);
    if (!vid) return show(`/checklists/${id}/edit`, "", "Enter the car registration number.");
    if (!cust) cust = (await L.vehicle(vid))?.customer_id || 0;
    if (cust) await Q.run("UPDATE vehicles SET customer_id=? WHERE id=? AND (customer_id IS NULL OR customer_id=0)", cust, vid);
    const make = S(f, "make_model");
    const miles = N(f, "mileage");
    const color = S(f, "color");
    if (vid) {
      await Q.run("UPDATE vehicles SET reg_no=CASE WHEN ?<>'' THEN ? ELSE reg_no END, make_model=CASE WHEN ?<>'' THEN ? ELSE make_model END, color=CASE WHEN ?<>'' THEN ? ELSE color END, mileage=CASE WHEN ? > 0 THEN ? ELSE mileage END, customer_id=COALESCE(?, customer_id) WHERE id=?", reg, reg, make, make, color, color, miles, miles, cust || null, vid);
    }
    let extra = {};
    try { extra = JSON.parse(d.extra || "{}") || {}; } catch { extra = {}; }
    const items = readItems(f);
    const newExtra = {
      ...extra,
      items,
      fuel: S(f, "fuel"),
      color: S(f, "color"),
      chassis: S(f, "chassis"),
      damage: S(f, "damage"),
      comments: S(f, "comments"),
      performed_by: S(f, "performed_by") || extra.performed_by || ctx.user.name,
    };
    await Q.run("UPDATE docs SET doc_date=?, customer_id=?, vehicle_id=?, mileage=?, note=?, extra=?, updated_at=datetime('now') WHERE id=? AND kind='checklist'", docDate, cust || null, vid, miles || d.mileage, S(f, "comments"), JSON.stringify(newExtra), id);
    await L.log(ctx.user, "checklist", id, "edit", null, { items: Object.keys(items).length });
    return show(`/checklists/${id}`, "Checklist corrected.");
  })();
}

async function checklistShow(req, ctx) {
  const d = await L.getDoc(Number(ctx.params[0]), "checklist");
  if (!d) return show("/registrations", "", "Checklist not found.");
  const v = (await L.vehicle(d.vehicle_id)) || {};
  const c = (await L.customer(d.customer_id)) || {};
  let extra = {};
  try { extra = JSON.parse(d.extra || "{}") || {}; } catch { extra = {}; }
  const items = itemsOf(d);
  const regDoc = await Q.get("SELECT id FROM docs WHERE kind='intake' AND vehicle_id=? ORDER BY id DESC LIMIT 1", d.vehicle_id || 0);
  const main = `<div class="grid g2">
    <div class="card"><h2>${esc(d.number)}</h2>
      <p><b>${esc(v.reg_no || "—")}</b> · ${esc(v.make_model || "—")}</p>
      <p>${esc(c.name || "Individual")} · checked ${L.longDate(d.doc_date)} by ${esc(extra.performed_by || "—")}</p>
      <p class="muted">${esc(extra.fuel || "—")} tank · ${d.mileage ? `${L.fmt0(d.mileage)} km` : "mileage not given"}</p>
      <div class="actions">
        <a class="btn gold" href="/doc/checklist/${d.id}" target="_blank">Print for signature</a>
        ${canChange(ctx.user) ? `<a class="btn ghost" href="/checklists/${d.id}/edit">Edit checklist</a>` : ""}
        <a class="btn ghost" href="/checklists/new?vehicle=${d.vehicle_id || ""}&customer=${d.customer_id || ""}">Add another checklist</a>
        ${regDoc ? `<a class="btn ghost" href="/registrations/${regDoc.id}">Back to the registration</a>` : ""}
      </div>
      <p class="muted" style="margin-top:12px">The printed page has a place for the customer to sign and confirm the condition of the car.</p>
    </div>
    <div class="card"><h2>Items on the checklist</h2>
      ${CHECK_ITEMS.map(([group, list]) => {
        const withCondition = CONDITION_GROUPS.includes(group);
        return `<div class="muted" style="font-weight:700;margin:10px 0 4px">${esc(group)}</div>
        <div class="table-wrap"><table class="t"><thead><tr><th>Item</th><th style="width:90px">Present</th>${withCondition ? `<th style="width:110px">Condition</th>` : ""}</tr></thead>
        <tbody>${list.map((it) => {
          const saved = items[it] || {};
          const present = saved.present === "No" ? "No" : "Yes";
          const cond = withCondition ? (saved.condition || "—") : "";
          return `<tr><td>${esc(it)}</td><td>${esc(present)}</td>${withCondition ? `<td>${esc(cond)}</td>` : ""}</tr>`;
        }).join("")}</tbody></table></div>`;
      }).join("")}
      ${extra.damage ? `<p style="margin-top:10px"><b>Damage and marks</b><br>${esc(extra.damage).replace(/\n/g, "<br>")}</p>` : ""}
      ${extra.comments ? `<p><b>Comments</b><br>${esc(extra.comments).replace(/\n/g, "<br>")}</p>` : ""}
    </div>
  </div>`;
  return new Response(await layout(ctx.user, `Checklist ${d.number}`, main), { headers: { "content-type": "text/html; charset=utf-8" } });
}

export const registrationRoutes = [
  ["GET", /^\/registrations\/new$/, registrationForm],
  ["POST", /^\/registrations$/, (req, ctx) => saveRegistration({ ...ctx, req })],
  ["GET", /^\/registrations\/(\d+)$/, registrationShow],
  ["GET", /^\/registrations\/(\d+)\/edit$/, registrationEdit],
  ["POST", /^\/registrations\/(\d+)\/edit$/, (req, ctx) => saveRegistrationEdit({ ...ctx, req })],
  ["GET", /^\/checklists\/new$/, checklistForm],
  ["POST", /^\/checklists$/, (req, ctx) => saveChecklist({ ...ctx, req })],
  ["GET", /^\/checklists\/(\d+)$/, checklistShow],
  ["GET", /^\/checklists\/(\d+)\/edit$/, checklistEdit],
  ["POST", /^\/checklists\/(\d+)\/edit$/, (req, ctx) => saveChecklistEdit({ ...ctx, req })],
];
