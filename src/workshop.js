// Workshop and store: job cards, work reports, parts and expenses.
import { nextJobNumber, PHOTO_DIR, PHOTOS_ON } from "./db.js";
import * as Q from "./dbx.js";
import * as L from "./lib.js";
import { layout, esc, opt, field, area, sel, customerSelect, table } from "./views.js";
import { S, N, go, upsertVehicle, customers, vehicles, partsList, usersList } from "./util.js";
import { BRANDS } from "./brands.js";
import { PART_NAMES } from "./part-catalog.js";
import { join } from "node:path";
import { ROOT_DIR } from "./paths.js";
import { can } from "./access.js";
import { waitingSpends, landSpend } from "./petty.js";

const html = (s) => new Response(s, { headers: { "content-type": "text/html; charset=utf-8" } });

async function addStock(partId, qty, unitCost, reason, ref, userId) {
  const p = await Q.get("SELECT * FROM parts WHERE id=?", partId);
  if (!p) return;
  await Q.tx(async () => {
    await Q.run("UPDATE parts SET stock = stock + ? WHERE id=?", qty, partId);
    await Q.run("INSERT INTO stock_moves (part_id, qty, unit_cost, reason, ref, user_id) VALUES (?,?,?,?,?,?)", partId, qty, unitCost, reason, ref, userId || null);
  });
}

/* ---------------- job cards ---------------- */
async function jcForm(req, ctx) {
  const id = Number(ctx.params[0] || 0);
  const d = id ? await L.getDoc(id, "jobcard") : null;
  const invId = Number(ctx.url.searchParams.get("invoice")) || d?.invoice_id || 0;
  const inv = invId ? await L.getDoc(invId, "invoice") : null;
  const costs = id ? await Q.all("SELECT * FROM jobcard_costs WHERE jobcard_id=? ORDER BY id", id) : [{ kind: "stock" }, { kind: "labour" }];
  // Labour names the staff on the payroll, or someone outside with their name typed.
  const staff = await Q.all("SELECT * FROM users WHERE active=1 AND paid=1 ORDER BY name");
  const staffNames = Object.fromEntries(staff.map((u) => [u.id, `${u.name}${u.job_title ? ` (${u.job_title})` : ""}`]));
  const partChoices = await partsList();
  const kindLabels = L.JC_KIND_LABEL;
  const paidLabels = { cash: "Cash", mpesa: "M-Pesa", bank: "Bank", owed: "Owed to the supplier", payroll: "With the month's pay", petty: "Petty cash" };
  // A labour line on a payslip is locked here: change the payslip first.
  const lockedRow = (c) => {
    const k = L.JC_KINDS.includes(c.kind) ? c.kind : "bought";
    const vatOn = Number(c.vat_on) ? 1 : 0;
    const total = L.r2((Number(c.qty) || 0) * (Number(c.unit_cost) || 0) + (Number(c.vat) || 0));
    return `<tr class="crow locked" style="color:#666">
    <td>${esc(kindLabels[k] || k)}</td><td>${esc(c.description || "")}</td><td></td><td>${esc(L.jcWho(c))}</td>
    <td>${esc(c.qty)}</td><td>${L.fmt(c.unit_cost)}</td><td>${vatOn ? "Yes" : ""}</td>
    <td>${esc(paidLabels[c.paid_from] || c.paid_from || "")}</td><td>${esc(c.supplier_ref || "")}</td>
    <td style="text-align:right"><b>${L.fmt(total)}</b></td>
    <td></td></tr><tr class="locked-note"><td colspan="11" class="muted" style="font-size:12.5px;padding:0 4px 8px">On payslip PS-${String(c.wage_id).padStart(4, "0")}; change the payslip first.</td></tr>`;
  };
  const costRow = async (c) => {
    const k = L.JC_KINDS.includes(c.kind) ? c.kind : "bought";
    const isLabour = k === "labour";
    const workerVal = isLabour ? (Number(c.worker_id) ? String(c.worker_id) : "outside") : "";
    const outside = isLabour && workerVal === "outside";
    const paidVal = c.paid_from && paidLabels[c.paid_from] ? c.paid_from : (isLabour && !outside ? "payroll" : "cash");
    const vatOn = Number(c.vat_on) ? 1 : 0;
    const qty = c.qty ?? 1, unit = Number(c.unit_cost) || 0;
    const lineTotal = L.r2(qty * unit + (vatOn ? L.r2(qty * unit * await L.vatRate() / 100) : 0));
    return `<tr class="crow">
    <td style="min-width:140px"><select name="c_kind" onchange="kindChanged(this)" style="min-width:155px">${opt([...L.JC_KINDS], k, kindLabels)}</select></td>
    <td><input name="c_desc" value="${esc(c.description || "")}" placeholder="Item or work" list="partNames" style="min-width:170px"></td>
    <td style="min-width:180px"><div class="pbox" style="display:${k === "stock" ? "" : "none"}"><select name="c_part" onchange="partPicked(this)"><option value="">— no part —</option>
      ${partChoices.map((p) => `<option value="${p.id}" data-cost="${p.cost}" data-name="${esc(p.name)}"${Number(c.part_id) === p.id ? " selected" : ""}>${esc(p.name)} · KES ${L.fmt(p.cost)}</option>`).join("")}</select></div></td>
    <td style="min-width:190px"><div class="wbox" style="display:${isLabour ? "" : "none"}">
      <select name="c_worker" onchange="kindChanged(this)">${staff.map((u) => `<option value="${u.id}"${workerVal === String(u.id) ? " selected" : ""}>${esc(staffNames[u.id])}</option>`).join("")}<option value="outside"${outside ? " selected" : ""}>Someone outside</option></select>
      <input name="c_worker_name" value="${esc(c.worker_name || "")}" placeholder="Name of the outside person" style="margin-top:4px;display:${outside ? "" : "none"}"></div>
    </td>
    <td style="width:70px"><input name="c_qty" type="number" step="0.01" value="${qty}" oninput="calcRow(this.closest('tr'))"></td>
    <td style="width:110px"><input name="c_cost" type="number" step="0.01" value="${c.unit_cost ?? ""}" oninput="calcRow(this.closest('tr'))" style="min-width:90px"></td>
    <td style="width:60px;text-align:center"><input type="hidden" name="c_vat_on" value="${vatOn}"><input type="checkbox" class="vtick" onchange="this.previousElementSibling.value=this.checked?'1':'0';calcRow(this.closest('tr'))"${vatOn ? " checked" : ""}></td>
    <td style="width:150px"><select name="c_paid_from">${["cash", "mpesa", "bank", "owed", "payroll"].map((v) => `<option value="${v}"${paidVal === v ? " selected" : ""}${v === "payroll" && !(isLabour && !outside) ? " disabled" : ""}>${paidLabels[v]}</option>`).join("")}</select></td>
    <td><input name="c_ref" value="${esc(c.supplier_ref || "")}" placeholder="Receipt no." style="min-width:90px"></td>
    <td style="width:100px;text-align:right"><b class="c_total">${L.fmt(lineTotal)}</b></td>
    <td><button type="button" class="del" onclick="this.closest('tr').remove();recalcAll()">×</button></td></tr>`;
  };

  const invOpts = [];
  for (const x of await Q.all("SELECT * FROM docs WHERE kind='invoice' AND voided=0 ORDER BY id DESC LIMIT 100")) {
    const cn = (await L.customer(x.customer_id))?.name || "";
    invOpts.push(`<option value="${x.id}"${x.id === invId ? " selected" : ""}>${esc(x.number)} · ${esc(cn)}</option>`);
  }
  const intakeId = d?.intake_id || inv?.intake_id || Number(ctx.url.searchParams.get("intake")) || 0;
  let costHtml = "";
  for (const c of costs) costHtml += Number(c.wage_id) ? lockedRow(c) : await costRow(c);
  const main = `<form method="post" action="${d ? `/job-cards/${d.id}/edit` : "/job-cards"}">
    <input type="hidden" name="intake_id" value="${intakeId || ""}">
    <div class="card"><h2>Job</h2>
      <div class="row">${field("doc_date", "Date written", d?.doc_date || L.today(), 'type="date" required')}
        <div class="f"><label>Linked invoice</label><select name="invoice_id"><option value="">— none —</option>
          ${invOpts.join("")}
        </select></div>
        ${field("ref", "Also linked to (quotation, work report)", d?.ref || "")}
      </div>
      ${customerSelect(await customers(), inv?.customer_id || d?.customer_id, await vehicles(), await L.vehicle(inv?.vehicle_id || d?.vehicle_id))}
      ${area("note", "Work done", d?.note)}
    </div>
    <div class="card"><h2>Costs for this job</h2>
      <p class="muted">Parts from the store reduce the stock. Parts bought for the job, consumables and labour are job costs with no stock. Labour names the person who did the work.</p>
      <datalist id="partNames">${partChoices.map((p) => `<option value="${esc(p.name)}">${esc(p.name)} · KES ${L.fmt(p.price)}</option>`).join("")}</datalist>
      <div class="table-wrap"><table class="lines" id="costTable"><thead><tr><th>Category</th><th>Item</th><th>From the store</th><th>Who</th><th>Qty</th><th>Unit cost</th><th>VAT</th><th>Paid from</th><th>Receipt</th><th>Total</th><th></th></tr></thead>
        <tbody>${costHtml}</tbody></table></div>
      <template id="costTpl">${await costRow({ kind: "bought" })}</template>
      <div class="actions" style="margin-top:8px"><button type="button" class="btn ghost sm" onclick="addCost()">+ Add line</button><span class="muted" style="margin-left:12px">Total for these lines: <b id="allTotal">0.00</b></span></div>
      <p class="muted" style="margin-top:8px">Unit cost is typed before VAT. Ticking VAT adds ${await L.vatRate()}% to that line. Paid from petty cash? Enter it in the petty cash book, and it comes here by itself.</p>
    </div>
    ${await (async () => {
      const vid = d?.vehicle_id || inv?.vehicle_id || null;
      const ws = vid ? await waitingSpends(vid) : [];
      if (!ws.length) return "";
      return `<div class="card"><h2>Spends waiting for this car (petty cash)</h2>
        <input type="hidden" name="petty_wait_present" value="1">
        ${ws.map((w) => `<label style="display:block;margin:4px 0"><input type="checkbox" name="petty_wait" value="${w.id}" checked style="width:16px;height:16px;margin-right:6px"> PC-${String(w.id).padStart(4, "0")} · ${esc(w.description)} · KES ${L.fmt(w.amount)}</label>`).join("")}
      </div>`;
    })()}
    <div class="actions"><button class="btn gold">${d ? "Save job card" : "Create job card"}</button><a class="btn ghost" href="/job-cards">Cancel</a></div>
  </form>
  <script>
  const VAT_RATE = ${await L.vatRate()};
  function money(n){ return (Number(n)||0).toLocaleString('en-KE',{minimumFractionDigits:2,maximumFractionDigits:2}); }
  function calcRow(tr){ if(!tr) return;
    const q = Number(tr.querySelector('[name=c_qty]')?.value)||0;
    const u = Number(tr.querySelector('[name=c_cost]')?.value)||0;
    const tick = tr.querySelector('.vtick');
    const base = q*u;
    const t = base + (tick && tick.checked ? base*VAT_RATE/100 : 0);
    const cell = tr.querySelector('.c_total'); if(cell) cell.textContent = money(t);
    recalcAll();
  }
  function recalcAll(){ let s=0; document.querySelectorAll('#costTable tbody tr').forEach(tr=>{ const q=Number(tr.querySelector('[name=c_qty]')?.value)||0; const u=Number(tr.querySelector('[name=c_cost]')?.value)||0; const tick=tr.querySelector('.vtick'); const b=q*u; s += b + (tick&&tick.checked ? b*VAT_RATE/100 : 0); }); const box=document.getElementById('allTotal'); if(box) box.textContent=money(s); }
  function addCost(){const t=document.getElementById('costTpl');const tr=t.content.firstElementChild.cloneNode(true);document.querySelector('#costTable tbody').appendChild(tr); kindChanged(tr.querySelector('[name=c_kind]')); }
  function partPicked(sel){ if(!sel.value) return; const tr=sel.closest('tr'); const o=sel.selectedOptions[0]; const desc=tr.querySelector('[name=c_desc]'); const cost=tr.querySelector('[name=c_cost]'); const kind=tr.querySelector('[name=c_kind]'); if(desc) desc.value=o.dataset.name||''; if(kind) kind.value='stock'; if(cost) cost.value=o.dataset.cost||''; calcRow(tr); }
  function kindChanged(el){ if(!el) return; const tr=el.closest('tr'); if(!tr) return;
    const kind=tr.querySelector('[name=c_kind]').value;
    const pcell=tr.querySelector('.pbox'), wcell=tr.querySelector('.wbox');
    if(pcell) pcell.style.display = kind==='stock' ? '' : 'none';
    if(wcell) wcell.style.display = kind==='labour' ? '' : 'none';
    const worker=tr.querySelector('[name=c_worker]'); const wname=tr.querySelector('[name=c_worker_name]'); const paid=tr.querySelector('[name=c_paid_from]');
    const outside = !worker || worker.value==='outside';
    if(wname) wname.style.display = (kind==='labour' && outside) ? '' : 'none';
    if(paid){
      const payOpt=paid.querySelector('option[value=payroll]');
      const staffLabour = kind==='labour' && !outside;
      if(payOpt){ payOpt.disabled = !staffLabour; }
      if(staffLabour && (paid.value==='' || paid.value==='cash')) paid.value='payroll';
      if(!staffLabour && paid.value==='payroll') paid.value='mpesa';
    }
    calcRow(tr);
  }
  document.querySelectorAll('#costTable tbody tr').forEach(tr=>{ const paid=tr.querySelector('[name=c_paid_from]'); const payOpt=paid?.querySelector('option[value=payroll]'); const kind=tr.querySelector('[name=c_kind]')?.value; const worker=tr.querySelector('[name=c_worker]'); if(payOpt) payOpt.disabled = !(kind==='labour' && worker && worker.value!=='outside'); });
  recalcAll();
  </script>`;
  return html(await layout(ctx.user, d ? `Edit ${d.number}` : "New job card", main));
}

async function saveJobCard(ctx, isNew) {
  return (async () => {
    const f = await ctx.req.formData();
    const invId = Number(f.get("invoice_id")) || null;
    const inv = invId ? await L.getDoc(invId, "invoice") : null;
    const cust = Number(f.get("customer_id")) || inv?.customer_id || null;
    const vid = await upsertVehicle(f, cust) || inv?.vehicle_id || null;
    const id = isNew ? 0 : Number(ctx.params[0]);
    const old = isNew ? null : await L.getDoc(id, "jobcard");
    if (!isNew && !old) return go("/job-cards", "", "Job card not found.");
    const back = isNew ? "/job-cards/new" : `/job-cards/${id}/edit`;
    const desc = f.getAll("c_desc"), kinds = f.getAll("c_kind"), qtys = f.getAll("c_qty");
    const costs = f.getAll("c_cost"), refs = f.getAll("c_ref"), partIds = f.getAll("c_part"), vatOns = f.getAll("c_vat_on");
    const workers = f.getAll("c_worker"), workerNames = f.getAll("c_worker_name"), paidFroms = f.getAll("c_paid_from");
    const pettyWait = f.getAll("petty_wait").map((x) => Number(x)).filter(Boolean);
    const pettyWaitPresent = f.get("petty_wait_present") === "1";
    const pettyToLand = pettyWaitPresent ? pettyWait : (vid ? (await waitingSpends(vid)).map((s) => s.id) : []);
    const costRows = [];
    for (let i = 0; i < desc.length; i++) {
      const text = String(desc[i] || "").trim();
      const rawKind = String(kinds[i] || "");
      const kind = L.JC_KINDS.includes(rawKind) ? rawKind : "bought";
      const partId = kind === "stock" ? (Number(partIds[i]) || null) : null;
      const part = partId ? await Q.get("SELECT * FROM parts WHERE id=?", partId) : null;
      const qty = Number(qtys[i]) || 0;
      const unitCost = String(costs[i] ?? "").trim() === "" && part ? part.cost : Number(costs[i]) || 0;
      let workerId = null, workerName = "";
      if (kind === "labour") {
        const w = String(workers[i] || "").trim();
        const u = w && w !== "outside" ? await Q.get("SELECT * FROM users WHERE id=?", Number(w)) : null;
        if (u) { workerId = u.id; workerName = u.name; }
        else workerName = String(workerNames[i] || "").trim() || "Outside";
      }
      let paidFrom = String(paidFroms[i] || "").trim();
      const allowed = kind === "labour" && workerId ? ["cash", "mpesa", "bank", "owed", "payroll"] : ["cash", "mpesa", "bank", "owed"];
      if (!allowed.includes(paidFrom)) paidFrom = kind === "labour" && workerId ? "payroll" : "cash";
      const vatOn = String(vatOns[i] ?? "0").trim() === "1" ? 1 : 0;
      const vat = vatOn ? L.r2(qty * unitCost * await L.vatRate() / 100) : 0;
      const description = text || (part ? part.name : "") || (kind === "labour" ? workerName : "");
      if (!description) continue;
      costRows.push({ description, kind, qty, unit_cost: unitCost, part_id: part ? part.id : null,
        vat, vat_on: vatOn, paid_from: paidFrom, worker_id: workerId, worker_name: workerName, supplier_ref: String(refs[i] || "").trim() });
    }

    const fields = {
      doc_date: S(f, "doc_date") || L.today(), customer_id: cust, vehicle_id: vid, invoice_id: invId,
      intake_id: Number(f.get("intake_id")) || inv?.intake_id || (old?.intake_id || null),
      note: S(f, "note"), ref: S(f, "ref"), status: "closed", vat_on: 0, user_id: ctx.user.id,
      extra: { written_by: ctx.user.name },
    };
    if (!isNew && await L.monthClosed(old.doc_date)) return go(`/job-cards/${id}`, "", "This month is closed.");

    // Stock check before anything is written: stock may not go below zero.
    const returned = {};
    if (old) {
      for (const c of await Q.all("SELECT * FROM jobcard_costs WHERE jobcard_id=? AND kind='stock' AND part_id IS NOT NULL", id))
        returned[c.part_id] = (returned[c.part_id] || 0) + (Number(c.qty) || 0);
    }
    const needed = {};
    for (const r of costRows) if (r.kind === "stock" && r.part_id) needed[r.part_id] = (needed[r.part_id] || 0) + (Number(r.qty) || 0);
    for (const [pid, qty] of Object.entries(needed)) {
      const part = await Q.get("SELECT * FROM parts WHERE id=?", Number(pid));
      if (!part) return go(back, "", "A part chosen for stock was not found. Choose it again.");
      const available = Number(part.stock) + (returned[Number(pid)] || 0);
      if (qty > available + 1e-6)
        return go(back, "", `Not enough stock for ${part.name}: ${part.stock} ${part.unit} in stock and ${qty} needed. Stock cannot go below zero.`);
    }

    let savedId = id;
    await Q.tx(async () => {
      if (isNew) {
        savedId = await L.createDoc("jobcard", { ...fields, number: await nextJobNumber(fields.doc_date) }, []);
      } else {
        const oldExtra = JSON.parse(old.extra || "{}");
        fields.extra.written_by = oldExtra.written_by || ctx.user.name;
        // Put stock back before taking it again for the saved lines.
        await L.restoreJobCardStock(id, old.number, ctx.user.id);
        // Labour lines on a payslip stay as they are. The other lines are saved again from the form.
        await Q.run("DELETE FROM jobcard_costs WHERE jobcard_id=? AND wage_id IS NULL AND petty_id IS NULL", id);
        await Q.run(`UPDATE docs SET doc_date=?, customer_id=?, vehicle_id=?, invoice_id=?, intake_id=?, note=?, ref=?, extra=?, updated_at=datetime('now') WHERE id=? AND kind='jobcard'`, fields.doc_date, cust, vid, invId, fields.intake_id || null, fields.note, fields.ref, JSON.stringify(fields.extra), id);
        await L.log(ctx.user, "jobcard", id, "edit", { note: old.note, invoice_id: old.invoice_id }, { note: fields.note, invoice_id: invId });
      }
      const jc = await L.getDoc(savedId, "jobcard");
      for (const r of costRows) {
        await Q.run("INSERT INTO jobcard_costs (jobcard_id, description, kind, qty, unit_cost, part_id, supplier_ref, vat, worker_id, worker_name, vat_on, paid_from) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", savedId, r.description, r.kind, r.qty, r.unit_cost, r.part_id, r.supplier_ref, r.vat, r.worker_id, r.worker_name, r.vat_on, r.paid_from);
        if (r.kind === "stock" && r.part_id) await L.takeStockPart(r.part_id, r.qty, r.unit_cost, jc.number, ctx.user.id);
      }
      for (const sid of pettyToLand) {
        const spend = await Q.get("SELECT * FROM petty_cash WHERE id=?", sid);
        if (spend && !spend.voided && !spend.jobcard_id) await landSpend(spend, savedId, jc.number, ctx.user.id);
      }
      // The invoice remembers its job card; an unlinked invoice lets it go.
      const oldInvId = old?.invoice_id || null;
      if (oldInvId && oldInvId !== invId) await Q.run("UPDATE docs SET jobcard_id=NULL WHERE id=? AND kind='invoice' AND jobcard_id=?", oldInvId, savedId);
      if (invId) await Q.run("UPDATE docs SET jobcard_id=? WHERE id=? AND kind='invoice'", savedId, invId);
      if (isNew) await L.log(ctx.user, "jobcard", savedId, "create", null, { number: jc.number, invoice: inv?.number || null });
    });
    return go(`/job-cards/${savedId}`, isNew ? "Job card created." : "Job card saved.");
  })();
}

async function jcShow(req, ctx) {
  const id = Number(ctx.params[0]);
  const d = await L.getDoc(id, "jobcard");
  if (!d) return go("/job-cards", "", "Job card not found.");
  const costs = await Q.all("SELECT * FROM jobcard_costs WHERE jobcard_id=? ORDER BY id", id);
  const hours = await Q.all("SELECT h.hours, u.name FROM jobcard_hours h JOIN users u ON u.id=h.user_id WHERE h.jobcard_id=? ORDER BY h.id", id);
  const t = L.jcTotals(costs);
  const inv = await L.getDoc(d.invoice_id, "invoice");
  const invT = inv ? await L.totalsOf("invoice", inv.id) : null;
  const lines = costs.map((c) => [L.JC_KIND_LABEL[c.kind] || "Consumable", c.description + (c.supplier_ref ? ` (${c.supplier_ref})` : "") + (Number(c.wage_id) ? ` · On payslip PS-${String(c.wage_id).padStart(4, "0")}; change the payslip first.` : "") + (c.petty_id ? ` · From petty cash PC-${String(c.petty_id).padStart(4, "0")}; change it in the petty cash book.` : ""), L.jcWho(c) || "—", String(c.qty), L.fmt(c.unit_cost), L.fmt(c.vat || 0), L.fmt(c.qty * c.unit_cost + (c.vat || 0))]);
  const totals = table(["", "KES"], [
    ["Parts used", L.fmt(t.parts)], ["Consumables", L.fmt(t.consumables)], ["Labour", L.fmt(t.labour)],
    ["Job cost", L.fmt(t.jobCost)], ["VAT on receipts", L.fmt(t.vat)], ["Total, job cost with VAT", L.fmt(t.total)]]);
  const main = `<div class="grid g2">
    <div class="card"><h2>${esc(d.number)}</h2>
      <p>${esc((await L.customer(d.customer_id))?.name || "Individual")} · ${esc((await L.vehicle(d.vehicle_id))?.reg_no || "—")}</p>
      <p>${L.longDate(d.doc_date)} · job cost <b>KES ${L.fmt(t.jobCost)}</b> · VAT ${L.fmt(t.vat)} · total ${L.fmt(t.total)}${invT ? ` · sale ${L.fmt(invT.subtotal)} · profit ${L.fmt(invT.subtotal - t.jobCost)}` : ""}</p>
      <div class="actions"><a class="btn gold" href="/doc/jobcard/${id}">Print / Save PDF</a><a class="btn ghost" href="/job-cards/${id}/edit">Edit</a>
      <a class="btn ghost" href="/work-reports/new?jobcard=${id}">Work report</a>
      ${inv ? `<a class="btn ghost" href="/invoices/${inv.id}">Invoice</a><a class="btn ghost" href="/release-notes/new?invoice=${inv.id}">Release note</a>` : ""}</div>
      <p class="muted">Labour on this job card is part of its job cost. Salaries, standby pay and commission are counted through payroll.</p>
    </div>
    <div class="card"><h2>Costs</h2>${table(["Category", "Item", "Who", "Qty", "Unit cost", "VAT", "Total"], lines)}
      ${totals}
      ${hours.length ? `<h3>Hours (old way)</h3>${table(["Person", "Hours"], hours.map((h) => [h.name, String(h.hours)]))}` : ""}
    </div>
  </div>`;
  return html(await layout(ctx.user, d.number, main));
}

/* ---------------- work reports ---------------- */
async function wrForm(req, ctx) {
  const jcId = Number(ctx.url.searchParams.get("jobcard")) || 0;
  const jc = jcId ? await L.getDoc(jcId, "jobcard") : null;
  const jcOpts = [];
  for (const x of await Q.all("SELECT * FROM docs WHERE kind='jobcard' ORDER BY id DESC LIMIT 100")) {
    const reg = (await L.vehicle(x.vehicle_id))?.reg_no || "";
    jcOpts.push(`<option value="${x.id}"${x.id === jcId ? " selected" : ""}>${esc(x.number)} · ${esc(reg)}</option>`);
  }
  const main = `<form method="post" action="/work-reports" id="wrForm">
    <div class="card"><h2>Job</h2>
      <div class="row">${field("doc_date", "Date", L.today(), 'type="date" required')}
        <div class="f"><label>Job card</label><select name="jobcard_id"><option value="">— none —</option>
        ${jcOpts.join("")}</select></div>
        <div class="f"><label>Mechanic</label><select name="mechanic_id">${opt((await usersList()).map((u) => u.id), ctx.user.id, Object.fromEntries((await usersList()).map((u) => [u.id, u.name])))}</select></div>
      </div>
      ${customerSelect(await customers(), jc?.customer_id, await vehicles(), await L.vehicle(jc?.vehicle_id))}
    </div>
    <div class="card"><h2>The work</h2>
      ${area("complaint", "Customer's complaint", jc?.complaint || "")}
      ${area("found", "What we found", "")}
      ${area("work_done", "Work done (numbered steps)", "")}
      ${area("mech_notes", "Mechanic's notes", "")}
    </div>
    ${PHOTOS_ON ? `<div class="card"><h2>Photos</h2>
      <p class="muted">Add photos from the phone camera or the shop PC. Each photo is shrunk and kept on the shop computer only.</p>
      <input type="file" accept="image/*" multiple id="photoPick">
      <div id="gallery" class="grid g3" style="margin-top:10px"></div>
    </div>` : `<div class="card"><h2>Photos</h2><p class="muted">${NO_PHOTOS}</p></div>`}
    <div class="actions"><button class="btn gold">Create work report</button><a class="btn ghost" href="/work-reports">Cancel</a></div>
  </form>
  <script>
  document.getElementById('photoPick')?.addEventListener('change', async (e)=>{
    for (const file of e.target.files){
      let fname;
      try { fname = await uploadPhoto(file); } catch(err){ alert(err.message); continue; }
      const box=document.createElement('div');
      box.className='card'; box.style.margin='0'; box.style.padding='8px';
      const img=document.createElement('img'); img.src='/photos/'+fname; img.style.cssText='width:100%;height:120px;object-fit:cover;border-radius:6px';
      const cap=document.createElement('input'); cap.placeholder='Caption'; cap.className='cap';
      const hid=document.createElement('input'); hid.type='hidden'; hid.name='photo_file'; hid.value=fname;
      box.append(img, cap, hid);
      document.getElementById('gallery').appendChild(box);
    }
    e.target.value='';
  });
  document.getElementById('wrForm').addEventListener('submit',()=>{
    document.querySelectorAll('#gallery .cap').forEach(i=>{
      const h=document.createElement('input'); h.type='hidden'; h.name='photo_caption'; h.value=i.value; i.after(h);
    });
  });
  </script>`;
  return html(await layout(ctx.user, "New work report", main));
}

async function createWorkReport(ctx) {
  return (async () => {
    const f = await ctx.req.formData();
    const jcId = Number(f.get("jobcard_id")) || null;
    const jc = jcId ? await L.getDoc(jcId, "jobcard") : null;
    const cust = Number(f.get("customer_id")) || jc?.customer_id || null;
    const vid = await upsertVehicle(f, cust) || jc?.vehicle_id || null;
    const files = f.getAll("photo_file"), caps = f.getAll("photo_caption");
    const mech = await Q.get("SELECT name FROM users WHERE id=?", Number(f.get("mechanic_id")));
    const id = await Q.tx(async () => {
      const id = await L.createDoc("workreport", {
        doc_date: S(f, "doc_date") || L.today(), customer_id: cust, vehicle_id: vid, jobcard_id: jcId,
        mileage: N(f, "mileage"), complaint: S(f, "complaint"), note: S(f, "work_done"), status: "done",
        approved_by: mech?.name || ctx.user.name, user_id: ctx.user.id, vat_on: 0,
        extra: { found: S(f, "found"), mech_notes: S(f, "mech_notes"), photos: files.map((file, i) => ({ file, caption: caps[i] || "" })) },
      }, []);
      if (jc) await Q.run("UPDATE docs SET ref = TRIM(COALESCE(ref,'') || ' ' || ?) WHERE id=?", (await L.getDoc(id, "workreport")).number, jcId);
      await L.log(ctx.user, "workreport", id, "create", null, { photos: files.length });
      return id;
    });
    return go(`/doc/workreport/${id}`, "Work report created.");
  })();
}

// Online there is no disk to keep photos on (src/db.js, PHOTOS_ON).
const NO_PHOTOS = "Photos are not kept online. Keep them on the phone, or add them on the shop computer.";

async function addPhoto(req, ctx) {
  return (async () => {
    if (!PHOTOS_ON) return Response.json({ error: NO_PHOTOS }, { status: 400 });
    let body = {};
    try { body = await req.json(); } catch { return Response.json({ error: "Choose an image file." }, { status: 400 }); }
    const file = await savePhoto(body.data);
    if (!file) return Response.json({ error: "The photo must be a JPEG, PNG or WebP image and could not be saved." }, { status: 400 });
    return Response.json({ ok: true, file });
  })();
}

// One save function for both upload paths. Waits for the write and reports a failure.
async function savePhoto(dataUrl) {
  const m = /^data:image\/(jpeg|png|webp);base64,(.+)$/.exec(String(dataUrl || ""));
  if (!m) return null;
  const ext = m[1] === "jpeg" ? "jpg" : m[1];
  const buf = Buffer.from(m[2], "base64");
  if (!buf.length) return null;
  const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const dir = PHOTO_DIR;
  try {
    await Bun.write(`${dir}/${name}`, buf);
    return name;
  } catch (e) { console.error("Photo save failed:", e); return null; }
}

async function wrShow(req, ctx) {
  const id = Number(ctx.params[0]);
  const d = await L.getDoc(id, "workreport");
  if (!d) return go("/work-reports", "", "Work report not found.");
  const extra = JSON.parse(d.extra || "{}");
  const main = `<div class="card"><h2>${esc(d.number)}</h2>
    <p>${esc((await L.vehicle(d.vehicle_id))?.reg_no || "—")} · ${esc((await L.customer(d.customer_id))?.name || "Individual")} · ${L.longDate(d.doc_date)} · ${esc(d.approved_by || "")}</p>
    <div class="actions"><a class="btn gold" href="/doc/workreport/${id}">Print / Save PDF</a>
      <a class="btn ghost" href="/work-reports/${id}/edit">Edit report</a>
      ${d.jobcard_id ? `<a class="btn ghost" href="/job-cards/${d.jobcard_id}">Job card</a>` : ""}
      ${(await L.getDoc(d.jobcard_id, "jobcard"))?.invoice_id ? `<a class="btn ghost" href="/invoices/${(await L.getDoc(d.jobcard_id, "jobcard")).invoice_id}">Invoice</a>` : ""}</div>
    <h3>Photos (${(extra.photos || []).length})</h3>
    ${PHOTOS_ON ? "" : `<p class="muted">${(extra.photos || []).length ? "These photos were added on the shop computer and are kept there." : NO_PHOTOS}</p>
    ${(extra.photos || []).length ? `<ol>${extra.photos.map((p) => `<li>${esc(p.caption || "Photo")}</li>`).join("")}</ol>` : ""}`}
    ${PHOTOS_ON ? `<div class="photos">${(extra.photos || []).map((p) => `<figure style="margin:0;width:30%"><img src="/photos/${esc(p.file)}" style="width:100%;height:110px;object-fit:cover;border-radius:6px"><figcaption><small>${esc(p.caption)}</small></figcaption></figure>`).join("") || "<p class='muted'>No photos.</p>"}</div>
    <form method="post" action="/work-reports/${id}/photo" enctype="multipart/form-data" id="wrPhotoForm" style="margin-top:12px">
      <input type="file" name="photo" id="wrPhotoPick" accept="image/*" required><button class="btn ghost sm">Upload photo</button>
      <input type="hidden" name="photo_file" id="wrPhotoFile">
      <small class="muted">The photo is shrunk on this computer before it is saved.</small>
    </form>` : ""}
  </div>
  <script>
  (function(){
    var pick = document.getElementById('wrPhotoPick');
    if (!pick) return;
    pick.addEventListener('change', async function(){
      var f = pick.files[0]; if (!f) return;
      try {
        var name = await uploadPhoto(f);
        document.getElementById('wrPhotoFile').value = name;
        pick.removeAttribute('required');
        // Send only the shrunk photo name, not the original phone photo.
        pick.value = '';
        document.getElementById('wrPhotoForm').submit();
      } catch (err) { alert(err.message); pick.value = ''; }
    });
  })();
  </script>`;
  return html(await layout(ctx.user, d.number, main));
}

// A saved work report can be corrected. Photos stay as they are, and the number stays.
async function wrEditForm(req, ctx) {
  const id = Number(ctx.params[0]);
  const d = await L.getDoc(id, "workreport");
  if (!d) return go("/work-reports", "", "Work report not found.");
  if (!can(ctx.user.role, "workReports")) return go(`/work-reports/${id}`, "", "Your login cannot change this report.");
  let extra = {};
  try { extra = JSON.parse(d.extra || "{}") || {}; } catch { extra = {}; }
  const users = await usersList();
  const jcOpts = [];
  for (const x of await Q.all("SELECT * FROM docs WHERE kind='jobcard' ORDER BY id DESC LIMIT 100")) {
    const reg = (await L.vehicle(x.vehicle_id))?.reg_no || "";
    jcOpts.push(`<option value="${x.id}"${x.id === d.jobcard_id ? " selected" : ""}>${esc(x.number)} · ${esc(reg)}</option>`);
  }
  const main = `<form method="post" action="/work-reports/${id}/edit">
    <div class="card"><h2>Correct ${esc(d.number)}</h2>
      <p class="muted">This changes the saved report. The number stays the same and the photos are kept.</p>
      <div class="row">${field("doc_date", "Date", d.doc_date, 'type="date" required')}
        <div class="f"><label>Job card</label><select name="jobcard_id"><option value="">— none —</option>
        ${jcOpts.join("")}</select></div>
        <div class="f"><label>Mechanic</label><select name="mechanic_id">${users.map((u) => `<option value="${u.id}"${u.name === d.approved_by ? " selected" : ""}>${esc(u.name)}</option>`).join("")}</select></div>
      </div>
      ${customerSelect(await customers(), d.customer_id, await vehicles(), await L.vehicle(d.vehicle_id), d.mileage)}
    </div>
    <div class="card"><h2>The work</h2>
      ${area("complaint", "Customer's complaint", d.complaint)}
      ${area("found", "What we found", extra.found || "")}
      ${area("work_done", "Work done (numbered steps)", d.note)}
      ${area("mech_notes", "Mechanic's notes", extra.mech_notes || "")}
    </div>
    <div class="actions"><button class="btn gold">Save the report</button><a class="btn ghost" href="/work-reports/${id}">Cancel</a></div>
  </form>`;
  return html(await layout(ctx.user, `Edit ${d.number}`, main));
}

async function saveWorkReportEdit(ctx) {
  return (async () => {
    const id = Number(ctx.params[0]);
    const d = await L.getDoc(id, "workreport");
    if (!d) return go("/work-reports", "", "Work report not found.");
    if (!can(ctx.user.role, "workReports")) return go(`/work-reports/${id}`, "", "Your login cannot change this report.");
    const f = await ctx.req.formData();
    const jcId = Number(f.get("jobcard_id")) || null;
    const cust = Number(f.get("customer_id")) || d.customer_id || null;
    const vid = await upsertVehicle(f, cust) || d.vehicle_id || null;
    const mech = await Q.get("SELECT name FROM users WHERE id=?", Number(f.get("mechanic_id")));
    let extra = {};
    try { extra = JSON.parse(d.extra || "{}") || {}; } catch { extra = {}; }
    const next = { ...extra, found: S(f, "found"), mech_notes: S(f, "mech_notes") };
    await Q.tx(async () => {
      await Q.run("UPDATE docs SET doc_date=?, customer_id=?, vehicle_id=?, jobcard_id=?, mileage=?, complaint=?, note=?, approved_by=?, extra=?, updated_at=datetime('now') WHERE id=? AND kind='workreport'", S(f, "doc_date") || d.doc_date, cust, vid, jcId, N(f, "mileage"), S(f, "complaint"), S(f, "work_done"), mech?.name || d.approved_by, JSON.stringify(next), id);
      await L.log(ctx.user, "workreport", id, "edit", { complaint: d.complaint, note: d.note }, { complaint: S(f, "complaint"), note: S(f, "work_done") });
    });
    return go(`/work-reports/${id}`, "Work report saved.");
  })();
}

/* ---------------- parts ---------------- */
const canEditParts = (u) => can(u?.role, "partsEdit");

// Car part categories taken from the parts classification table (code_parts_en.pdf).
// "Universal" covers a part that fits every car; "Other" is for anything not listed.
const PART_CATS = ["Electric Powertrain", "ICE Powertrain", "AD / ADAS / Telematics", "Electrical / Electronic parts", "Climate Control", "Interior parts", "Exterior parts", "Chassis parts", "Body parts", "General parts", "Motorcycle / Commercial vehicles parts", "Universal", "Other"];

async function partForm(req, ctx) {
  if (!canEditParts(ctx.user)) return go("/parts", "", "Only a director, manager, sales person or store keeper can change parts.");
  const id = Number(ctx.params[0] || 0);
  const p = id ? await Q.get("SELECT * FROM parts WHERE id=?", id) : null;
  const brand = p?.brand || "Universal";
  const model = p?.model || "All models";
  const knownBrand = Object.prototype.hasOwnProperty.call(BRANDS, brand);
  const modelList = BRANDS[brand] || [];
  const brandsHtml = ["Universal", ...Object.keys(BRANDS).sort((a, b) => a.localeCompare(b))]
    .map((b) => `<option value="${esc(b)}"${b === brand ? " selected" : ""}>${esc(b)}</option>`).join("") + `<option value="__other"${!knownBrand && brand !== "Universal" ? " selected" : ""}>Other brand</option>`;
  const modelsHtml = (brand === "Universal"
    ? `<option value="All models"${model === "All models" ? " selected" : ""}>All models</option>`
    : (modelList.length ? `<option value="All models"${model === "All models" ? " selected" : ""}>All models</option>` + modelList.map((m) => `<option value="${esc(m)}"${m === model ? " selected" : ""}>${esc(m)}</option>`).join("") : `<option value="All models" selected>All models</option>`))
    + `<option value="__other"${model && !modelList.includes(model) && model !== "All models" ? " selected" : ""}>Other model</option>`;
  const otherBrand = brand && !knownBrand && brand !== "Universal";
  const otherModel = model && !modelList.includes(model) && model !== "All models";
  const catOpts = PART_CATS.map((c) => `<option value="${esc(c)}"${c === (p?.category || "Universal") ? " selected" : ""}>${esc(c)}</option>`).join("");
  const main = `<form method="post" action="${p ? `/parts/${id}/edit` : "/parts/new"}">
    <div class="card"><div class="row">${field("name", "Part name", p?.name, 'required list="partNameList"')}${field("code", "Code", p?.code)}${field("unit", "Unit", p?.unit || "pcs")}</div>
    <datalist id="partNameList">${PART_NAMES.map((n) => `<option value="${esc(n)}"></option>`).join("")}</datalist>
    <div class="row">${field("cost", "Cost price", p?.cost, 'type="number" step="0.01"')}${field("price", "Selling price", p?.price, 'type="number" step="0.01"')}
    ${field("stock", "Stock on hand", p?.stock ?? 0, 'type="number" step="0.01"')}${field("reorder_level", "Re-order level", p?.reorder_level ?? 0, 'type="number" step="0.01"')}</div>
    <div class="row">
      <div class="f"><label for="f_category">Category</label><select id="f_category" name="category">${catOpts}<option value="__other"${!PART_CATS.includes(p?.category || "") ? " selected" : ""}>Other category</option></select></div>
      <div class="f" id="catOther" style="display:${!PART_CATS.includes(p?.category || "") ? "" : "none"}"><label>Type the category</label><input name="category_other" value="${esc(!PART_CATS.includes(p?.category || "") ? (p?.category || "") : "")}"></div>
    </div>
    <div class="row">
      <div class="f" style="flex:1.2"><label for="f_brand">Fits brand</label><select id="f_brand" name="brand">${brandsHtml}</select></div>
      <div class="f" id="brandOther" style="display:${otherBrand ? "" : "none"}"><label>Type the brand</label><input name="brand_other" value="${esc(otherBrand ? brand : "")}"></div>
      <div class="f" style="flex:1.2"><label for="f_model">Fits model</label><select id="f_model" name="model">${modelsHtml}</select></div>
      <div class="f" id="modelOther" style="display:${otherModel ? "" : "none"}"><label>Type the model</label><input name="model_other" value="${esc(otherModel ? model : "")}"></div>
    </div></div>
    <div class="actions"><button class="btn gold">Save</button><a class="btn ghost" href="/parts">Cancel</a></div></form>
  <script>
  const MODELS = ${JSON.stringify(BRANDS)};
  const brandSel = document.getElementById('f_brand');
  const modelSel = document.getElementById('f_model');
  const otherBrand = document.getElementById('brandOther');
  const otherModel = document.getElementById('modelOther');
  function toggleModel() { otherModel.style.display = modelSel.value === '__other' ? '' : 'none'; }
  function fillModels(keep) {
    const b = brandSel.value;
    let list = [];
    if (b !== 'Universal' && MODELS[b]) list = MODELS[b];
    let html = '';
    if (b === 'Universal') html += '<option value="All models">All models</option>';
    else { html += '<option value="All models">All models</option>' + list.map(function (m) { return '<option value="' + m + '">' + m + '</option>'; }).join(''); }
    html += '<option value="__other">Other model</option>';
    modelSel.innerHTML = html;
    if (keep) modelSel.value = keep;
    if (!list.length && b !== 'Universal' && !keep) modelSel.value = 'All models';
    toggleModel();
  }
  const keepModel = ${JSON.stringify(model)};
  brandSel.addEventListener('change', function () { otherBrand.style.display = brandSel.value === '__other' ? '' : 'none'; fillModels(); });
  modelSel.addEventListener('change', toggleModel);
  fillModels(keepModel);
  const catSel = document.getElementById('f_category');
  const catOther = document.getElementById('catOther');
  catSel.addEventListener('change', function () { catOther.style.display = catSel.value === '__other' ? '' : 'none'; });
  </script>`;
  return html(await layout(ctx.user, p ? p.name : "New part", main));
}

async function partShow(req, ctx) {
  const id = Number(ctx.params[0]);
  const p = await Q.get("SELECT * FROM parts WHERE id=?", id);
  if (!p) return go("/parts", "", "Part not found.");
  const moves = await Q.all("SELECT * FROM stock_moves WHERE part_id=? ORDER BY id DESC LIMIT 50", id);
  const edit = canEditParts(ctx.user);
  const main = `<div class="grid g2"><div class="card"><h2>${esc(p.name)}</h2>
    <p>${esc(p.category || "Universal")} · fits ${esc(p.brand || "Universal")}${p.model && p.model !== "All models" ? ` ${esc(p.model)}` : ""} · price ${L.fmt(p.price)} · <b>stock ${p.stock} ${esc(p.unit)}</b></p>
    ${edit ? `<div class="actions"><a class="btn ghost sm" href="/parts/${id}/edit">Edit</a></div>
    <h3>Receive or adjust stock</h3>
    <form method="post" action="/parts/${id}/stock"><div class="row">${field("qty", "Quantity (+ in, − out)", "", 'type="number" step="0.01" required')}${field("unit_cost", "Unit cost", p.cost, 'type="number" step="0.01"')}</div>
      ${field("reason", "Reason", "Received from supplier")}<button class="btn">Post movement</button></form>` : `<p class="muted">You can see the stock. Only a director, manager, sales person or store keeper can change it.</p>`}
  </div>
  <div class="card"><h2>Stock movements</h2>${table(["Date", "Qty", "Unit cost", "Reason", "Ref"], moves.map((m) => [L.dateTime(m.moved_at), String(m.qty), L.fmt(m.unit_cost), m.reason || "", m.ref || ""]))}</div></div>`;
  return html(await layout(ctx.user, p.name, main));
}

/* ---------------- expenses ---------------- */
const METHOD_LABEL = { cash: "Cash", mpesa: "M-Pesa", bank: "Bank", card: "Card" };
const methodLabel = (m) => METHOD_LABEL[m] || m || "Cash";
const CATS = ["Rent", "Electricity and water", "Tools and consumables", "Transport", "Other"];

async function expenseForm(req, ctx, exp = null) {
  const action = exp ? `/expenses/${exp.id}/edit` : "/expenses/new";
  const main = `<form method="post" action="${action}"><div class="card">
    <h2>${exp ? `Edit expense: ${esc(exp.description)}` : "New expense"}</h2>
    <p class="muted">Parts and materials for a job go on the job card, not here.</p>
    <div class="row">${field("exp_date", "Date", exp?.exp_date || L.today(), 'type="date" required')}${sel("category", "Category", CATS, exp?.category || "Rent")}
    ${sel("method", "Paid by", ["cash", "mpesa", "bank", "card"], exp?.method || "cash", { mpesa: "M-Pesa", bank: "Bank", card: "Card" })}</div>
    ${field("description", "Description", exp?.description || "", "required")}
    <div class="row">${field("net", "Amount without VAT", exp ? exp.net : "", 'type="number" step="0.01"')}${field("vat", "VAT paid", exp ? exp.vat : "", 'type="number" step="0.01"')}
    <div class="f"><label>Or total paid, with VAT</label><input name="total_incl" type="number" step="0.01"></div>${field("ref", "Receipt no.", exp?.ref || "")}</div>
  </div><div class="actions"><button class="btn gold">Save expense</button><a class="btn ghost" href="/expenses">Cancel</a></div></form>`;
  return html(await layout(ctx.user, exp ? "Edit expense" : "New expense", main));
}

async function readExpense(f) {
  const rate = await L.vatRate();
  let net = N(f, "net"), vat = N(f, "vat");
  const incl = N(f, "total_incl");
  if (incl > 0 && !net && !vat) { net = L.r2(incl / (1 + rate / 100)); vat = L.r2(incl - net); }
  return { exp_date: S(f, "exp_date") || L.today(), category: S(f, "category") || "Other", description: S(f, "description"),
    net: L.r2(net), vat: L.r2(vat), total: L.r2(net + vat), method: S(f, "method") || "cash", ref: S(f, "ref") };
}

async function editExpenseGet(req, ctx) {
  const exp = await Q.get("SELECT * FROM expenses WHERE id=?", Number(ctx.params[0]));
  if (!exp) return go("/expenses", "", "Expense not found.");
  if (!await L.canEditExpense(ctx.user, exp)) return go("/expenses", "", "Only the person who saved it (for 24 hours) or the manager can change this expense.");
  return await expenseForm(req, ctx, exp);
}

async function saveExpenseEdit(ctx) {
  return (async () => {
    const exp = await Q.get("SELECT * FROM expenses WHERE id=?", Number(ctx.params[0]));
    if (!exp) return go("/expenses", "", "Expense not found.");
    if (!await L.canEditExpense(ctx.user, exp)) return go("/expenses", "", "Only the person who saved it (for 24 hours) or the manager can change this expense.");
    const f = await ctx.req.formData();
    const next = await readExpense(f);
    if (!next.description) return go(`/expenses/${exp.id}/edit`, "", "Enter a description.");
    if (await L.monthClosed(exp.exp_date) || await L.monthClosed(next.exp_date)) return go("/expenses", "", "That month is closed.");
    await Q.run("UPDATE expenses SET exp_date=?, category=?, description=?, net=?, vat=?, total=?, method=?, ref=? WHERE id=?", next.exp_date, next.category, next.description, next.net, next.vat, next.total, next.method, next.ref, exp.id);
    await L.log(ctx.user, "expense", exp.id, "edit", exp, next);
    return go("/expenses", "Expense saved. The change is logged.");
  })();
}

async function deleteExpense(ctx) {
  return (async () => {
    const exp = await Q.get("SELECT * FROM expenses WHERE id=?", Number(ctx.params[0]));
    if (!exp) return go("/expenses", "", "Expense not found.");
    if (!await L.canEditExpense(ctx.user, exp)) return go("/expenses", "", "Only the person who saved it (for 24 hours) or the manager can delete this expense.");
    if (await L.monthClosed(exp.exp_date)) return go("/expenses", "", "That month is closed.");
    await Q.run("DELETE FROM expenses WHERE id=?", exp.id);
    await L.log(ctx.user, "expense", exp.id, "delete", exp, null);
    return go("/expenses", "Expense deleted. The change is logged.");
  })();
}

export const workshopRoutes = [
  ["GET", /^\/job-cards\/new$/, jcForm],
  ["POST", /^\/job-cards$/, (req, ctx) => saveJobCard({ ...ctx, req }, true)],
  ["GET", /^\/job-cards\/(\d+)$/, jcShow],
  ["GET", /^\/job-cards\/(\d+)\/edit$/, jcForm],
  ["POST", /^\/job-cards\/(\d+)\/edit$/, (req, ctx) => saveJobCard({ ...ctx, req }, false)],
  ["GET", /^\/work-reports\/new$/, wrForm],
  ["POST", /^\/work-reports$/, (req, ctx) => createWorkReport({ ...ctx, req })],
  ["GET", /^\/work-reports\/(\d+)$/, wrShow],
  ["GET", /^\/work-reports\/(\d+)\/edit$/, wrEditForm],
  ["POST", /^\/work-reports\/(\d+)\/edit$/, (req, ctx) => saveWorkReportEdit({ ...ctx, req })],
  ["POST", /^\/work-reports\/(\d+)\/photo$/, async (req, ctx) => (async () => {
    const id = Number(ctx.params[0]);
    const d = await L.getDoc(id, "workreport");
    if (!d) return go("/work-reports", "", "Work report not found.");
    if (!PHOTOS_ON) return go(`/work-reports/${id}`, "", NO_PHOTOS);
    const f = await req.formData();
    let name = "";
    const saved = f.get("photo_file");
    if (typeof saved === "string" && saved) {
      if (!/^[A-Za-z0-9_-]+\.(jpg|jpeg|png|webp)$/.test(saved)) return go(`/work-reports/${id}`, "", "That photo could not be added.");
      if (!Bun.file(join(PHOTO_DIR, saved)).size) return go(`/work-reports/${id}`, "", "The uploaded photo was not saved. Try again.");
      name = saved;
    } else {
      const file = f.get("photo");
      if (!file || typeof file === "string") return go(`/work-reports/${id}`, "", "Choose a photo first.");
      if (!/^image\/(jpeg|png|webp)$/.test(String(file.type || ""))) return go(`/work-reports/${id}`, "", "Only image files can be uploaded.");
      if (file.size > 1024 * 1024) return go(`/work-reports/${id}`, "", "Use the Upload photo button");
      name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${file.type === "image/jpeg" ? "jpg" : file.type.split("/")[1]}`;
      try { await Bun.write(join(PHOTO_DIR, name), file); }
      catch (e) { console.error("Photo save failed:", e); return go(`/work-reports/${id}`, "", "The photo could not be saved. Try again."); }
    }
    const extra = JSON.parse(d.extra || "{}");
    extra.photos = [...(extra.photos || []), { file: name, caption: "" }];
    await Q.run("UPDATE docs SET extra=? WHERE id=? AND kind='workreport'", JSON.stringify(extra), id);
    return go(`/work-reports/${id}`, "Photo added.");
  })()],
  ["POST", /^\/api\/photo$/, addPhoto],
  ["GET", /^\/parts\/new$/, partForm],
  ["POST", /^\/parts\/new$/, async (req, ctx) => (async () => {
    if (!canEditParts(ctx.user)) return go("/parts", "", "Only a director, manager, sales person or store keeper can change parts.");
    const f = await req.formData();
    const category = S(f, "category") === "__other" ? S(f, "category_other").trim() : (S(f, "category") || "Universal");
    const brand = S(f, "brand") === "__other" ? S(f, "brand_other").trim() : (S(f, "brand") || "Universal");
    const model = S(f, "model") === "__other" ? S(f, "model_other").trim() : (S(f, "model") || "All models");
    // A part code is optional, but two parts cannot share one. A blank code is stored as empty (NULL), which any number of parts may have.
    let info;
    try {
      info = await Q.run("INSERT INTO parts (name, code, unit, cost, price, stock, reorder_level, category, brand, model) VALUES (?,?,?,?,?,?,?,?,?,?)", S(f, "name"), S(f, "code") || null, S(f, "unit") || "pcs", N(f, "cost"), N(f, "price"), N(f, "stock"), N(f, "reorder_level"), category, brand, model);
    } catch (e) {
      if (/UNIQUE|duplicate key/i.test(String(e?.message))) return go("/parts/new", "", `The part code ${S(f, "code")} is already used by another part. Use a different code, or leave it blank.`);
      throw e;
    }
    return go(`/parts/${Number(info.id)}`, "Part added.");
  })()],
  ["GET", /^\/parts\/(\d+)$/, partShow],
  ["GET", /^\/parts\/(\d+)\/edit$/, partForm],
  ["POST", /^\/parts\/(\d+)\/edit$/, async (req, ctx) => (async () => {
    if (!canEditParts(ctx.user)) return go("/parts", "", "Only a director, manager, sales person or store keeper can change parts.");
    const f = await req.formData(); const id = Number(ctx.params[0]);
    const old = await Q.get("SELECT * FROM parts WHERE id=?", id);
    const category = S(f, "category") === "__other" ? S(f, "category_other").trim() : (S(f, "category") || "Universal");
    const brand = S(f, "brand") === "__other" ? S(f, "brand_other").trim() : (S(f, "brand") || "Universal");
    const model = S(f, "model") === "__other" ? S(f, "model_other").trim() : (S(f, "model") || "All models");
    const clash = S(f, "code") ? await Q.get("SELECT id FROM parts WHERE code=? AND id<>?", S(f, "code"), id) : null;
    if (clash) return go(`/parts/${id}/edit`, "", `The part code ${S(f, "code")} is already used by another part. Use a different code, or leave it blank.`);
    await Q.tx(async () => {
      await Q.run("UPDATE parts SET name=?, code=?, unit=?, cost=?, price=?, stock=?, reorder_level=?, category=?, brand=?, model=? WHERE id=?", S(f, "name"), S(f, "code") || null, S(f, "unit"), N(f, "cost"), N(f, "price"), N(f, "stock"), N(f, "reorder_level"), category, brand, model, id);
      if (N(f, "stock") !== old.stock) await Q.run("INSERT INTO stock_moves (part_id, qty, unit_cost, reason, user_id) VALUES (?,?,?,?,?)", id, N(f, "stock") - old.stock, N(f, "cost"), "Stock corrected on the part record", ctx.user.id);
    });
    return go(`/parts/${id}`, "Part saved.");
  })()],
  ["POST", /^\/parts\/(\d+)\/stock$/, async (req, ctx) => (async () => {
    if (!canEditParts(ctx.user)) return go("/parts", "", "Only a director, manager, sales person or store keeper can change parts.");
    const f = await req.formData(); const id = Number(ctx.params[0]);
    await addStock(id, N(f, "qty"), N(f, "unit_cost"), S(f, "reason") || "Stock movement", "", ctx.user.id);
    return go(`/parts/${id}`, "Stock movement posted.");
  })()],
  ["GET", /^\/expenses\/new$/, expenseForm],
  ["POST", /^\/expenses\/new$/, async (req, ctx) => (async () => {
    const f = await req.formData();
    const x = await readExpense(f);
    if (!x.description) return go("/expenses/new", "", "Enter a description.");
    if (await L.monthClosed(x.exp_date)) return go("/expenses", "", "That month is closed.");
    await Q.tx(async () => {
      const info = await Q.run("INSERT INTO expenses (exp_date, category, description, net, vat, total, method, ref, user_id) VALUES (?,?,?,?,?,?,?,?,?)", x.exp_date, x.category, x.description, x.net, x.vat, x.total, x.method, x.ref, ctx.user.id);
      const id = Number(info.id);
      await L.log(ctx.user, "expense", id, "create", null, { description: x.description, total: x.total, method: x.method });
    });
    return go("/expenses", "Expense saved.");
  })()],
  ["GET", /^\/expenses\/(\d+)\/edit$/, editExpenseGet],
  ["POST", /^\/expenses\/(\d+)\/edit$/, (req, ctx) => saveExpenseEdit({ ...ctx, req })],
  ["POST", /^\/expenses\/(\d+)\/delete$/, (req, ctx) => deleteExpense(ctx)],
];
