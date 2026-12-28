# Garage System

**Online:** the system can run on the internet for free, with no shop computer: the program on Render, the records in Neon (Postgres). [HOSTING.md](HOSTING.md) takes you through it, including the one-time move of the shop's records. The older way, keeping the system on the shop PC and reaching it through NetBird, is in [HOSTING-NETBIRD.md](HOSTING-NETBIRD.md).

A garage records system, built for a garage in Kenya. The garage's own name, address, phone
and email are not in the code: they are typed once in **Settings** and printed from there. It runs on one computer at the shop and
the other shop PCs use it in a web browser on the same wired network. No internet is needed and
no data leaves the shop.

Built to the five-phase plan: the front counter and its documents first, then job cards, work
reports and stock, then month-end reports, then payroll. The online copy is ready to set up: see
[HOSTING.md](HOSTING.md).

## What is in it

- Car registration at the front desk: the first step for every car. The sales person picks
  **Individual** or **Company**, then selects a name on record or types a new one; a customer name
  is not required. The brand and model come from drop-down lists built from the supplier car list,
  with **Other brand** and **Other model** for anything not listed. The registration number, year,
  colour, mileage, organisation and driver are entered here. The car gets a code with the date and
  its place among that day's cars, for example **CR-20261210-01**. A checklist can be ticked now,
  or left out for a small fix. The registration page has a **Make a quotation** button, the
  quotation has **Make an invoice**, and the invoice leads on to the release note. New quotations
  and invoices are started from their own list pages, not from the dashboard.
- **Correct details** on a saved registration: fix a wrong number plate, customer or car detail.
  The code stays the same and no new registration is made. The counter can do this from the
  registration page, and every change is in the change log.
- Customers and vehicles, found by registration number.
- Quotations, invoices split into labour, parts and sublet, VAT on by default with a switch per
  document and per line, payment confirmation and receipts, credit and debit notes (manager
  account only), release notes (gate pass). A quotation keeps its number when it is edited, and
  every edit is in the change log. Making an invoice marks the quotation **invoiced**; voiding or
  unlinking the invoice puts it back. The dashboard's **Open quotations** counts quotations with
  no live invoice. The printed quotation has no approval statement: it shows the lines, the total,
  the terms and the signature lines.
- Payments: a director or manager, and the sales person, can record a payment on any unpaid invoice that is
  not void, whatever its age. The receipt date must fall in an open month (today by default). The
  24-hour rule still applies to changing or voiding receipts, invoices and notes. Cash, M-Pesa, card
  and bank are the methods.
- Debts: **Money > Debts** shows every customer who owes money, with phone, total owed, overdue
  amount, oldest unpaid invoice, age buckets (0–30, 31–60, 61–90, over 90 days), last payment,
  promise and next follow-up, plus a totals row. Filter by all, individuals, organisations, overdue,
  promised this week or follow up today; search by name, phone, number plate, invoice or LPO number;
  sort by amount or age; print or export CSV. One customer's page lists unpaid invoices, payments
  and the notes log. Add a note, promise or follow-up date. Record one payment spread over the
  unpaid invoices, oldest first, or over the invoices ticked; each invoice gets its own receipt
  with the same bank or M-Pesa reference. Print the statement, open a WhatsApp reminder (07…
  becomes 2547…), and a director or manager can write off a balance: a credit note **Bad debt written off**
  is issued for each invoice. Customers have **credit days** (0 for individuals; editable, for
  example 30 for organisations). An invoice is overdue after its date plus credit days, or after
  the due date typed on it (“14 days” or a date). The dashboard's **Money owed to us** opens
  Debts, and a director, manager and the sales person see **Promises due today**.
- Job cards have one simple line layout. Each line is a **Category** (**Part from the store**,
  **Part bought**, **Consumable** or **Labour**), **Item**, **Who** (labour only: a staff member
  on the payroll, or **Someone outside** with their name typed), **Unit cost**, **Qty**, a **VAT**
  tick, the line **Total** and **Paid from** (Cash, M-Pesa, Bank, Owed to the supplier, or for
  staff labour **With the month's pay**). Unit cost is typed before VAT; ticking VAT adds 16% to
  that line. The total is worked out while typing. A part from the store picks the part, fills its
  cost price (which can be changed), lowers the stock and writes a stock movement **Used on
  JC-…**. Editing the job card puts the stock back first, and stock cannot go below zero. The
  page and the print show parts, consumables, labour, VAT and the job cost with VAT. Labour is
  part of the job cost. Old job cards with mechanics' hours show them read-only as **Hours (old
  way)**. The job cards list shows the people on labour lines, with a **Labour by** filter and a
  **Cost kind** filter (Part from the store, Part bought, Consumable, Labour). The engineer's
  dashboard shows **Job cards worked on this month**. Work reports have photos kept on the shop
  computer; parts list with stock movements; expenses by category. Each cost is counted once: on
  the job card. The income statement takes job costs from the job cards only.
- Employees: the director or manager keeps the staff list in its own **People** section, not under Money. The
  job title is a text box (for example Car wash or Panel beater) and prints on payslips and
  attendance. Access is chosen from a fixed list only: Director, Manager, Sales person, Engineer,
  Store keeper, or No login. Add a person with a login or as a record with No login. Mark who
  **works in the garage** and who is **no longer employed in the garage**; the second stays on the
  list as a record. Only the people who work there and are paid show in the payroll picker. The
  pay section holds **Monthly salary**, **Standby pay per day** (days with no work) and
  **Commission** (% of the garage's monthly profit); labour comes from job cards, and any mix may
  be set, including none. Each person's name in the Employees list opens their Tech pay page. A
  person marked **not paid** (a student or an intern) still signs in and marks attendance but is
  left out of payroll. The director or manager changes job titles, access and passwords in Employees.
  Only a director sees the Director choice, and only a director can change or remove a director's
  login. Everyone
  can change their own password with **Change my password** in the menu. Payslips already saved are kept.
- Technician pay: a person is paid any mix of a **monthly salary**, **standby pay** for each day they come in and have no work, **labour** from job cards, and **commission** on the garage's monthly profit. Attendance marks each person Present, Absent, or "Came in, no work (standby)"; only a standby day makes a day_pay row at the person's standby rate, and moving the day away from standby removes it unless a payslip covers that day. The payroll page (Pay someone) works out a payslip for a period (default one calendar month): salary (a full calendar month, or in proportion for part of a month), standby days at the rate, commission (a percentage of the whole garage's profit for a calendar month before commission), and the person's labour lines with "With the month's pay" that no payslip has taken yet. Saving the payslip writes its id on those labour lines, so they are locked on the job card ("On payslip PS-…; change the payslip first."); deleting the payslip releases them. Labour already paid in the period is listed for information and kept out of the total. Payslips saved before this phase print and total exactly as before. **Reports > Tech pay** shows each person's labour (paid at once and with the month's pay), salary, standby, commission and total for any dates, with every amount's date, job card or payslip number and how it was paid; it prints and exports as CSV. The payroll page's **Standby days** panel lists the day_pay rows; a director or manager can add, change or delete a day.
- Expenses: add, edit or delete an expense. The person who saved it can change or delete it for 24
  hours; after that only a director or manager can. Every change is in the change log. Expenses are listed and
  totalled by how they were paid: cash, M-Pesa, bank or card. Parts and materials for a job go on
  the job card, not in Expenses.
- Petty cash: **Money > Petty cash** is a daily book for the petty cash box. For the chosen
  day it shows brought forward, money added, spent and returned, expected in the box, cash
  counted, short or over, and carried forward to the next day. Each spend is typed once,
  here: an expense goes to Expenses with method **Petty cash**; a spend for a car with a job
  card adds a job card line paid from petty cash; a spend for a car with no job card yet waits
  under **Waiting for a job card** and is offered when that car gets a job card. Spends follow
  the expenses rules (24-hour rule, closed months, change log), and every change is logged.
- Attendance: the engineer marks each person present, absent, or came in with no work (standby). A standby day goes to payroll at the person's standby rate. The manager and director read it as a report.
- Books: income statement, VAT summary, sales and payments, unpaid invoices, job profit, tech pay,
  expenses by category, customer statements, month-end close. Input VAT is the VAT on expenses plus the VAT
  on job card receipts. The income statement shows job costs as Parts, Consumables and Labour, then
  Staff pay (Salaries, Standby and Commission) from the payslips, leaving labour in job costs.
  When standby pay has been recorded but not put on a payslip yet, the income statement says how
  much it is and that it is not counted in staff pay; it also says how much labour is owed to
  staff and not on a payslip yet. On a customer page, the
  **Statement** box opens an account statement, invoices, receipts or quotations for the dates
  chosen; the opening balance is worked out from the earlier documents. The director can reopen the
  latest closed month with a reason, which is logged. A manager can still close a month.
- Change log: **Reports > Change log** lists every saved change, newest first, filtered by dates,
  person, record type and record number, with the old and new values in plain words.
- Work reports are created from a job card and can be corrected later with **Edit report**. The
  number and the photos stay; every change is in the change log. Photos are shrunk in the browser
  to at most 1600 px on the long side (JPEG, about 0.8) on both the new-report form and the
  **Upload photo** button, and only image files are accepted. On a saved work report the file box
  is emptied before the form is sent, so only the shrunk photo goes up. The server refuses a raw
  photo over 1 MB with **Use the Upload photo button**. Photos open only for signed-in people.
  Online (Render and Neon) there is no disk for photos: the photo buttons are hidden, and photos added
  on the shop computer before the move are listed by caption as kept there.
- Car registration code: the code (CR-…) follows the job. **Make a quotation** on a registration
  passes it on, and quotations, invoices and job cards made from it show **Car code CR-…** on the
  print. A job card linked to an invoice fills that invoice's job card, and the printed invoice and
  receipt show the job card number.
- Release note on credit: when the invoice still has a balance, the release note needs **Released on
  credit** ticked, with a reason and who allowed it, and it prints and lists as on credit.
- Director's reports: the system makes a **weekly report** every Saturday at 20:00 for Sunday to
  Saturday, and a **monthly report** at 07:00 on the 1st for the month before. Each copy is kept
  under **Reports > Saved reports** and prints on A4. The dashboard shows a notice until
  it is opened. If figures in that period change later, the report says so and **Make it again**
  makes a fresh copy, keeping the old one. **Make this week's report now** makes an extra copy at
  any time; it does not replace the Saturday one. If the computer was off at report time, the
  report is made when the system starts again.
- Email: reports are emailed to the addresses in **Settings > Director's reports by email**, with a
  link to the saved copy. Sending needs a Gmail address and a Gmail app password in the environment
  variables `SMTP_USER` and `SMTP_PASS` (never in the database or the program). On the shop's
  server PC they are set once with `setx` (HOSTING-NETBIRD.md, step 4). Online they go through a small
  Google script in the garage Gmail instead (`MAIL_RELAY_URL`, `MAIL_RELAY_KEY`; HOSTING.md, step 6). Without them the reports are still made and
  kept, and Settings says that email is not set up. **Send a test email** checks it.
- Vehicle checklist: add it from the car page or the customer page with **Add a checklist**. Tick
  what is OK, note the fuel level, the damage and the comments, and give the car's chassis number
  and colour. The printed A4 checklist has OK / Not OK columns and a **Customer confirmation**
  block where the customer signs to confirm the condition of the car. A checklist can be added
  again later, and the old ones stay on file. There is no separate blank checklist page: the
  release note still carries its own tick list.
- Every list is searched by number plate as well as by number, customer or phone.
- A customer name may be left blank. The paper then says **Individual**.
- Every document prints on A4 or saves as a PDF from the print window. Numbers come from the one
  database, so two PCs never issue the same number. A job card number is the job date and the
  number of that job for the day, for example **JC-20261210-03**: job 3 entered for 10 December
  2026. Past work can be entered on its own date without clashing with another day.
- Rows in the change log: who changed what, with the old and new values. Money records can be
  corrected for 24 hours by the counter; after that only a director or manager account can change them or
  issue a credit or debit note.

## Running it

You need [Bun](https://bun.sh) (free) on the computer that holds the data.

```
bun run server.js
```

Then open http://127.0.0.1:8787 on that computer, or `http://<shop-pc-ip>:8787` from another PC on
the shop network.

To let the other shop PCs reach it, start it on all addresses:

```
HOST=0.0.0.0 PORT=8787 bun run server.js
```

On Windows, `start.bat` does this. On an Ubuntu computer, copy this whole folder into the Home
folder, open a terminal in it and run `bash setup-ubuntu.sh`. It installs Bun, starts the system,
makes it start by itself whenever the computer is switched on (nobody has to sign in), keeps the
computer awake and shows the address for the other devices. Run it again after copying in new
program files: it restarts the system. To stop or start it by hand: `sudo systemctl stop garage`,
`sudo systemctl start garage`.

### Desktop app

`Garage System.exe` is the whole program in one file. Keep it in this folder, beside `data/`,
`photos/` and `public/`. Double-click it: it starts the server, opens the system in the browser,
and serves the other shop PCs too. The black window must stay open while the shop works.

It uses the same `data/garage.db`. Do not run `start.bat` at the same time, because only one
program can use port 8787. After the program changes, double-click **`Update the desktop program.bat`**
(close the garage window first): it builds the .exe again, so the Desktop icon starts the newest
version. It runs this command:

```
bun build --compile server.js --outfile "Garage System.exe"
```

The first run may ask Windows Firewall for permission: allow it on the private network.

### Letting the other shop PCs and phones in

1. Start the app on this computer with `start.bat`.
2. Read this computer's address with `ipconfig`: the IPv4 address, for example `192.168.100.33`.
3. On the other device, open `http://192.168.100.33:8787` and sign in with that person's login.

Windows Firewall must allow the port. Add this rule once, in an administrator command prompt:

```
netsh advfirewall firewall add rule name="Garage System 8787" dir=in action=allow protocol=TCP localport=8787 remoteip=localsubnet profile=private,public
```

The rule accepts connections from the shop network only. If the router gives this computer a new
address, the old link stops working. Set a fixed address in the router, or read the new one with
`ipconfig`.

### Start at login

Windows runs `serve.bat` from the Startup folder when this computer signs in. The window opens
minimized. Keep it open: closing it stops the system for the whole shop.

`serve.bat` starts the server without opening a browser. Use `start.bat` when you also want the
browser on this computer. To stop the login start, press Win+R, type `shell:startup`, and delete
the `Garage System` shortcut.

### First sign-in

A new database has two accounts: `director` (Director, full access) and `maintainer` (Support, for
looking after the system). Their starting passwords are in `src/db.js`. Whoever signs in with a
starting password must choose their own password at once, before anything else opens. A person
added in **Employees**, or whose password is reset there, also chooses their own password at their
first sign-in. When the system
runs online (`HTTPS=1`), a sign-in with a starting password is refused: change it at the shop first.

Never write passwords in this file or in any other file.

Add or change an employee in **Employees** (its own **People** section). Pick the job title and the access from the fixed list, or choose No login for a record only. Mark who works in the garage there, and mark a student or intern **not paid**. Reset someone's password in **Employees**; everyone else uses **Change my password** in the menu. Nobody shares a password.

### Who may do what

The rules live in one table (`src/access.js`) and are checked on the server for every page and form,
not only hidden in the menu.

- **Director:** everything, including Settings and reopening a closed month.
- **Manager:** everything except Settings and reopening a closed month: job cards, payroll,
  reports, approvals, employees, the change log and the full parts list.
- **Sales person:** front desk: car registrations, checklists, quotations, invoices, payments,
  debts, release notes and customers; and the parts list (can add and change parts).
- **Engineer:** work reports and attendance, the parts list (search only), and a workshop dashboard
  with no money figures.
- **Store keeper:** parts (search and change) and expenses, plus a dashboard with no money figures.
- **Support (maintainer):** parts (search only), settings and a dashboard with no money figures.
  On an older database, open **Settings > Who is the director** to make a login Director, or change
  a director to Manager. The last director cannot be removed or changed to Manager.
- Any other login sees only a dashboard with no money figures, and **Change my password**.

Then fill in **Settings** (the director or Support): phone, KRA PIN, M-Pesa paybill and bank details.
They print on every document. The reminder to fill them in shows only to those who can open Settings.

## Keeping it on for the other shop PCs

The system answers only while this computer is awake. Sleep stops the server.
Run `never-sleep.bat` once as administrator: it stops the computer from sleeping. The screen may
still switch off after 15 minutes. The system keeps working.

The server also stops if the window from `serve.bat` is closed, or if the computer is shut down.
Keep it plugged in, close the lid only on a desktop, and start the system again after a power cut.

## Backups

Three copies, as the plan asks:

1. A nightly copy on this computer in `backups/nightly/` (30 kept). A test copy started with
   `GARAGE_DATA=.testdata` keeps its own backups inside that test folder, never in `backups/nightly/`.
2. The same file copied to the USB drive that stays plugged in (`backup_dir` in Settings).
3. A weekly copy on the second USB drive kept away from the garage (`backup_usb_dir`).

The system makes the nightly copy by itself at 21:00 while it is running, and when it starts if it
was off at 21:00. `backup.bat` (or **Run a backup now** in Settings) makes an extra copy at any time.
HOSTING-NETBIRD.md, step 5, sets Google Drive to keep a copy of each night's backup and of the photos away
from the shop. Online there is no disk: every night the system emails a file with all the records to the
garage Gmail instead, and `scripts/restore-backup.js` loads such a file (HOSTING.md, "Restoring a backup"). The result shows in Settings, and on the dashboard.

Restore: stop the app, replace `data/garage.db` with the backup file, copy the photos folder back,
and start the app again. Test a restore once a month.

## Where things are

- `data/garage.db` - the whole database, one file.
- `photos/` - work report photos. The database holds only the file names.
- `backups/nightly/` - the backup copies.
- `data/server.log` - errors, each with the reference code the error page shows.
- `HOSTING.md` - the system online, free: Render runs it, Neon keeps the records, and the move of the shop's records.
- `HOSTING-NETBIRD.md` - the older way: the system on the shop PC, reached from outside through NetBird.
- `online.env` - online only, on the computer that did the move: the online database's password and keys. Never shared, never in Git.
- `HOSTING-CLOUDFLARE.md` - the same with a public web address that opens in any browser; needs a domain, paid yearly.
- `deploy/` - a kit for a rented Ubuntu server, if the system ever moves to one (`deploy/ORACLE-HOSTING.md`). It stays on the shop computer and is not in the GitHub copy.
- `public/logo.webp` - the garage logo used on the documents.

## Notes

- The plan chose PostgreSQL on the Ubuntu PC. This build uses SQLite inside Bun instead: one
  file, no database server to install or keep running, and it still serves several people at once
  over the shop network. The table design and the number series are the same, so the database can
  be moved to PostgreSQL later without changing how the shop works. All database calls go
  through one async layer (src/dbx.js), ready for PostgreSQL (Neon) when the records move online.
- PDFs come from the browser's own print-to-PDF, so nothing is installed on the Windows PCs.
- The VAT rate, phone, KRA PIN, M-Pesa and bank details all live in Settings, not in the program.
- Points still open from the plan: commission basis (this build uses a share of each job's sale by
  the mechanic's hours), an asset register screen. Phase 4 (order tracking for organisations) is in place: the Orders page, LPO/requisition numbers on invoices, receipts and statements, and the invoice block for organisations without an order. Phase 4 fixes: every business-customer quotation now appears on the Orders page (order row created on save and for existing ones), /orders and /api/photo permissions tightened, quotation search by LPO/requisition, and an "Amount differs" flag before invoicing.
- Old job cards that stored a labour cost line keep their figures; when edited, that line is saved
  as **Other material**, because labour is now paid only through payroll.
- For a throwaway test copy, run `bun scripts/seed-test-data.js`: it fills `.testdata` through the
  web forms with about 3 months of made-up records. Use `GARAGE_DATA=.testdata PORT=8788` to start
  the test copy. Never point it at the shop database.
