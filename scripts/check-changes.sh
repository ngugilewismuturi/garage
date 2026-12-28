#!/usr/bin/env bash
# Check the dashboard shortcuts, weekly report, invoice edit, blank names, searches and checklist.
set -u
BASE="${BASE:-http://127.0.0.1:8788}"
if echo "$BASE" | grep -q ':8787'; then echo "Refusing to run against port 8787 (the shop)."; exit 1; fi
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
JAR=$(mktemp)
fail=0
ok() { echo "PASS: $1"; }
bad() { echo "FAIL: $1"; fail=1; }
# Sign in on the test copy. A starting password must be changed at the first sign-in, so it is
# changed to a test password here, the same way smoke.js and the seed script do it.
signin() { # signin JAR USERNAME STARTING_PASSWORD TEST_PASSWORD
  local jar="$1" user="$2" start="$3" own="$4" code loc
  code=$(curl -s -c "$jar" -b "$jar" -o /dev/null -w '%{http_code}' -X POST "$BASE/login" --data-urlencode "username=$user" --data-urlencode "password=$own")
  [ "$code" = 303 ] && return 0
  loc=$(curl -s -c "$jar" -b "$jar" -o /dev/null -w '%{redirect_url}' -X POST "$BASE/login" --data-urlencode "username=$user" --data-urlencode "password=$start")
  case "$loc" in */password) curl -s -c "$jar" -b "$jar" -o /dev/null -X POST "$BASE/password" --data-urlencode "current=$start" --data-urlencode "new_password=$own" --data-urlencode "again=$own" ;; esac
}
q() { (cd "$ROOT" && GARAGE_DATA=.testdata "$FREEBUFF_BUN" -e "import {db} from './src/db.js'; $1"); }
TODAY=$(date +%F)

signin "$JAR" director Garage2026 seed-director-pass

# 1. Director dashboard: a summary of the week and the month, no page shortcut board.
curl -s -b "$JAR" -o /tmp/dash.html "$BASE/"
grep -q "All sections" /tmp/dash.html && bad "shortcut board still on the dashboard" || ok "dashboard page shortcuts removed"
grep -q "This week," /tmp/dash.html && grep -q "This month," /tmp/dash.html && ok "dashboard shows this week and this month" || bad "week or month summary missing"
grep -q "Cars registered" /tmp/dash.html && ok "dashboard counts registered cars" || bad "registered cars count missing"
grep -q 'href="/invoices/new"' /tmp/dash.html && bad "new invoice still on the dashboard" || ok "no new invoice on the dashboard"
grep -q 'href="/quotations/new"' /tmp/dash.html && bad "new quotation still on the dashboard" || ok "no new quotation on the dashboard"
grep -q 'href="/registrations/new"' /tmp/dash.html && ok "dashboard starts with a car registration" || bad "registration button missing"

# 2. Weekly report.
code=$(curl -s -b "$JAR" -o /tmp/weekly.html -w '%{http_code}' "$BASE/reports/weekly")
[ "$code" = 200 ] && ok "weekly report opens (200)" || bad "weekly report = $code"
grep -q "Sunday to Saturday" /tmp/weekly.html && grep -q "Saturday at 20:00" /tmp/weekly.html && ok "weekly report states the week and when it is made" || bad "week note missing"
grep -q "Make this week's report now" /tmp/weekly.html && ok "weekly report can be made now" || bad "make-now button missing"
curl -s -b "$JAR" -o /tmp/weeklylive.html "$BASE/reports/live/weekly"
grep -q "Sales, without VAT" /tmp/weeklylive.html && grep -q "Job cards" /tmp/weeklylive.html && grep -q "Work reports" /tmp/weeklylive.html && ok "weekly figures have sales and work" || bad "weekly report content missing"

# 3. A client with no name shows as Individual.
curl -s -b "$JAR" -o /dev/null -X POST "$BASE/customers/new" -d 'name=&phone=0700111222&address=&email=&kra_pin=&note='
CID=$(q 'const c=db.query("SELECT id FROM customers WHERE phone=?").get("0700111222"); console.log(c?.id ?? "")')
NAME=$(q 'const c=db.query("SELECT name FROM customers WHERE id=?").get('"$CID"'); console.log(c?.name ?? "")')
[ "$NAME" = "Individual" ] && ok "blank name saved as Individual" || bad "blank name saved as [$NAME]"

# 4. Invoice, then its edit page.
curl -s -b "$JAR" -o /dev/null -X POST "$BASE/invoices" \
  -d "customer_id=$CID&reg_no=KDA 123X&make_model=Toyota Probox&mileage=1000&doc_date=$TODAY&due_on=On collection&parent_id=&vat_on=1&complaint=brakes&note=&prices_include_vat=&description=Brake pads&kind=part&qty=2&price=1000&vat=1"
IID=$(q 'const d=db.query("SELECT id FROM docs WHERE kind=? ORDER BY id DESC LIMIT 1").get("invoice"); console.log(d?.id ?? "")')
[ -n "$IID" ] && ok "invoice created (id $IID)" || bad "invoice not created"
code=$(curl -s -b "$JAR" -o /tmp/edit.html -w '%{http_code}' "$BASE/invoices/$IID/edit")
[ "$code" = 200 ] && ok "invoice edit page opens (200)" || bad "invoice edit = $code"
grep -q "Brake pads" /tmp/edit.html && ok "edit page loads the lines" || bad "edit page has no lines"
grep -q "Save invoice" /tmp/edit.html && ok "edit page has a save button" || bad "save button missing"
curl -s -b "$JAR" -o /tmp/inv.html "$BASE/invoices/$IID"
grep -q ">Edit<" /tmp/inv.html && ok "invoice page shows Edit" || bad "Edit button missing"

# 5. No VAT reason box any more.
curl -s -b "$JAR" -o /tmp/newinv.html "$BASE/invoices/new"
grep -q "Reason, if VAT is off" /tmp/newinv.html && bad "VAT reason box still shown" || ok "VAT reason box removed"

# 6. Number plate search.
curl -s -b "$JAR" -o /tmp/reg.html "$BASE/invoices?q=KDA"
grep -q "INV-" /tmp/reg.html && ok "invoice found by number plate" || bad "reg search found nothing"
curl -s -b "$JAR" -o /tmp/regc.html "$BASE/customers?q=KDA"
grep -q "Individual" /tmp/regc.html && ok "customer found by number plate" || bad "customer reg search failed"

# 7. The standalone blank checklist page is gone; ticks still print on the release note.
code=$(curl -s -b "$JAR" -o /tmp/check.html -w '%{http_code}' "$BASE/release-notes/checklist")
[ "$code" = 404 ] && ok "standalone blank checklist page removed" || bad "blank checklist page = $code"
code=$(curl -s -b "$JAR" -o /tmp/checknew.html -w '%{http_code}' "$BASE/checklists/new")
[ "$code" = 200 ] && ok "checklist form opens (200)" || bad "checklist form = $code"
grep -q 'name="item"' /tmp/checknew.html && grep -q 'name="damage"' /tmp/checknew.html && ok "checklist form asks for items and damage" || bad "checklist fields missing"
curl -s -b "$JAR" -o /dev/null -X POST "$BASE/release-notes" \
  -d "invoice_id=$IID&doc_date=$TODAY&customer_id=$CID&reg_no=KDA 123X&mileage_out=&fuel=half&released_to=&released_phone=&items=&note=&on_credit=1&credit_reason=Customer account&credit_allowed_by=Manager&check=Keys (all)&check=Radio or player&check=Spare wheel"
RID=$(q 'const d=db.query("SELECT id FROM docs WHERE kind=? ORDER BY id DESC LIMIT 1").get("release"); console.log(d?.id ?? "")')
N=$(q 'const d=db.query("SELECT extra FROM docs WHERE id=?").get('"$RID"'); console.log((JSON.parse(d?.extra||"{}").checklist||[]).length)')
[ "$N" = "3" ] && ok "release note keeps 3 ticks" || bad "release ticks = $N"
curl -s -b "$JAR" -o /tmp/rel.html "$BASE/doc/release/$RID"
grep -q "Car collection checklist" /tmp/rel.html && ok "checklist prints on the release note" || bad "checklist missing on the document"

# 8. The same client page shows the work done.
curl -s -b "$JAR" -o /tmp/cust.html "$BASE/customers/$CID"
grep -q "Work done for this client" /tmp/cust.html && ok "client page shows work history" || bad "work history missing"

# 9. Car registration: a date code, the checklist, and the step to the quotation.
code=$(curl -s -b "$JAR" -o /tmp/regform.html -w '%{http_code}' "$BASE/registrations/new")
[ "$code" = 200 ] && ok "registration form opens (200)" || bad "registration form = $code"
grep -q 'name="brand"' /tmp/regform.html && grep -q "Probox" /tmp/regform.html && ok "brand and model drop-downs on the form" || bad "brand or model list missing"
curl -s -b "$JAR" -o /dev/null -X POST "$BASE/registrations" \
  -d "doc_date=$TODAY&reg_no=KDA 900Z&brand=Toyota&model=Probox&year=2018&color=White&mileage=120000&customer_id=$CID&customer_name=&organisation=&driver=&note=Brakes&check=Keys (all)&check=Spare wheel"
RID=$(q 'const d=db.query("SELECT id, number FROM docs WHERE kind=? ORDER BY id DESC LIMIT 1").get("intake"); console.log(d?.id ?? "")')
RNUM=$(q 'const d=db.query("SELECT number FROM docs WHERE kind=? ORDER BY id DESC LIMIT 1").get("intake"); console.log(d?.number ?? "")')
[ -n "$RID" ] && ok "car registered (id $RID)" || bad "car registration failed"
case "$RNUM" in CR-*) ok "registration code starts with the date series ($RNUM)" ;; *) bad "registration number = [$RNUM]" ;; esac
curl -s -b "$JAR" -o /tmp/regshow.html "$BASE/registrations/$RID"
grep -q "$RNUM" /tmp/regshow.html && grep -q "KDA 900Z" /tmp/regshow.html && ok "registration page shows the code and the car" || bad "registration page content missing"
grep -q "Make a quotation" /tmp/regshow.html && ok "registration has the quotation step" || bad "quotation step missing"
QSTEP=$(grep -o '/quotations/new?customer=[0-9]*&vehicle=[0-9]*' /tmp/regshow.html | head -1)
curl -s -b "$JAR" -o /tmp/regquote.html "$BASE$QSTEP"
grep -q 'value="KDA 900Z"' /tmp/regquote.html && ok "quotation starts with the car and customer" || bad "quotation did not pick up the registration"
# 9b. Correct a saved registration: the code does not change.
code=$(curl -s -b "$JAR" -o /tmp/regedit.html -w '%{http_code}' "$BASE/registrations/$RID/edit")
[ "$code" = 200 ] && ok "registration edit page opens (200)" || bad "registration edit = $code"
grep -q "Correct this registration" /tmp/regedit.html && grep -q "KDA 900Z" /tmp/regedit.html && ok "edit page loads the saved car" || bad "edit page content missing"
curl -s -b "$JAR" -o /dev/null -X POST "$BASE/registrations/$RID/edit" \
  -d "reg_no=KDA 901Z&brand=Toyota&model=Probox&year=2018&color=Blue&mileage=121000&customer_type=company&company_id=&company_name=Acme Nyeri Ltd&organisation=&driver=Peter Kamau&note=Corrected plate&check=Keys (all)&check=Spare wheel"
curl -s -b "$JAR" -o /tmp/regfixed.html "$BASE/registrations/$RID"
grep -q "KDA 901Z" /tmp/regfixed.html && grep -q "Acme Nyeri Ltd" /tmp/regfixed.html && ok "wrong plate and customer corrected" || bad "correction not saved"
grep -q "$RNUM" /tmp/regfixed.html && ok "correction keeps the same code" || bad "code changed after correction"
RNUM2=$(q 'const d=db.query("SELECT number FROM docs WHERE kind=? ORDER BY id DESC LIMIT 1").get("intake"); console.log(d?.number ?? "")')
[ "$RNUM" = "$RNUM2" ] && ok "no new registration code was made" || bad "a new code was made ($RNUM2)"
ISBIZ=$(q 'const c=db.query("SELECT is_business FROM customers WHERE name=?").get("Acme Nyeri Ltd"); console.log(c?.is_business ?? "")')
[ "$ISBIZ" = "1" ] && ok "company typed at registration is saved as a company" || bad "company flag = [$ISBIZ]"

# 9c. Checklist for that car, printable with a customer signature.
VID=$(q 'const d=db.query("SELECT vehicle_id FROM docs WHERE id=?").get('"$RID"'); console.log(d?.vehicle_id ?? "")')
curl -s -b "$JAR" -o /dev/null -X POST "$BASE/checklists" \
  -d "vehicle_id=$VID&customer_id=&doc_date=$TODAY&reg_no=KDA 901Z&make_model=Toyota Probox 2018&color=Blue&chassis=&mileage=121000&fuel=Half&damage=Small dent on left door&comments=&performed_by=Test Sales&check=Keys (all)&check=Spare wheel&check=Tyres and tread"
CLID=$(q 'const d=db.query("SELECT id FROM docs WHERE kind=? ORDER BY id DESC LIMIT 1").get("checklist"); console.log(d?.id ?? "")')
[ -n "$CLID" ] && ok "checklist saved (id $CLID)" || bad "checklist not saved"
curl -s -b "$JAR" -o /tmp/clshow.html "$BASE/checklists/$CLID"
grep -q "Print for signature" /tmp/clshow.html && ok "checklist page has the print button" || bad "print button missing"
curl -s -b "$JAR" -o /tmp/clprint.html "$BASE/doc/checklist/$CLID"
grep -q "Customer confirmation" /tmp/clprint.html && grep -q "signature and date" /tmp/clprint.html && ok "printed checklist has the customer signature" || bad "signature section missing"
grep -q "Small dent on left door" /tmp/clprint.html && ok "printed checklist shows the damage notes" || bad "damage notes missing from print"
grep -q "KDA 901Z" /tmp/clprint.html && ok "printed checklist shows the car" || bad "car missing from print"

# 9d. The car page offers the checklist button.
curl -s -b "$JAR" -o /tmp/carshow.html "$BASE/customers/$(q 'const d=db.query("SELECT customer_id c FROM docs WHERE id=?").get('"$RID"'); console.log(d?.c ?? "")')"
grep -q "checklists/new?vehicle=" /tmp/carshow.html && ok "customer page has the checklist button" || bad "checklist button missing on the customer page"
curl -s -b "$JAR" -o /tmp/reglist.html "$BASE/registrations"
grep -q "KDA 901Z" /tmp/reglist.html && ok "registration list shows the car" || bad "registration list missing the car"
curl -s -b "$JAR" -o /tmp/invlist.html "$BASE/invoices"
grep -q 'href="/invoices/new"' /tmp/invlist.html && ok "invoices page starts a new invoice" || bad "invoice page has no new button"
curl -s -b "$JAR" -o /tmp/quolist.html "$BASE/quotations"
grep -q 'href="/quotations/new"' /tmp/quolist.html && ok "quotations page starts a new quotation" || bad "quotation page has no new button"

# 10. A sales person cannot open the weekly report.
curl -s -b "$JAR" -o /dev/null -X POST "$BASE/employees/new" -d 'name=Test Sales2&username=sales2&password=pass-1234&role=cashier&paid=1&daily_rate=0&commission_pct=0'
JAR2=$(mktemp)
signin "$JAR2" sales2 pass-1234 test-sales2-pass
code=$(curl -s -b "$JAR2" -o /dev/null -w '%{http_code}' "$BASE/reports/weekly")
[ "$code" = 403 ] && ok "weekly report is manager only (403)" || bad "sales person weekly report = $code"

# 11. The whole flow with the sales login: register, correct, checklist, quotation.
code=$(curl -s -b "$JAR2" -o /tmp/sregform.html -w '%{http_code}' "$BASE/registrations/new")
[ "$code" = 200 ] && ok "sales login opens the registration form" || bad "sales registration form = $code"
grep -q 'name="customer_type"' /tmp/sregform.html && grep -q "> Company<" /tmp/sregform.html && ok "form asks individual or company" || bad "customer type choice missing"
custom=$(grep -c 'name="customer_name"' /tmp/sregform.html)
[ "$custom" = "1" ] && ok "customer name is an optional box" || bad "customer name box count = $custom"
grep -q "required" /tmp/sregform.html && ok "the form still demands the plate" || bad "plate not required"
# A car with no customer name becomes a walk-in, not an error.
curl -s -b "$JAR2" -o /dev/null -X POST "$BASE/registrations" \
  -d "doc_date=$TODAY&reg_no=KDB 555Y&brand=Nissan&model=X-Trail&year=2019&color=Silver&mileage=80000&customer_type=individual&customer_id=&customer_name=&phone=0722000111&note=\n&check=Keys (all)"
SID=$(q 'const d=db.query("SELECT id FROM docs WHERE kind=? ORDER BY id DESC LIMIT 1").get("intake"); console.log(d?.id ?? "")')
[ -n "$SID" ] && ok "sales login registered a car with no name (id $SID)" || bad "sales registration failed"
SNAME=$(q 'const d=db.query("SELECT c.name n FROM docs d JOIN customers c ON c.id=d.customer_id WHERE d.id=?").get('"$SID"'); console.log(d?.n ?? "")')
[ "$SNAME" = "Individual" ] && ok "no name saved as a walk-in" || bad "walk-in name = [$SNAME]"
code=$(curl -s -b "$JAR2" -o /dev/null -w '%{http_code}' "$BASE/registrations/$SID/edit")
[ "$code" = 200 ] && ok "sales login can correct a registration" || bad "sales edit = $code"
curl -s -b "$JAR2" -o /dev/null -X POST "$BASE/registrations/$SID/edit" \
  -d "reg_no=KDB 556Y&brand=Nissan&model=X-Trail&year=2019&color=Silver&mileage=80000&customer_type=individual&customer_id=&customer_name=Mary Wanjiru&phone=0722000111&note=\n&check=Keys (all)"
curl -s -b "$JAR2" -o /tmp/sregshow.html "$BASE/registrations/$SID"
grep -q "KDB 556Y" /tmp/sregshow.html && grep -q "Mary Wanjiru" /tmp/sregshow.html && ok "sales correction saved the plate and the customer" || bad "sales correction not saved"
code=$(curl -s -b "$JAR2" -o /tmp/schk.html -w '%{http_code}' "$BASE/checklists/new?vehicle=$(q 'const d=db.query("SELECT vehicle_id v FROM docs WHERE id=?").get('"$SID"'); console.log(d?.v ?? "")')")
[ "$code" = 200 ] && ok "checklist opens from the car page for sales" || bad "checklist from car page = $code"
grep -q "KDB 556Y" /tmp/schk.html && ok "checklist starts with the saved car" || bad "checklist did not pick up the car"
QSTEP2=$(grep -o '/quotations/new?customer=[0-9]*&vehicle=[0-9]*' /tmp/sregshow.html | head -1)
curl -s -b "$JAR2" -o /tmp/squote.html "$BASE$QSTEP2"
grep -q 'value="KDB 556Y"' /tmp/squote.html && ok "sales flow goes on to a quotation" || bad "quotation step failed for sales"

# 12. Quotation print, status pills, corrections page, roles, phone and work report edit.
curl -s -b "$JAR" -o /dev/null -X POST "$BASE/quotations" \
  -d "customer_id=$CID&reg_no=KDA 901Z&make_model=Toyota Probox 2018&mileage=121000&doc_date=$TODAY&valid_until=$TODAY&complaint=Brakes&note=&vat_on=1&description=Brake pads&kind=part&qty=2&price=1000&vat=1"
QID=$(q 'const d=db.query("SELECT id FROM docs WHERE kind=? ORDER BY id DESC LIMIT 1").get("quotation"); console.log(d?.id ?? "")')
curl -s -b "$JAR" -o /tmp/qprint.html "$BASE/doc/quotation/$QID"
grep -q "Approval:" /tmp/qprint.html && bad "approval statement still on the quotation" || ok "no approval statement on the quotation"
grep -q "Approved in person" /tmp/qprint.html && bad "approval wording still on the quotation" || ok "no approval wording on the quotation"
grep -q "Quotation Total" /tmp/qprint.html && ok "quotation print still shows the total" || bad "quotation total missing"
curl -s -b "$JAR" -o /tmp/qlist2.html "$BASE/quotations"
grep -q 'class="pill open"' /tmp/qlist2.html && ok "sent quotation shows a coloured status" || bad "quotation status pill has no colour"
CNT=$(grep -c 'class="pill "' /tmp/qlist2.html)
[ "$CNT" = "0" ] && ok "no blank status pills" || bad "$CNT status pills have no colour"
code=$(curl -s -b "$JAR" -o /tmp/audit.html -w '%{http_code}' "$BASE/audit")
[ "$code" = 200 ] && grep -q "Change log" /tmp/audit.html && ok "change log page opens" || bad "change log page = $code"
curl -s -b "$JAR" -o /tmp/dash2.html "$BASE/"
grep -q "/audit" /tmp/dash2.html && bad "corrections link still in the menu" || ok "no corrections link in the menu"
curl -s -b "$JAR" -o /tmp/set.html "$BASE/settings"
grep -q 'name="garage_phone"' /tmp/set.html && grep -q 'name="garage_email"' /tmp/set.html && ok "shop phone and email boxes are in Settings" || bad "phone or email box missing in settings"
# A job title is free text; access is picked from the fixed list (here No login).
curl -s -b "$JAR" -o /dev/null -X POST "$BASE/employees/new" \
  -d 'name=Test Carwash&needs_login=0&job_title=Car wash&access=none&paid=0&daily_rate=0&commission_pct=0'
NEWJOB=$(q 'const u=db.query("SELECT role, job_title, login FROM users WHERE name=?").get("Test Carwash"); console.log(u ? `${u.role}|${u.job_title}|${u.login}` : "")')
[ "$NEWJOB" = "none|Car wash|0" ] && ok "job title is saved apart from No login access" || bad "new employee saved as [$NEWJOB]"
curl -s -b "$JAR" -o /tmp/emp.html "$BASE/employees"
grep -q "Car wash" /tmp/emp.html && grep -q "No login" /tmp/emp.html && ok "job title and access show on the employees page" || bad "job title or access missing on the employees page"
# A saved work report can be corrected.
curl -s -b "$JAR" -o /dev/null -X POST "$BASE/work-reports" \
  -d "doc_date=$TODAY&jobcard_id=&mechanic_id=1&customer_id=$CID&reg_no=KDA 901Z&make_model=Toyota Probox 2018&mileage=121000&complaint=Brakes&found=Worn pads&work_done=Changed pads&mech_notes=Test"
WID=$(q 'const d=db.query("SELECT id FROM docs WHERE kind=? ORDER BY id DESC LIMIT 1").get("workreport"); console.log(d?.id ?? "")')
[ -n "$WID" ] && ok "work report created (id $WID)" || bad "work report not created"
code=$(curl -s -b "$JAR" -o /tmp/wredit.html -w '%{http_code}' "$BASE/work-reports/$WID/edit")
[ "$code" = 200 ] && ok "work report edit page opens (200)" || bad "work report edit = $code"
grep -q "Changed pads" /tmp/wredit.html && ok "work report edit loads the work done" || bad "edit page has no work text"
curl -s -b "$JAR" -o /dev/null -X POST "$BASE/work-reports/$WID/edit" \
  -d "doc_date=$TODAY&jobcard_id=&mechanic_id=1&customer_id=$CID&reg_no=KDA 901Z&make_model=Toyota Probox 2018&mileage=122000&complaint=Brakes and discs&found=Worn pads and discs&work_done=Changed pads and discs&mech_notes=Road tested"
curl -s -b "$JAR" -o /tmp/wrshow.html "$BASE/work-reports/$WID"
grep -q "Edit report" /tmp/wrshow.html && ok "work report page has the edit button" || bad "edit button missing"
curl -s -b "$JAR" -o /tmp/wrprint.html "$BASE/doc/workreport/$WID"
grep -q "Changed pads and discs" /tmp/wrprint.html && ok "work report correction saved" || bad "work report correction not saved"

rm -f "$JAR" "$JAR2"
echo "exit fail=$fail"
exit $fail
