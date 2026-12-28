# Garage System online, free: Render and Neon

When this is done, the garage system runs on the internet at an address like
`https://NAME.onrender.com`, where NAME is the name chosen for it on Render. Staff open it on any phone or computer with internet, at the
shop or anywhere else. The shop computer is no longer needed, and a power cut at the shop no longer
stops the system.

- **Render** (render.com) runs the program, free.
- **Neon** (neon.tech) keeps the records in a Postgres database in Frankfurt, free.
- **GitHub** (github.com) keeps the program's code, private. Render takes the program from there.
- **cron-job.org** keeps the system awake in working hours and starts the reports and the backup.
- **The garage Gmail** sends the director's reports and, every night, a backup of all the records.

**Cost: nothing.** No bank card is needed anywhere. Every account is made with the garage Gmail.

Plan about two hours for steps 1 to 7, which change nothing for the staff. Step 8, the move of the
records, takes about 15 minutes after closing time.

---

## What "free" means here

- **Render sleeps** after 15 minutes with no visits, and the first page after that takes about a
  minute to appear. A cron-job.org job (step 7) visits every 10 minutes from 06:00 to 22:00, so in
  working hours nobody waits. That keeps Render running about 500 of its 750 free hours a month.
- **Neon sleeps** 5 minutes after the last page is opened, and wakes in about a second. It allows
  1 GB of records (many years of the garage's papers) and 100 compute hours a month. A normal working
  day uses about 3 of them, so a month of work uses about 80. Neon's **Usage** page shows how many are
  used. If they ever run out, Neon stops the database until the 1st of the next month (see the end of
  this guide).
- **Photos are not kept online**: there is no free disk for them. The photo buttons are hidden
  online, and work reports keep everything else. Photos added on the shop computer before the move
  stay on that computer.
- **Email** goes through a small Google script in the garage Gmail, because Render's free plan cannot
  send email itself. Gmail allows about 100 emails a day this way; the system sends a few.

---

## Before you start

- This computer, with the `Garage System` folder, and Bun on it (it is, if `serve.bat` works here).
- The garage Gmail and its password.
- Accounts made with the garage Gmail: **Neon** and **Render** (done), **GitHub** and **cron-job.org**
  (go to github.com and cron-job.org, choose **Sign up**, and use the garage Gmail).
- **GitHub Desktop** installed on this computer from **desktop.github.com**, and signed in with that
  GitHub account (File → Options → Accounts).

Two rules for the whole guide:

1. **Secrets stay out of chats and emails.** The Neon connection string holds the database password.
   It goes only into the places this guide names: `online.env` on this computer, and Render.
2. **`online.env` never leaves this computer.** Step 2 makes it. Git leaves it out by itself.

---

## Step 1 – Neon: the database (skip what you have done already)

1. Go to **console.neon.tech** and sign in with the garage Gmail.
2. **New project** (the garage's is called `garage database`): cloud **AWS**, region **AWS Europe
   Central 1 (Frankfurt)**. Neon calls its main branch **production**.
3. Fix the size, so it never spends more than the smallest amount: open **Branches** → **production**
   → **Computes** → **Edit**, move the upper end of the range down to **0.25**, and save.
4. Make a test branch, used only for checks: **Branches** → **+**, name `test`, from `production`,
   auto-delete **Never**. Set its compute to 0.25 the same way.

## Step 2 – Save the database address on this computer

1. In Neon, click **Connect** (top of the project page). Choose branch **production**, and switch
   **Connection pooling** off. Copy the connection string with **Copy snippet**. It starts with
   `postgresql://`.
2. In the `Garage System` folder, double-click **`set-online-db.bat`**. Paste the string (right-click
   pastes in that window) and press Enter.
3. It asks for the test branch next: in Neon's Connect window choose branch **test** (pooling still
   off), copy, paste, Enter.
4. It says `Saved in online.env: production = neondb on ep-...`. It has also made two long random keys for
   Render, `CRON_KEY` and `MAIL_RELAY_KEY`, in the same file. To see them later, right-click
   `online.env` → **Open with** → **Notepad**.

## Step 3 – Check the program with Neon

Double-click **`check-online.bat`**. It empties the test branch, then runs the program's quick test
against it, with every record kept in Neon. It takes a few minutes, because every page here talks to
Frankfurt. It ends with `The program works with the online database.`

If it ends otherwise, nothing online is in use yet: copy the window's text into the chat.

## Step 4 – GitHub: put the program's code online

1. Open **GitHub Desktop** → **File** → **Add local repository** → **Choose...** → the `Garage System`
   folder → **Add repository**. It says the folder is not a repository yet: click **create a
   repository**, name it `garage`, leave **Git ignore** and **License** at **None**, and click
   **Create repository**.
2. On the left is the list of files it will save. It must hold only the program (`src`, `public`,
   `scripts`, `server.js`, the `.md` guides, the `.bat` files). There must be no `data`, `shop-copy`,
   `backups`, `photos` or `online.env`: the file `.gitignore` keeps them out. If one of them shows,
   stop and ask in the chat.
3. Bottom left, type `First version` in **Summary** and click **Commit to main**.
4. Click **Publish repository**. Tick **Keep this code private** or leave it unticked so others can
   see the code: nothing secret is in it either way. Click **Publish repository**.

## Step 5 – Render: run the program

1. Go to **dashboard.render.com**, signed in with the garage Gmail. If it asks to connect GitHub,
   allow it, and give it access to the `garage` repository only.
2. **New** → **Web Service** → choose the `garage` repository → **Connect**.
3. Fill in:
   - **Name:** a short name of your own, which is better not written in any public place. The address
     becomes `https://NAME.onrender.com` (Render adds a few letters if the name is taken; it shows the
     address at the top of the service page). Below, NAME stands for it.
   - **Language:** Docker. **Branch:** main. **Region:** Frankfurt (EU Central).
   - **Instance Type:** Free.
4. **Environment Variables**, one line each (**Add Environment Variable**):

   | Name | Value |
   | --- | --- |
   | `DATABASE_URL` | the production branch's connection string from Neon (pooling off), as in step 2 |
   | `HTTPS` | `1` |
   | `PUBLIC_URL` | `https://NAME.onrender.com` (the service's address) |
   | `CRON_KEY` | the `CRON_KEY` from `online.env` (everything after the `=`) |
   | `MAIL_RELAY_KEY` | the `MAIL_RELAY_KEY` from `online.env` |

   `MAIL_RELAY_URL` comes in step 6.
5. **Advanced** → **Health Check Path**: `/health`. Leave **Auto-Deploy** on.
6. Click **Deploy Web Service**. After a few minutes the page says **Live**.
7. Open the address. The sign-in page appears. Nobody can sign in yet: the records arrive in step 8.

If the address took extra letters, correct `PUBLIC_URL` on the service's **Environment** page.

## Step 6 – Email through the garage Gmail

1. Go to **script.google.com**, signed in with the garage Gmail. **New project**.
2. Delete the few lines it shows. Open `scripts\mail-relay.gs` from the `Garage System` folder with
   Notepad, copy all of it, and paste it in. Click the project name at the top and call it
   `Garage email`. Save (Ctrl+S).
3. Left side, **Project Settings** (the gear) → **Script Properties** → **Add script property**:
   property `KEY`, value the `MAIL_RELAY_KEY` from `online.env`. **Save script properties**.
4. Top right, **Deploy** → **New deployment** → the gear next to **Select type** → **Web app**.
   - **Execute as:** Me (the garage Gmail). **Who has access:** Anyone.
   - **Deploy** → **Authorize access** → choose the garage Gmail. Google warns that it has not
     verified the app (it is your own script): **Advanced** → **Go to Garage email (unsafe)** → **Allow**.
5. Copy the **Web app URL** (it ends in `/exec`). Open it in the browser once: it shows `{"ready":true}`.
6. In Render, on the service's **Environment** page, add `MAIL_RELAY_URL` with that address, and save.
   Render restarts the program by itself.

Only the program, which knows the key, can send through this script. After step 8, **Settings →
Send a test email** checks the whole chain.

## Step 7 – cron-job.org: keep it awake, start the reports and the backup

Sign in at **console.cron-job.org** and **Create cronjob** twice. In each job, set the time zone to
**Africa/Nairobi** (in the job's schedule or **Advanced** tab, or once for the account in **Settings**):

1. **Title:** `Garage keep awake`. **URL:** `https://NAME.onrender.com/health`.
   **Execution schedule:** custom: minutes 0, 10, 20, 30, 40 and 50; hours 6 to 21; every day.
   This only keeps the program awake; it never wakes the database.
2. **Title:** `Garage reports and backup`. **URL:**
   `https://NAME.onrender.com/cron?key=` followed by the `CRON_KEY` from `online.env`.
   **Execution schedule:** custom: minute 5; hours 7, 20 and 21; every day. Turn on the email
   notice for failures.

The program makes the weekly report on Saturday at 20:00, the monthly one on the 1st at 07:00, and
the backup at 21:00 by itself while it is awake. The second job is the safety net: it wakes the
program if it had stopped, and makes anything that was missed. Without the right key the address
answers "Forbidden".

Some mornings the first visit at 06:00 finds the program asleep and counts as failed. That is normal;
the next one, ten minutes later, succeeds.

## Step 8 – Move the shop's records (after closing time)

From here on, nobody records anything on the shop computer.

1. On the shop server PC, close the black `serve.bat` window, so the system stops.
2. Copy `data\garage.db` from its `Garage System` folder to a USB stick.
3. On this computer, make a folder `shop-copy` inside `Garage System`, and put `garage.db` in it.
4. Double-click **`move-to-online.bat`**. It:
   - works on a copy, and brings it up to this version of the program;
   - if the records have no director yet (the shop computer's older version had none), lists who can
     sign in and asks for the **sign-in name of the director**: type yours (usually `manager`);
   - shows how many records it found, and asks you to type `YES`;
   - copies everything into Neon, then compares the two record by record.
5. It must end with `Done: ... records copied, 0 differences.` If it shows differences, nobody should
   work online yet: copy the window's text into the chat.

It also lists anyone who must get a new starting password before they can sign in online (because
their password may have been seen, or is a starting password). The director sets those in
**Employees**.

## Step 9 – Switch the staff over

1. Open the online address, sign in as the director, and check a few papers and the Debts page.
2. **Settings → Send a test email**: the director's email gets a test message. **Email a backup
   now**: the garage Gmail gets the backup file.
3. Give the staff the address. On a phone: open it in Chrome → menu → **Add to Home screen**, so it
   opens like an app. Everyone signs in again online.
4. On the shop server PC, take `serve.bat` out of the Startup folder (Windows+R, `shell:startup`,
   delete the shortcut). Keep the PC and its `data` folder as they are for a few weeks, as a fallback.
5. NetBird is no longer needed. After those weeks, uninstall it from the PC and the phones.

---

## Everyday life online

- **Reports:** the weekly report on Saturday at 20:00 and the monthly report on the 1st at 07:00 go to
  the director's email, as before.
- **Backups:** every night at 21:00 the garage Gmail receives `garage-backup-YYYY-MM-DD.json.gz`,
  with every record. Keep those emails. Settings shows the last one. Since the backups hold everything,
  keep 2-Step Verification on for the garage Gmail.
- **Neon's Usage page** (console.neon.tech → the project → Usage): check it in the first weeks. A month
  of normal work should stay under 100 compute hours.
- **Problems:** the error page shows a short reference code. Render's **Logs** page (on the service)
  shows the same code with the details.

## Updating the program

When the program changes, the files in the `Garage System` folder change. Open **GitHub Desktop**: it
lists the changed files. Type a summary, click **Commit to main**, then **Push origin**. Render
notices, builds the new version and switches to it within a few minutes; the staff keep working.

## Restoring a backup

A backup goes only into an empty database; the restore refuses one that already holds records.

**Online, into a new database** (for example if the Neon project were lost):

1. In Neon, make a new project as in step 1 (or a new branch) and copy its connection string.
2. Run `set-online-db.bat` and paste that string as production.
3. Save the backup file from the garage Gmail, and drag it onto **`restore-online-backup.bat`**.
   Type `YES` when it asks. It ends with `Loaded ... records.`
4. In Render, set `DATABASE_URL` to the new connection string.

**Back on the shop computer** (if the system ever goes back there): in the `Garage System` folder,
type `cmd` in the address bar and press Enter, then:

```
set GARAGE_DATA=restored
bun scripts\restore-backup.js garage-backup-YYYY-MM-DD.json.gz
```

It makes `restored\garage.db`. Stop the shop server, keep the old `data\garage.db` aside, put the
restored file in its place, and start `serve.bat` again.

Sign-ins are not in a backup: everyone signs in again, with the passwords they had.

## If Neon's hours run out

Neon stops the database until the 1st of the next month, and the system shows an error page. Nothing
is lost. To get through the rest of the month: upgrade the Neon project (pay as you go, a few dollars
at most), or restore the last nightly backup on the shop computer as above and work there until the
1st. Then look at the Usage page: something may be keeping the database awake.

## If the online system is not working

- **The first page takes a minute:** Render was asleep. Normal before 06:00 and after 22:00.
- **An error page:** try again; if it stays, note the reference code and look in Render's Logs.
- **Render or Neon is down for a long time:** restore the last nightly backup on the shop computer and
  work there; move back online afterwards with a new move (step 8, on a new empty Neon database).

## Where the secrets are

| Secret | Kept in |
| --- | --- |
| Neon connection string (the database password) | `online.env` on this computer, and Render's Environment page |
| `CRON_KEY` | `online.env`, Render, and the cron-job.org job's address |
| `MAIL_RELAY_KEY` | `online.env`, Render, and the Google script's properties |

If one may have been seen: in Neon, reset the database role's password (the branch's **Roles** page), or make
a new key with `set-online-db.bat` after deleting its line from `online.env`, then put the new value
everywhere it is kept.

## For whoever looks after the system

- The program picks Postgres when `DATABASE_URL` is set, and the shop's SQLite file otherwise
  (`src/dbx.js`). On Postgres it builds its tables from the same definitions as SQLite at each start
  (`src/pgschema.js`), adding anything new and never dropping.
- One transaction at a time on Postgres too, as on SQLite (an advisory lock in `src/dbx.js`); a query
  on a connection Neon closed while sleeping is sent again.
- The scheduler watches the clock in memory and reads the database only when a job is due, at start-up
  and when `/cron` is called, so Neon can sleep (`src/scheduler.js`). `/health` never reads it.
- Tests: `GARAGE_PG_TEST=postgres://user:password@host:port` runs every check against Postgres, one
  database per test folder. `scripts/compare-databases.js A B` compares any two copies record by record.
