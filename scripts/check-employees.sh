#!/usr/bin/env bash
# Quick check of the Employees page against a throwaway database.
set -u
BASE="${BASE:-http://127.0.0.1:8788}"
if echo "$BASE" | grep -q ':8787'; then echo "Refusing to run against port 8787 (the shop)."; exit 1; fi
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

signin "$JAR" manager Garage2026 seed-manager-pass
code=$(curl -s -b "$JAR" -o /tmp/emp.html -w '%{http_code}' "$BASE/employees")
[ "$code" = 200 ] && ok "manager opens /employees (200)" || bad "manager /employees = $code"
grep -q "Add an employee" /tmp/emp.html && ok "add form shown" || bad "add form missing"

curl -s -b "$JAR" -o /dev/null -X POST "$BASE/employees/new" \
  -d 'name=Test Fundi&username=testfundi&phone=0700000000&password=pass-1234&role=mechanic&daily_rate=1500&commission_pct=0'
curl -s -b "$JAR" -o /tmp/emp2.html "$BASE/employees"
grep -q "Test Fundi" /tmp/emp2.html && ok "new employee listed" || bad "new employee not listed"

curl -s -b "$JAR" -o /tmp/pay1.html "$BASE/payroll"
grep -q "Test Fundi" /tmp/pay1.html && ok "new employee in payroll picker" || bad "new employee missing from payroll"

ID=$(cd "$(dirname "$0")/.." && GARAGE_DATA=.testdata "$FREEBUFF_BUN" -e 'import {db} from "./src/db.js"; console.log(db.query("SELECT id FROM users WHERE username=?").get("testfundi")?.id ?? "")')
if [ -n "$ID" ]; then ok "employee id $ID"; else bad "employee row not found in database"; fi

code=$(curl -s -b "$JAR" -o /dev/null -w '%{http_code}' -X POST "$BASE/employees/$ID/remove")
[ "$code" = 303 ] && ok "remove answers 303" || bad "remove = $code"
curl -s -b "$JAR" -o /tmp/pay2.html "$BASE/payroll"
grep -q "Test Fundi" /tmp/pay2.html && bad "removed employee still in payroll" || ok "removed employee gone from payroll picker"
curl -s -b "$JAR" -o /tmp/emp3.html "$BASE/employees"
grep -q "Put back" /tmp/emp3.html && ok "removed employee can be put back" || bad "no put-back button"

curl -s -b "$JAR" -o /dev/null -X POST "$BASE/employees/$ID/restore"
curl -s -b "$JAR" -o /tmp/pay3.html "$BASE/payroll"
grep -q "Test Fundi" /tmp/pay3.html && ok "restored employee back in payroll" || bad "restore did not reach payroll"

# A student or intern is an employee but is not paid.
curl -s -b "$JAR" -o /dev/null -X POST "$BASE/employees/new" \
  -d 'name=Test Intern&username=testintern&password=pass-1234&role=mechanic&paid=0&daily_rate=0&commission_pct=0'
IID=$(cd "$(dirname "$0")/.." && GARAGE_DATA=.testdata "$FREEBUFF_BUN" -e 'import {db} from "./src/db.js"; const u=db.query("SELECT * FROM users WHERE username=?").get("testintern"); console.log(u ? `${u.id} ${u.paid}` : "")')
echo "  intern row: $IID"
IID_NUM=${IID%% *}
[ "${IID##* }" = 0 ] && ok "intern saved as not paid" || bad "intern paid flag = $IID"
curl -s -b "$JAR" -o /tmp/pay4.html "$BASE/payroll"
grep -q "Test Intern" /tmp/pay4.html && bad "not-paid intern in payroll picker" || ok "not-paid intern left out of payroll"
curl -s -b "$JAR" -o /tmp/emp5.html "$BASE/employees"
grep -q "Test Intern" /tmp/emp5.html && grep -q "Not paid" /tmp/emp5.html && ok "intern listed as not paid" || bad "intern not listed as not paid"

curl -s -b "$JAR" -o /dev/null -X POST "$BASE/employees/$IID_NUM/pay" -d 'paid=1'
curl -s -b "$JAR" -o /tmp/pay5.html "$BASE/payroll"
grep -q "Test Intern" /tmp/pay5.html && ok "intern put on payroll shows in payroll" || bad "put on payroll did not reach payroll"
curl -s -b "$JAR" -o /dev/null -X POST "$BASE/employees/$IID_NUM/pay" -d 'paid=0'
curl -s -b "$JAR" -o /tmp/pay6.html "$BASE/payroll"
grep -q "Test Intern" /tmp/pay6.html && bad "mark not paid left intern in payroll" || ok "mark not paid removes from payroll"

# A sales person must not open the page. The fresh test database has no sales login yet, so add one.
curl -s -b "$JAR" -o /dev/null -X POST "$BASE/employees/new" \
  -d 'name=Test Sales&username=sales&password=mauzo-belt-927&role=cashier&daily_rate=0&commission_pct=0'
JAR2=$(mktemp)
signin "$JAR2" sales mauzo-belt-927 test-sales-pass
code=$(curl -s -b "$JAR2" -o /dev/null -w '%{http_code}' "$BASE/employees")
[ "$code" = 403 ] && ok "sales person blocked (403)" || bad "sales person /employees = $code"

# The manager cannot remove their own login.
MID=$(cd "$(dirname "$0")/.." && GARAGE_DATA=.testdata "$FREEBUFF_BUN" -e 'import {db} from "./src/db.js"; console.log(db.query("SELECT id FROM users WHERE username=?").get("manager")?.id ?? "")')
curl -s -L -b "$JAR" -o /tmp/emp4.html -d '' "$BASE/employees/$MID/remove"
grep -q "cannot remove your own login" /tmp/emp4.html && ok "own login kept" || bad "self-removal not blocked"

rm -f "$JAR" "$JAR2"
echo "exit fail=$fail"
exit $fail
