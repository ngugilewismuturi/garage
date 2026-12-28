#!/usr/bin/env bash
# Phase 9 checks: the simpler job card. One job card with oil filter from the store 2 x 800,
# brake pads bought 1 x 3,000 with VAT, engine oil (consumable) 4 x 900, staff labour 1 x 2,500
# (with the month's pay) and outside labour 1 x 1,500 (M-Pesa). Run on the seeded test copy
# (.testdata) with the test server up. The migration check uses a copy of the database made
# before this phase, in backups/before-freebuff-phase9-2026-12-24/garage.db.
set -u
BASE="${BASE:-http://127.0.0.1:8788}"
if echo "$BASE" | grep -q ':8787'; then echo "Refusing to run against port 8787 (the shop)."; exit 1; fi
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
JAR=$(mktemp)
JAR2=$(mktemp)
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
qold() { (cd "$ROOT" && GARAGE_DATA=.testdata/migrate-old "$FREEBUFF_BUN" -e "import {Database} from 'bun:sqlite'; $1"); }
num() { echo "$1" | sed 's/−//g; s/,//g'; }

signin "$JAR" director Garage2026 seed-director-pass
D=$("$FREEBUFF_BUN" -e 'console.log(new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Nairobi"}).format(new Date()))')

# A part for the test job card, with 10 in stock.
CODE="P9-OF-$RANDOM"
curl -s -b "$JAR" -o /dev/null -X POST "$BASE/parts/new" \
  --data-urlencode "name=Oil filter (Phase 9)" --data-urlencode "code=$CODE" --data-urlencode "unit=pcs" \
  --data-urlencode "cost=800" --data-urlencode "price=1200" --data-urlencode "stock=10" --data-urlencode "reorder_level=2" \
  --data-urlencode "category=General parts" --data-urlencode "brand=Universal" --data-urlencode "model=All models"
PID=$(q "const p=db.query(\"SELECT id FROM parts WHERE code=?\").get(\"$CODE\"); console.log(p?.id ?? \"\")")
[ -n "$PID" ] && ok "test part added (id $PID, stock 10)" || bad "test part not added"

# A staff member on the payroll (the seeded engineer).
WID=$(q 'const u=db.query("SELECT id FROM users WHERE username=?").get("seed_mech1"); console.log(u?.id ?? "")')
WNAME=$(q 'const u=db.query("SELECT name FROM users WHERE username=?").get("seed_mech1"); console.log(u?.name ?? "")')
[ -n "$WID" ] && ok "staff member on the payroll found ($WNAME)" || bad "no payroll staff found"

stock_now() { q "const p=db.query(\"SELECT stock FROM parts WHERE id=?\").get($PID); console.log(p?.stock ?? \"\")"; }
job_cost() { curl -s -b "$JAR" "$BASE/reports/income?from=$D&to=$D" | grep -o '<td[^>]*>Job costs</td><td class="num">[^<]*' | sed 's/.*>//'; }
in_vat() { curl -s -b "$JAR" "$BASE/reports/vat?from=$D&to=$D" | grep -o '<td>Total input VAT</td><td class="num">[^<]*' | sed 's/.*>//'; }
JC0=$(job_cost)
VAT0=$(in_vat)
S0=$(stock_now)

# One job card: oil filter from the store 2 x 800; brake pads bought 1 x 3,000 with VAT;
# engine oil (consumable) 4 x 900; staff labour 1 x 2,500 (with the month's pay);
# outside labour "Machining – Kamau" 1 x 1,500 (M-Pesa).
post_jc() { # post_jc PATH QTY_STOCK
  local path="$1" sqty="$2"
  curl -s -b "$JAR" -o /dev/null -w '%{http_code} %{redirect_url}' -X POST "$BASE$path" \
    --data-urlencode "doc_date=$D" --data-urlencode "note=Phase 9 check" --data-urlencode "reg_no=KDA 999Q" \
    --data-urlencode "c_kind=stock" --data-urlencode "c_desc=Oil filter" --data-urlencode "c_part=$PID" --data-urlencode "c_worker=" --data-urlencode "c_worker_name=" --data-urlencode "c_qty=$sqty" --data-urlencode "c_cost=800" --data-urlencode "c_vat_on=0" --data-urlencode "c_paid_from=cash" --data-urlencode "c_ref=" \
    --data-urlencode "c_kind=bought" --data-urlencode "c_desc=Brake pads" --data-urlencode "c_part=" --data-urlencode "c_worker=" --data-urlencode "c_worker_name=" --data-urlencode "c_qty=1" --data-urlencode "c_cost=3000" --data-urlencode "c_vat_on=1" --data-urlencode "c_paid_from=cash" --data-urlencode "c_ref=R9" \
    --data-urlencode "c_kind=consumable" --data-urlencode "c_desc=Engine oil" --data-urlencode "c_part=" --data-urlencode "c_worker=" --data-urlencode "c_worker_name=" --data-urlencode "c_qty=4" --data-urlencode "c_cost=900" --data-urlencode "c_vat_on=0" --data-urlencode "c_paid_from=cash" --data-urlencode "c_ref=" \
    --data-urlencode "c_kind=labour" --data-urlencode "c_desc=Labour" --data-urlencode "c_part=" --data-urlencode "c_worker=$WID" --data-urlencode "c_worker_name=$WNAME" --data-urlencode "c_qty=1" --data-urlencode "c_cost=2500" --data-urlencode "c_vat_on=0" --data-urlencode "c_paid_from=payroll" --data-urlencode "c_ref=" \
    --data-urlencode "c_kind=labour" --data-urlencode "c_desc=Machining – Kamau" --data-urlencode "c_part=" --data-urlencode "c_worker=outside" --data-urlencode "c_worker_name=Kamau" --data-urlencode "c_qty=1" --data-urlencode "c_cost=1500" --data-urlencode "c_vat_on=0" --data-urlencode "c_paid_from=mpesa" --data-urlencode "c_ref="
}
RES=$(post_jc "/job-cards" 2)
LOC=${RES#* }
JCID=$(echo "$LOC" | sed -n 's#.*/job-cards/\([0-9]*\).*#\1#p')
[ -n "$JCID" ] && ok "job card created (id $JCID)" || bad "job card not created: $RES"

# 1. The oil filter stock drops by 2.
S1=$(stock_now)
awk -v a="$S0" -v b="$S1" 'BEGIN{exit !(a-b==2)}' && ok "oil filter stock drops by 2 ($S0 -> $S1)" || bad "stock after create = $S1 (was $S0)"
curl -s -b "$JAR" -o /tmp/p9_part.html "$BASE/parts/$PID"
grep -q "stock $S1 " /tmp/p9_part.html && ok "part page shows stock $S1" || bad "part page does not show stock $S1"

# 2. The page and the print show job cost 12,200, VAT 480 and total 12,680,
#    made of parts 4,600, consumables 3,600 and labour 4,000.
curl -s -b "$JAR" -o /tmp/p9_show.html "$BASE/job-cards/$JCID"
grep -q "KES 12,200.00" /tmp/p9_show.html && grep -q "VAT 480.00" /tmp/p9_show.html && grep -q "total 12,680.00" /tmp/p9_show.html && ok "job card page shows job cost 12,200, VAT 480 and total 12,680" || bad "job card page totals wrong"
grep -q "Parts used" /tmp/p9_show.html && grep -q "4,600.00" /tmp/p9_show.html && grep -q "3,600.00" /tmp/p9_show.html && grep -q "4,000.00" /tmp/p9_show.html && ok "job card page shows parts 4,600, consumables 3,600 and labour 4,000" || bad "job card page parts/consumables/labour totals wrong"
grep -q "$WNAME" /tmp/p9_show.html && grep -q "Kamau" /tmp/p9_show.html && ok "job card page names staff labour and outside labour" || bad "job card page does not name labour"
grep -q "Labour on this job card is part of its job cost. Salaries, standby pay and commission are counted through payroll." /tmp/p9_show.html && ok "job card page has the new closing note" || bad "job card page closing note missing"
grep -q "Hours (old way)" /tmp/p9_show.html && bad "new job card shows an old hours table" || ok "new job card shows no hours table"
curl -s -b "$JAR" -o /tmp/p9_print.html "$BASE/doc/jobcard/$JCID"
grep -q "12,200.00" /tmp/p9_print.html && grep -q "12,680.00" /tmp/p9_print.html && grep -q "480.00" /tmp/p9_print.html && ok "job card print shows 12,200 job cost, 480 VAT and 12,680 total" || bad "job card print totals wrong"
grep -q "Parts used" /tmp/p9_print.html && grep -q "4,600.00" /tmp/p9_print.html && grep -q "Consumables" /tmp/p9_print.html && grep -q "3,600.00" /tmp/p9_print.html && grep -q "Labour" /tmp/p9_print.html && grep -q "4,000.00" /tmp/p9_print.html && ok "job card print shows parts 4,600, consumables 3,600 and labour 4,000" || bad "job card print parts/consumables/labour totals wrong"
grep -q "Category" /tmp/p9_print.html && grep -q "Who" /tmp/p9_print.html && grep -q "Total with VAT" /tmp/p9_print.html && ok "job card print has the new columns and total" || bad "job card print columns missing"
grep -q "Labour on this job card is part of its job cost. Salaries, standby pay and commission are counted through payroll." /tmp/p9_print.html && ok "job card print has the new closing note" || bad "job card print closing note missing"
grep -q "Hours (old way)" /tmp/p9_print.html && bad "new job card print shows old hours" || ok "new job card print shows no old hours"

# 3. That day's income statement job costs grow by 12,200, and the VAT summary's input VAT by 480.
JC1=$(job_cost)
VAT1=$(in_vat)
awk -v a="$(num "$JC1")" -v b="$(num "$JC0")" 'BEGIN{d=a-b; exit !(d>12200-0.005 && d<12200+0.005)}' && ok "income statement job costs grew by 12,200 ($JC0 -> $JC1)" || bad "job costs delta wrong ($JC0 -> $JC1)"
awk -v a="$(num "$VAT1")" -v b="$(num "$VAT0")" 'BEGIN{d=a-b; exit !(d>480-0.005 && d<480+0.005)}' && ok "VAT summary input VAT grew by 480 ($VAT0 -> $VAT1)" || bad "input VAT delta wrong ($VAT0 -> $VAT1)"

# 4. The job cards list finds the card by the staff member's name and through "Labour by".
JNUM=$(q "const d=db.query(\"SELECT number FROM docs WHERE id=?\").get($JCID); console.log(d?.number ?? \"\")")
curl -s -b "$JAR" -o /tmp/p9_list.html --get --data-urlencode "q=$WNAME" "$BASE/job-cards"
grep -q "$JNUM" /tmp/p9_list.html && ok "job cards list finds $JNUM by the staff member's name" || bad "job cards search by staff name did not find $JNUM"
curl -s -b "$JAR" -o /tmp/p9_list2.html --get --data-urlencode "mechanic=$WID" "$BASE/job-cards"
grep -q "Labour by" /tmp/p9_list2.html && grep -q "$JNUM" /tmp/p9_list2.html && ok "job cards list finds $JNUM through Labour by" || bad "Labour by filter did not find $JNUM"
grep -q "Part from the store" /tmp/p9_list2.html && grep -q "Consumable" /tmp/p9_list2.html && ok "cost kind filter offers the new kinds" || bad "cost kind filter labels missing"
curl -s -b "$JAR" -o /tmp/p9_list3.html "$BASE/job-cards?cost=labour"
grep -q "$JNUM" /tmp/p9_list3.html && ok "cost kind filter Labour finds the card" || bad "cost kind Labour filter did not find $JNUM"

# 1 (continued). Editing the line to 1 puts 1 back.
post_jc "/job-cards/$JCID/edit" 1 >/dev/null
S2=$(stock_now)
awk -v a="$S0" -v b="$S2" 'BEGIN{exit !(a-b==1)}' && ok "editing the line to 1 leaves stock at 1 used ($S0 -> $S2)" || bad "stock after edit = $S2 (was $S0)"
curl -s -b "$JAR" -o /tmp/p9_part2.html "$BASE/parts/$PID"
grep -q "stock $S2 " /tmp/p9_part2.html && ok "part page shows stock $S2 after the edit" || bad "part page does not show stock $S2 after the edit"

# 7. The engineer's dashboard shows job cards worked on, not hours.
signin "$JAR2" seed_mech1 seed-pass-3 seed-pass-3
curl -s -b "$JAR2" -o /tmp/p9_eng.html "$BASE/"
grep -q "Job cards worked on this month" /tmp/p9_eng.html && ok "engineer dashboard says Job cards worked on this month" || bad "engineer dashboard label missing"
grep -q "Hours logged" /tmp/p9_eng.html && bad "engineer dashboard still shows hours" || ok "engineer dashboard has no hours figure"

# 5. On a copy of a database made before this phase, the migration turns sublet lines into outside
#    labour and "Other material" into consumables, and every month's job cost total stays the same.
OLD="$ROOT/.testdata/migrate-old"
rm -rf "$OLD"; mkdir -p "$OLD"
cp "$ROOT/backups/before-freebuff-phase9-2026-12-24/garage.db" "$OLD/garage.db"
SUM_SQL="SELECT substr(j.doc_date,1,7) ym, ROUND(SUM(c.qty*c.unit_cost),2) v FROM jobcard_costs c JOIN docs j ON j.id=c.jobcard_id GROUP BY ym ORDER BY ym"
BEFORE=$(qold "const d=new Database(process.env.GARAGE_DATA+\"/garage.db\"); d.exec(\"PRAGMA busy_timeout=5000;\"); const jc=d.query(\"SELECT id FROM docs WHERE kind='jobcard' ORDER BY id LIMIT 1\").get(); const usr=d.query(\"SELECT id FROM users ORDER BY id LIMIT 1\").get(); if(!jc){console.log(\"NOJC\");process.exit(0);} const ins=d.query(\"INSERT INTO jobcard_costs (jobcard_id, description, kind, qty, unit_cost, vat) VALUES (?,?,?,?,?,?)\"); ins.run(jc.id,\"Old sublet work\",\"sublet\",1,2500,0); ins.run(jc.id,\"Old other material\",\"other\",2,300,0); ins.run(jc.id,\"Old labour kind\",\"labour\",1,500,0); ins.run(jc.id,\"Old bought vat\",\"bought\",1,1000,160); if(usr) d.query(\"INSERT INTO jobcard_hours (jobcard_id, user_id, hours) VALUES (?,?,?)\").run(jc.id, usr.id, 2.5); console.log(JSON.stringify(d.query(\"$SUM_SQL\").all())); d.close();")
if [ "$BEFORE" = "NOJC" ] || [ -z "$BEFORE" ]; then
  bad "no old job card found in the pre-phase database copy"
else
  # The old copy is SQLite, so its migration runs on SQLite even when the checks run against Postgres.
  (cd "$ROOT" && GARAGE_DATA=.testdata/migrate-old GARAGE_PG_TEST= "$FREEBUFF_BUN" -e "import {db} from './src/db.js'; db.close();" >/dev/null)
  AFTER=$(qold "const d=new Database(process.env.GARAGE_DATA+\"/garage.db\"); console.log(JSON.stringify(d.query(\"$SUM_SQL\").all())); d.close();")
  [ "$BEFORE" = "$AFTER" ] && ok "monthly job cost totals are the same before and after the migration" || bad "monthly job cost totals changed: $BEFORE -> $AFTER"
  KINDS=$(qold "const d=new Database(process.env.GARAGE_DATA+\"/garage.db\"); console.log(JSON.stringify(d.query(\"SELECT description, kind, worker_name, vat_on FROM jobcard_costs WHERE description LIKE 'Old %' ORDER BY id\").all())); d.close();")
  echo "$KINDS" | grep -q '"description":"Old sublet work","kind":"labour","worker_name":"Outside"' && ok "old sublet line became outside labour" || bad "old sublet line not migrated: $KINDS"
  echo "$KINDS" | grep -q '"description":"Old other material","kind":"consumable"' && ok "old Other material line became consumable" || bad "old other line not migrated: $KINDS"
  echo "$KINDS" | grep -q '"description":"Old labour kind","kind":"consumable"' && ok "old labour kind line became consumable" || bad "old labour kind line not migrated: $KINDS"
  echo "$KINDS" | grep -q '"description":"Old bought vat","kind":"bought","worker_name":"","vat_on":1' && ok "old line with VAT has vat_on set" || bad "vat_on not set on old VAT line: $KINDS"
  HRS=$(qold "const d=new Database(process.env.GARAGE_DATA+\"/garage.db\"); console.log(d.query(\"SELECT COUNT(*) c FROM jobcard_hours WHERE hours=2.5\").get().c); d.close();")
  [ "$HRS" = "1" ] && ok "old jobcard_hours rows stay" || bad "old hours rows lost ($HRS)"
  FLAG=$(qold "const d=new Database(process.env.GARAGE_DATA+\"/garage.db\"); console.log(d.query(\"SELECT value FROM settings WHERE key=?\").get(\"jobcard_lines_v2\")?.value ?? \"\"); d.close();")
  [ "$FLAG" = "1" ] && ok "migration flag jobcard_lines_v2 is set" || bad "migration flag = [$FLAG]"
fi

rm -f "$JAR" "$JAR2"
echo "exit fail=$fail"
exit $fail
