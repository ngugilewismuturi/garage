// Petty cash book: a daily book for the petty cash box.
import * as Q from "./dbx.js";
import * as L from "./lib.js";
import { layout, esc, field, sel, table } from "./views.js";
import { S, N, go, upsertVehicle, vehicles } from "./util.js";
import { isBoss } from "./access.js";
import { can } from "./access.js";

const html = (s) => new Response(s, { headers: { "content-type": "text/html; charset=utf-8" } });
const EXP_CATS = ["Rent", "Electricity and water", "Tools and consumables", "Transport", "Other"];
const SPEND_FOR = ["part", "consumable", "labour", "expense"];
const SPEND_LABEL = { part: "Part (for a car)", consumable: "Consumable (for a car)", labour: "Labour (for a car)", expense: "An expense" };
const KIND_LABEL = { added: "Money added", spent: "Spend", returned: "Money returned" };

export async function dayTotals(day) {
  const rows = await Q.all("SELECT * FROM petty_cash WHERE entry_date=? AND voided=0", day);
  let added = 0, spent = 0, returned = 0;
  for (const r of rows) {
    if (r.kind === "added") added += r.amount;
    else if (r.kind === "spent") spent += r.amount;
    else if (r.kind === "returned") returned += r.amount;
  }
  return { rows, added: L.r2(added), spent: L.r2(spent), returned: L.r2(returned) };
}

function prevDay(day) { return L.addDays(day, -1); }

export async function carryForDay(target) {
  const allDays = (await Q.all("SELECT entry_date AS d FROM petty_cash UNION SELECT day AS d FROM petty_counts")).map((r) => r.d).filter(Boolean);
  if (!allDays.length) return 0;
  const minDay = allDays.reduce((a, b) => (a < b ? a : b));
  if (target <= minDay) return 0;
  let carry = 0;
  let d = minDay;
  const end = prevDay(target);
  while (d <= end) {
    const t = await dayTotals(d);
    const expected = L.r2(carry + t.added - t.spent - t.returned);
    const c = await Q.get("SELECT counted FROM petty_counts WHERE day=?", d);
    carry = c ? Number(c.counted) : expected;
    d = L.addDays(d, 1);
  }
  return L.r2(carry);
}

async function canEditPetty(user, spend) {
  if (!user || !spend) return false;
  if (await L.monthClosed(spend.entry_date)) return false;
  if (isBoss(user)) return true;
  return spend.user_id === user.id && L.hoursSince(spend.created_at) <= 24;
}

export async function waitingSpends(vehicleId) {
  if (!vehicleId) return [];
  return await Q.all("SELECT * FROM petty_cash WHERE voided=0 AND jobcard_id IS NULL AND vehicle_id=? AND category IN ('part','consumable','labour') ORDER BY id", vehicleId);
}

export async function landSpend(spend, jobcardId, jcNumber, userId) {
  if (!spend) return null;
  const already = await Q.get("SELECT 1 x FROM jobcard_costs WHERE petty_id=?", spend.id);
  if (already) return null;
  const kindMap = { part: "bought", consumable: "consumable", labour: "labour" };
  const kind = kindMap[spend.category] || "bought";
  const net = L.r2(Number(spend.amount) - Number(spend.vat || 0));
  let workerId = spend.worker_id || null;
  let workerName = spend.worker_name || "";
  if (kind === "labour" && !workerId && !workerName) workerName = "Outside";
  await Q.run("INSERT INTO jobcard_costs (jobcard_id, description, kind, qty, unit_cost, vat, worker_id, worker_name, vat_on, paid_from, petty_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)", jobcardId, spend.description || "Petty cash spend", kind, 1, net, spend.vat || 0, workerId, workerName, spend.vat_on ? 1 : 0, "petty", spend.id);
  await Q.run("UPDATE petty_cash SET jobcard_id=? WHERE id=?", jobcardId, spend.id);
  return true;
}

function pcNumber(id) { return `PC-${String(id).padStart(4, "0")}`; }

async function pettyPage(req, ctx) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(ctx.url.searchParams.get("day") || "") ? ctx.url.searchParams.get("day") : L.today();
  const bf = await carryForDay(day);
  const t = await dayTotals(day);
  const expected = L.r2(bf + t.added - t.spent - t.returned);
  const countRow = await Q.get("SELECT * FROM petty_counts WHERE day=?", day);
  const counted = countRow ? Number(countRow.counted) : null;
  const carried = counted === null ? expected : L.r2(counted);
  const diff = counted === null ? 0 : L.r2(counted - expected);
  const staff = await Q.all("SELECT * FROM users WHERE active=1 AND paid=1 ORDER BY name");
  const entryRows = [];
  for (const e of t.rows) {
    const worker = e.kind === "spent" && e.worker_id ? (await Q.get("SELECT name FROM users WHERE id=?", e.worker_id))?.name || "" : "";
    const who = e.kind === "spent" ? (e.worker_name || worker) : (e.description || "");
    const edit = await canEditPetty(ctx.user, e);
    entryRows.push([pcNumber(e.id), KIND_LABEL[e.kind] || e.kind, e.description || "—", L.fmt(e.amount),
      e.kind === "spent" ? (e.category === "expense" ? (e.expense_category || "Expense") : (e.category || "—")) : "—",
      who || "—", e.receipt_no || "—",
      { html: edit ? `<a class="btn ghost sm" href="/petty-cash/spend/${e.id}/edit?day=${day}">Edit</a>` : "" }]);
  }
  const entriesHtml = t.rows.length
    ? table(["#", "Kind", "Description", "Amount", "Category", "Paid to / from", "Receipt", ""], entryRows)
    : `<p class="muted">No entries for this day.</p>`;

  const waiting = await Q.all("SELECT pc.*, v.reg_no FROM petty_cash pc LEFT JOIN vehicles v ON v.id=pc.vehicle_id WHERE pc.voided=0 AND pc.jobcard_id IS NULL AND pc.category IN ('part','consumable','labour') ORDER BY pc.id");
  const waitingHtml = waiting.length
    ? table(["#", "Date", "Car", "What", "Amount", ""], waiting.map((w) => [pcNumber(w.id), L.longDate(w.entry_date), w.reg_no || "—", w.description || "—", L.fmt(w.amount), ""]))
    : `<p class="muted">None waiting.</p>`;

  const main = `
  <div class="card"><h2>Petty cash · ${esc(L.longDate(day))}</h2>
    <form method="get" action="/petty-cash" style="display:flex;gap:8px;align-items:flex-end;margin-bottom:12px">
      <div class="f"><label>Day</label><input type="date" name="day" value="${day}"></div>
      <button class="btn ghost">Show</button>
      <a class="btn ghost" href="/petty-cash?day=${L.addDays(day, -1)}">Previous day</a>
      <a class="btn ghost" href="/petty-cash?day=${L.addDays(day, 1)}">Next day</a>
    </form>
    <div class="kpis">
      <div class="kpi"><div class="txt"><div class="k">Brought forward</div><div class="v">KES ${L.fmt(bf)}</div></div></div>
      <div class="kpi"><div class="txt"><div class="k">Added</div><div class="v">KES ${L.fmt(t.added)}</div></div></div>
      <div class="kpi"><div class="txt"><div class="k">Spent</div><div class="v">KES ${L.fmt(t.spent)}</div></div></div>
      <div class="kpi"><div class="txt"><div class="k">Returned</div><div class="v">KES ${L.fmt(t.returned)}</div></div></div>
      <div class="kpi"><div class="txt"><div class="k">Expected in the box</div><div class="v">KES ${L.fmt(expected)}</div></div></div>
      <div class="kpi"><div class="txt"><div class="k">Counted</div><div class="v">${counted === null ? "—" : `KES ${L.fmt(counted)}`}</div></div></div>
      <div class="kpi"><div class="txt"><div class="k">Difference</div><div class="v">${counted === null ? "—" : `KES ${L.fmt(diff)} ${diff < 0 ? "(short)" : diff > 0 ? "(over)" : ""}`}</div></div></div>
      <div class="kpi"><div class="txt"><div class="k">Carried forward</div><div class="v">KES ${L.fmt(carried)}</div></div></div>
    </div>
    ${counted === null ? "" : `<p class="muted">Petty cash spent on cars, waiting for a job card: KES ${L.fmt((await Q.get("SELECT COALESCE(SUM(amount),0) v FROM petty_cash WHERE voided=0 AND jobcard_id IS NULL AND category IN ('part','consumable','labour')")).v)}</p>`}
  </div>

  <div class="panel"><div class="ph"><h2>Money added</h2></div>
    <form method="post" action="/petty-cash/added">
      <input type="hidden" name="day" value="${day}">
      <div class="row">${field("amount", "Amount, KES", "", 'type="number" step="0.01" required')}${field("description", "From whom", "", "required")}</div>
      <div class="actions"><button class="btn gold">Add money</button></div>
    </form>
  </div>

  <div class="panel"><div class="ph"><h2>Money returned</h2></div>
    <form method="post" action="/petty-cash/returned">
      <input type="hidden" name="day" value="${day}">
      <div class="row">${field("amount", "Amount, KES", "", 'type="number" step="0.01" required')}${field("description", "To whom", "", "required")}</div>
      <div class="actions"><button class="btn gold">Return money</button></div>
    </form>
  </div>

  <div class="panel"><div class="ph"><h2>A spend</h2></div>
    <form method="post" action="/petty-cash/spend">
      <input type="hidden" name="day" value="${day}">
      <div class="row">
        <div class="f"><label>Date</label><input type="date" name="entry_date" value="${day}" required></div>
        <div class="f"><label>What it is for</label><select name="spend_for" id="spend_for" onchange="spendForChanged()">${SPEND_FOR.map((k) => `<option value="${k}">${SPEND_LABEL[k]}</option>`).join("")}</select></div>
      </div>
      <div class="row">${field("description", "Item or description", "", "required")}${field("amount", "Amount paid, KES", "", 'type="number" step="0.01" required')}</div>
      <div class="row">
        <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="vat_on" value="1" style="width:16px;height:16px"> VAT on the receipt</label>
        ${field("receipt_no", "Receipt no.", "")}
      </div>
      <div id="car_fields">
        <div class="row">
          <div class="f"><label>Vehicle registration</label><input name="reg_no" placeholder="KDA 123A"></div>
          <div class="f"><label>Or job card number</label><input name="jobcard_no" placeholder="JC-..."></div>
        </div>
        <div class="row" id="labour_fields" style="display:none">
          <div class="f"><label>Who (labour)</label><select name="worker_id">${staff.map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join("")}<option value="outside">Someone outside</option></select></div>
          <div class="f"><label>Outside name</label><input name="worker_name" placeholder="Name"></div>
        </div>
      </div>
      <div id="exp_fields" style="display:none">
        <div class="row"><div class="f"><label>Expense category</label><select name="expense_category">${EXP_CATS.map((c) => `<option value="${c}">${c}</option>`).join("")}</select></div></div>
      </div>
      <div class="actions"><button class="btn gold">Save spend</button></div>
    </form>
    <script>
    function spendForChanged(){
      const v = document.getElementById('spend_for').value;
      const car = document.getElementById('car_fields');
      const exp = document.getElementById('exp_fields');
      const lab = document.getElementById('labour_fields');
      const isExp = v === 'expense';
      car.style.display = isExp ? 'none' : '';
      exp.style.display = isExp ? '' : 'none';
      lab.style.display = (v === 'labour') ? '' : 'none';
    }
    spendForChanged();
    </script>
  </div>

  <div class="panel"><div class="ph"><h2>Cash counted</h2></div>
    <form method="post" action="/petty-cash/count">
      <input type="hidden" name="day" value="${day}">
      <div class="row">${field("counted", "Counted in the box, KES", counted === null ? "" : counted, 'type="number" step="0.01"')}${field("note", "Note (optional)", countRow?.note || "")}</div>
      <div class="actions"><button class="btn gold">Save count</button></div>
    </form>
  </div>

  <div class="panel"><div class="ph"><h2>Entries for ${esc(L.longDate(day))}</h2></div>${entriesHtml}</div>

  <div class="panel"><div class="ph"><h2>Waiting for a job card</h2></div>${waitingHtml}</div>
  `;
  return html(await layout(ctx.user, "Petty cash", main, { path: "/petty-cash" }));
}

async function saveAdded(ctx) {
  return (async () => {
    const f = await ctx.req.formData();
    const day = S(f, "day") || L.today();
    const amount = N(f, "amount");
    const desc = S(f, "description");
    if (amount <= 0) return go(`/petty-cash?day=${day}`, "", "Enter the amount added.");
    if (!desc) return go(`/petty-cash?day=${day}`, "", "Enter who the money is from.");
    if (await L.monthClosed(day)) return go(`/petty-cash?day=${day}`, "", "That month is closed.");
    const id = Number((await Q.run("INSERT INTO petty_cash (entry_date, kind, amount, description, user_id) VALUES (?,?,?,?,?)", day, "added", amount, desc, ctx.user.id)).id);
    await L.log(ctx.user, "petty_cash", id, "create", null, { kind: "added", amount, desc });
    return go(`/petty-cash?day=${day}`, "Money added.");
  })();
}

async function saveReturned(ctx) {
  return (async () => {
    const f = await ctx.req.formData();
    const day = S(f, "day") || L.today();
    const amount = N(f, "amount");
    const desc = S(f, "description");
    if (amount <= 0) return go(`/petty-cash?day=${day}`, "", "Enter the amount returned.");
    if (!desc) return go(`/petty-cash?day=${day}`, "", "Enter who the money went to.");
    if (await L.monthClosed(day)) return go(`/petty-cash?day=${day}`, "", "That month is closed.");
    const id = Number((await Q.run("INSERT INTO petty_cash (entry_date, kind, amount, description, user_id) VALUES (?,?,?,?,?)", day, "returned", amount, desc, ctx.user.id)).id);
    await L.log(ctx.user, "petty_cash", id, "create", null, { kind: "returned", amount, desc });
    return go(`/petty-cash?day=${day}`, "Money returned.");
  })();
}

async function resolveVehicle(regNo, jobcardNo) {
  let jobcardId = null;
  if (jobcardNo) {
    const jc = await Q.get("SELECT * FROM docs WHERE kind='jobcard' AND number=?", String(jobcardNo).trim());
    if (jc) jobcardId = jc.id;
  }
  let vehicleId = null;
  if (jobcardId) {
    const jc = await L.getDoc(jobcardId, "jobcard");
    vehicleId = jc?.vehicle_id || null;
  }
  if (!vehicleId && regNo) {
    const reg = String(regNo).trim().toUpperCase().replace(/\s+/g, " ");
    let v = await Q.get("SELECT * FROM vehicles WHERE reg_no=?", reg);
    if (!v && reg) {
      await Q.run("INSERT INTO vehicles (reg_no) VALUES (?) ON CONFLICT(reg_no) DO NOTHING", reg);
      v = await Q.get("SELECT * FROM vehicles WHERE reg_no=?", reg);
    }
    vehicleId = v?.id || null;
  }
  return { vehicleId, jobcardId };
}

async function saveSpend(ctx) {
  return (async () => {
    const f = await ctx.req.formData();
    const day = S(f, "day") || L.today();
    const entryDate = S(f, "entry_date") || day;
    const spendFor = S(f, "spend_for") || "expense";
    const desc = S(f, "description");
    const amount = N(f, "amount");
    const vatOn = f.get("vat_on") === "1" ? 1 : 0;
    const receiptNo = S(f, "receipt_no");
    if (!desc) return go(`/petty-cash?day=${day}`, "", "Enter what the spend is for.");
    if (amount <= 0) return go(`/petty-cash?day=${day}`, "", "Enter the amount paid.");
    if (await L.monthClosed(entryDate)) return go(`/petty-cash?day=${day}`, "", "That month is closed.");
    const rate = await L.vatRate();
    const vat = vatOn ? L.r2((amount * rate) / (100 + rate)) : 0;
    const net = L.r2(amount - vat);
    const isExpense = spendFor === "expense";
    const category = isExpense ? "expense" : spendFor;
    let vehicleId = null, jobcardId = null;
    let workerId = null, workerName = "";
    if (!isExpense) {
      const r = await resolveVehicle(S(f, "reg_no"), S(f, "jobcard_no"));
      vehicleId = r.vehicleId;
      jobcardId = r.jobcardId;
      if (spendFor === "labour") {
        const w = S(f, "worker_id");
        if (w && w !== "outside") { workerId = Number(w); const u = await Q.get("SELECT name FROM users WHERE id=?", workerId); workerName = u?.name || ""; }
        else workerName = S(f, "worker_name") || "Outside";
      }
    }
    const expenseCategory = isExpense ? (S(f, "expense_category") || "Other") : "";

    const id = Number((await Q.run(`INSERT INTO petty_cash (entry_date, kind, amount, description, category, worker_id, worker_name,
      expense_category, vehicle_id, jobcard_id, receipt_no, vat_on, vat, user_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, entryDate, "spent", amount, desc, category, workerId, workerName, expenseCategory, vehicleId, jobcardId, receiptNo, vatOn, vat, ctx.user.id)).id);

    let expenseId = null;
    if (isExpense) {
      expenseId = Number((await Q.run("INSERT INTO expenses (exp_date, category, description, net, vat, total, method, ref, user_id) VALUES (?,?,?,?,?,?,?,?,?)", entryDate, expenseCategory, desc, net, vat, amount, "petty", receiptNo, ctx.user.id)).id);
      await Q.run("UPDATE petty_cash SET expense_id=? WHERE id=?", expenseId, id);
    }
    if (!isExpense && jobcardId) {
      await landSpend(await Q.get("SELECT * FROM petty_cash WHERE id=?", id), jobcardId, (await L.getDoc(jobcardId, "jobcard"))?.number, ctx.user.id);
    }
    await L.log(ctx.user, "petty_cash", id, "create", null, { kind: "spent", amount, desc });
    return go(`/petty-cash?day=${day}`, "Spend saved.");
  })();
}

async function spendEditGet(req, ctx) {
  const id = Number(ctx.params[0]);
  const spend = await Q.get("SELECT * FROM petty_cash WHERE id=?", id);
  if (!spend) return go("/petty-cash", "", "Spend not found.");
  if (!(await canEditPetty(ctx.user, spend))) return go("/petty-cash", "", "Only the person who saved it (for 24 hours) or the manager can change this spend.");
  const day = ctx.url.searchParams.get("day") || spend.entry_date;
  const isExpense = spend.category === "expense";
  const staff = await Q.all("SELECT * FROM users WHERE active=1 AND paid=1 ORDER BY name");
  const main = `<form method="post" action="/petty-cash/spend/${id}/edit">
    <input type="hidden" name="day" value="${day}">
    <div class="card"><h2>Edit spend ${pcNumber(id)}</h2>
      <div class="row">
        <div class="f"><label>Date</label><input type="date" name="entry_date" value="${spend.entry_date}" required></div>
        <div class="f"><label>What it is for</label><select name="spend_for">${SPEND_FOR.map((k) => `<option value="${k}"${spend.category === k ? " selected" : ""}>${SPEND_LABEL[k]}</option>`).join("")}</select></div>
      </div>
      ${field("description", "Item or description", spend.description || "", "required")}
      ${field("amount", "Amount paid, KES", spend.amount, 'type="number" step="0.01" required')}
      <div class="row">
        <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="vat_on" value="1" ${spend.vat_on ? "checked" : ""} style="width:16px;height:16px"> VAT on the receipt</label>
        ${field("receipt_no", "Receipt no.", spend.receipt_no || "")}
      </div>
      ${field("reg_no", "Vehicle registration", spend.vehicle_id ? ((await Q.get("SELECT reg_no FROM vehicles WHERE id=?", spend.vehicle_id))?.reg_no || "") : "")}
      ${field("jobcard_no", "Job card number", spend.jobcard_id ? ((await L.getDoc(spend.jobcard_id, "jobcard"))?.number || "") : "")}
      ${isExpense ? sel("expense_category", "Expense category", EXP_CATS, spend.expense_category || "Other") : ""}
      <div class="actions"><button class="btn gold">Save spend</button><a class="btn ghost" href="/petty-cash?day=${day}">Cancel</a></div>
    </div></form>`;
  return html(await layout(ctx.user, "Edit spend", main, { path: "/petty-cash" }));
}

async function saveSpendEdit(ctx) {
  return (async () => {
    const id = Number(ctx.params[0]);
    const spend = await Q.get("SELECT * FROM petty_cash WHERE id=?", id);
    if (!spend) return go("/petty-cash", "", "Spend not found.");
    if (!(await canEditPetty(ctx.user, spend))) return go("/petty-cash", "", "Only the person who saved it (for 24 hours) or the manager can change this spend.");
    const f = await ctx.req.formData();
    const day = S(f, "day") || spend.entry_date;
    const entryDate = S(f, "entry_date") || spend.entry_date;
    const spendFor = S(f, "spend_for") || spend.category;
    const desc = S(f, "description");
    const amount = N(f, "amount");
    const vatOn = f.get("vat_on") === "1" ? 1 : 0;
    const receiptNo = S(f, "receipt_no");
    if (!desc) return go(`/petty-cash/spend/${id}/edit?day=${day}`, "", "Enter what the spend is for.");
    if (amount <= 0) return go(`/petty-cash/spend/${id}/edit?day=${day}`, "", "Enter the amount paid.");
    if (await L.monthClosed(spend.entry_date) || await L.monthClosed(entryDate)) return go("/petty-cash", "", "That month is closed.");
    const rate = await L.vatRate();
    const vat = vatOn ? L.r2((amount * rate) / (100 + rate)) : 0;
    const net = L.r2(amount - vat);
    const isExpense = spendFor === "expense";
    const category = isExpense ? "expense" : spendFor;
    const r = await resolveVehicle(S(f, "reg_no"), S(f, "jobcard_no"));
    const vehicleId = isExpense ? spend.vehicle_id : (r.vehicleId || spend.vehicle_id);
    const jobcardId = isExpense ? spend.jobcard_id : r.jobcardId;
    const expenseCategory = isExpense ? (S(f, "expense_category") || spend.expense_category || "Other") : spend.expense_category || "";

    await Q.run(`UPDATE petty_cash SET entry_date=?, amount=?, description=?, category=?, expense_category=?, vehicle_id=?, jobcard_id=?, receipt_no=?, vat_on=?, vat=? WHERE id=?`, entryDate, amount, desc, category, expenseCategory, vehicleId, jobcardId, receiptNo, vatOn, vat, id);

    if (isExpense) {
      if (spend.expense_id) {
        await Q.run("UPDATE expenses SET exp_date=?, category=?, description=?, net=?, vat=?, total=?, method='petty', ref=? WHERE id=?", entryDate, expenseCategory, desc, net, vat, amount, receiptNo, spend.expense_id);
      } else {
        const eid = Number((await Q.run("INSERT INTO expenses (exp_date, category, description, net, vat, total, method, ref, user_id) VALUES (?,?,?,?,?,?,?,?,?)", entryDate, expenseCategory, desc, net, vat, amount, "petty", receiptNo, ctx.user.id)).id);
        await Q.run("UPDATE petty_cash SET expense_id=? WHERE id=?", eid, id);
      }
    } else if (spend.expense_id) {
      await Q.run("DELETE FROM expenses WHERE id=?", spend.expense_id);
      await Q.run("UPDATE petty_cash SET expense_id=NULL WHERE id=?", id);
    }

    const existingLine = await Q.get("SELECT * FROM jobcard_costs WHERE petty_id=?", id);
    if (existingLine) {
      await Q.run("DELETE FROM jobcard_costs WHERE petty_id=?", id);
    }
    if (!isExpense && jobcardId) {
      const spendRow = await Q.get("SELECT * FROM petty_cash WHERE id=?", id);
      await landSpend(spendRow, jobcardId, (await L.getDoc(jobcardId, "jobcard"))?.number, ctx.user.id);
    }
    await L.log(ctx.user, "petty_cash", id, "edit", spend, { amount, desc });
    return go(`/petty-cash?day=${day}`, "Spend saved.");
  })();
}

async function voidSpend(ctx) {
  return (async () => {
    const id = Number(ctx.params[0]);
    const spend = await Q.get("SELECT * FROM petty_cash WHERE id=?", id);
    if (!spend) return go("/petty-cash", "", "Spend not found.");
    if (!(await canEditPetty(ctx.user, spend))) return go("/petty-cash", "", "Only the person who saved it (for 24 hours) or the manager can void this spend.");
    if (await L.monthClosed(spend.entry_date)) return go("/petty-cash", "", "That month is closed.");
    if (spend.expense_id) await Q.run("DELETE FROM expenses WHERE id=?", spend.expense_id);
    await Q.run("DELETE FROM jobcard_costs WHERE petty_id=?", id);
    await Q.run("UPDATE petty_cash SET voided=1 WHERE id=?", id);
    await L.log(ctx.user, "petty_cash", id, "void", spend, null);
    return go(`/petty-cash?day=${spend.entry_date}`, "Spend voided.");
  })();
}

async function saveCount(ctx) {
  return (async () => {
    const f = await ctx.req.formData();
    const day = S(f, "day") || L.today();
    const counted = N(f, "counted");
    const note = S(f, "note");
    if (await L.monthClosed(day)) return go(`/petty-cash?day=${day}`, "", "That month is closed.");
    await Q.run("INSERT INTO petty_counts (day, counted, note, user_id) VALUES (?,?,?,?) ON CONFLICT(day) DO UPDATE SET counted=excluded.counted, note=excluded.note, user_id=excluded.user_id", day, counted, note, ctx.user.id);
    await L.log(ctx.user, "petty_counts", 0, "record", null, { day, counted });
    return go(`/petty-cash?day=${day}`, "Count saved.");
  })();
}

export const pettyRoutes = [
  ["GET", /^\/petty-cash$/, pettyPage],
  ["POST", /^\/petty-cash\/added$/, (req, ctx) => saveAdded(ctx)],
  ["POST", /^\/petty-cash\/returned$/, (req, ctx) => saveReturned(ctx)],
  ["POST", /^\/petty-cash\/spend$/, (req, ctx) => saveSpend(ctx)],
  ["GET", /^\/petty-cash\/spend\/(\d+)\/edit$/, spendEditGet],
  ["POST", /^\/petty-cash\/spend\/(\d+)\/edit$/, (req, ctx) => saveSpendEdit(ctx)],
  ["POST", /^\/petty-cash\/spend\/(\d+)\/void$/, (req, ctx) => voidSpend(ctx)],
  ["POST", /^\/petty-cash\/count$/, (req, ctx) => saveCount(ctx)],
];
