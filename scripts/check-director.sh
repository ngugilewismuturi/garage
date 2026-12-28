#!/usr/bin/env bash
# Phase 8 checks: Director and Manager. The director opens Settings and reopens the latest closed
# month; the manager keeps the rest; Director access stays with the director; Support can make
# someone Director in Settings. Run on the seeded test copy (.testdata) with the test server up.
set -u
BASE="${BASE:-http://127.0.0.1:8788}"
if echo "$BASE" | grep -q ':8787'; then echo "Refusing to run against port 8787 (the shop)."; exit 1; fi
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
JAR=$(mktemp)
JAR2=$(mktemp)
JAR3=$(mktemp)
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
postback() { curl -s -b "$1" -o /dev/null -w '%{http_code} %{redirect_url}' -X POST "$BASE$2" -d "$3"; }

signin "$JAR" director Garage2026 seed-director-pass
signin "$JAR2" manager Garage2026 seed-manager-pass
signin "$JAR3" maintainer Maintainer2026 test-support-pass

DIRID=$(q 'const u=db.query("SELECT id FROM users WHERE username=?").get("director"); console.log(u?.id ?? "")')
SEEDMGR=$(q 'const u=db.query("SELECT id FROM users WHERE username=?").get("seed_mgr"); console.log(u?.id ?? "")')
STOREID=$(q 'const u=db.query("SELECT id FROM users WHERE username=?").get("seed_store"); console.log(u?.id ?? "")')
SALESID=$(q 'const u=db.query("SELECT id FROM users WHERE username=?").get("seed_sales"); console.log(u?.id ?? "")')

# 1. The director opens Settings, saves a change, and every main page opens.
code=$(curl -s -b "$JAR" -o /tmp/p8_set.html -w '%{http_code}' "$BASE/settings")
[ "$code" = 200 ] && grep -q "Who is the director" /tmp/p8_set.html && ok "director opens Settings with the director card" || bad "director /settings = $code"
TAG="Phase 8 tag $RANDOM"
curl -s -b "$JAR" -o /dev/null -X POST "$BASE/settings" --data-urlencode "garage_tagline=$TAG"
SAVED=$(q 'const r=db.query("SELECT value FROM settings WHERE key=?").get("garage_tagline"); console.log(r?.value ?? "")')
[ "$SAVED" = "$TAG" ] && ok "director saved a Settings change" || bad "settings save = [$SAVED]"
curl -s -b "$JAR" -o /dev/null -X POST "$BASE/settings" --data-urlencode "garage_tagline=Fast, honest repairs"
for p in / /customers /invoices /job-cards /payroll /reports /reports/income /employees /approvals /audit /settings /parts /work-reports /debts; do
  code=$(curl -s -b "$JAR" -o /dev/null -w '%{http_code}' "$BASE$p")
  [ "$code" = 200 ] && ok "director opens $p" || bad "director $p = $code"
done
curl -s -b "$JAR" -o /tmp/p8_ddash.html "$BASE/"
grep -q 'href="/settings"' /tmp/p8_ddash.html && ok "director dashboard has the Settings link" || bad "director dashboard has no Settings link"

# 2. The manager is refused Settings and reopening a month, on GET and POST.
refused() { # jar path method
  local jar="$1" path="$2" method="$3" code
  if [ "$method" = GET ]; then code=$(curl -s -b "$jar" -o /tmp/p8_forb.html -w '%{http_code}' "$BASE$path");
  else code=$(curl -s -b "$jar" -o /tmp/p8_forb.html -w '%{http_code}' -X POST "$BASE$path" -d 'x=1'); fi
  [ "$code" = 403 ] && grep -q "Your login cannot open this page" /tmp/p8_forb.html
}
for p in /settings /settings/test-email /reports/reopen-month; do
  refused "$JAR2" "$p" GET && ok "manager GET $p is refused" || bad "manager GET $p was not refused"
  refused "$JAR2" "$p" POST && ok "manager POST $p is refused" || bad "manager POST $p was not refused"
done
for p in /payroll /reports /employees /approvals; do
  code=$(curl -s -b "$JAR2" -o /dev/null -w '%{http_code}' "$BASE$p")
  [ "$code" = 200 ] && ok "manager still opens $p" || bad "manager $p = $code"
done
curl -s -b "$JAR2" -o /tmp/p8_mdash.html "$BASE/"
grep -q 'href="/settings"' /tmp/p8_mdash.html && bad "manager dashboard has a Settings link" || ok "manager dashboard has no Settings link"
grep -q "Set the garage" /tmp/p8_mdash.html && bad "manager sees the Settings warning" || ok "manager sees no Settings warning"
curl -s -b "$JAR2" -o /tmp/p8_appr.html "$BASE/approvals"
grep -q 'href="/settings"' /tmp/p8_appr.html && bad "manager Approvals page points to Settings" || ok "manager Approvals page has no Settings link"

# 3. The manager closes a month; only the director reopens it, and the change log shows it.
RESP=$(postback "$JAR2" "/reports/close-month" "ym=2026-09")
C=$(q 'const m=db.query("SELECT closed_at FROM months WHERE ym=?").get("2026-09"); console.log(m?.closed_at ? "closed" : "open")')
[ "$C" = "closed" ] && ok "manager closes a month" || bad "manager close a month = [$C] $RESP"
curl -s -b "$JAR2" -o /tmp/p8_rep_m.html "$BASE/reports"
grep -q "Only the director can reopen a month." /tmp/p8_rep_m.html && ok "manager is told only the director can reopen a month" || bad "manager note missing"
grep -q "Reopen latest month" /tmp/p8_rep_m.html && bad "manager sees the Reopen button" || ok "manager sees no Reopen button"
curl -s -b "$JAR" -o /tmp/p8_rep_d.html "$BASE/reports"
grep -q "Reopen latest month" /tmp/p8_rep_d.html && ok "director sees the Reopen button" || bad "director Reopen button missing"
RESP=$(postback "$JAR" "/reports/reopen-month" "ym=2026-09&reason=Fixing%20September%20figures")
R=$(q 'const m=db.query("SELECT closed_at FROM months WHERE ym=?").get("2026-09"); console.log(m?.closed_at ? "closed" : "open")')
[ "$R" = "open" ] && ok "director reopens the latest closed month" || bad "director reopen = [$R] $RESP"
A=$(q 'const a=db.query("SELECT COUNT(*) c FROM audit WHERE table_name=? AND action=?").get("months","reopen"); console.log(a.c)')
[ "$A" -ge 1 ] && ok "reopen is in the change log" || bad "reopen audit rows = $A"
curl -s -b "$JAR" -o /tmp/p8_audit.html "$BASE/audit?record=Fixing"
grep -q "Fixing September figures" /tmp/p8_audit.html && ok "change log page shows the reopen reason" || bad "change log page missing the reopen reason"

# 4. Director access stays with the director.
curl -s -b "$JAR2" -o /tmp/p8_emp_m.html "$BASE/employees"
grep -q 'value="director"' /tmp/p8_emp_m.html && bad "manager Employees page offers the Director choice" || ok "manager Employees page offers no Director choice"
curl -s -b "$JAR" -o /tmp/p8_emp_d.html "$BASE/employees"
grep -q 'value="director"' /tmp/p8_emp_d.html && ok "director Employees page offers the Director choice" || bad "director Employees page has no Director choice"

RESP=$(postback "$JAR2" "/employees/new" "name=Test%20Sneak&username=snuckin&password=pass-1234&job_title=Sales&access=director&needs_login=1&paid=1&daily_rate=0&commission_pct=0")
case "$RESP" in 303*err=*) ok "manager cannot add an employee with Director access" ;; *) bad "new director POST = $RESP" ;; esac
SN=$(q 'const u=db.query("SELECT role FROM users WHERE username=?").get("snuckin"); console.log(u ? u.role : "none")')
[ "$SN" = "none" ] && ok "the refused employee was not created" || bad "employee saved as [$SN]"

RESP=$(postback "$JAR2" "/employees/update" "employee_id=$SALESID&job_title=Sales%20person&access=director&daily_rate=0&commission_pct=0")
case "$RESP" in 303*err=*) ok "manager cannot give a sales person Director access" ;; *) bad "update to director = $RESP" ;; esac
SR=$(q 'const u=db.query("SELECT role FROM users WHERE username=?").get("seed_sales"); console.log(u?.role ?? "")')
[ "$SR" = "cashier" ] && ok "sales person kept Sales person access" || bad "seed_sales role = [$SR]"

RESP=$(postback "$JAR2" "/employees/update" "employee_id=$SEEDMGR&job_title=Changed&access=manager&daily_rate=0&commission_pct=0&new_password=hacked-1234")
case "$RESP" in 303*err=*) ok "manager cannot change a director" ;; *) bad "manager changing a director = $RESP" ;; esac
DM=$(q 'const u=db.query("SELECT role, job_title FROM users WHERE username=?").get("seed_mgr"); console.log(`${u?.role}|${u?.job_title}`)')
[ "$DM" = "director|Director" ] && ok "the director login is unchanged" || bad "seed_mgr = [$DM]"

RESP=$(postback "$JAR2" "/employees/$DIRID/remove" "x=1")
case "$RESP" in 303*err=*) ok "manager cannot remove a director" ;; *) bad "manager removing the director = $RESP" ;; esac
DA=$(q 'const u=db.query("SELECT active FROM users WHERE username=?").get("director"); console.log(u?.active ?? "")')
[ "$DA" = "1" ] && ok "the director login is still active" || bad "director active = [$DA]"

# 5. Support makes a login Director in Settings; the last director stays.
code=$(curl -s -b "$JAR3" -o /tmp/p8_set_s.html -w '%{http_code}' "$BASE/settings")
[ "$code" = 200 ] && grep -q "Who is the director" /tmp/p8_set_s.html && ok "Support opens Settings with the director card" || bad "Support /settings = $code"
RESP=$(postback "$JAR3" "/settings/director" "user_id=$STOREID&access=director")
ST=$(q 'const u=db.query("SELECT role FROM users WHERE username=?").get("seed_store"); console.log(u?.role ?? "")')
[ "$ST" = "director" ] && ok "Support makes a login Director in Settings" || bad "seed_store role = [$ST] $RESP"
RESP=$(postback "$JAR3" "/settings/director" "user_id=$SEEDMGR&access=manager")
RESP=$(postback "$JAR3" "/settings/director" "user_id=$STOREID&access=manager")
LEFT=$(q 'const rs=db.query("SELECT username FROM users WHERE role=? AND active=1").all("director").map(u=>u.username).join(","); console.log(rs)')
[ "$LEFT" = "director" ] && ok "only the first-run director is left" || bad "directors left = [$LEFT]"
RESP=$(postback "$JAR3" "/settings/director" "user_id=$DIRID&access=manager")
case "$RESP" in 303*err=*) ok "Support cannot downgrade the last director" ;; *) bad "downgrade last director = $RESP" ;; esac
DR=$(q 'const u=db.query("SELECT role FROM users WHERE username=?").get("director"); console.log(u?.role ?? "")')
[ "$DR" = "director" ] && ok "the last director stays Director" || bad "director role = [$DR]"
RESP=$(postback "$JAR" "/employees/update" "employee_id=$DIRID&job_title=Director&access=manager&daily_rate=0&commission_pct=0")
case "$RESP" in 303*err=*) ok "the last director cannot change their own access" ;; *) bad "last director self-downgrade = $RESP" ;; esac
DR2=$(q 'const u=db.query("SELECT role FROM users WHERE username=?").get("director"); console.log(u?.role ?? "")')
[ "$DR2" = "director" ] && ok "the last director still has Director access" || bad "director role after self-change = [$DR2]"
# Put the test staff back as the seed made them.
postback "$JAR3" "/settings/director" "user_id=$SEEDMGR&access=director" > /dev/null
q 'db.query("UPDATE users SET role=? WHERE username=?").run("storekeeper","seed_store")' > /dev/null

# 6. A fresh database starts with the director login.
FRESH=$(cd "$ROOT" && rm -rf .testdata2 && GARAGE_DATA=.testdata2 "$FREEBUFF_BUN" -e 'import {db} from "./src/db.js"; console.log(db.query("SELECT username, role FROM users ORDER BY id").all().map(u => u.username + ":" + u.role).join(","))')
[ "$FRESH" = "director:director,maintainer:maintainer" ] && ok "a fresh database starts with the director login" || bad "fresh users = [$FRESH]"

rm -f "$JAR" "$JAR2" "$JAR3"
echo "exit fail=$fail"
exit $fail
